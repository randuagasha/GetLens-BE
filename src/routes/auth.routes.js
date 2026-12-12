import { Router } from "express";
import { getAgreements, loginController, logoutController, meController, registerController, resendController, verifyController } from "../controllers/auth.controller.js";
import { requireAuth } from "../middleware/require-auth.js";
import { rateLimit } from "../middleware/rate-limit.js";

const router = Router();
const minute = 60 * 1000;
const fifteenMinutes = 15 * minute;

router.get("/agreements", getAgreements);
router.post("/register", rateLimit({ windowMs: fifteenMinutes, max: 5, keyPrefix: "register" }), registerController);
router.post("/verify-email", rateLimit({ windowMs: minute, max: 20, keyPrefix: "verify" }), verifyController);
router.post("/resend-otp", rateLimit({ windowMs: fifteenMinutes, max: 5, keyPrefix: "resend" }), resendController);
router.post("/login", rateLimit({ windowMs: fifteenMinutes, max: 10, keyPrefix: "login" }), loginController);
router.post("/logout", logoutController);
router.get("/me", requireAuth, meController);

export default router;
