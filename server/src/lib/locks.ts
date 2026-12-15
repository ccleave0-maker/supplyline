import type { Prisma } from '../generated/prisma/client';
import type { Tx } from './db';

/** Models whose table name differs from the model name (`@@map` in schema.prisma). */
const TABLE_OF: Partial<Record<Prisma.ModelName, string>> = { InventoryLot: 'YardInventoryItem' };

/** The table for a model. The name comes from the fixed list of model names, never from a request. */
const tableOf = (model: Prisma.ModelName) => (TABLE_OF[model] ?? model).replace(/"/g, '');

/*
 * Lock order. A transaction that locks (or updates) rows of more than one of these tables takes
 * them in this order, so two of them can't each hold a row the other is waiting for (a deadlock):
 *
 *   BillOfLading → PurchaseOrder → InventoryLot → OrderLine → OrderForm
 *
 * PurchaseOrder before OrderLine is what Purchasing already does (cancelPo, updatePo and issuing or
 * approving a PO change the PO row, then its order lines); yard receiving, Buying and editing a PO
 * line from Buying follow it. A BOL issue and a stock check take lots, then lines, then the list.
 */

/**
 * Locks one row until the transaction ends (SELECT … FOR UPDATE, as submitOrder and
 * issuing a BOL do) and says whether it exists. Everyone who checks-then-changes this
 * row queues here first, so the check and the change happen as one step. Read the row
 * (and its children) through `tx` *after* this call to see what the last person saved.
 */
export async function lockRow(tx: Tx, model: Prisma.ModelName, id: string): Promise<boolean> {
  const rows = await tx.$queryRawUnsafe<{ id: string }[]>(`SELECT "id"::text AS id FROM "${tableOf(model)}" WHERE "id" = $1 FOR UPDATE`, id);
  return rows.length > 0;
}

/**
 * Locks several rows of one table (see lockRow). They are locked in id order, so two
 * transactions locking overlapping sets queue instead of deadlocking. Returns the ids that exist.
 */
export async function lockRows(tx: Tx, model: Prisma.ModelName, ids: readonly string[]): Promise<string[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const rows = await tx.$queryRawUnsafe<{ id: string }[]>(
    `SELECT "id"::text AS id FROM "${tableOf(model)}" WHERE "id" = ANY($1::text[]) ORDER BY "id" FOR UPDATE`,
    unique,
  );
  return rows.map((r) => r.id);
}

/** The plain-English answer when a whole-list editor was opened on an older copy. */
export const staleEditMessage = (what: string) => `Someone else changed this ${what} while you were editing. Reload to see their changes.`;

/**
 * Optimistic check for whole-list editors: the screen sends the `updatedAt` it loaded, and the
 * save is refused when the row has changed since. Older screens that send nothing are let through.
 * Call it after lockRow, with the row read inside the same transaction.
 */
export function isStale(current: Date, base: string | null | undefined): boolean {
  if (!base) return false;
  const t = Date.parse(base);
  return !Number.isNaN(t) && t !== current.getTime();
}
