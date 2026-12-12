import "dotenv/config";
import express from "express";
import authRoutes from "./routes/auth.routes.js";
import { authConfig } from "./config/env.js";
import { prisma } from "./services/prisma.js";
import { transporter } from "./services/email.service.js";

const app = express();
const port = Number(process.env.PORT || 4000);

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
app.use((_req, res) => res.status(404).json({ error: { code: "NOT_FOUND", message: "Endpoint tidak ditemukan." } }));
app.use((error, _req, res, _next) => {
  console.error("HTTP request failed", { code: error?.type || error?.code || "internal" });
  if (res.headersSent) return;
  const status = error?.type === "entity.too.large" ? 413 : error?.type === "entity.parse.failed" ? 400 : 500;
  return res.status(status).json({ error: { code: status === 500 ? "INTERNAL_ERROR" : "INVALID_REQUEST", message: status === 413 ? "Ukuran permintaan terlalu besar." : status === 400 ? "Format JSON tidak valid." : "Permintaan belum dapat diproses." } });
});

const server = app.listen(port, () => console.log(`GetLens API listening on port ${port}`));

async function shutdown() {
  server.close();
  await prisma.$disconnect().catch(() => {});
  transporter.close();
}

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { void shutdown(); });
