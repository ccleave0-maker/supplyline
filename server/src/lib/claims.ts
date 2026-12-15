import { randomUUID } from 'node:crypto';
import { db } from './db';
import { conflict } from './errors';

/**
 * The claim step of a check-then-change: `update` is a conditional updateMany whose `where`
 * holds the state the change starts from (e.g. `{ id, status: 'APPROVED' }`). The database
 * checks and changes the row in one step, so when two people act at once only one gets a
 * count of 1. Returns whether this call won.
 */
export async function claimed(update: PromiseLike<{ count: number }>): Promise<boolean> {
  return (await update).count > 0;
}

/** claimed(), but the loser gets a 409 with `message` (plain words the screen shows). */
export async function claimOrConflict(update: PromiseLike<{ count: number }>, message: string): Promise<void> {
  if (!(await claimed(update))) throw conflict(message);
}

/** How long a named lock is held at most: a holder that dies (or hangs) lets it go after this. */
const LEASE_MS = 120_000;
/** How long a second caller waits for the lock before giving up with a 409. */
const WAIT_MS = 60_000;

/**
 * Takes the lease on `key` if nobody holds it (or the last holder's lease has run out), in one statement:
 * when two callers try at once only one gets the row back. Uses the database clock, so every server agrees.
 */
async function takeLease(key: string, holder: string, leaseMs: number): Promise<boolean> {
  const rows = await db.$queryRaw<{ holder: string }[]>`
    INSERT INTO "NamedLease" ("key", "holder", "expiresAt") VALUES (${key}, ${holder}, now() + ${Math.round(leaseMs)}::int * interval '1 millisecond')
    ON CONFLICT ("key") DO UPDATE SET "holder" = EXCLUDED."holder", "expiresAt" = EXCLUDED."expiresAt"
    WHERE "NamedLease"."expiresAt" < now()
    RETURNING "holder"`;
  return rows.length > 0;
}

/**
 * Runs `fn` while holding a named lock. A second call with the same key waits for the first to finish
 * and then runs, so it sees what the first did. For check-then-send steps whose work happens outside a
 * transaction (emails, PDFs), e.g. "once a day" or "not twice in a row". `fn` uses `db` as usual.
 *
 * The lock is a lease row (NamedLease), not a held transaction, so no database connection is kept open
 * while `fn` runs or while a caller waits: a burst of callers on one key can't use up the connection
 * pool and stall the holder's own queries. A waiter checks again every so often; after `waitMs` it gets a
 * 409. A holder that dies lets the lease run out after `leaseMs`.
 */
export async function withNamedLock<T>(key: string, fn: () => Promise<T>, opts: { waitMs?: number; leaseMs?: number } = {}): Promise<T> {
  const { waitMs = WAIT_MS, leaseMs = LEASE_MS } = opts;
  const holder = randomUUID();
  const giveUpAt = Date.now() + waitMs;
  for (let pause = 20; !(await takeLease(key, holder, leaseMs)); pause = Math.min(pause * 2, 500)) {
    if (Date.now() >= giveUpAt) throw conflict('Someone else is doing this right now. Try again in a minute.');
    await new Promise((r) => setTimeout(r, pause + Math.random() * pause));
  }
  try {
    return await fn();
  } finally {
    // Only our own lease (if it ran out and someone else took it, theirs stays).
    await db.namedLease.deleteMany({ where: { key, holder } });
  }
}
