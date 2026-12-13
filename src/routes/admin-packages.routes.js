import { Router } from "express";
import { archivePackageController, createPackageController, getPackageController, listPackagesController, replacePackageItemsController, setPackageStatusController, updatePackageController } from "../controllers/package.controller.js";

const router = Router();

// Paket tidak menyimpan unit fisik; ketersediaan tanggal akan dihitung modul peminjaman.
router.get("/", listPackagesController);
router.post("/", createPackageController);
router.get("/:packageId", getPackageController);
router.patch("/:packageId", updatePackageController);
router.put("/:packageId/items", replacePackageItemsController);
router.patch("/:packageId/status", setPackageStatusController);
router.patch("/:packageId/archive", archivePackageController);

export default router;
