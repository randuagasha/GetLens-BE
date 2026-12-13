import { processXenditWebhook } from "../services/payment.service.js";

// Webhook hanya jadi sinyal; service akan minta status transaksi langsung ke Xendit.
export async function xenditPaymentWebhookController(req, res) {
  const result = await processXenditWebhook(req.body, req.get("x-callback-token"));
  return res.status(200).json({ data: result });
}
