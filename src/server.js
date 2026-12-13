import "dotenv/config";
import express from "express";
import authRoutes from "./routes/auth.routes.js";
import borrowingRoutes from "./routes/borrowing.routes.js";
import paymentWebhookRoutes from "./routes/payment-webhook.routes.js";
import adminRoutes from "./routes/admin.routes.js";
import { authConfig } from "./config/env.js";
import { prisma } from "./services/prisma.js";
import { transporter } from "./services/email.service.js";
import { cleanupRateLimits, closeRateLimitStore, initializeRateLimits } from "./middleware/rate-limit.js";
import { HttpError } from "./utils/http-error.js";

const app = express();
const port = Number(process.env.PORT || 4000);

// Tanpa konfigurasi proxy, Express tetap pakai alamat koneksi langsung dan abaikan X-Forwarded-For.
if (authConfig.trustedProxyIps.length) app.set("trust proxy", authConfig.trustedProxyIps);

app.disable("x-powered-by");
app.use((req, res, next) => {
  const origin = req.get("origin");
  if (origin && origin !== authConfig.appUrl) {
    return res.status(403).json({ error: { code: "ORIGIN_NOT_ALLOWED", message: "Origin tidak diizinkan." } });
  }
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", authConfig.appUrl);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return res.sendStatus(204);
  }
  return next();
});
app.use(express.json({ limit: "10kb", strict: true }));
app.get("/health", (_req, res) => res.json({ status: "ok" }));
app.use("/api/auth", authRoutes);
app.use("/api/borrowings", borrowingRoutes);
app.use("/api/webhooks", paymentWebhookRoutes);
// Prefix admin dipasang ke router yang sudah mengunci semua route dengan requireAuth + requireAdmin.
app.use("/api/admin", adminRoutes);
app.use((_req, res) => res.status(404).json({ error: { code: "NOT_FOUND", message: "Endpoint tidak ditemukan." } }));
app.use((error, _req, res, _next) => {
  const known = error instanceof HttpError;
  if (!known) console.error("HTTP request failed", { code: error?.type || error?.code || "internal" });
  if (res.headersSent) return;
  const status = known ? error.status : error?.type === "entity.too.large" ? 413 : error?.type === "entity.parse.failed" ? 400 : 500;
  const code = known ? error.code : status === 500 ? "INTERNAL_ERROR" : "INVALID_REQUEST";
  const message = known ? error.message : status === 413 ? "Ukuran permintaan terlalu besar." : status === 400 ? "Format JSON tidak valid." : "Permintaan belum dapat diproses.";
  return res.status(status).json({ error: { code, message } });
});

// Kalau store shared gagal dicek, API nggak dibuka dengan limiter lokal yang gampang dilewati.
try {
  await initializeRateLimits();
} catch (error) {
  console.error("Shared rate-limit store unavailable; API startup stopped", { code: error?.code || "internal" });
  await closeRateLimitStore().catch(() => {});
  await prisma.$disconnect().catch(() => {});
  transporter.close();
  throw new Error("Shared rate-limit store unavailable; API startup stopped");
}

const server = app.listen(port, () => console.log(`GetLens API listening on port ${port}`));

// Hapus session kedaluwarsa berkala biar tabelnya nggak numpuk terus.
async function cleanupExpiredSessions() {
  try {
    const result = await prisma.userSession.deleteMany({ where: { expiresAt: { lte: new Date() } } });
    if (result.count > 0) console.log("Expired session records cleaned", { count: result.count });
  } catch (error) {
    console.error("Expired session cleanup failed", { code: error?.code || "internal" });
  }
}

// Bersihkan sekali saat start, lalu ulang tiap jam; timer ini nggak nahan proses saat shutdown.
void cleanupExpiredSessions();
const sessionCleanup = setInterval(() => { void cleanupExpiredSessions(); }, 60 * 60 * 1000);
sessionCleanup.unref();

// Counter yang kedaluwarsa disapu periodik dari satu limiter karena tabelnya dipakai bersama.
const rateLimitCleanup = setInterval(() => {
  void cleanupRateLimits().catch((error) => console.error("Rate-limit cleanup failed", { code: error?.code || "internal" }));
}, 5 * 60 * 1000);
rateLimitCleanup.unref();

async function shutdown() {
  clearInterval(sessionCleanup);
  clearInterval(rateLimitCleanup);
  server.close();
  await prisma.$disconnect().catch(() => {});
  await closeRateLimitStore().catch(() => {});
  transporter.close();
}

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { void shutdown(); });
