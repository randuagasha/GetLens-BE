import { Router } from "express";
import { xenditPaymentWebhookController } from "../controllers/payment.controller.js";

const router = Router();

// Autentikasi provider dilakukan pakai callback token dan verifikasi API server-ke-server.
router.post("/xendit/payment-session", xenditPaymentWebhookController);

export default router;
