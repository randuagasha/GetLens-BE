import { prisma } from "./prisma.js";
import { HttpError } from "../utils/http-error.js";
import { validateBorrowingListQuery, validateBorrowingRequest, validateDecisionInput } from "../validators/borrowing.validators.js";

const activeAllocationStatuses = ["APPROVED_AWAITING_PAYMENT", "PAID", "PREPARING", "READY_FOR_PICKUP", "BORROWED", "RETURN_PENDING_INSPECTION", "OVERDUE"];
const detailInclude = {
  user: { select: { id: true, email: true } },
  decidedBy: { select: { id: true, email: true } },
  package: { select: { id: true, name: true } },
  items: { orderBy: { productNameSnapshot: "asc" } },
  allocations: { include: { physicalUnit: { select: { id: true, code: true, productId: true, status: true, condition: true } } } },
  statusHistory: { orderBy: { createdAt: "asc" }, include: { performedBy: { select: { id: true, email: true } } } },
  payments: { select: { id: true, referenceId: true, providerSessionId: true, providerPaymentRequestId: true, providerPaymentId: true, amount: true, currency: true, status: true, expiresAt: true, paidAt: true, createdAt: true } },
};

function missing(message) { throw new HttpError(404, "NOT_FOUND", message); }
function conflict(message) { throw new HttpError(409, "CONFLICT", message); }
function invalid(message) { throw new HttpError(400, "INVALID_INPUT", message); }

function mapDatabaseError(error) {
  // Error constraint umum dipetakan aman tanpa meneruskan query atau detail database.
  if (error?.code === "P2002") conflict("Data peminjaman bentrok dengan data yang sudah ada.");
  if (error?.code === "P2025") missing("Data yang diminta sudah tidak tersedia.");
  throw error;
}

function cents(value) {
  // Decimal dikonversi ke sen pakai integer supaya total uang nggak kena pembulatan float.
  const [whole, fraction = ""] = String(value).split(".");
  return BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
}

