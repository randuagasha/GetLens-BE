import { HttpError } from "../utils/http-error.js";

const productCategories = new Set(["CAMERA", "LENS", "TRIPOD", "ACCESSORY"]);
const unitConditions = new Set(["NEW", "GOOD", "FAIR", "DAMAGED", "LOST"]);
const unitStatuses = new Set(["AVAILABLE", "BORROWED", "MAINTENANCE", "INACTIVE"]);

function invalid(message) {
  // Biar semua endpoint admin balikin bentuk error validasi yang konsisten.
  throw new HttpError(400, "INVALID_INPUT", message);
}

function objectBody(body) {
  // Array dan null bukan payload object yang bisa divalidasi.
  if (!body || typeof body !== "object" || Array.isArray(body)) invalid("Isi permintaan tidak valid.");
  return body;
}

function requiredText(value, label, maxLength) {
  // Rapihin teks dan batasi panjangnya sebelum masuk database.
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) invalid(`${label} wajib diisi dan maksimal ${maxLength} karakter.`);
  return value.trim();
}

function optionalText(value, label, maxLength) {
  // Null boleh dipakai buat mengosongkan field opsional.
  if (value === null) return null;
  if (typeof value !== "string" || value.trim().length > maxLength) invalid(`${label} maksimal ${maxLength} karakter.`);
  return value.trim() || null;
}

export function validateProductInput(input, { partial = false } = {}) {
  const body = objectBody(input);
  const data = {};

  // Nama wajib saat bikin produk, tapi boleh ditinggal saat edit sebagian.
  if (Object.hasOwn(body, "name")) data.name = requiredText(body.name, "Nama produk", 120);
  else if (!partial) invalid("Nama produk wajib diisi.");

  // Kategori harus dari pilihan katalog yang dikenal backend.
  if (Object.hasOwn(body, "category")) {
    if (typeof body.category !== "string" || !productCategories.has(body.category)) invalid("Kategori produk tidak valid.");
    data.category = body.category;
  } else if (!partial) invalid("Kategori produk wajib diisi.");

  // Deskripsi produk dibatasi biar respons katalog tetap masuk akal.
  if (Object.hasOwn(body, "description")) data.description = requiredText(body.description, "Deskripsi", 3000);
  else if (!partial) invalid("Deskripsi produk wajib diisi.");

  // Spesifikasi, URL foto, dan tarif diambil hanya dari field yang diizinkan.
  if (Object.hasOwn(body, "specification")) data.specification = optionalText(body.specification, "Spesifikasi", 500);
  if (Object.hasOwn(body, "imageUrl")) {
    if (body.imageUrl === null || body.imageUrl === "") data.imageUrl = null;
    else {
      const imageUrl = requiredText(body.imageUrl, "URL foto", 2048);
      try {
        if (new URL(imageUrl).protocol !== "https:") invalid("URL foto harus memakai HTTPS.");
      } catch (error) {
        if (error instanceof HttpError) throw error;
        invalid("URL foto tidak valid.");
      }
      data.imageUrl = imageUrl;
    }
  }
  if (Object.hasOwn(body, "pricePerDay")) {
    if (!Number.isSafeInteger(body.pricePerDay) || body.pricePerDay <= 0) invalid("Tarif harian harus bilangan bulat positif.");
    data.pricePerDay = String(body.pricePerDay);
  } else if (!partial) invalid("Tarif harian wajib diisi.");

  // Edit kosong biasanya tanda request salah, jangan diam-diam jadi no-op.
  if (partial && Object.keys(data).length === 0) invalid("Isi minimal satu field produk yang mau diubah.");
  return data;
}

export function validateProductListQuery(query = {}) {
  // Pagination dibatasi supaya endpoint list nggak bisa diminta tanpa batas.
  const page = query.page === undefined ? 1 : Number(query.page);
  const pageSize = query.pageSize === undefined ? 20 : Number(query.pageSize);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    invalid("Nomor halaman atau ukuran halaman tidak valid.");
  }
  const search = query.q === undefined || query.q === "" ? "" : requiredText(query.q, "Pencarian", 100);
  const category = query.category === undefined ? undefined : query.category;
  if (category !== undefined && (typeof category !== "string" || !productCategories.has(category))) invalid("Filter kategori tidak valid.");
  const archived = query.archived === undefined ? "false" : query.archived;
  if (!new Set(["true", "false", "all"]).has(archived)) invalid("Filter arsip tidak valid.");
  return { page, pageSize, search, category, archived };
}

export function validateUnitCreateInput(input) {
  const body = objectBody(input);
  const code = requiredText(body.code, "Kode unit", 50).toUpperCase();
  if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(code)) invalid("Kode unit harus memakai format seperti CAM-A001.");
  const serialNumber = body.serialNumber === undefined ? null : optionalText(body.serialNumber, "Nomor seri", 120);
  const condition = body.condition === undefined ? "NEW" : body.condition;
  if (typeof condition !== "string" || !unitConditions.has(condition) || condition === "DAMAGED" || condition === "LOST") {
    invalid("Kondisi awal unit harus NEW, GOOD, atau FAIR.");
  }
  return {
    code,
    serialNumber,
    condition,
    notes: body.notes === undefined ? null : optionalText(body.notes, "Catatan", 1000),
  };
}

