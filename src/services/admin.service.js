import { prisma } from "./prisma.js";
import { HttpError } from "../utils/http-error.js";
import { validateProductInput, validateProductListQuery, validateUnitCreateInput, validateUnitUpdateInput } from "../validators/admin.validators.js";

function missing(message) {
  // Resource yang nggak ada selalu balas 404 tanpa bocorin detail query.
  throw new HttpError(404, "NOT_FOUND", message);
}

function conflict(message) {
  // Benturan kode/aturan bisnis perlu diperbaiki oleh admin, bukan dicoba diam-diam.
  throw new HttpError(409, "CONFLICT", message);
}

function mapDatabaseError(error) {
  // Ubah constraint umum Prisma jadi status yang aman dan kebaca client.
  if (error?.code === "P2002") conflict("Kode produk atau unit sudah dipakai.");
  if (error?.code === "P2025") missing("Data yang diminta sudah tidak tersedia.");
  throw error;
}

function paginationResult(page, pageSize, total) {
  // Metadata pagination dibikin sama untuk katalog, unit, dan riwayat.
  return { page, pageSize, total, totalPages: Math.ceil(total / pageSize) };
}

export async function getAdminDashboard() {
  // Ambil KPI inventaris dari satu snapshot; transaksi/keuangan belum punya model sumber.
  const [totalProducts, totalPhysicalUnits, groupedUnits] = await prisma.$transaction(async (tx) => Promise.all([
    tx.product.count({ where: { isArchived: false } }),
    tx.physicalUnit.count(),
    tx.physicalUnit.groupBy({
      by: ["status"],
      where: { product: { isArchived: false } },
      _count: { _all: true },
    }),
  ]), { isolationLevel: "RepeatableRead" });
  const unitCounts = Object.fromEntries(groupedUnits.map((item) => [item.status, item._count._all]));

  // null dan daftar ini menandai angka yang belum punya tabel sumber, bukan angka dummy.
  return {
    inventory: {
      totalProducts,
      totalPhysicalUnits,
      availableUnits: unitCounts.AVAILABLE || 0,
      borrowedUnits: unitCounts.BORROWED || 0,
      maintenanceUnits: unitCounts.MAINTENANCE || 0,
    },
    borrowing: null,
    financials: null,
    recentTransactions: null,
    unavailableMetrics: [
      "pendingBorrowingRequests",
      "inProgressBorrowings",
      "overdueReturns",
      "rentalRevenue",
      "lateFees",
      "damageCompensation",
      "recentTransactions",
    ],
  };
}

export async function listProducts(query) {
  const { page, pageSize, search, category, archived } = validateProductListQuery(query);
  const where = {
    ...(archived === "all" ? {} : { isArchived: archived === "true" }),
    ...(category ? { category } : {}),
    ...(search ? { OR: [
      { name: { contains: search, mode: "insensitive" } },
      { description: { contains: search, mode: "insensitive" } },
      { specification: { contains: search, mode: "insensitive" } },
    ] } : {}),
  };

  // Count dan halaman diambil bareng; unit count ikut select biar nggak ada N+1 query.
  const [items, total] = await Promise.all([
    prisma.product.findMany({
      where,
      skip: (page - 1) * pageSize,
      take: pageSize,
      orderBy: { updatedAt: "desc" },
      include: { _count: { select: { units: true } } },
    }),
    prisma.product.count({ where }),
  ]);
  return { items, pagination: paginationResult(page, pageSize, total) };
}

export async function getProduct(productId) {
  // Detail produk cukup bawa jumlah unit; daftar fisiknya punya endpoint pagination sendiri.
  const product = await prisma.product.findUnique({
    where: { id: productId },
    include: { _count: { select: { units: true } } },
  });
  if (!product) missing("Produk tidak ditemukan.");
  return product;
}

export async function createProduct(input) {
  // Service hanya meneruskan field yang sudah lolos validasi backend.
  const data = validateProductInput(input);
  return prisma.product.create({ data });
}

