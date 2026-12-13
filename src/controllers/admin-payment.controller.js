import { getPayment, listPayments } from "../services/payment.service.js";

// Admin bisa melihat status dan riwayat pembayaran dengan pagination.
export async function listPaymentsController(req, res) { return res.json({ data: await listPayments(req.query) }); }
// Detail pembayaran hanya menampilkan metadata aman, tanpa API key atau payload webhook mentah.
export async function getPaymentController(req, res) { return res.json({ data: { payment: await getPayment(req.params.paymentId) } }); }
