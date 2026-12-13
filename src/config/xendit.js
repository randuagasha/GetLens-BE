import { HttpError } from "../utils/http-error.js";

// Webhook butuh secret key buat cek status transaksi dan token buat verifikasi pengirim.
export function getXenditWebhookConfig(env = process.env) {
  const secretKey = env.XENDIT_SECRET_KEY?.trim();
  const webhookToken = env.XENDIT_WEBHOOK_TOKEN?.trim();
  if (!secretKey || !webhookToken) throw new HttpError(503, "PAYMENT_UNAVAILABLE", "Konfigurasi webhook pembayaran belum lengkap.");
  return { secretKey, webhookToken };
}

// URL kembali cuma dibutuhkan waktu backend minta sesi checkout baru ke Xendit.
export function getXenditPaymentSessionConfig(env = process.env) {
  const secretKey = env.XENDIT_SECRET_KEY?.trim();
  const returnUrl = env.XENDIT_RETURN_URL?.trim();
  if (!secretKey) throw new HttpError(503, "PAYMENT_UNAVAILABLE", "Secret key pembayaran belum dikonfigurasi.");
  if (!returnUrl) throw new HttpError(503, "PAYMENT_UNAVAILABLE", "XENDIT_RETURN_URL belum dikonfigurasi.");
  let parsedReturnUrl;
  try { parsedReturnUrl = new URL(returnUrl); }
  catch { throw new HttpError(503, "PAYMENT_UNAVAILABLE", "URL kembali pembayaran belum dikonfigurasi dengan benar."); }
  if (parsedReturnUrl.protocol !== "https:") throw new HttpError(503, "PAYMENT_UNAVAILABLE", "URL kembali pembayaran harus memakai HTTPS.");
  return { secretKey, returnUrl: parsedReturnUrl.toString() };
}
