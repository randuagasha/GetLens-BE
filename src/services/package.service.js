import { prisma } from "./prisma.js";
import { HttpError } from "../utils/http-error.js";
import { validatePackageInput, validatePackageItems, validatePackageListQuery } from "../validators/admin.validators.js";

const packageInclude = { items: { orderBy: { product: { name: "asc" } }, include: { product: { select: { id: true, name: true, category: true, imageUrl: true, isArchived: true } } } } };

function missing(message) { throw new HttpError(404, "NOT_FOUND", message); }
function conflict(message) { throw new HttpError(409, "CONFLICT", message); }

function mapDatabaseError(error) {
  // Constraint database yang umum dibalikin sebagai error aman, detail mentah tetap buat log.
  if (error?.code === "P2002") conflict("Komposisi paket tidak valid atau bentrok.");
  if (error?.code === "P2025") missing("Data yang diminta sudah tidak tersedia.");
  throw error;
}

async function lockProducts(tx, productIds) {
  // Lock urut ID biar edit komposisi dan archive produk nggak saling nyalip.
  for (const id of [...productIds].sort()) {
    await tx.$queryRaw`SELECT "id" FROM "Product" WHERE "id" = ${id} FOR UPDATE`;
  }
}

async function requireActiveProducts(tx, items) {
  const ids = items.map((item) => item.productId);
  const products = await tx.product.findMany({ where: { id: { in: ids } }, select: { id: true, isArchived: true } });
  if (products.length !== ids.length) missing("Ada produk komposisi yang nggak ditemukan.");
  if (products.some((product) => product.isArchived)) conflict("Paket aktif nggak boleh memakai produk yang sudah diarsipkan.");
}

export async function listPackages(query = {}) {
  const { page, pageSize, search, archived } = validatePackageListQuery(query);
  const where = {
    ...(archived === "all" ? {} : { isArchived: archived === "true" }),
    ...(search ? { name: { contains: search, mode: "insensitive" } } : {}),
  };
  const [items, total] = await Promise.all([
    prisma.rentalPackage.findMany({ where, skip: (page - 1) * pageSize, take: pageSize, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], include: packageInclude }),
    prisma.rentalPackage.count({ where }),
  ]);
  return { items, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } };
}

export async function getPackage(packageId) {
  const item = await prisma.rentalPackage.findUnique({ where: { id: packageId }, include: packageInclude });
  if (!item) missing("Paket tidak ditemukan.");
  return item;
}

export async function createPackage(input) {
  const data = validatePackageInput(input);
  const items = validatePackageItems(input);
  try {
    return await prisma.$transaction(async (tx) => {
      await lockProducts(tx, items.map((item) => item.productId));
      await requireActiveProducts(tx, items);
      return tx.rentalPackage.create({ data: { ...data, items: { create: items } }, include: packageInclude });
    });
  } catch (error) { mapDatabaseError(error); }
}

export async function updatePackage(packageId, input) {
  const data = validatePackageInput(input, { partial: true });
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "RentalPackage" WHERE "id" = ${packageId} FOR UPDATE`;
      const current = await tx.rentalPackage.findUnique({ where: { id: packageId }, include: { items: { select: { productId: true } } } });
      if (!current) missing("Paket tidak ditemukan.");
      if (current.isArchived) conflict("Paket yang sudah diarsipkan nggak bisa diedit.");
      if (data.isActive === true) conflict("Gunakan endpoint status untuk mengaktifkan paket.");
      const result = await tx.rentalPackage.update({ where: { id: packageId }, data, include: packageInclude });
      return result;
    });
  } catch (error) { mapDatabaseError(error); }
}

export async function replacePackageItems(packageId, input) {
  const items = validatePackageItems(input);
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "RentalPackage" WHERE "id" = ${packageId} FOR UPDATE`;
      const current = await tx.rentalPackage.findUnique({ where: { id: packageId }, select: { id: true, isActive: true, isArchived: true } });
      if (!current) missing("Paket tidak ditemukan.");
      if (current.isArchived) conflict("Paket yang sudah diarsipkan nggak bisa diubah.");
      await lockProducts(tx, items.map((item) => item.productId));
      if (current.isActive) await requireActiveProducts(tx, items);
      else {
        const products = await tx.product.findMany({ where: { id: { in: items.map((item) => item.productId) } }, select: { id: true } });
        if (products.length !== items.length) missing("Ada produk komposisi yang nggak ditemukan.");
      }
      await tx.rentalPackageItem.deleteMany({ where: { packageId } });
      await tx.rentalPackageItem.createMany({ data: items.map((item) => ({ ...item, packageId })) });
      return tx.rentalPackage.findUnique({ where: { id: packageId }, include: packageInclude });
    });
  } catch (error) { mapDatabaseError(error); }
}

export async function setPackageStatus(packageId, isActive) {
  if (typeof isActive !== "boolean") throw new HttpError(400, "INVALID_INPUT", "Status aktif paket tidak valid.");
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "RentalPackage" WHERE "id" = ${packageId} FOR UPDATE`;
      const current = await tx.rentalPackage.findUnique({ where: { id: packageId }, include: { items: { select: { productId: true } } } });
      if (!current) missing("Paket tidak ditemukan.");
      if (current.isArchived && isActive) conflict("Paket yang sudah diarsipkan nggak bisa diaktifkan.");
      if (isActive) {
        if (current.items.length === 0) conflict("Paket harus punya komposisi sebelum diaktifkan.");
        await lockProducts(tx, current.items.map((item) => item.productId));
        await requireActiveProducts(tx, current.items);
      }
      return tx.rentalPackage.update({ where: { id: packageId }, data: { isActive }, include: packageInclude });
    });
  } catch (error) { mapDatabaseError(error); }
}

export async function archivePackage(packageId) {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "RentalPackage" WHERE "id" = ${packageId} FOR UPDATE`;
      const current = await tx.rentalPackage.findUnique({ where: { id: packageId }, select: { id: true, isArchived: true } });
      if (!current) missing("Paket tidak ditemukan.");
      if (current.isArchived) return tx.rentalPackage.findUnique({ where: { id: packageId }, include: packageInclude });
      return tx.rentalPackage.update({ where: { id: packageId }, data: { isActive: false, isArchived: true }, include: packageInclude });
    });
  } catch (error) { mapDatabaseError(error); }
}