export async function updateProduct(productId, input) {
  const data = validateProductInput(input, { partial: true });
  try {
    return await prisma.product.update({ where: { id: productId }, data });
  } catch (error) {
    mapDatabaseError(error);
  }
}

export async function archiveProduct(productId) {
  try {
    // Lock produk dulu biar proses archive dan proses pinjam nanti punya titik sinkron yang sama.
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Product" WHERE "id" = ${productId} FOR UPDATE`;
      const product = await tx.product.findUnique({ where: { id: productId } });
      if (!product) missing("Produk tidak ditemukan.");
      if (product.isArchived) return product;

      // Produk dengan unit yang sedang dipinjam nggak bisa diarsipkan dulu.
      const borrowedUnits = await tx.physicalUnit.count({ where: { productId, status: "BORROWED" } });
      if (borrowedUnits > 0) conflict("Produk masih punya unit yang sedang dipinjam.");
        // Paket aktif juga butuh produk ini, jadi arsipkan paketnya dulu kalau memang mau menutup produk.
        const activePackages = await tx.rentalPackageItem.count({ where: { productId, package: { isActive: true, isArchived: false } } });
        if (activePackages > 0) conflict("Produk masih dipakai paket aktif.");
        // Pengajuan yang belum selesai tetap perlu dipertahankan agar admin bisa review permintaannya.
        const openBorrowings = await tx.borrowingItem.count({ where: { productId, borrowing: { status: { notIn: ["REJECTED", "COMPLETED", "CANCELLED"] } } } });
        if (openBorrowings > 0) conflict("Produk masih tercatat di permintaan peminjaman yang belum selesai.");
      return tx.product.update({ where: { id: productId }, data: { isArchived: true } });
    });
  } catch (error) {
    mapDatabaseError(error);
  }
}

export async function listProductUnits(productId, query = {}) {
  const { page, pageSize } = validateProductListQuery({ page: query.page, pageSize: query.pageSize, archived: "all" });
  const product = await prisma.product.findUnique({ where: { id: productId }, select: { id: true } });
  if (!product) missing("Produk tidak ditemukan.");
  const where = { productId };

  // Unit, jumlah hasil, dan filter produk dijaga tetap bounded lewat pagination.
  const [items, total] = await Promise.all([
    prisma.physicalUnit.findMany({ where, skip: (page - 1) * pageSize, take: pageSize, orderBy: { code: "asc" } }),
    prisma.physicalUnit.count({ where }),
  ]);
  return { items, pagination: paginationResult(page, pageSize, total) };
}

export async function createPhysicalUnit(productId, input, adminId) {
  const data = validateUnitCreateInput(input);
  try {
    // Unit baru dan jejak awalnya harus jadi bareng atau batal bareng.
    return await prisma.$transaction(async (tx) => {
      const product = await tx.product.findUnique({ where: { id: productId }, select: { id: true, isArchived: true } });
      if (!product) missing("Produk tidak ditemukan.");
      if (product.isArchived) conflict("Unit baru nggak bisa ditambahkan ke produk yang sudah diarsipkan.");

      const status = data.condition === "DAMAGED" ? "MAINTENANCE" : data.condition === "LOST" ? "INACTIVE" : "AVAILABLE";
      const unit = await tx.physicalUnit.create({ data: { ...data, productId, status } });
      await tx.inventoryUnitHistory.create({
        data: {
          unitId: unit.id,
          performedById: adminId,
          action: "CREATED",
          newStatus: status,
          newCondition: data.condition,
          note: data.notes,
        },
      });
      return unit;
    });
  } catch (error) {
    mapDatabaseError(error);
  }
}

export async function getPhysicalUnit(unitId) {
  // Detail unit mencakup nama produk, tapi riwayat panjang punya endpoint pagination sendiri.
  const unit = await prisma.physicalUnit.findUnique({ where: { id: unitId }, include: { product: { select: { id: true, name: true, category: true, isArchived: true } } } });
  if (!unit) missing("Unit fisik tidak ditemukan.");
  return unit;
}

