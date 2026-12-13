import { randomUUID } from "node:crypto";
import { prisma } from "./prisma.js";
import { sendVerificationEmail } from "./email.service.js";
import { AGREEMENT_VERSIONS } from "./agreements.js";
import { hashPassword, needsPasswordRehash, validatePassword, verifyPassword } from "../utils/password.js";
import { generateOtp, hashOtp, verifyOtpHash, OTP_COOLDOWN_MS, OTP_MAX_ATTEMPTS, OTP_TTL_MS } from "../utils/otp.js";
import { createSessionToken, TOKEN_TTL_SECONDS } from "../utils/session.js";

export class AuthError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const safeUser = (user) => ({ id: user.id, email: user.email, role: user.role, isEmailVerified: user.isEmailVerified });
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(email) {
  if (typeof email !== "string") throw new AuthError("INVALID_EMAIL", "Masukkan alamat email yang valid.");
  const normalized = email.trim().toLowerCase();
  if (normalized.length > 254 || !emailPattern.test(normalized)) {
    throw new AuthError("INVALID_EMAIL", "Masukkan alamat email yang valid.");
  }
  return normalized;
}

function makeChallenge(userId, now = new Date()) {
  const id = randomUUID();
  const otp = generateOtp();
  return {
    row: { id, userId, otpHash: hashOtp(id, otp), expiresAt: new Date(now.getTime() + OTP_TTL_MS) },
    otp,
  };
}

async function lockUser(tx, userId) {
  await tx.$queryRaw`SELECT "id" FROM "Users" WHERE "id" = ${userId} FOR UPDATE`;
}

async function issueChallenge(userId, now = new Date()) {
  const challenge = makeChallenge(userId, now);
  const created = await prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const user = await tx.users.findUnique({ where: { id: userId }, select: { id: true, isEmailVerified: true } });
    if (!user || user.isEmailVerified) return { state: "verified" };
    const active = await tx.emailVerification.findFirst({
      where: { userId, usedAt: null }, orderBy: { createdAt: "desc" },
    });
    if (active && now.getTime() - active.createdAt.getTime() < OTP_COOLDOWN_MS) {
      return { state: "cooldown", retryAfterSeconds: Math.ceil((OTP_COOLDOWN_MS - (now.getTime() - active.createdAt.getTime())) / 1000) };
    }
    if (active) await tx.emailVerification.updateMany({ where: { userId, usedAt: null }, data: { usedAt: now } });
    await tx.emailVerification.create({ data: challenge.row });
    return { state: "created", challengeId: challenge.row.id, otp: challenge.otp };
  });

  if (created.state === "created") {
    try {
      await sendVerificationEmail((await prisma.users.findUniqueOrThrow({ where: { id: userId }, select: { email: true } })).email, created.otp);
    } catch (error) {
      await prisma.emailVerification.updateMany({ where: { id: created.challengeId, usedAt: null }, data: { usedAt: new Date() } }).catch(() => {});
      console.error("Verification email delivery failed", { code: error?.code || "unknown" });
      throw new AuthError("EMAIL_DELIVERY_FAILED", "Email verifikasi belum dapat dikirim. Coba kirim ulang sebentar lagi.", 503);
    }
  }
  return created;
}

