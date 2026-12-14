-- AlterTable: additive only (one new nullable column). What the rejection letter tells the supplier
-- when it differs from the internal rejection reason (e.g. an invoice against a complete PO).
ALTER TABLE "ApInvoice" ADD COLUMN     "letterReason" TEXT;
