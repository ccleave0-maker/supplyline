-- AlterTable: additive only (a new column with a default, and a new nullable column).
-- Shared editing of draft order lists: a version bumped on every saved change, and a small JSON
-- holding who last changed the notes, recently removed lines and what older apps last sent.
ALTER TABLE "OrderForm" ADD COLUMN     "draftVersion" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "draftMeta" JSONB;
