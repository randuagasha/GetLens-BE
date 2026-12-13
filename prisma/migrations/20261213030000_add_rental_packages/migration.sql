-- Paket katalog menyimpan tarif dan komposisi, sementara unit fisik tetap terpisah.
CREATE TABLE "RentalPackage" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "note" VARCHAR(1000),
    "pricePerDay" DECIMAL(12,2) NOT NULL,
    "imageUrl" VARCHAR(2048),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RentalPackage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RentalPackageItem" (
    "packageId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    CONSTRAINT "RentalPackageItem_pkey" PRIMARY KEY ("packageId", "productId"),
    CONSTRAINT "RentalPackageItem_quantity_check" CHECK ("quantity" > 0)
);

CREATE INDEX "RentalPackage_isArchived_isActive_updatedAt_idx" ON "RentalPackage"("isArchived", "isActive", "updatedAt");
CREATE INDEX "RentalPackageItem_productId_idx" ON "RentalPackageItem"("productId");

ALTER TABLE "RentalPackageItem" ADD CONSTRAINT "RentalPackageItem_packageId_fkey"
    FOREIGN KEY ("packageId") REFERENCES "RentalPackage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RentalPackageItem" ADD CONSTRAINT "RentalPackageItem_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
