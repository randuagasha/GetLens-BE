import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, scrypt as scryptCallback } from "node:crypto";
import { promisify } from "node:util";
import { generateOtp, hashOtp, verifyOtpHash, OTP_TTL_MS, OTP_COOLDOWN_MS, OTP_MAX_ATTEMPTS } from "../src/utils/otp.js";
import { hashPassword, needsPasswordRehash, validatePassword, verifyPassword } from "../src/utils/password.js";
import { createSessionToken, verifySessionToken, sessionCookie, clearSessionCookie, TOKEN_TTL_SECONDS } from "../src/utils/session.js";
import { publicAgreementDocuments, AGREEMENT_VERSIONS } from "../src/services/agreements.js";
import { accountRateLimitKey, rateLimit } from "../src/middleware/rate-limit.js";
import { validateEnvironment } from "../src/config/env.js";
import { archiveProduct, getAdminDashboard, updatePhysicalUnit } from "../src/services/admin.service.js";
import { validatePackageInput, validatePackageItems, validateProductInput, validateUnitCreateInput, validateUnitUpdateInput } from "../src/validators/admin.validators.js";
import { validateBorrowingRequest } from "../src/validators/borrowing.validators.js";
import { HttpError } from "../src/utils/http-error.js";
import { requireAuth } from "../src/middleware/require-auth.js";
import { requireAdmin } from "../src/middleware/require-admin.js";
import { AuthError, findSessionUser, login, register, revokeSession, verifyEmail } from "../src/services/auth.service.js";
import { logoutController } from "../src/controllers/auth.controller.js";
import { prisma } from "../src/services/prisma.js";
import { approveBorrowing, createBorrowing, getUserBorrowing } from "../src/services/borrowing.service.js";
import { createPaymentSession, processXenditWebhook, safeCallbackToken, validateWebhookShape } from "../src/services/payment.service.js";
import { getXenditPaymentSessionConfig, getXenditWebhookConfig } from "../src/config/xendit.js";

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
  const token = createSessionToken(user, "session-1", 1000, secret);
  assert.equal(verifySessionToken(token, 1001, secret)?.sub, user.id);
  assert.equal(verifySessionToken(token, 1001, secret)?.sid, "session-1");
  assert.equal(verifySessionToken(token, 5000, secret), null);
  assert.equal(verifySessionToken(`${token.slice(0, -1)}x`, 1001, secret), null);
  assert.match(sessionCookie(token, false), /HttpOnly/);
  assert.match(sessionCookie(token, false), /SameSite=Lax/);
  assert.match(clearSessionCookie(false), /Max-Age=0/);
});

test("legacy signed tokens without a session ID are rejected", () => {
  // Bikin contoh token format lama; tanda tangannya valid, tapi dia nggak punya sid di database.
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ sub: "legacy-user", role: "ADMIN", iat: 1000, exp: 5000 })).toString("base64url");
  const content = `${header}.${payload}`;
  const signature = createHmac("sha256", secret).update(content).digest("base64url");
  assert.equal(verifySessionToken(`${content}.${signature}`, 1001, secret), null);
});

