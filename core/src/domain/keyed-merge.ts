/*
 * Three-way merge for small whole-list editors (job budget, holdback overrides, …).
 *
 * The screen sends the list as it loaded it (`base`) and the list as the person left it (`mine`).
 * The server reads what is saved now (`current`) and applies only what this person changed:
 *   - rows they didn't touch are left as they are now (someone else's new or changed rows stay);
 *   - a row they changed or added is written, unless someone else changed it differently meanwhile;
 *   - a row they removed is removed, unless someone else changed it meanwhile.
 * A row both changed differently is a conflict: nothing is saved and the person reloads.
 * The same idea as draft-merge.ts, without row ids or revs, for lists keyed by a natural key.
 * Pure (no database), so it is unit-tested and shared.
 */

export interface KeyedMerge<T> {
  /** Rows to write (add or change), as this person left them */
  upsert: T[];
  /** Keys of rows to remove */
  remove: string[];
  /** Keys both this person and someone else changed differently */
  conflicts: string[];
}

export function mergeKeyed<T>(base: readonly T[], mine: readonly T[], current: readonly T[], keyOf: (r: T) => string, same: (a: T, b: T) => boolean): KeyedMerge<T> {
  const index = (rows: readonly T[]) => {
    const m = new Map<string, T>();
    for (const r of rows) if (!m.has(keyOf(r))) m.set(keyOf(r), r);
    return m;
  };
  const b = index(base);
  const m = index(mine);
  const c = index(current);
  const out: KeyedMerge<T> = { upsert: [], remove: [], conflicts: [] };
  for (const key of new Set([...b.keys(), ...m.keys()])) {
    const was = b.get(key);
    const want = m.get(key);
    const now = c.get(key);
    if (want !== undefined) {
      if (was !== undefined && same(was, want)) continue; // not changed here
      if (now !== undefined && same(now, want)) continue; // already saved like this
      // Someone else added or changed it differently meanwhile. (If they removed it, this person's
      // change puts it back: not a conflict.)
      if (now !== undefined && (was === undefined || !same(now, was))) out.conflicts.push(key);
      else out.upsert.push(want);
    } else if (was !== undefined) {
      if (now === undefined) continue; // already gone
      if (same(now, was)) out.remove.push(key);
      else out.conflicts.push(key);
    }
  }
  return out;
}

/** The same three-way rule for one value (e.g. a default %): what to save, or a conflict. */
export function mergeValue<T>(base: T, mine: T, current: T, same: (a: T, b: T) => boolean = Object.is): { value: T; conflict: boolean } {
  if (same(base, mine)) return { value: current, conflict: false };
  if (same(current, base) || same(current, mine)) return { value: mine, conflict: false };
  return { value: current, conflict: true };
}
