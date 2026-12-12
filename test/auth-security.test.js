import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, scrypt as scryptCallback } from "node:crypto";
import { promisify } from "node:util";
import { generateOtp, hashOtp, verifyOtpHash, OTP_TTL_MS, OTP_COOLDOWN_MS, OTP_MAX_ATTEMPTS } from "../src/utils/otp.js";
import { hashPassword, needsPasswordRehash, validatePassword, verifyPassword } from "../src/utils/password.js";
import { createSessionToken, verifySessionToken, sessionCookie, clearSessionCookie } from "../src/utils/session.js";
import { publicAgreementDocuments, AGREEMENT_VERSIONS } from "../src/services/agreements.js";
import { rateLimit, resetRateLimitsForTests } from "../src/middleware/rate-limit.js";
import { requireAuth } from "../src/middleware/require-auth.js";
import { AuthError, login, register, verifyEmail } from "../src/services/auth.service.js";
import { prisma } from "../src/services/prisma.js";

const secret = "test-only-secret-with-more-than-thirty-two-bytes";

test("OTP generation, hashing, expiry policy, and attempt policy", () => {
  const otp = generateOtp();
  assert.match(otp, /^\d{6}$/);
  const digest = hashOtp("challenge-a", otp, secret);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(verifyOtpHash("challenge-a", otp, digest, secret), true);
  assert.equal(verifyOtpHash("challenge-b", otp, digest, secret), false);
  assert.equal(verifyOtpHash("challenge-a", "000000", digest, secret), otp === "000000");
  assert.equal(OTP_TTL_MS, 300000);
  assert.equal(OTP_COOLDOWN_MS, 60000);
  assert.equal(OTP_MAX_ATTEMPTS, 5);
});

test("password policy uses Argon2id and still verifies legacy scrypt hashes", async () => {
  assert.equal(validatePassword("weak"), "Password harus terdiri dari 8 sampai 128 karakter.");
  assert.equal(validatePassword("LongPassword123!"), null);
  const hash = await hashPassword("LongPassword123!");
  assert.match(hash, /^\$argon2id\$/);
  assert.notEqual(hash, "LongPassword123!");
  assert.notEqual(hash, await hashPassword("LongPassword123!"));
  assert.equal(await verifyPassword("LongPassword123!", hash), true);
  assert.equal(await verifyPassword("WrongPassword123!", hash), false);
  assert.equal(needsPasswordRehash(hash), false);

  const salt = randomBytes(16);
  const key = Buffer.from(await promisify(scryptCallback)("LongPassword123!", salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }));
  const legacyHash = `scrypt$16384$8$1$${salt.toString("base64url")}$${key.toString("base64url")}`;
  assert.equal(await verifyPassword("LongPassword123!", legacyHash), true);
  assert.equal(await verifyPassword("WrongPassword123!", legacyHash), false);
  assert.equal(needsPasswordRehash(legacyHash), true);
});

test("session tokens expire and cookies are HttpOnly", () => {
  const user = { id: "user-1", email: "person@example.com", role: "USER" };
  const token = createSessionToken(user, 1000, secret);
  assert.equal(verifySessionToken(token, 1001, secret)?.sub, user.id);
  assert.equal(verifySessionToken(token, 5000, secret), null);
  assert.equal(verifySessionToken(`${token.slice(0, -1)}x`, 1001, secret), null);
  assert.match(sessionCookie(token, false), /HttpOnly/);
  assert.match(sessionCookie(token, false), /SameSite=Lax/);
  assert.match(clearSessionCookie(false), /Max-Age=0/);
});

test("protected endpoints reject missing, invalid, and expired sessions", async () => {
  const validToken = createSessionToken({ id: "user-1", email: "person@example.com", role: "USER" }, 1000, secret);
  for (const cookie of [undefined, "getlens_session=invalid", `getlens_session=${validToken}`]) {
    const request = { headers: { cookie } };
    let status = 0;
    let body;
    let continued = false;
    const response = {
      status(value) { status = value; return this; },
      json(value) { body = value; return this; },
    };
    await requireAuth(request, response, () => { continued = true; });
    assert.equal(status, 401);
    assert.equal(body.error.code, "UNAUTHORIZED");
    assert.equal(continued, false);
  }
});

