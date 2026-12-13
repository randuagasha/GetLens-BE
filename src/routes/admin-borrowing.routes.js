import { Router } from "express";
import { approveBorrowingController, getBorrowingController, listBorrowingsController, rejectBorrowingController, startBorrowingPreparationController } from "../controllers/admin-borrowing.controller.js";

const router = Router();

// Router ini dipasang di bawah /api/admin yang sudah dikunci requireAuth + requireAdmin.
router.get("/", listBorrowingsController);
router.get("/:borrowingId", getBorrowingController);
router.post("/:borrowingId/approve", approveBorrowingController);
router.post("/:borrowingId/reject", rejectBorrowingController);
router.post("/:borrowingId/prepare", startBorrowingPreparationController);

export default router;
