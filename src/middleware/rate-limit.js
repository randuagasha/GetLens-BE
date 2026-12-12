const buckets = new Map();

export function rateLimit({ windowMs, max, keyPrefix }) {
  return (req, res, next) => {
    const key = `${keyPrefix}:${req.ip || req.socket.remoteAddress || "unknown"}`;
    const now = Date.now();
    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      res.set("Retry-After", Math.max(1, Math.ceil((entry.resetAt - now) / 1000)));
      return res.status(429).json({
        error: { code: "RATE_LIMITED", message: "Terlalu banyak permintaan. Coba lagi sebentar." },
      });
    }
    next();
  };
}

const cleanup = setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of buckets) if (entry.resetAt <= now) buckets.delete(key);
}, 60_000);
cleanup.unref();

export function resetRateLimitsForTests() {
  buckets.clear();
}
