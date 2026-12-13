-- Webhook pembayaran adalah aktor sistem, jadi riwayat status boleh tanpa akun admin/user.
ALTER TABLE "BorrowingStatusHistory" ALTER COLUMN "performedById" DROP NOT NULL;
