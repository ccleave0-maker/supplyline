-- AlterTable: additive only (one new nullable column and a unique index over it). The receiving
-- screen sends one ref per delivery it is filling in, so tapping Receive again after a lost reply
-- returns the first receipt instead of making a second one. Rows without a ref (older apps, and
-- every receipt made before this) are NULL, which the unique index doesn't compare.
ALTER TABLE "YardReceipt" ADD COLUMN     "clientRef" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "YardReceipt_receivedById_clientRef_key" ON "YardReceipt"("receivedById", "clientRef");
