import { createHmac, timingSafeEqual } from "node:crypto";

const TOKEN_TTL_SECONDS = 60 * 60;
const COOKIE_NAME = "getlens_session";

function sign(value, secret) {
  return createHmac("sha256", secret).update(value).digest("base64url");
}

// Token baru wajib punya sid unik supaya logout bisa mencabut satu login tertentu.
export function createSessionToken(user, sessionId, nowSeconds = Math.floor(Date.now() / 1000), secret = process.env.JWT_SECRET) {
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) throw new Error("JWT_SECRET must contain at least 32 bytes");
  if (typeof sessionId !== "string" || !sessionId) throw new Error("A session ID is required");
  // Token hanya bawa identitas minimal; role dan data user tetap diambil dari database.
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    sub: user.id,
    sid: sessionId,
    iat: nowSeconds,
    exp: nowSeconds + TOKEN_TTL_SECONDS,
  })).toString("base64url");
  const content = `${header}.${payload}`;
  return `${content}.${sign(content, secret)}`;
}

export function verifySessionToken(token, nowSeconds = Math.floor(Date.now() / 1000), secret = process.env.JWT_SECRET) {
  if (!secret || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const content = `${parts[0]}.${parts[1]}`;
  const expected = Buffer.from(sign(content, secret));
  const supplied = Buffer.from(parts[2]);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    // Token lama tanpa sid sengaja ditolak; tidak ada jalur kompatibilitas yang melewati DB.
    if (header.alg !== "HS256" || !payload.sub || typeof payload.sid !== "string" || !payload.sid || !Number.isInteger(payload.exp) || payload.exp <= nowSeconds) return null;
    return payload;
  } catch {
    return null;
  }
}

export function sessionCookie(token, secure = process.env.NODE_ENV === "production") {
  return `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${TOKEN_TTL_SECONDS}${secure ? "; Secure" : ""}`;
}

export function clearSessionCookie(secure = process.env.NODE_ENV === "production") {
  return `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? "; Secure" : ""}`;
}

// Ambil cookie session dari header mentah biar middleware dan logout pakai parser yang sama.
export function getSessionToken(header) {
  for (const part of (header || "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== COOKIE_NAME) continue;
    try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return null; }
  }
  return null;
}

export { COOKIE_NAME, TOKEN_TTL_SECONDS };
