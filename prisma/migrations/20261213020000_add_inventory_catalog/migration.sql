-- Tipe produk dan unit fisik dipisah supaya jumlah barang nyata nggak ditebak dari katalog.
CREATE TYPE "ProductCategory" AS ENUM ('CAMERA', 'LENS', 'TRIPOD', 'ACCESSORY');
CREATE TYPE "PhysicalUnitStatus" AS ENUM ('AVAILABLE', 'BORROWED', 'MAINTENANCE', 'INACTIVE');
CREATE TYPE "PhysicalUnitCondition" AS ENUM ('NEW', 'GOOD', 'FAIR', 'DAMAGED', 'LOST');
CREATE TYPE "InventoryHistoryAction" AS ENUM ('CREATED', 'UPDATED', 'STATUS_CHANGED', 'CONDITION_CHANGED');

-- Product menyimpan keterangan katalog dan tarif harian; nggak menyimpan jumlah unit.
CREATE TABLE "Product" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "category" "ProductCategory" NOT NULL,
    "description" VARCHAR(3000) NOT NULL,
    "specification" VARCHAR(500),
    "pricePerDay" DECIMAL(12,2) NOT NULL,
    "imageUrl" VARCHAR(2048),
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- Unit fisik punya kode unik sendiri; status default AVAILABLE hanya untuk barang baru.
CREATE TABLE "PhysicalUnit" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "serialNumber" VARCHAR(120),
    "status" "PhysicalUnitStatus" NOT NULL DEFAULT 'AVAILABLE',
    "condition" "PhysicalUnitCondition" NOT NULL DEFAULT 'NEW',
    "notes" VARCHAR(1000),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PhysicalUnit_pkey" PRIMARY KEY ("id")
);

-- Riwayat unit nyatet perubahan status/kondisi dan admin yang mengerjakannya.
CREATE TABLE "InventoryUnitHistory" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "performedById" TEXT NOT NULL,
    "action" "InventoryHistoryAction" NOT NULL,
    "oldStatus" "PhysicalUnitStatus",
    "newStatus" "PhysicalUnitStatus",
    "oldCondition" "PhysicalUnitCondition",
    "newCondition" "PhysicalUnitCondition",
    "note" VARCHAR(1000),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryUnitHistory_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PhysicalUnit_code_key" ON "PhysicalUnit"("code");
CREATE UNIQUE INDEX "PhysicalUnit_serialNumber_key" ON "PhysicalUnit"("serialNumber");
CREATE INDEX "Product_category_isArchived_idx" ON "Product"("category", "isArchived");
CREATE INDEX "Product_isArchived_updatedAt_idx" ON "Product"("isArchived", "updatedAt");
CREATE INDEX "PhysicalUnit_productId_status_idx" ON "PhysicalUnit"("productId", "status");
CREATE INDEX "PhysicalUnit_status_condition_idx" ON "PhysicalUnit"("status", "condition");
CREATE INDEX "InventoryUnitHistory_unitId_createdAt_idx" ON "InventoryUnitHistory"("unitId", "createdAt");
CREATE INDEX "InventoryUnitHistory_performedById_createdAt_idx" ON "InventoryUnitHistory"("performedById", "createdAt");

ALTER TABLE "PhysicalUnit" ADD CONSTRAINT "PhysicalUnit_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InventoryUnitHistory" ADD CONSTRAINT "InventoryUnitHistory_unitId_fkey"
    FOREIGN KEY ("unitId") REFERENCES "PhysicalUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InventoryUnitHistory" ADD CONSTRAINT "InventoryUnitHistory_performedById_fkey"
    FOREIGN KEY ("performedById") REFERENCES "Users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
