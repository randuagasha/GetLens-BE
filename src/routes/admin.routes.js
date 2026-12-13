import { Router } from "express";
import { requireAdmin } from "../middleware/require-admin.js";
import { requireAuth } from "../middleware/require-auth.js";
import { dashboardController } from "../controllers/admin.controller.js";
import inventoryRoutes from "./admin-inventory.routes.js";
import packageRoutes from "./admin-packages.routes.js";
import borrowingRoutes from "./admin-borrowing.routes.js";
import paymentRoutes from "./admin-payments.routes.js";

const router = Router();

// Semua route di router ini otomatis wajib login dan punya role ADMIN.
router.use(requireAuth, requireAdmin);

// Endpoint ringan ini jadi titik masuk admin dan hanya mengembalikan data aman.
router.get("/me", (req, res) => {
  return res.json({ data: { user: req.authUser } });
});

// Angka inventory berasal dari DB; metrik borrowing/finance tampil belum tersedia sampai modulnya ada.
router.get("/dashboard", dashboardController);
router.use("/inventory", inventoryRoutes);
router.use("/packages", packageRoutes);
router.use("/borrowings", borrowingRoutes);
router.use("/payments", paymentRoutes);

export default router;
