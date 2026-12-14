import type { Db, Tx } from './db';

/**
 * Atomically returns the next value of a named sequence (1, 2, 3 …).
 * Safe under concurrent submits: the row is locked by the upsert.
 * `floor` makes the sequence start at (or jump up to) that value, e.g. a "next PO number" setting.
 */
export async function nextCounter(tx: Tx | Db, key: string, floor = 1): Promise<number> {
  const rows = await tx.$queryRaw<{ value: number }[]>`
    INSERT INTO "Counter" ("key", "value") VALUES (${key}, ${floor})
    ON CONFLICT ("key") DO UPDATE SET "value" = GREATEST("Counter"."value" + 1, ${floor})
    RETURNING "value"`;
  return rows[0]!.value;
}

/** The last value handed out by a sequence (0 = none yet). */
export async function currentCounter(tx: Tx | Db, key: string): Promise<number> {
  const row = await tx.counter.findUnique({ where: { key } });
  return row?.value ?? 0;
}

/** Moves a sequence up to at least `value` (never down), e.g. past a number someone typed by hand. */
export async function raiseCounter(tx: Tx | Db, key: string, value: number): Promise<void> {
  await tx.$executeRaw`INSERT INTO "Counter" ("key", "value") VALUES (${key}, ${value})
    ON CONFLICT ("key") DO UPDATE SET "value" = GREATEST("Counter"."value", ${value})`;
}

/**
 * Locks a sequence's row until the transaction ends (making it at 0 if it's new) and returns its
 * value. Everyone who checks-then-uses numbers from this sequence queues here first, so two saves
 * can't both see a number as free.
 */
export async function lockCounter(tx: Tx, key: string): Promise<number> {
  const rows = await tx.$queryRaw<{ value: number }[]>`
    INSERT INTO "Counter" ("key", "value") VALUES (${key}, 0)
    ON CONFLICT ("key") DO UPDATE SET "value" = "Counter"."value"
    RETURNING "value"`;
  return rows[0]!.value;
}
