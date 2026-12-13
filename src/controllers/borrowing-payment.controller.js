import { createPaymentSession } from "../services/payment.service.js";

// Link pembayaran dibuat dari nominal peminjaman di database, bukan dari body browser.
export async function createPaymentSessionController(req, res) {
  return res.status(201).json({ data: { payment: await createPaymentSession(req.params.borrowingId, req.authUser.id) } });
}