export async function register({ email, password, acceptedTerms, acceptedPrivacyPolicy, acceptedTermsVersion, acceptedPrivacyPolicyVersion }, request) {
  const normalizedEmail = normalizeEmail(email);
  const passwordError = validatePassword(password);
  if (passwordError) throw new AuthError("INVALID_PASSWORD", passwordError);
  if (acceptedTerms !== true || acceptedPrivacyPolicy !== true) {
    throw new AuthError("AGREEMENTS_REQUIRED", "Setujui Syarat Penggunaan dan Pemberitahuan Privasi untuk melanjutkan.");
  }
  if (acceptedTermsVersion !== AGREEMENT_VERSIONS.TERMS_AND_CONDITIONS || acceptedPrivacyPolicyVersion !== AGREEMENT_VERSIONS.PRIVACY_POLICY) {
    throw new AuthError("AGREEMENT_VERSION_MISMATCH", "Dokumen persetujuan telah diperbarui. Muat ulang halaman dan baca versi terbaru.", 409);
  }

  const existing = await prisma.users.findUnique({ where: { email: normalizedEmail } });
  if (existing?.isEmailVerified) {
    throw new AuthError("EMAIL_ALREADY_REGISTERED", "Email sudah terdaftar. Silakan masuk.", 409);
  }
  if (existing) {
    const result = await issueChallenge(existing.id);
    return { state: result.state, resendAfterSeconds: result.retryAfterSeconds || 60 };
  }

  const passwordHash = await hashPassword(password);
  const challenge = makeChallenge("pending", new Date());
  const ipAddress = (request.ip || "").slice(0, 64) || null;
  const userAgent = (request.get("user-agent") || "").slice(0, 512) || null;

  let user;
  try {
    user = await prisma.$transaction(async (tx) => {
      const createdUser = await tx.users.create({
        data: { email: normalizedEmail, password: passwordHash },
      });
      challenge.row.userId = createdUser.id;
      challenge.row.otpHash = hashOtp(challenge.row.id, challenge.otp);
      await tx.userAgreement.createMany({
        data: [
          { userId: createdUser.id, documentType: "TERMS_AND_CONDITIONS", documentVersion: AGREEMENT_VERSIONS.TERMS_AND_CONDITIONS, ipAdrress: ipAddress, userAgent },
          { userId: createdUser.id, documentType: "PRIVACY_POLICY", documentVersion: AGREEMENT_VERSIONS.PRIVACY_POLICY, ipAdrress: ipAddress, userAgent },
        ],
      });
      await tx.emailVerification.create({ data: challenge.row });
      return createdUser;
    });
  } catch (error) {
    if (error?.code === "P2002") throw new AuthError("EMAIL_ALREADY_REGISTERED", "Email sudah terdaftar atau sedang menunggu verifikasi.", 409);
    throw error;
  }

  try {
    await sendVerificationEmail(user.email, challenge.otp);
  } catch (error) {
    await prisma.emailVerification.updateMany({ where: { id: challenge.row.id, usedAt: null }, data: { usedAt: new Date() } }).catch(() => {});
    console.error("Verification email delivery failed", { code: error?.code || "unknown" });
    throw new AuthError("EMAIL_DELIVERY_FAILED", "Akun sudah disiapkan, tetapi email verifikasi belum terkirim. Gunakan kirim ulang untuk mencoba lagi.", 503);
  }

  return { state: "created", email: user.email, resendAfterSeconds: 60 };
}

export async function resendVerification(email) {
  const normalizedEmail = normalizeEmail(email);
  const user = await prisma.users.findUnique({ where: { email: normalizedEmail }, select: { id: true, isEmailVerified: true } });
  if (user && !user.isEmailVerified) {
    try {
      await issueChallenge(user.id);
    } catch (error) {
      if (error instanceof AuthError && error.code === "EMAIL_DELIVERY_FAILED") {
        return { message: "Permintaan diterima. Jika alamat ini memerlukan verifikasi dan email terkirim, gunakan kode terbaru. Jika belum ada email, coba lagi nanti." };
      }
      throw error;
    }
  }
  return { message: "Permintaan diterima. Jika alamat ini memerlukan verifikasi dan email terkirim, gunakan kode terbaru. Jika belum ada email, coba lagi nanti." };
}