function moneyFromCents(value) {
  if (value <= 0n || value > 999_999_999_999n) invalid("Total biaya peminjaman di luar batas yang didukung.");
  return `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;
}

function pagination(page, pageSize, total) { return { page, pageSize, total, totalPages: Math.ceil(total / pageSize) }; }

export async function createBorrowing(userId, input) {
  const request = validateBorrowingRequest(input);
  try {
    return await prisma.$transaction(async (tx) => {
      let packageId = null;
      let packageNameSnapshot = null;
      let dailyRateCents = 0n;
      let items;
      if (request.packageId) {
        // Lock paket supaya komposisi dan harga snapshot diambil dari versi yang sama.
        await tx.$queryRaw`SELECT "id" FROM "RentalPackage" WHERE "id" = ${request.packageId} FOR UPDATE`;
        const rentalPackage = await tx.rentalPackage.findUnique({ where: { id: request.packageId }, include: { items: { include: { product: true } } } });
        if (!rentalPackage || rentalPackage.isArchived || !rentalPackage.isActive) conflict("Paket tidak tersedia untuk peminjaman.");
        if (rentalPackage.items.length === 0 || rentalPackage.items.some((item) => item.product.isArchived)) conflict("Komposisi paket saat ini belum bisa dipinjam.");
        packageId = rentalPackage.id;
        packageNameSnapshot = rentalPackage.name;
        dailyRateCents = cents(rentalPackage.pricePerDay);
        items = rentalPackage.items.map((item) => ({ productId: item.productId, productNameSnapshot: item.product.name, quantity: item.quantity, dailyRateSnapshot: String(item.product.pricePerDay) }));
      } else {
        const ids = request.items.map((item) => item.productId).sort();
        for (const id of ids) await tx.$queryRaw`SELECT "id" FROM "Product" WHERE "id" = ${id} FOR UPDATE`;
        const products = await tx.product.findMany({ where: { id: { in: ids }, isArchived: false } });
        if (products.length !== ids.length) conflict("Ada produk yang sudah tidak tersedia.");
        const byId = new Map(products.map((product) => [product.id, product]));
        items = request.items.map((item) => {
          const product = byId.get(item.productId);
          dailyRateCents += cents(product.pricePerDay) * BigInt(item.quantity);
          return { productId: product.id, productNameSnapshot: product.name, quantity: item.quantity, dailyRateSnapshot: String(product.pricePerDay) };
        });
      }

      const totalAmount = moneyFromCents(dailyRateCents * BigInt(request.rentalDays));
      const dailyRateSnapshot = moneyFromCents(dailyRateCents);
      return tx.borrowing.create({
        data: {
          userId, packageId, packageNameSnapshot,
          rentalStartAt: request.rentalStartAt, rentalEndAt: request.rentalEndAt, rentalDays: request.rentalDays,
          dailyRateSnapshot, totalAmount,
          items: { create: items },
          statusHistory: { create: { performedById: userId, fromStatus: null, toStatus: "PENDING_REVIEW", note: "Pengajuan dibuat." } },
        },
        include: detailInclude,
      });
    });
  } catch (error) { mapDatabaseError(error); }
}

export async function listBorrowings(query = {}) {
  const { page, pageSize, status } = validateBorrowingListQuery(query);
  const where = status ? { status } : {};
  const [items, total] = await Promise.all([
    prisma.borrowing.findMany({ where, skip: (page - 1) * pageSize, take: pageSize, orderBy: [{ createdAt: "desc" }, { id: "asc" }], include: { user: { select: { id: true, email: true } }, items: true, allocations: { include: { physicalUnit: { select: { id: true, code: true } } } }, payments: { select: { id: true, referenceId: true, amount: true, currency: true, status: true, paidAt: true } } } }),
    prisma.borrowing.count({ where }),
  ]);
  return { items, pagination: pagination(page, pageSize, total) };
}

export async function getBorrowing(borrowingId) {
  const borrowing = await prisma.borrowing.findUnique({ where: { id: borrowingId }, include: detailInclude });
  if (!borrowing) missing("Permintaan peminjaman tidak ditemukan.");
  return borrowing;
}

export async function getUserBorrowing(borrowingId, userId) {
  // Pasangkan ID transaksi dengan user session; ID tebakan user lain selalu berakhir 404.
  const borrowing = await prisma.borrowing.findFirst({
    where: { id: borrowingId, userId },
    select: {
      id: true, status: true, rentalStartAt: true, rentalEndAt: true, rentalDays: true,
      dailyRateSnapshot: true, totalAmount: true, packageNameSnapshot: true, createdAt: true,
      package: { select: { id: true, name: true } },
      items: { orderBy: { productNameSnapshot: "asc" }, select: { id: true, productNameSnapshot: true, quantity: true, dailyRateSnapshot: true } },
      payments: { orderBy: { createdAt: "desc" }, take: 1, select: { id: true, amount: true, currency: true, status: true, paidAt: true, expiresAt: true, createdAt: true } },
    },
  });
  if (!borrowing) missing("Peminjaman tidak ditemukan.");
  const { payments, ...safeBorrowing } = borrowing;
  return { ...safeBorrowing, payment: payments[0] || null };
}

async function lockProductRows(tx, productIds) {
  // Urutan lock konsisten biar dua approval paket dengan banyak komponen nggak deadlock.
  for (const id of [...new Set(productIds)].sort()) await tx.$queryRaw`SELECT "id" FROM "Product" WHERE "id" = ${id} FOR UPDATE`;
}

async function unitHasOverlappingAllocation(tx, physicalUnitId, borrowing) {
  return tx.borrowingAllocation.findFirst({
    where: {
      physicalUnitId, releasedAt: null, borrowingId: { not: borrowing.id },
      borrowing: { status: { in: activeAllocationStatuses }, rentalStartAt: { lt: borrowing.rentalEndAt }, rentalEndAt: { gt: borrowing.rentalStartAt } },
    },
    select: { id: true },
  });
}

export async function approveBorrowing(borrowingId, adminId) {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Borrowing" WHERE "id" = ${borrowingId} FOR UPDATE`;
      const borrowing = await tx.borrowing.findUnique({ where: { id: borrowingId }, include: { items: true } });
      if (!borrowing) missing("Permintaan peminjaman tidak ditemukan.");
      if (borrowing.status !== "PENDING_REVIEW") conflict("Hanya permintaan yang menunggu review yang bisa disetujui.");
      if (borrowing.rentalStartAt <= new Date()) conflict("Tanggal mulai peminjaman sudah lewat; permintaan tidak bisa disetujui.");

      await lockProductRows(tx, borrowing.items.map((item) => item.productId));
      const products = await tx.product.findMany({ where: { id: { in: borrowing.items.map((item) => item.productId) } }, select: { id: true, isArchived: true } });
      if (products.length !== borrowing.items.length || products.some((product) => product.isArchived)) conflict("Ada produk dalam permintaan yang sudah tidak tersedia.");

      const allocations = [];
      for (const item of borrowing.items) {
        const candidates = await tx.physicalUnit.findMany({
          where: { productId: item.productId, status: "AVAILABLE", condition: { in: ["NEW", "GOOD", "FAIR"] }, product: { isArchived: false } },
          select: { id: true }, orderBy: { id: "asc" },
        });
        let assigned = 0;
        for (const candidate of candidates) {
          if (assigned >= item.quantity) break;
          // Lock unit sebelum cek bentrok supaya approval paralel tidak double booking.
          await tx.$queryRaw`SELECT "id" FROM "PhysicalUnit" WHERE "id" = ${candidate.id} FOR UPDATE`;
          const freshUnit = await tx.physicalUnit.findUnique({ where: { id: candidate.id }, select: { id: true, status: true, condition: true } });
          if (!freshUnit || freshUnit.status !== "AVAILABLE" || !["NEW", "GOOD", "FAIR"].includes(freshUnit.condition)) continue;
          if (await unitHasOverlappingAllocation(tx, freshUnit.id, borrowing)) continue;
          allocations.push({ borrowingId, physicalUnitId: freshUnit.id });
          assigned += 1;
        }
        if (assigned < item.quantity) conflict(`Stok ${item.productNameSnapshot} tidak cukup untuk rentang tanggal yang dipilih.`);
      }

      // Status, alokasi seluruh unit, dan jejak admin commit bareng sebagai satu transaksi.
      await tx.borrowingAllocation.createMany({ data: allocations });
      await tx.borrowingStatusHistory.create({ data: { borrowingId, performedById: adminId, fromStatus: "PENDING_REVIEW", toStatus: "APPROVED_AWAITING_PAYMENT", note: "Permintaan disetujui dan unit fisik dialokasikan." } });
      return tx.borrowing.update({ where: { id: borrowingId }, data: { status: "APPROVED_AWAITING_PAYMENT", decidedById: adminId, decisionReason: null }, include: detailInclude });
    }, { isolationLevel: "ReadCommitted" });
  } catch (error) { mapDatabaseError(error); }
}

