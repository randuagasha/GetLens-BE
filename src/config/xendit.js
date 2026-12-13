import { HttpError } from "../utils/http-error.js";

// Kredensial dibaca saat fitur dipakai supaya server auth/inventory tetap bisa jalan tanpa Xendit dulu.
export function getXenditConfig(env = process.env) {
  const secretKey = env.XENDIT_SECRET_KEY?.trim();
  const webhookToken = env.XENDIT_WEBHOOK_TOKEN?.trim();
  const returnUrl = env.XENDIT_RETURN_URL?.trim();
  if (!secretKey || !webhookToken || !returnUrl) throw new HttpError(503, "PAYMENT_UNAVAILABLE", "Pembayaran online belum dikonfigurasi.");
  let parsedReturnUrl;
  try { parsedReturnUrl = new URL(returnUrl); }
  catch { throw new HttpError(503, "PAYMENT_UNAVAILABLE", "URL kembali pembayaran belum dikonfigurasi dengan benar."); }
  if (parsedReturnUrl.protocol !== "https:") throw new HttpError(503, "PAYMENT_UNAVAILABLE", "URL kembali pembayaran harus memakai HTTPS.");
  return { secretKey, webhookToken, returnUrl: parsedReturnUrl.toString() };
}
