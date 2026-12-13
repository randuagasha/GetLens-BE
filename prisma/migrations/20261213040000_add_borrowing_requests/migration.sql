-- Status pengajuan dan operasional dibuat eksplisit supaya backend bisa validasi transisi.
CREATE TYPE "BorrowingStatus" AS ENUM (
    'PENDING_REVIEW',
    'APPROVED_AWAITING_PAYMENT',
    'REJECTED',
    'PAID',
    'PREPARING',
    'READY_FOR_PICKUP',
    'BORROWED',
    'RETURN_PENDING_INSPECTION',
    'COMPLETED',
    'CANCELLED',
    'OVERDUE'
);

CREATE TABLE "Borrowing" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "packageId" TEXT,
    "packageNameSnapshot" VARCHAR(120),
    "rentalStartAt" TIMESTAMP(3) NOT NULL,
    "rentalEndAt" TIMESTAMP(3) NOT NULL,
    "rentalDays" INTEGER NOT NULL,
    "dailyRateSnapshot" DECIMAL(12,2) NOT NULL,
    "totalAmount" DECIMAL(12,2) NOT NULL,
    "status" "BorrowingStatus" NOT NULL DEFAULT 'PENDING_REVIEW',
    "decisionReason" VARCHAR(1000),
    "decidedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Borrowing_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Borrowing_rental_dates_check" CHECK ("rentalEndAt" > "rentalStartAt"),
    CONSTRAINT "Borrowing_rental_days_check" CHECK ("rentalDays" > 0),
    CONSTRAINT "Borrowing_total_amount_check" CHECK ("totalAmount" >= 0),
    CONSTRAINT "Borrowing_daily_rate_check" CHECK ("dailyRateSnapshot" > 0)
);

CREATE TABLE "BorrowingItem" (
    "id" TEXT NOT NULL,
    "borrowingId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "productNameSnapshot" VARCHAR(120) NOT NULL,
    "quantity" INTEGER NOT NULL,
    "dailyRateSnapshot" DECIMAL(12,2) NOT NULL,
    CONSTRAINT "BorrowingItem_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BorrowingItem_quantity_check" CHECK ("quantity" > 0),
    CONSTRAINT "BorrowingItem_daily_rate_check" CHECK ("dailyRateSnapshot" > 0)
);

CREATE TABLE "BorrowingAllocation" (
    "id" TEXT NOT NULL,
    "borrowingId" TEXT NOT NULL,
    "physicalUnitId" TEXT NOT NULL,
    "allocatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),
    CONSTRAINT "BorrowingAllocation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BorrowingStatusHistory" (
    "id" TEXT NOT NULL,
    "borrowingId" TEXT NOT NULL,
    "performedById" TEXT NOT NULL,
    "fromStatus" "BorrowingStatus",
    "toStatus" "BorrowingStatus" NOT NULL,
    "note" VARCHAR(1000),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BorrowingStatusHistory_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Borrowing_status_createdAt_idx" ON "Borrowing"("status", "createdAt");
CREATE INDEX "Borrowing_userId_createdAt_idx" ON "Borrowing"("userId", "createdAt");
CREATE INDEX "Borrowing_rentalStartAt_rentalEndAt_idx" ON "Borrowing"("rentalStartAt", "rentalEndAt");
CREATE INDEX "BorrowingItem_borrowingId_idx" ON "BorrowingItem"("borrowingId");
CREATE INDEX "BorrowingItem_productId_idx" ON "BorrowingItem"("productId");
CREATE INDEX "BorrowingAllocation_borrowingId_idx" ON "BorrowingAllocation"("borrowingId");
CREATE INDEX "BorrowingAllocation_physicalUnitId_releasedAt_idx" ON "BorrowingAllocation"("physicalUnitId", "releasedAt");
CREATE INDEX "BorrowingStatusHistory_borrowingId_createdAt_idx" ON "BorrowingStatusHistory"("borrowingId", "createdAt");
CREATE INDEX "BorrowingStatusHistory_performedById_createdAt_idx" ON "BorrowingStatusHistory"("performedById", "createdAt");

ALTER TABLE "Borrowing" ADD CONSTRAINT "Borrowing_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "Users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Borrowing" ADD CONSTRAINT "Borrowing_packageId_fkey"
    FOREIGN KEY ("packageId") REFERENCES "RentalPackage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Borrowing" ADD CONSTRAINT "Borrowing_decidedById_fkey"
    FOREIGN KEY ("decidedById") REFERENCES "Users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BorrowingItem" ADD CONSTRAINT "BorrowingItem_borrowingId_fkey"
    FOREIGN KEY ("borrowingId") REFERENCES "Borrowing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BorrowingItem" ADD CONSTRAINT "BorrowingItem_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BorrowingAllocation" ADD CONSTRAINT "BorrowingAllocation_borrowingId_fkey"
    FOREIGN KEY ("borrowingId") REFERENCES "Borrowing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BorrowingAllocation" ADD CONSTRAINT "BorrowingAllocation_physicalUnitId_fkey"
    FOREIGN KEY ("physicalUnitId") REFERENCES "PhysicalUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BorrowingStatusHistory" ADD CONSTRAINT "BorrowingStatusHistory_borrowingId_fkey"
    FOREIGN KEY ("borrowingId") REFERENCES "Borrowing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BorrowingStatusHistory" ADD CONSTRAINT "BorrowingStatusHistory_performedById_fkey"
    FOREIGN KEY ("performedById") REFERENCES "Users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
