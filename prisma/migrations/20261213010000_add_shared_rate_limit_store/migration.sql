-- Counter PostgreSQL ini dipakai bareng semua instance backend.
CREATE TABLE "RateLimitRecord" (
    "key" VARCHAR(255) NOT NULL,
    "points" INTEGER NOT NULL DEFAULT 0,
    "expire" BIGINT,

    CONSTRAINT "RateLimitRecord_pkey" PRIMARY KEY ("key")
);

-- Biar proses bersih-bersih counter kedaluwarsa tetap ringan.
CREATE INDEX "RateLimitRecord_expire_idx" ON "RateLimitRecord"("expire");
