-- AlterTable: additive only (new nullable columns). An admin issued (and numbered) a PO
-- without emailing the supplier: the reason, who did it and when.
ALTER TABLE "PurchaseOrder" ADD COLUMN     "numberBypassReason" TEXT,
ADD COLUMN     "numberBypassedAt" TIMESTAMP(3),
ADD COLUMN     "numberBypassedById" TEXT;
