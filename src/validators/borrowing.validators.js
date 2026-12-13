import { HttpError } from "../utils/http-error.js";

const statuses = new Set(["PENDING_REVIEW", "APPROVED_AWAITING_PAYMENT", "REJECTED", "PAID", "PREPARING", "READY_FOR_PICKUP", "BORROWED", "RETURN_PENDING_INSPECTION", "COMPLETED", "CANCELLED", "OVERDUE"]);

function invalid(message) { throw new HttpError(400, "INVALID_INPUT", message); }
function objectBody(body) {
  // Null dan array bukan badan request yang bisa diproses sebagai formulir.
  if (!body || typeof body !== "object" || Array.isArray(body)) invalid("Isi permintaan tidak valid.");
  return body;
}

export function validateBorrowingRequest(input) {
  const body = objectBody(input);
  const dateOnly = (value, label) => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid(`${label} harus berformat YYYY-MM-DD.`);
    const date = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) invalid(`${label} tidak valid.`);
    return date;
  };
  const rentalStartAt = dateOnly(body.rentalStartDate, "Tanggal mulai");
  const rentalEndAt = dateOnly(body.rentalEndDate, "Tanggal selesai");
  const rentalDays = (rentalEndAt.getTime() - rentalStartAt.getTime()) / 86_400_000;
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  if (rentalStartAt <= today || rentalDays < 1 || !Number.isInteger(rentalDays)) invalid("Periode peminjaman minimal satu hari dan harus mulai besok atau setelahnya.");

  if (Object.hasOwn(body, "packageId")) {
    if (typeof body.packageId !== "string" || !body.packageId.trim() || body.packageId.length > 64 || Object.hasOwn(body, "items")) invalid("Pilih satu paket tanpa mengubah komposisinya.");
    return { rentalStartAt, rentalEndAt, rentalDays, packageId: body.packageId.trim() };
  }
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 10) invalid("Peminjaman langsung harus punya 1 sampai 10 jenis produk.");
  const seen = new Set();
  const items = body.items.map((item) => {
    objectBody(item);
    if (typeof item.productId !== "string" || !item.productId.trim() || item.productId.length > 64) invalid("ID produk tidak valid.");
    const productId = item.productId.trim();
    if (seen.has(productId)) invalid("Produk yang sama nggak boleh dikirim dua kali.");
    seen.add(productId);
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 20) invalid("Jumlah produk harus bilangan bulat dari 1 sampai 20.");
    return { productId, quantity: item.quantity };
  });
  return { rentalStartAt, rentalEndAt, rentalDays, items };
}

export function validateBorrowingListQuery(query = {}) {
  // Batas halaman dan enum status menjaga query admin tetap terukur.
  const page = query.page === undefined ? 1 : Number(query.page);
  const pageSize = query.pageSize === undefined ? 20 : Number(query.pageSize);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) invalid("Nomor halaman atau ukuran halaman tidak valid.");
  const status = query.status;
  if (status !== undefined && (typeof status !== "string" || !statuses.has(status))) invalid("Filter status peminjaman tidak valid.");
  return { page, pageSize, status };
}

export function validateDecisionInput(input, { reject = false } = {}) {
  const body = objectBody(input);
  if (!reject) return {};
  if (typeof body.reason !== "string" || !body.reason.trim() || body.reason.trim().length > 1000) invalid("Alasan penolakan wajib diisi maksimal 1000 karakter.");
  return { reason: body.reason.trim() };
}
