import { approveBorrowing, getBorrowing, listBorrowings, rejectBorrowing, startBorrowingPreparation } from "../services/borrowing.service.js";

// Admin bisa cari antrian berdasarkan status tanpa mengambil semua transaksi sekaligus.
export async function listBorrowingsController(req, res) { return res.json({ data: await listBorrowings(req.query) }); }
// Detail menampilkan periode, status, item, unit alokasi, dan riwayat perubahan.
export async function getBorrowingController(req, res) { return res.json({ data: { borrowing: await getBorrowing(req.params.borrowingId) } }); }
// Approval cek ulang stok bertanggal dan mengalokasikan unit dalam satu transaksi.
export async function approveBorrowingController(req, res) { return res.json({ data: { borrowing: await approveBorrowing(req.params.borrowingId, req.authUser.id) } }); }
// Alasan penolakan dicatat supaya keputusan admin bisa ditelusuri.
export async function rejectBorrowingController(req, res) { return res.json({ data: { borrowing: await rejectBorrowing(req.params.borrowingId, req.authUser.id, req.body) } }); }
// Persiapan pengambilan baru boleh dimulai setelah bukti pembayaran diverifikasi backend.
export async function startBorrowingPreparationController(req, res) { return res.json({ data: { borrowing: await startBorrowingPreparation(req.params.borrowingId, req.authUser.id) } }); }