test("protected endpoints reject missing, invalid, and expired sessions", async () => {
  const validToken = createSessionToken({ id: "user-1", email: "person@example.com", role: "USER" }, "session-1", 1000, secret);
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

test("admin authorization trusts the database role, not request role claims", async () => {
  // Body request ngaku ADMIN, tapi database tetap bilang akun ini USER.
  const token = createSessionToken({ id: "user-1", email: "person@example.com", role: "ADMIN" }, "session-admin-claim", Math.floor(Date.now() / 1000), secret);
  const originalFindUnique = prisma.users.findUnique;
  const originalSessionFindUnique = prisma.userSession.findUnique;
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;
  prisma.userSession.findUnique = async () => ({
    userId: "user-1", expiresAt: new Date(Date.now() + 60_000), revokedAt: null,
    user: { id: "user-1", email: "person@example.com", role: "USER", isEmailVerified: true, isActive: true },
  });

  try {
    const userRequest = { headers: { cookie: `getlens_session=${token}` }, body: { role: "ADMIN" } };
    let userStatus = 0;
    let userCode;
    let userContinued = false;
    const userResponse = {
      status(value) { userStatus = value; return this; },
      json(value) { userCode = value.error.code; return this; },
    };
    await requireAuth(userRequest, userResponse, () => requireAdmin(userRequest, userResponse, () => { userContinued = true; }));
    assert.equal(userRequest.authUser.role, "USER");
    assert.equal(userStatus, 403);
    assert.equal(userCode, "FORBIDDEN");
    assert.equal(userContinued, false);
  } finally {
    // Balikin mock dan secret biar tes lain tetap jalan dengan kondisi awal.
    prisma.users.findUnique = originalFindUnique;
    prisma.userSession.findUnique = originalSessionFindUnique;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }

  // ADMIN dites lewat session dan role mock database, tanpa akun production.
  const originalAdminSessionFindUnique = prisma.userSession.findUnique;
  const previousAdminTestSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;
  try {
    const adminToken = createSessionToken({ id: "admin-1", role: "USER" }, "session-admin-db-role", Math.floor(Date.now() / 1000), secret);
    prisma.userSession.findUnique = async () => ({
      userId: "admin-1", expiresAt: new Date(Date.now() + 60_000), revokedAt: null,
      user: { id: "admin-1", email: "admin@example.com", role: "ADMIN", isEmailVerified: true, isActive: true },
    });
    const adminRequest = { headers: { cookie: `getlens_session=${adminToken}` } };
    let adminContinued = false;
    await requireAuth(adminRequest, { status() { return this; }, json() { return this; } }, () => {
      requireAdmin(adminRequest, { status() { return this; }, json() { return this; } }, () => { adminContinued = true; });
    });
    assert.equal(adminRequest.authUser.role, "ADMIN");
    assert.equal(adminContinued, true);
  } finally {
    // Reset mock dan key walau assertion gagal, biar test lain nggak kecipratan state.
    prisma.userSession.findUnique = originalAdminSessionFindUnique;
    if (previousAdminTestSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousAdminTestSecret;
  }

  // Kalau guard kepanggil tanpa identitas terverifikasi, tetap balas 401.
  let anonymousStatus = 0;
  const anonymousResponse = {
    status(value) { anonymousStatus = value; return this; },
    json() { return this; },
  };
  requireAdmin({}, anonymousResponse, () => assert.fail("Anonim tidak boleh lolos ke route admin"));
  assert.equal(anonymousStatus, 401);
});

test("inactive users cannot pass authentication before the admin role guard", async () => {
  // Token ini valid; yang bikin tertolak harus status akun dari database.
  const token = createSessionToken({ id: "inactive-1", email: "inactive@example.com", role: "ADMIN" }, "inactive-session", Math.floor(Date.now() / 1000), secret);
  const originalFindUnique = prisma.userSession.findUnique;
  const previousSecret = process.env.JWT_SECRET;
  let databaseChecked = false;
  process.env.JWT_SECRET = secret;
  prisma.userSession.findUnique = async () => {
    databaseChecked = true;
    return {
      userId: "inactive-1", expiresAt: new Date(Date.now() + 60_000), revokedAt: null,
      user: { id: "inactive-1", email: "inactive@example.com", role: "ADMIN", isEmailVerified: true, isActive: false },
    };
  };

  try {
    let status = 0;
    let continued = false;
    const response = {
      status(value) { status = value; return this; },
      json() { return this; },
    };
    await requireAuth({ headers: { cookie: `getlens_session=${token}` } }, response, () => { continued = true; });
    assert.equal(status, 401);
    assert.equal(databaseChecked, true);
    assert.equal(continued, false);
  } finally {
    // Balikin mock dan secret supaya tes lain tetap pakai kondisi awal.
    prisma.userSession.findUnique = originalFindUnique;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});

test("requireAuth accepts only a live session owned by the token user", async () => {
  // Pakai dua session terpisah biar kelihatan lookup-nya ngunci ke sid yang tepat.
  const user = { id: "user-session", email: "session@example.com", role: "USER", isEmailVerified: true, isActive: true };
  const rows = new Map([
    ["session-live", { userId: user.id, expiresAt: new Date(Date.now() + 60_000), revokedAt: null, user }],
    ["session-revoked", { userId: user.id, expiresAt: new Date(Date.now() + 60_000), revokedAt: new Date(), user }],
    ["session-expired", { userId: user.id, expiresAt: new Date(Date.now() - 1), revokedAt: null, user }],
    ["session-other-user", { userId: "someone-else", expiresAt: new Date(Date.now() + 60_000), revokedAt: null, user }],
  ]);
  const originalFindUnique = prisma.userSession.findUnique;
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;
  prisma.userSession.findUnique = async ({ where }) => rows.get(where.id) || null;

  try {
    // Session hidup diterima dan user dari database ditempel ke request.
    const liveToken = createSessionToken(user, "session-live", Math.floor(Date.now() / 1000), secret);
    const liveRequest = { headers: { cookie: `getlens_session=${liveToken}` } };
    let liveContinued = false;
    await requireAuth(liveRequest, { status() { return this; }, json() { return this; } }, () => { liveContinued = true; });
    assert.equal(liveContinued, true);
    assert.equal(liveRequest.authUser.id, user.id);

    // Revoke, expiry, atau beda pemilik bikin request berhenti di 401.
    for (const sessionId of ["session-revoked", "session-expired", "session-other-user"]) {
      const token = createSessionToken(user, sessionId, Math.floor(Date.now() / 1000), secret);
      let status = 0;
      let continued = false;
      const response = { status(value) { status = value; return this; }, json() { return this; } };
      await requireAuth({ headers: { cookie: `getlens_session=${token}` } }, response, () => { continued = true; });
      assert.equal(status, 401);
      assert.equal(continued, false);
    }
  } finally {
    // Balikin mock dan secret supaya tes lain nggak ikut kena state palsu.
    prisma.userSession.findUnique = originalFindUnique;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});

test("logout revokes the current session before clearing the cookie and stays idempotent", async () => {
  // Simulasikan satu session yang cuma bisa dicabut sekali.
  const sessionId = "logout-session";
  const token = createSessionToken({ id: "logout-user" }, sessionId, Math.floor(Date.now() / 1000), secret);
  const originalUpdateMany = prisma.userSession.updateMany;
  const previousSecret = process.env.JWT_SECRET;
  let revoked = false;
  let updateCalls = 0;
  const order = [];
  process.env.JWT_SECRET = secret;
  prisma.userSession.updateMany = async ({ where }) => {
    updateCalls += 1;
    order.push("revoke");
    if (where.id === sessionId && !revoked) {
      revoked = true;
      return { count: 1 };
    }
    return { count: 0 };
  };

  try {
    // Panggilan pertama mencabut row lalu menghapus cookie browser.
    const request = { headers: { cookie: `getlens_session=${token}` } };
    let cookie;
    let message;
    const response = {
      setHeader(_name, value) { order.push("clear-cookie"); cookie = value; return this; },
      json(value) { message = value.message; return this; },
    };
    await logoutController(request, response);
    assert.equal(revoked, true);
    assert.ok(order.indexOf("revoke") < order.indexOf("clear-cookie"));
    assert.match(cookie, /Max-Age=0/);
    assert.equal(message, "Anda telah keluar.");

    // Logout ulang tetap sukses walau row tadi sudah dicabut.
    await logoutController(request, response);
    assert.equal(updateCalls, 2);
    assert.equal(message, "Anda telah keluar.");
  } finally {
    // Pulihkan database mock dan konfigurasi test.
    prisma.userSession.updateMany = originalUpdateMany;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});

test("two sessions for one user can be revoked independently", async () => {
  // Setiap login punya sid sendiri, jadi cabut satu login nggak mematikan yang lain.
  const userId = "multi-session-user";
  const user = { id: userId, email: "multi@example.com", role: "USER", isEmailVerified: true, isActive: true };
  const rows = new Map([
    ["session-one", { userId, expiresAt: new Date(Date.now() + 60_000), revokedAt: null, user }],
    ["session-two", { userId, expiresAt: new Date(Date.now() + 60_000), revokedAt: null, user }],
  ]);
  const originalFindUnique = prisma.userSession.findUnique;
  const originalUpdateMany = prisma.userSession.updateMany;
  prisma.userSession.findUnique = async ({ where }) => rows.get(where.id) || null;
  prisma.userSession.updateMany = async ({ where, data }) => {
    const row = rows.get(where.id);
    if (!row || row.userId !== where.userId || row.revokedAt) return { count: 0 };
    row.revokedAt = data.revokedAt;
    return { count: 1 };
  };

  try {
    assert.equal((await findSessionUser(userId, "session-one"))?.id, userId);
    assert.equal((await findSessionUser(userId, "session-two"))?.id, userId);
    await revokeSession(userId, "session-one");
    assert.equal(await findSessionUser(userId, "session-one"), null);
    assert.equal((await findSessionUser(userId, "session-two"))?.id, userId);
  } finally {
    // Balikin delegate asli setelah tes isolasi ini selesai.
    prisma.userSession.findUnique = originalFindUnique;
    prisma.userSession.updateMany = originalUpdateMany;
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
  const originalSessionCreate = prisma.userSession.create;
  prisma.users.findUnique = async () => databaseUser;
  let savedSession;
  prisma.userSession.create = async ({ data }) => { savedSession = data; return data; };
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;

  try {
    const result = await login({ email: "person@example.com", password });
    assert.equal(result.user.role, "USER");
    assert.equal(result.user.isEmailVerified, true);
    assert.equal("password" in result.user, false);
    assert.equal(typeof result.token, "string");
    const claims = verifySessionToken(result.token, Math.floor(Date.now() / 1000), process.env.JWT_SECRET);
    assert.equal(savedSession.id, claims.sid);
    assert.equal(savedSession.userId, databaseUser.id);
    assert.ok(savedSession.expiresAt instanceof Date);
    assert.equal(Math.floor(savedSession.expiresAt.getTime() / 1000), claims.exp);
    assert.equal(claims.exp - claims.iat, TOKEN_TTL_SECONDS);

    // Login ADMIN mengambil role dari row database dan tetap membuat session normal.
    databaseUser = { ...databaseUser, role: "ADMIN" };
    const adminResult = await login({ email: "person@example.com", password });
    assert.equal(adminResult.user.role, "ADMIN");
    assert.equal("role" in verifySessionToken(adminResult.token, Math.floor(Date.now() / 1000), process.env.JWT_SECRET), false);
    databaseUser = { ...databaseUser, role: "USER" };

    await assert.rejects(login({ email: "person@example.com", password: "WrongPassword123!" }), (error) => error instanceof AuthError && error.code === "INVALID_CREDENTIALS");
    databaseUser = { ...databaseUser, isEmailVerified: false };
    await assert.rejects(login({ email: "person@example.com", password }), (error) => error instanceof AuthError && error.code === "EMAIL_NOT_VERIFIED");
    databaseUser = { ...databaseUser, isEmailVerified: true, isActive: false };
    await assert.rejects(login({ email: "person@example.com", password }), (error) => error instanceof AuthError && error.code === "ACCOUNT_INACTIVE");
    databaseUser = null;
    await assert.rejects(login({ email: "person@example.com", password }), (error) => error instanceof AuthError && error.code === "INVALID_CREDENTIALS");
  } finally {
    prisma.users.findUnique = originalFindUnique;
    prisma.userSession.create = originalSessionCreate;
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

test("shared rate limit middleware returns 429 across app instances and ignores spoofed headers", async () => {
  // Dua middleware instance berbagi counter yang sama, mirip dua server dengan satu Postgres store.
  const sharedCounts = new Map();
  const makeSharedStore = () => ({
    async consume(key) {
      const count = (sharedCounts.get(key) || 0) + 1;
      sharedCounts.set(key, count);
      if (count > 1) throw { msBeforeNext: 4200 };
    },
  });
  const firstInstanceLimiter = rateLimit({ windowMs: 60_000, max: 1, keyPrefix: "test", limiter: makeSharedStore() });
  const secondInstanceLimiter = rateLimit({ windowMs: 60_000, max: 1, keyPrefix: "test", limiter: makeSharedStore() });
  const request = { ip: "192.0.2.10", headers: { "x-forwarded-for": "198.51.100.1" }, socket: { remoteAddress: "192.0.2.10" } };
  let continued = 0;
  let status = 0;
  let body;
  let retryAfter;
  const response = {
    set(name, value) { if (name === "Retry-After") retryAfter = value; return this; },
    status(value) { status = value; return this; },
    json(value) { body = value; return this; },
  };

  await firstInstanceLimiter(request, response, () => continued++);
  await secondInstanceLimiter({ ...request, headers: { "x-forwarded-for": "203.0.113.9" } }, response, () => continued++);
  assert.equal(continued, 1);
  assert.equal(status, 429);
  assert.equal(body.error.code, "RATE_LIMITED");
  assert.equal(retryAfter, "5");
});

test("rate limit store failures fail closed with 503 instead of falling back to memory", async () => {
  // Simulasikan Postgres putus; request sensitif jangan diterusin tanpa limiter.
  const middleware = rateLimit({
    windowMs: 60_000,
    max: 1,
    keyPrefix: "test_failure",
    limiter: { async consume() { throw new Error("store unavailable"); } },
  });
  let status = 0;
  let code;
  let continued = false;
  const response = {
    status(value) { status = value; return this; },
    json(value) { code = value.error.code; return this; },
  };
  await middleware({ ip: "192.0.2.10" }, response, () => { continued = true; });
  assert.equal(status, 503);
  assert.equal(code, "RATE_LIMITER_UNAVAILABLE");
  assert.equal(continued, false);
});

test("login account rate-limit keys normalize email without exposing it", () => {
  // Huruf besar dan spasi nggak bikin counter baru, tapi emailnya sendiri nggak jadi key tabel.
  const key = accountRateLimitKey(" Person@Example.com ", secret);
  assert.equal(key, accountRateLimitKey("person@example.com", secret));
  assert.notEqual(key, "person@example.com");
  assert.notEqual(key, accountRateLimitKey("person@example.com", `${secret}-different`));
});

test("trusted proxy configuration is opt-in and rejects broad wildcard settings", () => {
  // Tanpa proxy setting, req.ip tetap berasal dari koneksi langsung.
  const baseEnv = {
    DATABASE_URL: "postgresql://user:pass@localhost:5432/getlens",
    SMTP_HOST: "smtp.example.com",
    SMTP_USER: "sender@example.com",
    SMTP_PASS: "test-password",
    EMAIL_FROM: "GetLens <sender@example.com>",
    OTP_SECRET: secret,
    JWT_SECRET: secret,
    APP_URL: "http://localhost:3000",
  };
  assert.deepEqual(validateEnvironment(baseEnv).trustedProxyIps, []);
  assert.deepEqual(validateEnvironment({ ...baseEnv, TRUSTED_PROXY_IPS: "10.0.0.8, 10.0.0.9" }).trustedProxyIps, ["10.0.0.8", "10.0.0.9"]);
  assert.throws(() => validateEnvironment({ ...baseEnv, TRUSTED_PROXY_IPS: "*" }), /spesifik/i);
});

test("inventory validators ignore client role fields and reject unsafe unit status changes", () => {
  // Role dari browser diabaikan; data produk cuma berisi field katalog yang divalidasi.
  const product = validateProductInput({
    name: "Sony A7 III",
    category: "CAMERA",
    description: "Kamera mirrorless untuk kebutuhan foto.",
    pricePerDay: 150000,
    role: "ADMIN",
    isArchived: true,
  });
  assert.equal(product.pricePerDay, "150000");
  assert.equal("role" in product, false);
  assert.equal("isArchived" in product, false);

  // Kode unit dinormalisasi, sementara status awal tetap ditentukan backend.
  assert.equal(validateUnitCreateInput({ code: "cam-a001", status: "BORROWED" }).code, "CAM-A001");
  assert.throws(() => validateUnitUpdateInput({ status: "BORROWED", reason: "langsung aja" }), (error) => error instanceof HttpError && error.status === 400);
  assert.throws(() => validateUnitUpdateInput({ status: "AVAILABLE", reason: "balik stok" }), (error) => error instanceof HttpError && error.status === 400);
  assert.throws(() => validateUnitUpdateInput({ status: "MAINTENANCE" }), (error) => error instanceof HttpError && error.status === 400);
});

test("package validators enforce bounded composition and ignore client-controlled fields", () => {
  // Payload paket cuma menyimpan field yang ditentukan server; role dan status arsip diabaikan.
  const packageData = validatePackageInput({ name: "Kit Pemula", pricePerDay: 250000, role: "ADMIN", isArchived: true });
  assert.equal(packageData.name, "Kit Pemula");
  assert.equal(packageData.pricePerDay, "250000");
  assert.equal("role" in packageData, false);
  assert.equal("isArchived" in packageData, false);
  assert.deepEqual(validatePackageItems({ items: [{ productId: "product-a", quantity: 2 }] }), [{ productId: "product-a", quantity: 2 }]);
  assert.throws(() => validatePackageItems({ items: [{ productId: "product-a", quantity: 1 }, { productId: "product-a", quantity: 2 }] }), (error) => error instanceof HttpError && error.status === 400);
  assert.throws(() => validatePackageItems({ items: [{ productId: "product-a", quantity: 0 }] }), (error) => error instanceof HttpError && error.status === 400);
});

test("borrowing request validator requires a real date range and fixed package composition", () => {
  // Pilihan paket tidak bisa dicampur item buatan sendiri atau harga dari frontend.
  const tomorrow = new Date();
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const nextDay = new Date(tomorrow);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const request = validateBorrowingRequest({
    packageId: "package-1",
    rentalStartDate: tomorrow.toISOString().slice(0, 10),
    rentalEndDate: nextDay.toISOString().slice(0, 10),
    price: 1,
    status: "PAID",
    role: "ADMIN",
  });
  assert.equal(request.packageId, "package-1");
  assert.equal(request.rentalDays, 1);
  assert.equal("price" in request, false);
  assert.throws(() => validateBorrowingRequest({ packageId: "package-1", items: [], rentalStartDate: tomorrow.toISOString().slice(0, 10), rentalEndDate: nextDay.toISOString().slice(0, 10) }), (error) => error instanceof HttpError && error.status === 400);
});

test("borrowing creation snapshots server prices and ignores client identity and payment claims", async () => {
  // Mock hanya batas Prisma; nilai uang yang disimpan tetap dihitung dari katalog backend.
  const originalTransaction = prisma.$transaction;
  let createdData;
  prisma.$transaction = async (callback) => callback({
    $queryRaw: async () => [],
    product: { findMany: async () => [{ id: "product-1", name: "Lensa", isArchived: false, pricePerDay: "1000.50" }] },
    borrowing: { create: async ({ data }) => { createdData = data; return { id: "borrowing-1", ...data }; } },
  });
  const start = new Date();
  start.setUTCDate(start.getUTCDate() + 2);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 2);

  try {
    await createBorrowing("trusted-user-id", {
      userId: "attacker-user-id", status: "PAID", totalAmount: 1,
      rentalStartDate: start.toISOString().slice(0, 10),
      rentalEndDate: end.toISOString().slice(0, 10),
      items: [{ productId: "product-1", quantity: 2 }],
    });
    assert.equal(createdData.userId, "trusted-user-id");
    assert.equal(createdData.statusHistory.create.toStatus, "PENDING_REVIEW");
    assert.equal(createdData.dailyRateSnapshot, "2001.00");
    assert.equal(createdData.totalAmount, "4002.00");
  } finally {
    // Pulihkan client database sesudah nilai snapshot diuji.
    prisma.$transaction = originalTransaction;
  }
});

test("borrowing approval skips units with overlapping reservations and allocates atomically", async () => {
  // Dua calon unit tersedia, tapi satu sudah dipegang transaksi lain pada tanggal yang sama.
  const originalTransaction = prisma.$transaction;
  const start = new Date();
  start.setUTCDate(start.getUTCDate() + 5);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 2);
  let allocations = [];
  prisma.$transaction = async (callback, options) => {
    assert.equal(options.isolationLevel, "ReadCommitted");
    return callback({
      $queryRaw: async () => [],
      borrowing: {
        findUnique: async () => ({ id: "borrowing-1", status: "PENDING_REVIEW", rentalStartAt: start, rentalEndAt: end, items: [{ productId: "product-1", quantity: 1, productNameSnapshot: "Lensa" }] }),
        update: async ({ data }) => ({ id: "borrowing-1", ...data }),
      },
      product: { findMany: async () => [{ id: "product-1", isArchived: false }] },
      physicalUnit: {
        findMany: async () => [{ id: "unit-1" }, { id: "unit-2" }],
        findUnique: async ({ where }) => ({ id: where.id, status: "AVAILABLE", condition: "GOOD" }),
      },
      borrowingAllocation: {
        findFirst: async ({ where }) => {
          assert.equal(where.borrowing.rentalStartAt.lt, end);
          assert.equal(where.borrowing.rentalEndAt.gt, start);
          return where.physicalUnitId === "unit-1" ? { id: "existing-allocation" } : null;
        },
        createMany: async ({ data }) => { allocations = data; return { count: data.length }; },
      },
      borrowingStatusHistory: { create: async () => ({}) },
    });
  };

  try {
    const result = await approveBorrowing("borrowing-1", "admin-1");
    assert.equal(result.status, "APPROVED_AWAITING_PAYMENT");
    assert.deepEqual(allocations, [{ borrowingId: "borrowing-1", physicalUnitId: "unit-2" }]);
  } finally {
    // Mock transaksi cuma hidup selama tes ini.
    prisma.$transaction = originalTransaction;
  }
});

test("user borrowing lookup scopes the database query to the authenticated owner", async () => {
  // Filter kepemilikan dipasang di query DB, bukan dipercayakan ke frontend.
  const originalFindFirst = prisma.borrowing.findFirst;
  let queryWhere;
  prisma.borrowing.findFirst = async ({ where }) => {
    queryWhere = where;
    return { id: "borrowing-1", status: "PENDING_REVIEW", items: [], payments: [] };
  };
  try {
    const result = await getUserBorrowing("borrowing-1", "owner-1");
    assert.deepEqual(queryWhere, { id: "borrowing-1", userId: "owner-1" });
    assert.equal(result.payment, null);
  } finally {
    prisma.borrowing.findFirst = originalFindFirst;
  }
});

test("Xendit configuration is split by webhook and payment-session needs", () => {
  // Webhook tidak bergantung pada URL redirect, sementara checkout tetap wajib pakai HTTPS.
  assert.deepEqual(getXenditWebhookConfig({ XENDIT_SECRET_KEY: "test-secret", XENDIT_WEBHOOK_TOKEN: "test-token" }), { secretKey: "test-secret", webhookToken: "test-token" });
  assert.throws(() => getXenditPaymentSessionConfig({ XENDIT_SECRET_KEY: "test-secret", XENDIT_WEBHOOK_TOKEN: "test-token" }), (error) => error instanceof HttpError && error.status === 503 && /XENDIT_RETURN_URL/.test(error.message));
  assert.throws(() => getXenditPaymentSessionConfig({ XENDIT_SECRET_KEY: "test-secret", XENDIT_RETURN_URL: "http://localhost/return" }), (error) => error instanceof HttpError && error.status === 503);
  assert.equal(getXenditPaymentSessionConfig({ XENDIT_SECRET_KEY: "test-secret", XENDIT_RETURN_URL: "https://getlens.example/payment/return" }).returnUrl, "https://getlens.example/payment/return");
  assert.throws(() => getXenditWebhookConfig({ XENDIT_SECRET_KEY: "test-secret" }), (error) => error instanceof HttpError && error.status === 503);
  assert.equal(safeCallbackToken("callback-token", "callback-token"), true);
  assert.equal(safeCallbackToken("wrong-token", "callback-token"), false);
  assert.equal(validateWebhookShape({ event: "payment_session.completed", data: { payment_session_id: "ps-1", reference_id: "ref-1" } }).referenceId, "ref-1");
  assert.equal(validateWebhookShape({ event: "payment.capture", data: {} }), null);
});

test("payment webhook validates token and payload without requiring a return URL", async () => {
  // Handler harus menolak token/payload salah sebelum menyentuh database atau Xendit API.
  const oldConfig = Object.fromEntries(["XENDIT_SECRET_KEY", "XENDIT_WEBHOOK_TOKEN", "XENDIT_RETURN_URL"].map((key) => [key, process.env[key]]));
  process.env.XENDIT_SECRET_KEY = "test-secret";
  process.env.XENDIT_WEBHOOK_TOKEN = "test-token";
  delete process.env.XENDIT_RETURN_URL;
  try {
    await assert.rejects(processXenditWebhook({ event: "payment_session.completed", data: { payment_session_id: "ps-1", reference_id: "ref-1" } }, "wrong-token"), (error) => error instanceof HttpError && error.status === 401);
    await assert.rejects(processXenditWebhook({ event: "payment.capture", data: {} }, "test-token"), (error) => error instanceof HttpError && error.status === 400);
  } finally {
    for (const [key, value] of Object.entries(oldConfig)) value === undefined ? delete process.env[key] : process.env[key] = value;
  }
});

test("payment-session creation returns a clear error when return URL is missing", async () => {
  // Konfigurasi checkout gagal di awal, sebelum query database atau request provider.
  const oldConfig = Object.fromEntries(["XENDIT_SECRET_KEY", "XENDIT_WEBHOOK_TOKEN", "XENDIT_RETURN_URL"].map((key) => [key, process.env[key]]));
  process.env.XENDIT_SECRET_KEY = "test-secret";
  process.env.XENDIT_WEBHOOK_TOKEN = "test-token";
  delete process.env.XENDIT_RETURN_URL;
  try {
    await assert.rejects(createPaymentSession("borrowing-1", "user-1"), (error) => error instanceof HttpError && error.status === 503 && /XENDIT_RETURN_URL/.test(error.message));
  } finally {
    for (const [key, value] of Object.entries(oldConfig)) value === undefined ? delete process.env[key] : process.env[key] = value;
  }
});

test("payment session uses database amount and stores only a validated checkout link", async () => {
  // Simulasi provider memastikan body browser nggak punya pengaruh ke nominal pembayaran.
  const originalTransaction = prisma.$transaction;
  const originalUpdateMany = prisma.payment.updateMany;
  const originalFindUnique = prisma.payment.findUnique;
  const originalFetch = globalThis.fetch;
  const oldConfig = Object.fromEntries(["XENDIT_SECRET_KEY", "XENDIT_WEBHOOK_TOKEN", "XENDIT_RETURN_URL"].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { XENDIT_SECRET_KEY: "secret-test-key", XENDIT_WEBHOOK_TOKEN: "callback-token", XENDIT_RETURN_URL: "https://getlens.example/payment/return" });
  let createData;
  let providerBody;
  prisma.$transaction = async (callback) => callback({
    $queryRaw: async () => [],
    borrowing: { findUnique: async () => ({ id: "borrowing-1", userId: "user-1", status: "APPROVED_AWAITING_PAYMENT", totalAmount: "1234.56", payments: [] }) },
    payment: { create: async ({ data }) => { createData = data; return { id: "payment-1", ...data }; } },
  });
  prisma.payment.updateMany = async ({ data }) => { Object.assign(createData, data); return { count: 1 }; };
  prisma.payment.findUnique = async () => ({ id: "payment-1", ...createData, createdAt: new Date() });
  globalThis.fetch = async (url, options) => {
    providerBody = JSON.parse(options.body);
    assert.match(options.headers.Authorization, /^Basic /);
    return { ok: true, json: async () => ({ payment_session_id: "ps-test-session", reference_id: createData.referenceId, status: "ACTIVE", amount: 1234.56, currency: "IDR", payment_link_url: "https://checkout.xendit.co/sessions/ps-test-session", expires_at: new Date(Date.now() + 600000).toISOString() }) };
  };

  try {
    const result = await createPaymentSession("borrowing-1", "user-1");
    assert.equal(result.status, "PENDING");
    assert.equal(result.amount, "1234.56");
    assert.equal(providerBody.amount, 1234.56);
    assert.equal(providerBody.currency, "IDR");
    assert.equal(providerBody.allow_save_payment_method, "DISABLED");
    assert.equal(new URL(providerBody.success_return_url).searchParams.get("borrowingId"), "borrowing-1");
    assert.equal(new URL(providerBody.cancel_return_url).searchParams.get("borrowingId"), "borrowing-1");
    assert.equal(createData.checkoutUrl, "https://checkout.xendit.co/sessions/ps-test-session");
  } finally {
    prisma.$transaction = originalTransaction;
    prisma.payment.updateMany = originalUpdateMany;
    prisma.payment.findUnique = originalFindUnique;
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(oldConfig)) value === undefined ? delete process.env[key] : process.env[key] = value;
  }
});

test("Xendit webhook rechecks authoritative payment state and processes duplicates once", async () => {
  // Callback diuji berulang; hanya API Xendit dengan status SUCCEEDED yang boleh menandai lunas.
  const originalTransaction = prisma.$transaction;
  const originalFindUnique = prisma.payment.findUnique;
  const originalFetch = globalThis.fetch;
  const oldConfig = Object.fromEntries(["XENDIT_SECRET_KEY", "XENDIT_WEBHOOK_TOKEN", "XENDIT_RETURN_URL"].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { XENDIT_SECRET_KEY: "secret-test-key", XENDIT_WEBHOOK_TOKEN: "callback-token", XENDIT_RETURN_URL: "https://getlens.example/payment/return" });
  const paymentRecord = { id: "payment-1", borrowingId: "borrowing-1", referenceId: "getlens-reference", providerSessionId: "ps-test-session", amount: "1234.56", currency: "IDR", status: "PENDING" };
  const eventKeys = new Set();
  let paymentUpdates = 0;
  let borrowingUpdated = false;
  prisma.payment.findUnique = async () => ({ ...paymentRecord });
  prisma.$transaction = async (callback) => callback({
    $queryRaw: async () => [],
    payment: {
      findUnique: async () => ({ ...paymentRecord }),
      update: async ({ data }) => { Object.assign(paymentRecord, data); paymentUpdates += 1; return paymentRecord; },
    },
    paymentWebhookEvent: {
      findUnique: async ({ where }) => eventKeys.has(where.eventKey) ? { id: "event-1" } : null,
      create: async ({ data }) => { eventKeys.add(data.eventKey); return data; },
    },
    borrowing: { findUnique: async () => ({ status: "APPROVED_AWAITING_PAYMENT" }), update: async () => { borrowingUpdated = true; return {}; } },
    borrowingStatusHistory: { create: async () => ({}) },
  });
  globalThis.fetch = async (url) => {
    const payload = url.includes("/sessions/")
      ? { payment_session_id: "ps-test-session", reference_id: "getlens-reference", amount: 1234.56, currency: "IDR", session_type: "PAY", mode: "PAYMENT_LINK", status: "COMPLETED", latest_payment_request_id: "pr-test-request", updated: "2026-12-13T10:00:00Z" }
      : url.includes("/payment_requests/")
        ? { payment_request_id: "pr-test-request", reference_id: "getlens-reference", request_amount: 1234.56, currency: "IDR", status: "SUCCEEDED", payment_id: "py-test-payment", updated: "2026-12-13T10:00:00Z" }
        : { payment_id: "py-test-payment", reference_id: "getlens-reference", request_amount: 1234.56, currency: "IDR", status: "SUCCEEDED", updated: "2026-12-13T10:00:00Z" };
    return { ok: true, json: async () => payload };
  };
  const callback = { event: "payment_session.completed", data: { payment_session_id: "ps-test-session", reference_id: "getlens-reference" } };

  try {
    await assert.rejects(processXenditWebhook(callback, "wrong-token"), (error) => error instanceof HttpError && error.status === 401);
    const first = await processXenditWebhook(callback, "callback-token");
    const repeated = await processXenditWebhook(callback, "callback-token");
    assert.equal(first.duplicate, false);
    assert.equal(repeated.duplicate, true);
    assert.equal(paymentRecord.status, "PAID");
    assert.equal(paymentRecord.providerPaymentId, "py-test-payment");
    assert.equal(paymentUpdates, 1);
    assert.equal(borrowingUpdated, true);
  } finally {
    prisma.$transaction = originalTransaction;
    prisma.payment.findUnique = originalFindUnique;
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(oldConfig)) value === undefined ? delete process.env[key] : process.env[key] = value;
  }
});

test("dashboard inventory KPIs come from database aggregates and future metrics stay unavailable", async () => {
  // Mock angka database supaya dashboard nggak nyelipin angka contoh.
  const originalTransaction = prisma.$transaction;
  prisma.$transaction = async (callback, options) => {
    assert.equal(options.isolationLevel, "RepeatableRead");
    return callback({
      product: { count: async () => 3 },
      physicalUnit: {
        count: async () => 9,
        groupBy: async () => [
          { status: "AVAILABLE", _count: { _all: 4 } },
          { status: "BORROWED", _count: { _all: 2 } },
          { status: "MAINTENANCE", _count: { _all: 1 } },
          { status: "INACTIVE", _count: { _all: 2 } },
        ],
      },
    });
  };

  try {
    const dashboard = await getAdminDashboard();
    assert.deepEqual(dashboard.inventory, {
      totalProducts: 3,
      totalPhysicalUnits: 9,
      availableUnits: 4,
      borrowedUnits: 2,
      maintenanceUnits: 1,
    });
    assert.equal(dashboard.borrowing, null);
    assert.equal(dashboard.financials, null);
    assert.ok(dashboard.unavailableMetrics.includes("rentalRevenue"));
  } finally {
    // Balikin Prisma client mock biar test selanjutnya tetap terisolasi.
    prisma.$transaction = originalTransaction;
  }
});

test("a product with borrowed units cannot be archived", async () => {
  // Pastikan check unit pinjaman terjadi sebelum produk diarsipkan.
  const originalTransaction = prisma.$transaction;
  let productUpdated = false;
  prisma.$transaction = async (callback) => callback({
    $queryRaw: async () => [],
    product: {
      findUnique: async () => ({ id: "product-1", isArchived: false }),
      update: async () => { productUpdated = true; return { id: "product-1", isArchived: true }; },
    },
    physicalUnit: { count: async () => 1 },
  });

  try {
    await assert.rejects(archiveProduct("product-1"), (error) => error instanceof HttpError && error.status === 409);
    assert.equal(productUpdated, false);
  } finally {
    // Pulihkan transaksi Prisma setelah simulasi aturan arsip selesai.
    prisma.$transaction = originalTransaction;
  }
});

test("a borrowed unit cannot be edited through the inventory status endpoint", async () => {
  // Row lock dan lookup mengembalikan BORROWED; service harus berhenti sebelum update.
  const originalTransaction = prisma.$transaction;
  let unitUpdated = false;
  prisma.$transaction = async (callback) => callback({
    $queryRaw: async () => [],
    physicalUnit: {
      findUnique: async () => ({ id: "unit-1", status: "BORROWED", condition: "GOOD" }),
      update: async () => { unitUpdated = true; return {}; },
    },
  });

  try {
    await assert.rejects(
      updatePhysicalUnit("unit-1", { condition: "DAMAGED", reason: "catatan pemeriksaan" }, "admin-1"),
      (error) => error instanceof HttpError && error.status === 409,
    );
    assert.equal(unitUpdated, false);
  } finally {
    // Balikin Prisma transaction handler biar state test lain nggak kecampur.
    prisma.$transaction = originalTransaction;
  }
});

test("a unit marked lost is moved out of rentable inventory", async () => {
  // Status akhir dihitung backend supaya kondisi LOST nggak tetap kebaca tersedia.
  const originalTransaction = prisma.$transaction;
  let savedData;
  let historyData;
  prisma.$transaction = async (callback) => callback({
    $queryRaw: async () => [],
    physicalUnit: {
      findUnique: async () => ({ id: "unit-lost", status: "AVAILABLE", condition: "GOOD", code: "CAM-A001", serialNumber: null, notes: null }),
      update: async ({ data }) => { savedData = data; return { id: "unit-lost", status: data.status, condition: data.condition }; },
    },
    borrowingAllocation: { count: async () => 0 },
    inventoryUnitHistory: { create: async ({ data }) => { historyData = data; return data; } },
  });

  try {
    const unit = await updatePhysicalUnit("unit-lost", { condition: "LOST", reason: "Unit belum kembali" }, "admin-1");
    assert.equal(unit.status, "INACTIVE");
    assert.equal(savedData.status, "INACTIVE");
    assert.equal(historyData.action, "STATUS_CHANGED");
    assert.equal(historyData.performedById, "admin-1");
  } finally {
    // Pulihkan transaksi asli setelah cek aturan kondisi selesai.
    prisma.$transaction = originalTransaction;
  }
});

test("auth services reject malformed input before touching PostgreSQL", async () => {
  const request = { ip: "127.0.0.1", get: () => "test" };
  await assert.rejects(register({ email: "not-an-email", password: "LongPassword123!", acceptedTerms: true, acceptedPrivacyPolicy: true }, request), (error) => error instanceof AuthError && error.code === "INVALID_EMAIL");
  await assert.rejects(register({ email: "person@example.com", password: "weak", acceptedTerms: true, acceptedPrivacyPolicy: true }, request), (error) => error instanceof AuthError && error.code === "INVALID_PASSWORD");
  await assert.rejects(register({ email: "person@example.com", password: "LongPassword123!", acceptedTerms: true, acceptedPrivacyPolicy: true, acceptedTermsVersion: "old", acceptedPrivacyPolicyVersion: "old" }, request), (error) => error instanceof AuthError && error.code === "AGREEMENT_VERSION_MISMATCH");
  await assert.rejects(verifyEmail({ email: "person@example.com", otp: "abc" }), (error) => error instanceof AuthError && error.code === "INVALID_CODE");
  await assert.rejects(login({ email: "not-an-email", password: "password" }), (error) => error instanceof AuthError && error.code === "INVALID_EMAIL");
});
