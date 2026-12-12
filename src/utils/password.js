import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);
const KEY_LENGTH = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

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
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, KEY_LENGTH, SCRYPT_OPTIONS);
  return `scrypt$${SCRYPT_OPTIONS.N}$${SCRYPT_OPTIONS.r}$${SCRYPT_OPTIONS.p}$${salt.toString("base64url")}$${Buffer.from(derived).toString("base64url")}`;
}

export async function verifyPassword(password, encoded) {
  if (typeof encoded !== "string") return false;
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
