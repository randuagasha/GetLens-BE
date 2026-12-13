import { Router } from "express";
import {
  archiveProductController,
  createPhysicalUnitController,
  createProductController,
  getPhysicalUnitController,
  getProductController,
  listProductUnitsController,
  listProductsController,
  listUnitHistoryController,
  updatePhysicalUnitController,
  updateProductController,
} from "../controllers/admin.controller.js";

const router = Router();

// Produk adalah tipe katalog; jumlah barang nyata dikelola lewat subroute units.
router.get("/products", listProductsController);
router.post("/products", createProductController);
router.get("/products/:productId", getProductController);
router.patch("/products/:productId", updateProductController);
router.patch("/products/:productId/archive", archiveProductController);
router.get("/products/:productId/units", listProductUnitsController);
router.post("/products/:productId/units", createPhysicalUnitController);

// Status unit cuma bisa bergerak lewat aturan backend, bukan update status bebas.
router.get("/units/:unitId", getPhysicalUnitController);
router.patch("/units/:unitId", updatePhysicalUnitController);
router.get("/units/:unitId/history", listUnitHistoryController);

export default router;
