import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

export const OTP_TTL_MS = 5 * 60 * 1000;
export const OTP_COOLDOWN_MS = 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;

export function generateOtp() {
  return randomInt(100000, 1000000).toString();
}

export function hashOtp(challengeId, otp, secret = process.env.OTP_SECRET) {
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("OTP_SECRET must contain at least 32 bytes");
  }
  return createHmac("sha256", secret).update(`${challengeId}:${otp}`).digest("hex");
}

export function verifyOtpHash(challengeId, otp, expectedHash, secret = process.env.OTP_SECRET) {
  if (typeof expectedHash !== "string" || !/^[a-f0-9]{64}$/i.test(expectedHash)) return false;
  const actual = Buffer.from(hashOtp(challengeId, otp, secret), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