export async function verifyEmail({ email, otp }) {
  const normalizedEmail = normalizeEmail(email);
  if (typeof otp !== "string" || !/^\d{6}$/.test(otp)) {
    throw new AuthError("INVALID_CODE", "Kode verifikasi tidak valid atau sudah kedaluwarsa.", 400);
  }
  const user = await prisma.users.findUnique({ where: { email: normalizedEmail }, select: { id: true, isEmailVerified: true } });
  if (!user || user.isEmailVerified) throw new AuthError("INVALID_CODE", "Kode verifikasi tidak valid atau sudah kedaluwarsa.", 400);

  const outcome = await prisma.$transaction(async (tx) => {
    await lockUser(tx, user.id);
    const currentUser = await tx.users.findUnique({ where: { id: user.id }, select: { id: true, isEmailVerified: true } });
    if (!currentUser || currentUser.isEmailVerified) return "already_verified";

    const rows = await tx.$queryRaw`
      SELECT "id", "otpHash", "expiresAt", "attempts", "usedAt", "createdAt"
      FROM "EmailVerification"
      WHERE "userId" = ${user.id} AND "usedAt" IS NULL
      ORDER BY "createdAt" DESC
      LIMIT 1
      FOR UPDATE
    `;
    const challenge = rows[0];
    if (!challenge) return "invalid";
    const now = new Date();
    if (challenge.expiresAt <= now) {
      await tx.emailVerification.update({ where: { id: challenge.id }, data: { usedAt: now } });
      return "invalid";
    }
    if (challenge.attempts >= OTP_MAX_ATTEMPTS) {
      await tx.emailVerification.update({ where: { id: challenge.id }, data: { usedAt: now } });
      return "invalid";
    }
    if (!verifyOtpHash(challenge.id, otp, challenge.otpHash)) {
      const attempts = challenge.attempts + 1;
      await tx.emailVerification.update({
        where: { id: challenge.id },
        data: { attempts, ...(attempts >= OTP_MAX_ATTEMPTS ? { usedAt: now } : {}) },
      });
      return "invalid";
    }

    await tx.emailVerification.update({ where: { id: challenge.id }, data: { usedAt: now } });
    await tx.users.update({ where: { id: user.id }, data: { isEmailVerified: true } });
    await tx.emailVerification.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: now } });
    return "verified";
  });

  if (outcome !== "verified") {
    throw new AuthError("INVALID_CODE", "Kode verifikasi tidak valid atau sudah kedaluwarsa. Periksa kode atau minta kode baru.", 400);
  }
  return { verified: true };
}

export async function login({ email, password }) {
  const normalizedEmail = normalizeEmail(email);
  if (typeof password !== "string" || password.length === 0 || password.length > 128) {
    throw new AuthError("INVALID_CREDENTIALS", "Email atau password tidak cocok.", 401);
  }
  const user = await prisma.users.findUnique({ where: { email: normalizedEmail } });
  if (!user || !(await verifyPassword(password, user.password))) {
    throw new AuthError("INVALID_CREDENTIALS", "Email atau password tidak cocok.", 401);
  }
  if (!user.isActive) throw new AuthError("ACCOUNT_INACTIVE", "Akun ini sedang tidak aktif.", 403);
  if (!user.isEmailVerified) throw new AuthError("EMAIL_NOT_VERIFIED", "Verifikasi email sebelum masuk.", 403);
  if (needsPasswordRehash(user.password)) {
    const upgradedPassword = await hashPassword(password);
    await prisma.users.updateMany({
      where: { id: user.id, password: user.password },
      data: { password: upgradedPassword },
    });
  }
  // Bikin ID baru untuk login ini, lalu simpan dulu sebelum token dikirim ke browser.
  const sessionId = randomUUID();
  const nowSeconds = Math.floor(Date.now() / 1000);
  const token = createSessionToken(user, sessionId, nowSeconds);
  await prisma.userSession.create({
    data: {
      id: sessionId,
      userId: user.id,
      expiresAt: new Date((nowSeconds + TOKEN_TTL_SECONDS) * 1000),
    },
  });
  return { user: safeUser(user), token };
}

// Validasi session dan user dalam satu query supaya revoke/status akun langsung berlaku.
export async function findSessionUser(userId, sessionId, now = new Date()) {
  if (typeof userId !== "string" || typeof sessionId !== "string" || !sessionId) return null;
  const session = await prisma.userSession.findUnique({
    where: { id: sessionId },
    select: {
      userId: true,
      expiresAt: true,
      revokedAt: true,
      user: { select: { id: true, email: true, role: true, isEmailVerified: true, isActive: true } },
    },
  });
  // Cek semua batas session sebelum mengembalikan identitas tepercaya.
  if (!session || session.userId !== userId || session.revokedAt || session.expiresAt <= now) return null;
  const user = session.user;
  if (!user || !user.isActive || !user.isEmailVerified) return null;
  return safeUser(user);
}

// Update bersyarat bikin logout berulang aman dan tidak mengubah sesi user lain.
export async function revokeSession(userId, sessionId, now = new Date()) {
  if (typeof userId !== "string" || typeof sessionId !== "string" || !sessionId) return { count: 0 };
  return prisma.userSession.updateMany({
    where: { id: sessionId, userId, revokedAt: null },
    data: { revokedAt: now },
  });
}