export async function rejectBorrowing(borrowingId, adminId, input) {
  const { reason } = validateDecisionInput(input, { reject: true });
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Borrowing" WHERE "id" = ${borrowingId} FOR UPDATE`;
      const borrowing = await tx.borrowing.findUnique({ where: { id: borrowingId }, select: { id: true, status: true } });
      if (!borrowing) missing("Permintaan peminjaman tidak ditemukan.");
      if (borrowing.status !== "PENDING_REVIEW") conflict("Hanya permintaan yang menunggu review yang bisa ditolak.");
      await tx.borrowingStatusHistory.create({ data: { borrowingId, performedById: adminId, fromStatus: borrowing.status, toStatus: "REJECTED", note: reason } });
      return tx.borrowing.update({ where: { id: borrowingId }, data: { status: "REJECTED", decidedById: adminId, decisionReason: reason }, include: detailInclude });
    });
  } catch (error) { mapDatabaseError(error); }
}

export async function startBorrowingPreparation(borrowingId, adminId) {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Borrowing" WHERE "id" = ${borrowingId} FOR UPDATE`;
      const borrowing = await tx.borrowing.findUnique({ where: { id: borrowingId }, select: { id: true, status: true } });
      if (!borrowing) missing("Permintaan peminjaman tidak ditemukan.");
      if (borrowing.status !== "PAID") conflict("Persiapan hanya boleh dimulai setelah pembayaran terverifikasi backend.");
      await tx.borrowingStatusHistory.create({ data: { borrowingId, performedById: adminId, fromStatus: "PAID", toStatus: "PREPARING", note: "Persiapan pengambilan dimulai." } });
      return tx.borrowing.update({ where: { id: borrowingId }, data: { status: "PREPARING" }, include: detailInclude });
    });
  } catch (error) { mapDatabaseError(error); }
}
