-- AlterTable: additive only (new nullable column). A cost code's category, used by the
-- order & invoice repository ("Concrete", "Rebar"…); codes without one show as "Uncategorised".
ALTER TABLE "CostCode" ADD COLUMN     "category" TEXT;

-- CreateIndex: additive only. Finds the emails about one record quickly (e.g. "invoice requested" on a PO).
CREATE INDEX "EmailOutbox_relatedType_relatedId_idx" ON "EmailOutbox"("relatedType", "relatedId");
