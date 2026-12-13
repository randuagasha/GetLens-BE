import { Router } from "express";
import { getPaymentController, listPaymentsController } from "../controllers/admin-payment.controller.js";

const router = Router();

// Tidak ada route edit status; admin hanya bisa melihat data pembayaran terverifikasi.
router.get("/", listPaymentsController);
router.get("/:paymentId", getPaymentController);

export default router;
