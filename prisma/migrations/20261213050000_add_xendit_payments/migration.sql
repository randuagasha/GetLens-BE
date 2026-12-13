-- Status pembayaran disimpan terpisah dari status pengajuan dan cuma webhook terverifikasi yang mengubahnya.
CREATE TYPE "PaymentStatus" AS ENUM ('INITIATING', 'PENDING', 'PAID', 'EXPIRED', 'FAILED');

CREATE TABLE "Payment" (
    "id" TEXT NOT NULL,
    "borrowingId" TEXT NOT NULL,
    "referenceId" VARCHAR(64) NOT NULL,
    "providerSessionId" VARCHAR(64),
    "providerPaymentRequestId" VARCHAR(64),
    "providerPaymentId" VARCHAR(64),
    "checkoutUrl" VARCHAR(2048),
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'IDR',
    "status" "PaymentStatus" NOT NULL DEFAULT 'INITIATING',
    "expiresAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Payment_amount_check" CHECK ("amount" > 0)
);

CREATE TABLE "PaymentWebhookEvent" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "eventKey" VARCHAR(64) NOT NULL,
    "eventType" VARCHAR(80) NOT NULL,
    "providerStatus" VARCHAR(40) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PaymentWebhookEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Payment_borrowingId_key" ON "Payment"("borrowingId");
CREATE UNIQUE INDEX "Payment_referenceId_key" ON "Payment"("referenceId");
CREATE UNIQUE INDEX "Payment_providerSessionId_key" ON "Payment"("providerSessionId");
CREATE UNIQUE INDEX "Payment_providerPaymentRequestId_key" ON "Payment"("providerPaymentRequestId");
CREATE UNIQUE INDEX "Payment_providerPaymentId_key" ON "Payment"("providerPaymentId");
CREATE INDEX "Payment_status_createdAt_idx" ON "Payment"("status", "createdAt");
CREATE UNIQUE INDEX "PaymentWebhookEvent_eventKey_key" ON "PaymentWebhookEvent"("eventKey");
CREATE INDEX "PaymentWebhookEvent_paymentId_receivedAt_idx" ON "PaymentWebhookEvent"("paymentId", "receivedAt");

ALTER TABLE "Payment" ADD CONSTRAINT "Payment_borrowingId_fkey"
    FOREIGN KEY ("borrowingId") REFERENCES "Borrowing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentWebhookEvent" ADD CONSTRAINT "PaymentWebhookEvent_paymentId_fkey"
    FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
