import { Router } from "express";
import { createBorrowingController, getUserBorrowingController } from "../controllers/borrowing.controller.js";
import { createPaymentSessionController } from "../controllers/borrowing-payment.controller.js";
import { requireAuth } from "../middleware/require-auth.js";
import { rateLimit } from "../middleware/rate-limit.js";

const router = Router();

// Pengajuan perlu sesi user aktif; status admin dan harga ditentukan backend.
router.post("/", requireAuth, createBorrowingController);
router.get("/:borrowingId", requireAuth, getUserBorrowingController);
router.post("/:borrowingId/payment-session", requireAuth, rateLimit({ windowMs: 15 * 60 * 1000, max: 5, keyPrefix: "payment_session_user", keyGenerator: (req) => req.authUser.id }), createPaymentSessionController);

export default router;