export function validateUnitUpdateInput(input) {
  const body = objectBody(input);
  const data = {};

  // Kode unit tetap unik dan nggak boleh diubah jadi format bebas.
  if (Object.hasOwn(body, "code")) {
    data.code = requiredText(body.code, "Kode unit", 50).toUpperCase();
    if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(data.code)) invalid("Kode unit harus memakai format seperti CAM-A001.");
  }
  if (Object.hasOwn(body, "serialNumber")) data.serialNumber = optionalText(body.serialNumber, "Nomor seri", 120);
  if (Object.hasOwn(body, "notes")) data.notes = optionalText(body.notes, "Catatan", 1000);
  if (Object.hasOwn(body, "condition")) {
    if (typeof body.condition !== "string" || !unitConditions.has(body.condition)) invalid("Kondisi unit tidak valid.");
    data.condition = body.condition;
  }

  // Inventory API nggak boleh mengarang BORROWED atau balikin unit tanpa pemeriksaan.
  if (Object.hasOwn(body, "status")) {
    if (typeof body.status !== "string" || !unitStatuses.has(body.status)) invalid("Status unit tidak valid.");
    if (body.status === "AVAILABLE" || body.status === "BORROWED") invalid("Status AVAILABLE dan BORROWED hanya boleh berubah lewat proses operasional.");
    data.status = body.status;
  }

  // Perubahan kondisi/status harus punya alasan singkat untuk riwayat unit.
  const needsReason = Object.hasOwn(body, "condition") || Object.hasOwn(body, "status");
  if (needsReason) data.reason = requiredText(body.reason, "Alasan perubahan", 1000);
  if (Object.keys(data).filter((key) => key !== "reason").length === 0) invalid("Isi minimal satu field unit yang mau diubah.");
  return data;
}

// Field paket dipilih satu-satu biar properti liar dari browser nggak ikut kesimpan.
export function validatePackageInput(input, { partial = false } = {}) {
  const body = objectBody(input);
  const data = {};
  if (Object.hasOwn(body, "name")) data.name = requiredText(body.name, "Nama paket", 120);
  else if (!partial) invalid("Nama paket wajib diisi.");
  if (Object.hasOwn(body, "note")) data.note = optionalText(body.note, "Catatan paket", 1000);
  if (Object.hasOwn(body, "pricePerDay")) {
    if (!Number.isSafeInteger(body.pricePerDay) || body.pricePerDay <= 0) invalid("Tarif harian harus bilangan bulat positif.");
    data.pricePerDay = String(body.pricePerDay);
  } else if (!partial) invalid("Tarif harian wajib diisi.");
  if (Object.hasOwn(body, "imageUrl")) {
    if (body.imageUrl === null || body.imageUrl === "") data.imageUrl = null;
    else {
      const imageUrl = requiredText(body.imageUrl, "URL foto", 2048);
      try { if (new URL(imageUrl).protocol !== "https:") invalid("URL foto harus memakai HTTPS."); }
      catch (error) { if (error instanceof HttpError) throw error; invalid("URL foto tidak valid."); }
      data.imageUrl = imageUrl;
    }
  }
  if (Object.hasOwn(body, "isActive")) {
    if (typeof body.isActive !== "boolean") invalid("Status aktif paket tidak valid.");
    data.isActive = body.isActive;
  }
  if (partial && Object.keys(data).length === 0) invalid("Isi minimal satu field paket yang mau diubah.");
  return data;
}

// Komposisi dibatasi supaya transaksi tetap ringan dan tiap produk cuma tercatat sekali.
export function validatePackageItems(input) {
  const body = objectBody(input);
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 30) invalid("Paket harus punya 1 sampai 30 produk.");
  const seen = new Set();
  return body.items.map((item) => {
    objectBody(item);
    const productId = requiredText(item.productId, "ID produk", 64);
    if (seen.has(productId)) invalid("Produk yang sama tidak boleh muncul dua kali dalam paket.");
    seen.add(productId);
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 100) invalid("Jumlah produk harus bilangan bulat dari 1 sampai 100.");
    return { productId, quantity: item.quantity };
  });
}

// Daftar paket selalu pakai pagination dan filter arsip yang eksplisit.
export function validatePackageListQuery(query = {}) {
  const page = query.page === undefined ? 1 : Number(query.page);
  const pageSize = query.pageSize === undefined ? 20 : Number(query.pageSize);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) invalid("Nomor halaman atau ukuran halaman tidak valid.");
  const search = query.q === undefined || query.q === "" ? "" : requiredText(query.q, "Pencarian", 100);
  const archived = query.archived === undefined ? "false" : query.archived;
  if (!new Set(["true", "false", "all"]).has(archived)) invalid("Filter arsip tidak valid.");
  return { page, pageSize, search, archived };
}

export { productCategories, unitConditions, unitStatuses };
