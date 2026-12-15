import { lockCounter } from './counters';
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

/**
 * Runs `fn` while holding a named lock (a Counter row, locked with lockCounter until `fn` ends).
 * A second call with the same key waits for the first to finish and then runs, so it sees what
 * the first did. For check-then-send steps whose work happens outside a transaction (emails,
 * PDFs), e.g. "once a day" or "not twice in a row". `fn` uses `db` as usual; it must not write
 * a row that another holder of this lock might be waiting on.
 */
export async function withNamedLock<T>(key: string, fn: () => Promise<T>, timeoutMs = 120_000): Promise<T> {
  return db.$transaction(
    async (tx) => {
      await lockCounter(tx, key);
      return fn();
    },
    { timeout: timeoutMs, maxWait: timeoutMs },
  );
}