test("login issues a session only for an active, verified database user", async () => {
  const password = "LongPassword123!";
  const encoded = await hashPassword(password);
  let databaseUser = {
    id: "user-1",
    email: "person@example.com",
    password: encoded,
    role: "USER",
    isActive: true,
    isEmailVerified: true,
  };
  const originalFindUnique = prisma.users.findUnique;
  prisma.users.findUnique = async () => databaseUser;
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;

  try {
    const result = await login({ email: "person@example.com", password });
    assert.equal(result.user.role, "USER");
    assert.equal(result.user.isEmailVerified, true);
    assert.equal("password" in result.user, false);
    assert.equal(typeof result.token, "string");

    await assert.rejects(login({ email: "person@example.com", password: "WrongPassword123!" }), (error) => error instanceof AuthError && error.code === "INVALID_CREDENTIALS");
    databaseUser = { ...databaseUser, isEmailVerified: false };
    await assert.rejects(login({ email: "person@example.com", password }), (error) => error instanceof AuthError && error.code === "EMAIL_NOT_VERIFIED");
    databaseUser = { ...databaseUser, isEmailVerified: true, isActive: false };
    await assert.rejects(login({ email: "person@example.com", password }), (error) => error instanceof AuthError && error.code === "ACCOUNT_INACTIVE");
    databaseUser = null;
    await assert.rejects(login({ email: "person@example.com", password }), (error) => error instanceof AuthError && error.code === "INVALID_CREDENTIALS");
  } finally {
    prisma.users.findUnique = originalFindUnique;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});

test("versioned account documents are served by the backend source of truth", () => {
  const documents = publicAgreementDocuments();
  assert.equal(documents.terms.version, AGREEMENT_VERSIONS.TERMS_AND_CONDITIONS);
  assert.equal(documents.privacy.version, AGREEMENT_VERSIONS.PRIVACY_POLICY);
  assert.ok(documents.terms.sections.length >= 1);
  assert.ok(documents.privacy.sections.some((section) => section.heading === "Storage and retention"));
});

test("IP rate limiter blocks requests after its configured budget", () => {
  resetRateLimitsForTests();
  const middleware = rateLimit({ windowMs: 60_000, max: 1, keyPrefix: "test" });
  const request = { ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" } };
  let continued = 0;
  const firstResponse = { set() { return this; }, status() { return this; }, json() { return this; } };
  middleware(request, firstResponse, () => continued++);
  let status = 0;
  let body;
  const secondResponse = {
    set() { return this; },
    status(value) { status = value; return this; },
    json(value) { body = value; return this; },
  };
  middleware(request, secondResponse, () => continued++);
  assert.equal(continued, 1);
  assert.equal(status, 429);
  assert.equal(body.error.code, "RATE_LIMITED");
  resetRateLimitsForTests();
});

test("auth services reject malformed input before touching PostgreSQL", async () => {
  const request = { ip: "127.0.0.1", get: () => "test" };
  await assert.rejects(register({ email: "not-an-email", password: "LongPassword123!", acceptedTerms: true, acceptedPrivacyPolicy: true }, request), (error) => error instanceof AuthError && error.code === "INVALID_EMAIL");
  await assert.rejects(register({ email: "person@example.com", password: "weak", acceptedTerms: true, acceptedPrivacyPolicy: true }, request), (error) => error instanceof AuthError && error.code === "INVALID_PASSWORD");
  await assert.rejects(register({ email: "person@example.com", password: "LongPassword123!", acceptedTerms: true, acceptedPrivacyPolicy: true, acceptedTermsVersion: "old", acceptedPrivacyPolicyVersion: "old" }, request), (error) => error instanceof AuthError && error.code === "AGREEMENT_VERSION_MISMATCH");
  await assert.rejects(verifyEmail({ email: "person@example.com", otp: "abc" }), (error) => error instanceof AuthError && error.code === "INVALID_CODE");
  await assert.rejects(login({ email: "not-an-email", password: "password" }), (error) => error instanceof AuthError && error.code === "INVALID_EMAIL");
});
