import "dotenv/config";
import { createHmac } from "node:crypto";
import { Pool } from "pg";
import { RateLimiterPostgres } from "rate-limiter-flexible";

// Pool ini dipakai bareng semua limiter supaya tiap instance API ketemu counter Postgres yang sama.
const rateLimitPool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
const limiters = new Map();
let storeReady = false;

function ipKey(req) {
  // req.ip cuma membaca proxy header kalau proxy tepercaya memang dikonfigurasi di server.
  return req.ip || req.socket?.remoteAddress || "unknown";
}

function getLimiter({ windowMs, max, keyPrefix }) {
  // Prefix cuma datang dari route source code dan jadi namespace counter di tabel bersama.
  if (!/^[a-z0-9_]+$/.test(keyPrefix)) throw new Error("Invalid rate limiter key prefix");
  const existing = limiters.get(keyPrefix);
  if (existing) {
    // Jangan sampai dua route tanpa sengaja berbagi counter dengan aturan yang beda.
    if (existing.windowMs !== windowMs || existing.max !== max) throw new Error("Rate limiter config mismatch");
    return existing.limiter;
  }

  // Pakai counter PostgreSQL yang atomic; limiter fleksibel mengurus jendela dan batas hit.
  const limiter = new RateLimiterPostgres({
    storeClient: rateLimitPool,
    tableName: "RateLimitRecord",
    tableCreated: true,
    clearExpiredByTimeout: false,
    keyPrefix,
    points: max,
    duration: windowMs / 1000,
  });
  limiters.set(keyPrefix, { limiter, windowMs, max });
  return limiter;
}

// Hash email biar limiter akun tetap stabil tanpa menaruh alamat email mentah di tabel.
export function accountRateLimitKey(email, secret = process.env.JWT_SECRET) {
  const normalized = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) throw new Error("JWT_SECRET must contain at least 32 bytes");
  return createHmac("sha256", secret).update(normalized).digest("base64url");
}

// Endpoint sensitif gagal tertutup kalau shared store bermasalah; limiter lokal nggak jadi fallback.
export function rateLimit({ windowMs, max, keyPrefix, keyGenerator = ipKey, limiter: injectedLimiter }) {
  const store = injectedLimiter || getLimiter({ windowMs, max, keyPrefix });
  return async (req, res, next) => {
    try {
      // Consume langsung di store shared supaya instance API mana pun ngitung budget yang sama.
      await store.consume(String(keyGenerator(req)));
      return next();
    } catch (error) {
      // RateLimiterRes berarti jatah habis; error biasa berarti datastore lagi nggak bisa dipakai.
      if (!Number.isFinite(error?.msBeforeNext)) {
        return res.status(503).json({
          error: { code: "RATE_LIMITER_UNAVAILABLE", message: "Layanan sementara belum tersedia. Coba lagi nanti." },
        });
      }
      res.set("Retry-After", String(Math.max(1, Math.ceil(error.msBeforeNext / 1000))));
      return res.status(429).json({
        error: { code: "RATE_LIMITED", message: "Terlalu banyak permintaan. Coba lagi." },
      });
    }
  };
}

// Jalankan sebelum server listen biar limiter nggak pernah diam-diam jatuh ke mode memori.
export async function initializeRateLimits() {
  if (storeReady) return;
  // Cek koneksi dan tabel migrasi sebelum API mulai menerima request sensitif.
  await rateLimitPool.query('SELECT "key", "points", "expire" FROM "RateLimitRecord" LIMIT 0');
  storeReady = true;
}

// Bersihkan satu jam data kedaluwarsa sekali pakai limiter pertama; semua route berbagi tabel.
export async function cleanupRateLimits(now = Date.now()) {
  const firstLimiter = limiters.values().next().value?.limiter;
  if (firstLimiter) await firstLimiter.clearExpired(now - 60 * 60 * 1000);
}

// Tutup pool saat shutdown supaya proses berhenti rapi.
export async function closeRateLimitStore() {
  await rateLimitPool.end();
}
