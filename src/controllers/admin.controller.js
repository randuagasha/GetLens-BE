import {
  archiveProduct,
  createPhysicalUnit,
  createProduct,
  getAdminDashboard,
  getPhysicalUnit,
  getProduct,
  listProductUnits,
  listProducts,
  listUnitHistory,
  updatePhysicalUnit,
  updateProduct,
} from "../services/admin.service.js";

// Dashboard cuma mengirim KPI yang punya data sumber beneran di database.
export async function dashboardController(_req, res) {
  return res.json({ data: await getAdminDashboard() });
}

// Daftar produk selalu bounded dan bawa metadata pagination.
export async function listProductsController(req, res) {
  return res.json({ data: await listProducts(req.query) });
}

// Detail produk termasuk status unit agar admin bisa cek kondisi stok fisik.
export async function getProductController(req, res) {
  return res.json({ data: { product: await getProduct(req.params.productId) } });
}

// Pembuatan produk hanya memakai field yang lolos validasi server.
export async function createProductController(req, res) {
  return res.status(201).json({ data: { product: await createProduct(req.body) } });
}

// Edit produk tidak menerima status arsip atau jumlah unit dari browser.
export async function updateProductController(req, res) {
  return res.json({ data: { product: await updateProduct(req.params.productId, req.body) } });
}

// Arsip produk bersifat non-destruktif supaya riwayat tetap bisa ditelusuri.
export async function archiveProductController(req, res) {
  return res.json({ data: { product: await archiveProduct(req.params.productId) } });
}

// Daftar unit ditarik dari produk tertentu dengan pagination.
export async function listProductUnitsController(req, res) {
  return res.json({ data: await listProductUnits(req.params.productId, req.query) });
}

// Kode unit selalu divalidasi backend dan status awal ditentukan server.
export async function createPhysicalUnitController(req, res) {
  const unit = await createPhysicalUnit(req.params.productId, req.body, req.authUser.id);
  return res.status(201).json({ data: { unit } });
}

// Detail unit hanya memuat identitas produk ringkas yang diperlukan admin.
export async function getPhysicalUnitController(req, res) {
  return res.json({ data: { unit: await getPhysicalUnit(req.params.unitId) } });
}

// Perubahan unit dan pencatatan riwayatnya dilakukan dalam satu transaksi.
export async function updatePhysicalUnitController(req, res) {
  const unit = await updatePhysicalUnit(req.params.unitId, req.body, req.authUser.id);
  return res.json({ data: { unit } });
}

// Riwayat fisik memakai pagination agar log panjang nggak membebani response.
export async function listUnitHistoryController(req, res) {
  return res.json({ data: await listUnitHistory(req.params.unitId, req.query) });
}
