import { createBorrowing, getUserBorrowing } from "../services/borrowing.service.js";

// Pemilik session ditentukan middleware; user ID dan harga dari body tidak pernah dipakai.
export async function createBorrowingController(req, res) {
  return res.status(201).json({ data: { borrowing: await createBorrowing(req.authUser.id, req.body) } });
}

// Pengguna cuma dapat melihat ringkasan transaksi yang memang dimiliki session-nya.
export async function getUserBorrowingController(req, res) {
  return res.json({ data: { borrowing: await getUserBorrowing(req.params.borrowingId, req.authUser.id) } });
}
