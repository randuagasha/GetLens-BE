import { Router } from "express";
import { createBorrowingController } from "../controllers/borrowing.controller.js";
import { requireAuth } from "../middleware/require-auth.js";

const router = Router();

// Pengajuan perlu sesi user aktif; status admin dan harga ditentukan backend.
router.post("/", requireAuth, createBorrowingController);

export default router;
