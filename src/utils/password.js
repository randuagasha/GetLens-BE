import { scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { Algorithm, hash as argon2Hash, verify as argon2Verify } from "@node-rs/argon2";

const scrypt = promisify(scryptCallback);
const KEY_LENGTH = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const ARGON2_OPTIONS = { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1, outputLen: 32 };

export function validatePassword(password) {
  if (typeof password !== "string" || password.length < 8 || password.length > 128) {
    return "Password harus terdiri dari 8 sampai 128 karakter.";
  }
  if (!/[A-Z]/.test(password)) return "Password harus memiliki huruf besar.";
  if (!/[a-z]/.test(password)) return "Password harus memiliki huruf kecil.";
  if (!/\d/.test(password)) return "Password harus memiliki angka.";
  if (!/[^A-Za-z0-9]/.test(password)) return "Password harus memiliki simbol.";
  return null;
}

export async function hashPassword(password) {
  return argon2Hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(password, encoded) {
  if (typeof encoded !== "string") return false;
  if (encoded.startsWith("$argon2id$")) {
    try { return await argon2Verify(encoded, password, { algorithm: Algorithm.Argon2id }); }
    catch { return false; }
  }

  // Existing GetLens accounts use scrypt; keep them valid and upgrade on next login.
  const [algorithm, n, r, p, saltText, keyText, extra] = encoded.split("$");
  if (algorithm !== "scrypt" || !n || !r || !p || !saltText || !keyText || extra) return false;
  const cost = Number(n);
  const blockSize = Number(r);
  const parallel = Number(p);
  if (cost !== SCRYPT_OPTIONS.N || blockSize !== SCRYPT_OPTIONS.r || parallel !== SCRYPT_OPTIONS.p) return false;
  try {
    const salt = Buffer.from(saltText, "base64url");
    const expected = Buffer.from(keyText, "base64url");
    if (salt.length !== 16 || expected.length !== KEY_LENGTH) return false;
    const actual = Buffer.from(await scrypt(password, salt, expected.length, SCRYPT_OPTIONS));
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function needsPasswordRehash(encoded) {
  return typeof encoded !== "string" || !encoded.startsWith("$argon2id$");
}