export async function updatePhysicalUnit(unitId, input, adminId) {
  const data = validateUnitUpdateInput(input);
  try {
    // Lock baris unit supaya update admin nggak saling timpa saat ada operasi stok lain.
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "PhysicalUnit" WHERE "id" = ${unitId} FOR UPDATE`;
      const current = await tx.physicalUnit.findUnique({ where: { id: unitId } });
      if (!current) missing("Unit fisik tidak ditemukan.");
      const wantsStateChange = data.status !== undefined || data.condition !== undefined;
      if (current.status === "BORROWED" && wantsStateChange) conflict("Unit yang sedang dipinjam nggak bisa diubah status atau kondisinya.");
      if (wantsStateChange) {
        // Unit yang sudah dialokasikan untuk rentang aktif nggak boleh diubah diam-diam.
        const activeAllocation = await tx.borrowingAllocation.count({
          where: { physicalUnitId: unitId, releasedAt: null, borrowing: { status: { in: ["APPROVED_AWAITING_PAYMENT", "PAID", "PREPARING", "READY_FOR_PICKUP", "BORROWED", "RETURN_PENDING_INSPECTION", "OVERDUE"] }, rentalEndAt: { gt: new Date() } } },
        });
        if (activeAllocation > 0) conflict("Unit sudah dialokasikan ke peminjaman yang belum selesai.");
      }

      // Kondisi rusak/kehilangan otomatis mengeluarkan unit dari stok siap pinjam.
      const nextCondition = data.condition ?? current.condition;
      let nextStatus = data.status ?? current.status;
      if (data.status === undefined && nextCondition === "DAMAGED" && current.status === "AVAILABLE") nextStatus = "MAINTENANCE";
      if (data.status === undefined && nextCondition === "LOST") nextStatus = "INACTIVE";
      if (data.condition === "LOST" && nextStatus !== "INACTIVE") conflict("Unit yang hilang harus ditandai INACTIVE.");
      if (current.status !== "AVAILABLE" && nextStatus === "AVAILABLE") conflict("Unit maintenance/inactive hanya bisa aktif lagi lewat proses operasional yang sah.");

      const updateData = { ...data };
      delete updateData.reason;
      updateData.status = nextStatus;
      const unit = await tx.physicalUnit.update({ where: { id: unitId }, data: updateData });
      const statusChanged = current.status !== unit.status;
      const conditionChanged = current.condition !== unit.condition;
      await tx.inventoryUnitHistory.create({
        data: {
          unitId,
          performedById: adminId,
          action: statusChanged ? "STATUS_CHANGED" : conditionChanged ? "CONDITION_CHANGED" : "UPDATED",
          oldStatus: current.status,
          newStatus: unit.status,
          oldCondition: current.condition,
          newCondition: unit.condition,
          note: data.reason || data.notes || null,
        },
      });
      return unit;
    });
  } catch (error) {
    mapDatabaseError(error);
  }
}

export async function listUnitHistory(unitId, query = {}) {
  const { page, pageSize } = validateProductListQuery({ page: query.page, pageSize: query.pageSize, archived: "all" });
  const unit = await prisma.physicalUnit.findUnique({ where: { id: unitId }, select: { id: true } });
  if (!unit) missing("Unit fisik tidak ditemukan.");
  const where = { unitId };

  // Admin bisa telusuri perubahan terbaru tanpa memuat semua log sekaligus.
  const [items, total] = await Promise.all([
    prisma.inventoryUnitHistory.findMany({
      where,
      skip: (page - 1) * pageSize,
      take: pageSize,
      orderBy: { createdAt: "desc" },
      include: { performedBy: { select: { id: true, email: true } } },
    }),
    prisma.inventoryUnitHistory.count({ where }),
  ]);
  return { items, pagination: paginationResult(page, pageSize, total) };
}
