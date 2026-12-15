import {
  DRAFT_ROW_FIELDS,
  isBlankRow,
  newDraftRowId,
  type DraftChanges,
  type DraftConflict,
  type DraftNotesConflict,
  type DraftRow,
  type DraftRowContent,
  type LooseDraftRow,
} from '../models/order';
import { VOICE_TAG } from './voice-memory';

/*
 * Shared editing of draft order lists.
 *
 * Several people (or one person on two devices) can have the same draft open. Each row has a
 * stable id and a rev (the list version in which it last changed); the list has a version that
 * goes up on every saved change. Apps send only what they changed, with the version or row rev
 * they started from. The server merges:
 *   - rows only one person touched are taken as they are (others' new rows are kept);
 *   - a row two people changed is a conflict: the saved copy stays and both copies go back to the
 *     app so the person can pick ("keep mine" / "use theirs");
 *   - removing a row someone else changed meanwhile is a conflict too, never a silent delete.
 * Everything here is pure (no database), so the apps and the server share it and it is unit-tested.
 */

export type DraftContent = DraftRowContent;

export interface DraftEditorId {
  userId: string;
  name: string;
}

/** A removed row, kept for a while so a late change to it is a conflict, not a silent re-add. */
export interface DraftTombstone {
  id: string;
  /** The list version in which it was removed */
  rev: number;
  /** The row's rev just before it was removed */
  rowRev: number;
  byId: string;
  by: string;
  at: string;
  row: DraftContent;
}

/**
 * A row's typed content at an earlier rev. Kept for a while so that an older app's late change
 * can be compared with the copy it started from (see applyLegacySave).
 */
export interface DraftRowVersion {
  id: string;
  rev: number;
  c: DraftContent;
}

/** What an older app (whole-list saves) last sent, per sign-in session. */
export interface LegacyView {
  at: string;
  version: number;
  notes: string | null;
  /** key: the row id the app uses (null for rows it made, which have no id); id: the row on the server */
  rows: { key: string | null; id: string; rev: number; c: DraftContent }[];
}

export interface DraftState {
  rows: DraftRow[];
  version: number;
  notes: string | null;
  notesBy: string | null;
  notesById: string | null;
  notesAt: string | null;
  removed: DraftTombstone[];
  /** Earlier content of changed rows (newest last) */
  history?: DraftRowVersion[];
}

export interface DraftApplyResult {
  state: DraftState;
  changed: boolean;
  conflicts: DraftConflict[];
  notesConflict: DraftNotesConflict | null;
}

/** How many removed rows are remembered. */
export const DRAFT_TOMBSTONES_KEPT = 300;
/** How many earlier row contents are remembered. */
export const DRAFT_HISTORY_KEPT = 200;
/**
 * Older apps: when an older app sends no row revs at all (so it can't say what it had loaded),
 * rows someone else added or changed within this time are never removed by its first whole-list
 * save. See applyLegacySave.
 */
export const LEGACY_KEEP_MS = 12 * 60 * 60 * 1000;
/** Older apps: what an app last sent is used for this long. */
export const LEGACY_VIEW_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function contentOf(r: Partial<DraftContent>): DraftContent {
  return {
    description: r.description ?? '',
    quantity: r.quantity ?? '',
    uom: r.uom ?? '',
    costCode: r.costCode ?? '',
    orderedByInitials: r.orderedByInitials ?? '',
    requiredOnSite: r.requiredOnSite ?? '',
  };
}

export function sameContent(a: Partial<DraftContent>, b: Partial<DraftContent>): boolean {
  return DRAFT_ROW_FIELDS.every((f) => (a[f] ?? '') === (b[f] ?? ''));
}

/** Notes as stored: trimmed, empty = none. */
export const normNotes = (s: string | null | undefined): string | null => (s ?? '').trim() || null;

const revOf = (r: { rev?: number } | undefined) => r?.rev ?? 0;

/**
 * Rows as read from the database: every row gets an id. Rows saved before rows had ids get one
 * from their place in the list (the same every time the list is read, until it is next saved,
 * when the ids are written down).
 */
export function withRowIds(rows: LooseDraftRow[]): DraftRow[] {
  const seen = new Set<string>();
  return rows.map((r, i) => {
    let id = r.id || `legacy-${i + 1}`;
    if (seen.has(id)) id = `${id}-${i + 1}`;
    seen.add(id);
    return { ...r, id };
  });
}

/**
 * Puts `secondary` items that aren't in `primary` next to the item they followed in `secondary`.
 * The primary order wins; items only one side knows about keep their place.
 */
export function weave<T>(primary: T[], secondary: T[], idOf: (t: T) => string): T[] {
  const inPrimary = new Set(primary.map(idOf));
  const after = new Map<string | null, T[]>();
  let anchor: string | null = null;
  for (const s of secondary) {
    const id = idOf(s);
    if (inPrimary.has(id)) anchor = id;
    else after.set(anchor, [...(after.get(anchor) ?? []), s]);
  }
  const out: T[] = [...(after.get(null) ?? [])];
  for (const p of primary) out.push(p, ...(after.get(idOf(p)) ?? []));
  return out;
}

const sameOrder = (a: { id: string }[], b: { id: string }[]) => a.length === b.length && a.every((r, i) => r.id === b[i]!.id);

/**
 * The server side of a save from a current app: merges `changes` into the saved list.
 * Rows someone else changed since the app's base, which this save also changes, are conflicts:
 * the saved copy stays and the conflict is returned. Everything else merges.
 */
export function applyDraftChanges(state: DraftState, changes: DraftChanges, who: DraftEditorId, now: Date): DraftApplyResult {
  const version = state.version + 1;
  const at = now.toISOString();
  const stamp = (id: string, c: DraftContent): DraftRow => ({ id, ...c, lastEditedBy: who.name, editedById: who.userId, editedAt: at, rev: version });
  const rows = new Map(state.rows.map((r) => [r.id, r]));
  const tombs = new Map(state.removed.map((t) => [t.id, t]));
  const history = [...(state.history ?? [])];
  const added: DraftRow[] = [];
  const conflicts: DraftConflict[] = [];
  let changed = false;

  for (const up of changes.upsert ?? []) {
    const base = up.baseRev ?? changes.baseVersion;
    const c = contentOf(up);
    const cur = rows.get(up.id);
    if (!cur) {
      const t = tombs.get(up.id);
      if (t && t.rev > base) {
        conflicts.push({ id: up.id, kind: 'theyRemoved', mine: { id: up.id, ...c }, theirs: null, by: t.by });
        continue;
      }
      const row = stamp(up.id, c);
      rows.set(up.id, row);
      tombs.delete(up.id);
      added.push(row);
      changed = true;
    } else if (!sameContent(cur, c)) {
      if (revOf(cur) > base) {
        conflicts.push({ id: up.id, kind: 'bothChanged', mine: { ...cur, ...c }, theirs: cur, by: cur.lastEditedBy ?? null });
        continue;
      }
      history.push({ id: up.id, rev: revOf(cur), c: contentOf(cur) });
      rows.set(up.id, stamp(up.id, c));
      changed = true;
    }
  }

  for (const d of changes.delete ?? []) {
    const id = typeof d === 'string' ? d : d.id;
    const base = (typeof d === 'string' ? null : d.baseRev) ?? changes.baseVersion;
    const cur = rows.get(id);
    if (!cur || added.some((a) => a.id === id)) continue;
    if (revOf(cur) > base) {
      conflicts.push({ id, kind: 'youRemoved', mine: null, theirs: cur, by: cur.lastEditedBy ?? null });
      continue;
    }
    rows.delete(id);
    tombs.set(id, { id, rev: version, rowRev: revOf(cur), byId: who.userId, by: who.name, at, row: contentOf(cur) });
    changed = true;
  }

  // Saved order (minus removed rows), then new rows; the app's order wins for the rows it knows.
  const merged = [...state.rows.filter((r) => rows.has(r.id)).map((r) => rows.get(r.id)!), ...added];
  let list = merged;
  if (changes.order?.length) {
    const seen = new Set<string>();
    const primary = changes.order.filter((id) => rows.has(id) && !seen.has(id) && seen.add(id)).map((id) => rows.get(id)!);
    list = weave(primary, merged, (r) => r.id);
  }
  if (!sameOrder(list, merged)) changed = true; // a pure re-order is a change too

  let notes = state.notes;
  let notesMeta = { notesBy: state.notesBy, notesById: state.notesById, notesAt: state.notesAt };
  let notesConflict: DraftNotesConflict | null = null;
  if (changes.notes !== undefined) {
    const mine = normNotes(changes.notes);
    const cur = normNotes(state.notes);
    if (mine !== cur) {
      if (changes.notesBase !== undefined && normNotes(changes.notesBase) !== cur) {
        notesConflict = { mine, theirs: cur, by: state.notesBy };
      } else {
        notes = mine;
        notesMeta = { notesBy: who.name, notesById: who.userId, notesAt: at };
        changed = true;
      }
    }
  }

  if (!changed) return { state, changed: false, conflicts, notesConflict };
  return {
    state: {
      rows: list,
      version,
      notes,
      ...notesMeta,
      removed: [...tombs.values()].sort((a, b) => a.rev - b.rev).slice(-DRAFT_TOMBSTONES_KEPT),
      history: history.slice(-DRAFT_HISTORY_KEPT),
    },
    changed: true,
    conflicts,
    notesConflict,
  };
}

const recentlyBySomeoneElse = (byId: string | null | undefined, at: string | null | undefined, who: DraftEditorId, now: Date, keepMs: number) =>
  !!byId && byId !== who.userId && !!at && now.getTime() - Date.parse(at) < keepMs;

/**
 * The server side of a save from an older installed app, which sends the whole list as that
 * person sees it (it never takes in other people's rows while open). Rows it loaded from the
 * server come back with their id and rev (the list version in which the row last changed), so
 * the server can tell which copy of each row the app started from. Rule:
 *
 * - What the same sign-in session last sent (kept on the draft for 7 days) is the base: the
 *   difference between that and this save is what the person did. Their changes are merged like a
 *   current app's. Rows they never had are kept.
 * - For rows the app loaded, the copy it started from is found from the rev it sent (the current
 *   row, or earlier content kept in `history`). Only a real change by this person counts; an old
 *   copy is not a change, even when the same person changed the row elsewhere (one person on two
 *   devices).
 * - The app loaded the list no earlier than the highest rev it sends (its "load point"). A saved
 *   row the app didn't send is removed only if the app certainly had it: its rev is at or below
 *   the load point, or it is what this session last sent. Rows added or changed later, by anyone,
 *   are kept. An app that sends no revs at all (it only has rows it made, or rows from before rows
 *   had revs) removes rows as before, except rows someone else added or changed in the last 12 hours.
 * - The older app can't show a conflict, so nothing is overwritten: if the person changed a row
 *   that someone else also changed or removed, their version is added as a new row next to it;
 *   removing a row someone else changed meanwhile keeps the row.
 * - Notes: if someone else changed them too, both texts are kept.
 * A single person using one older app gets what they sent, as before.
 */
export function applyLegacySave(
  state: DraftState,
  input: { rows: LooseDraftRow[]; notes?: string | null },
  view: LegacyView | null,
  who: DraftEditorId,
  now: Date,
  opts: { keepMs?: number; viewTtlMs?: number } = {},
): DraftApplyResult & { view: LegacyView } {
  const keepMs = opts.keepMs ?? LEGACY_KEEP_MS;
  const fresh = view && now.getTime() - Date.parse(view.at) < (opts.viewTtlMs ?? LEGACY_VIEW_TTL_MS) ? view : null;
  const server = new Map(state.rows.map((r) => [r.id, r]));
  const tombs = new Map(state.removed.map((t) => [t.id, t]));
  const history = state.history ?? [];

  /** The row's content at that rev, if still known. */
  const contentAt = (id: string, rev: number): DraftContent | null => {
    const s = server.get(id);
    if (s && revOf(s) === rev) return contentOf(s);
    const h = history.find((h) => h.id === id && h.rev === rev);
    if (h) return h.c;
    const tb = tombs.get(id);
    return tb && tb.rowRev === rev ? tb.row : null;
  };
  /** The text is one the row has had (the app's copy may just be old). */
  const hadContent = (id: string, c: DraftContent): boolean => {
    const s = server.get(id);
    const tb = tombs.get(id);
    return (!!s && sameContent(s, c)) || (!!tb && sameContent(tb.row, c)) || history.some((h) => h.id === id && sameContent(h.c, c));
  };
  // The load point: the app loaded the list no earlier than the newest row it has.
  const revs = input.rows.filter((r) => r.id && r.rev != null).map((r) => Math.min(r.rev!, state.version));
  const loadPoint = revs.length ? Math.max(...revs) : null;

  type Target = { inc: LooseDraftRow; c: DraftContent; id: string | null; newId?: string; baseRev: number; baseC: DraftContent | null };
  const targets: (Target | undefined)[] = new Array(input.rows.length);
  const usedEntries = new Set<LegacyView['rows'][number]>();
  const usedServer = new Set<string>();
  const byKey = new Map((fresh?.rows ?? []).filter((e) => e.key).map((e) => [e.key!, e]));

  // Rows the app has an id for: rows it loaded from the server.
  input.rows.forEach((inc, i) => {
    if (!inc.id) return;
    const c = contentOf(inc);
    const e = byKey.get(inc.id);
    let t: Target;
    if (e && !usedEntries.has(e)) {
      usedEntries.add(e);
      t = { inc, c, id: e.id, baseRev: e.rev, baseC: e.c };
    } else if (server.has(inc.id)) {
      const s = server.get(inc.id)!;
      if (inc.rev != null) {
        // The rev it sent says which copy it started from.
        t = { inc, c, id: s.id, baseRev: inc.rev, baseC: contentAt(s.id, inc.rev) };
      } else {
        // No rev (loaded before rows had revs): the saved copy is what it started from, if no one else changed it since.
        const known = !s.editedById || s.editedById === who.userId;
        t = known ? { inc, c, id: s.id, baseRev: revOf(s), baseC: contentOf(s) } : { inc, c, id: s.id, baseRev: 0, baseC: null };
      }
    } else if (tombs.has(inc.id)) {
      t = { inc, c, id: inc.id, baseRev: inc.rev ?? 0, baseC: inc.rev != null ? contentAt(inc.id, inc.rev) : null };
    } else {
      t = { inc, c, id: null, newId: inc.id, baseRev: 0, baseC: null };
    }
    if (t.id) usedServer.add(t.id);
    targets[i] = t;
  });

  // Rows the app made (no id): match what it sent last time, same text first, then in order.
  const noId = input.rows.map((inc, i) => ({ inc, i })).filter((x) => !x.inc.id);
  // (Not rows already matched by id: the app may have reloaded the list since, and got the ids.)
  const candidates = (fresh?.rows ?? []).filter((e) => !e.key && !usedEntries.has(e) && !usedServer.has(e.id));
  const take = (x: { inc: LooseDraftRow; i: number }, e: LegacyView['rows'][number]) => {
    usedEntries.add(e);
    usedServer.add(e.id);
    targets[x.i] = { inc: x.inc, c: contentOf(x.inc), id: e.id, baseRev: e.rev, baseC: e.c };
  };
  for (const x of noId) {
    const e = candidates.find((e) => !usedEntries.has(e) && sameContent(e.c, x.inc));
    if (e) take(x, e);
  }
  const leftEntries = candidates.filter((e) => !usedEntries.has(e));
  for (const x of noId.filter((x) => !targets[x.i])) {
    const e = leftEntries.shift();
    if (e) take(x, e);
  }
  for (const x of noId.filter((x) => !targets[x.i])) {
    // No base (first save, or the app was open across a restart of what it last sent): the same
    // text as a saved row is that row, not a new one.
    const s = !fresh ? state.rows.find((r) => !usedServer.has(r.id) && sameContent(r, x.inc)) : undefined;
    if (s) {
      usedServer.add(s.id);
      targets[x.i] = { inc: x.inc, c: contentOf(x.inc), id: s.id, baseRev: revOf(s), baseC: contentOf(s) };
    } else targets[x.i] = { inc: x.inc, c: contentOf(x.inc), id: null, baseRev: 0, baseC: null };
  }

  const upsert: NonNullable<DraftChanges['upsert']> = [];
  const del: { id: string; baseRev: number }[] = [];
  const order: string[] = [];
  const NEW = -1; // rev filled in after the save
  const entries: LegacyView['rows'] = [];
  const fork = (t: Target, after: string | null) => {
    const id = newDraftRowId();
    upsert.push({ id, ...t.c });
    if (after) order.push(after);
    order.push(id);
    entries.push({ key: t.inc.id ?? null, id, rev: NEW, c: t.c });
  };
  for (const t of targets as Target[]) {
    if (!t.id) {
      const id = t.newId && !server.has(t.newId) && !tombs.has(t.newId) ? t.newId : newDraftRowId();
      upsert.push({ id, ...t.c });
      order.push(id);
      entries.push({ key: t.inc.id ?? null, id, rev: NEW, c: t.c });
      continue;
    }
    const s = server.get(t.id);
    // With the copy it started from unknown (too old to be kept), text the row never had is a change by this person.
    const changedHere = t.baseC ? !sameContent(t.c, t.baseC) : !hadContent(t.id, t.c);
    if (!s) {
      // Someone removed it. Kept only if this person changed it (their version, as a new row).
      if (changedHere) fork(t, null);
      else entries.push({ key: t.inc.id ?? null, id: t.id, rev: t.baseRev, c: t.c });
      continue;
    }
    if (!changedHere) {
      order.push(t.id);
      entries.push({ key: t.inc.id ?? null, id: t.id, rev: t.baseRev, c: t.c });
    } else if (sameContent(t.c, s)) {
      order.push(t.id);
      entries.push({ key: t.inc.id ?? null, id: t.id, rev: revOf(s), c: t.c });
    } else if (revOf(s) > t.baseRev || !t.baseC) {
      fork(t, t.id); // someone else changed it too: keep theirs, add this person's next to it
    } else {
      upsert.push({ id: t.id, ...t.c, baseRev: t.baseRev });
      order.push(t.id);
      entries.push({ key: t.inc.id ?? null, id: t.id, rev: NEW, c: t.c });
    }
  }

  // Saved rows the app didn't send: removed only if the app certainly had them (see above).
  const viewRev = new Map((fresh?.rows ?? []).filter((e) => !usedEntries.has(e)).map((e) => [e.id, e.rev]));
  for (const s of state.rows) {
    if (usedServer.has(s.id)) continue;
    const sentLast = viewRev.get(s.id);
    const remove =
      (sentLast != null && revOf(s) <= sentLast) ||
      (loadPoint != null && revOf(s) <= loadPoint) ||
      (!fresh && loadPoint == null && !recentlyBySomeoneElse(s.editedById, s.editedAt, who, now, keepMs));
    if (remove) del.push({ id: s.id, baseRev: revOf(s) });
  }

  // Notes
  const inc = normNotes(input.notes);
  const cur = normNotes(state.notes);
  let notes: string | null | undefined;
  if (input.notes !== undefined && inc !== cur) {
    if (fresh) {
      const base = normNotes(fresh.notes);
      if (inc === base) notes = undefined;
      else if (cur === base) notes = inc;
      else if (base && cur?.endsWith(base)) notes = normNotes(cur.slice(0, cur.length - base.length) + (inc ?? ''));
      else notes = inc && cur ? `${cur}\n\n${inc}` : (cur ?? inc);
    } else if (!recentlyBySomeoneElse(state.notesById, state.notesAt, who, now, keepMs)) {
      notes = inc;
    } else if (inc && !cur?.includes(inc)) {
      notes = cur ? `${cur}\n\n${inc}` : inc;
    }
  }

  const result = applyDraftChanges(
    state,
    { baseVersion: state.version, upsert, delete: del, order, ...(notes !== undefined ? { notes } : {}) },
    who,
    now,
  );
  const after = new Map(result.state.rows.map((r) => [r.id, r]));
  const newView: LegacyView = {
    at: now.toISOString(),
    version: result.state.version,
    notes: input.notes !== undefined ? inc : (fresh?.notes ?? cur),
    rows: entries.map((e) => (e.rev === NEW ? { ...e, rev: revOf(after.get(e.id)) } : e)),
  };
  return { ...result, conflicts: [], notesConflict: null, view: newView };
}

// ── The app side ────────────────────────────────────────────────────────────

/** The last copy of the list the app had from the server; local edits are made on it. */
export interface DraftSync {
  base: DraftRow[];
  version: number;
  notes: string | null;
}

/**
 * What changed in the editor since the last copy from the server, ready to save.
 * Rows in `hold` (waiting for the person to settle a conflict) are left out. Null = nothing to save.
 */
export function draftChangesSince(sync: DraftSync, local: DraftRow[], localNotes: string | null, hold: { rows?: Set<string>; notes?: boolean } = {}): DraftChanges | null {
  const base = new Map(sync.base.map((r) => [r.id, r]));
  const localIds = new Set(local.map((r) => r.id));
  const upsert: NonNullable<DraftChanges['upsert']> = [];
  const del: { id: string; baseRev: number }[] = [];
  for (const r of local) {
    if (hold.rows?.has(r.id)) continue;
    const b = base.get(r.id);
    if (!b) {
      if (!isBlankRow(r)) upsert.push({ id: r.id, ...contentOf(r), baseRev: null });
    } else if (!sameContent(r, b)) upsert.push({ id: r.id, ...contentOf(r), baseRev: revOf(b) });
  }
  for (const b of sync.base) if (!localIds.has(b.id) && !hold.rows?.has(b.id)) del.push({ id: b.id, baseRev: revOf(b) });
  const order = local.filter((r) => base.has(r.id) || upsert.some((u) => u.id === r.id)).map((r) => r.id);
  const reordered = !sameOrder(
    order.filter((id) => base.has(id)).map((id) => ({ id })),
    sync.base.filter((b) => localIds.has(b.id)),
  );
  const notesChanged = !hold.notes && normNotes(localNotes) !== normNotes(sync.notes);
  if (!upsert.length && !del.length && !reordered && !notesChanged) return null;
  return {
    baseVersion: sync.version,
    upsert,
    delete: del,
    order,
    ...(notesChanged ? { notes: normNotes(localNotes), notesBase: sync.notes } : {}),
  };
}

/**
 * Conflicts on lines the person has since removed are settled by that removal: they are dropped,
 * so the removal is saved (against the saved copy's rev) instead of waiting for a choice forever.
 * Returns the same object when nothing changes.
 */
export function dropRemovedConflicts(conflicts: Record<string, DraftConflict>, local: { id: string }[]): Record<string, DraftConflict> {
  const ids = new Set(local.map((r) => r.id));
  if (Object.keys(conflicts).every((id) => ids.has(id))) return conflicts;
  return Object.fromEntries(Object.entries(conflicts).filter(([id]) => ids.has(id)));
}

export interface DraftRebase {
  rows: DraftRow[];
  notes: string | null;
  sync: DraftSync;
  /** Conflicts still to settle, by row id */
  conflicts: Record<string, DraftConflict>;
  notesConflict: DraftNotesConflict | null;
  /** Someone else's change came in (new, changed or removed rows, or notes) */
  fromOthers: boolean;
}

/**
 * The app side of a merge: takes a newer copy of the list from the server (after a save, or because
 * someone else saved) into the open editor. Rows the person has unsaved edits in are never touched;
 * other people's new rows go where they are on the server, their changes and removals come in, and
 * a row both changed becomes a conflict for the person to settle.
 */
export function rebaseDraft(input: {
  local: DraftRow[];
  localNotes: string | null;
  sync: DraftSync;
  server: { rows: DraftRow[]; version: number; notes: string | null; notesBy?: string | null };
  /** The save the server just answered, if any (to recognise this person's own changes) */
  sent?: DraftChanges | null;
  /**
   * A save whose answer never came (timeout, flaky network): the server may or may not have applied
   * it. Its new and changed rows and notes, if saved, are this person's own, not someone else's.
   */
  unanswered?: DraftChanges | null;
  /** Conflicts the server reported for that save */
  serverConflicts?: DraftConflict[];
  serverNotesConflict?: DraftNotesConflict | null;
  /** Conflicts already showing */
  conflicts?: Record<string, DraftConflict>;
  notesConflict?: DraftNotesConflict | null;
}): DraftRebase {
  const { local, sync, server, sent } = input;
  if (server.version < sync.version) {
    // An older copy than the one the editor has (answers can arrive out of order): ignore it.
    return { rows: local, notes: input.localNotes, sync, conflicts: { ...(input.conflicts ?? {}) }, notesConflict: input.notesConflict ?? null, fromOthers: false };
  }
  const base = new Map(sync.base.map((r) => [r.id, r]));
  const srv = new Map(server.rows.map((r) => [r.id, r]));
  const sentUp = new Map([...(input.unanswered?.upsert ?? []), ...(sent?.upsert ?? [])].map((u) => [u.id, u]));
  const sentDel = new Set((sent?.delete ?? []).map((d) => (typeof d === 'string' ? d : d.id)));
  const conflicts: Record<string, DraftConflict> = {};
  let fromOthers = false;
  const out: DraftRow[] = [];
  const localIds = new Set(local.map((r) => r.id));

  for (const l of local) {
    const b = base.get(l.id);
    const s = srv.get(l.id);
    const held = input.conflicts?.[l.id];
    if (s) {
      if (held) {
        // Still waiting for the person: keep their row, show the latest saved copy.
        out.push(l);
        conflicts[l.id] = { ...held, theirs: s, by: s.lastEditedBy ?? held.by };
      } else if (sameContent(l, s)) out.push({ ...s });
      else if (!b) out.push(l); // their new row was saved; they've typed more since
      else if (sameContent(l, b)) {
        const ownSave = sentUp.has(l.id) && sameContent(s, sentUp.get(l.id)!);
        if (ownSave) out.push(l); // what was sent is saved, but the person has changed it back since
        else {
          if (revOf(s) !== revOf(b)) fromOthers = true;
          out.push({ ...s });
        }
      } else if (revOf(s) === revOf(b) || (sentUp.has(l.id) && sameContent(s, sentUp.get(l.id)!))) out.push(l);
      else {
        out.push(l);
        conflicts[l.id] = { id: l.id, kind: 'bothChanged', mine: l, theirs: s, by: s.lastEditedBy ?? null };
      }
    } else if (held) {
      if (held.kind === 'youRemoved') continue; // they wanted it gone, and now it is
      out.push(l);
      conflicts[l.id] = { ...held, kind: 'theyRemoved', mine: l, theirs: null };
    } else if (!b) out.push(l); // not saved yet
    else if (sameContent(l, b) && !sentUp.has(l.id)) fromOthers = true; // someone removed it; nothing of theirs is lost
    else {
      out.push(l);
      conflicts[l.id] = { id: l.id, kind: 'theyRemoved', mine: l, theirs: null, by: null };
    }
  }

  // Saved rows the editor doesn't have: someone else's new rows, or rows this person removed.
  const toAdd: DraftRow[] = [];
  for (const s of server.rows) {
    if (localIds.has(s.id)) continue;
    const b = base.get(s.id);
    if (!b) {
      toAdd.push(s);
      fromOthers = true;
    } else if (sentDel.has(s.id) || revOf(s) !== revOf(b)) {
      // They removed it, but it was kept: someone else changed it meanwhile.
      toAdd.push(s);
      conflicts[s.id] = { id: s.id, kind: 'youRemoved', mine: null, theirs: s, by: s.lastEditedBy ?? null };
    }
    // else: removed here and not saved yet; stays removed.
  }
  const rows = toAdd.length ? weave(out, server.rows.filter((s) => localIds.has(s.id) || toAdd.includes(s)), (r) => r.id) : out;

  for (const c of input.serverConflicts ?? []) {
    if (c.kind === 'theyRemoved' && !rows.some((r) => r.id === c.id)) continue;
    conflicts[c.id] = { ...c, mine: c.kind === 'youRemoved' ? null : (rows.find((r) => r.id === c.id) ?? c.mine) };
  }

  // Notes
  const ln = normNotes(input.localNotes);
  const bn = normNotes(sync.notes);
  const sn = normNotes(server.notes);
  let notes: string | null = input.localNotes;
  let notesConflict: DraftNotesConflict | null = input.notesConflict ? { ...input.notesConflict, theirs: sn, by: server.notesBy ?? input.notesConflict.by } : null;
  const sentNotes =
    sent && sent.notes !== undefined ? normNotes(sent.notes) : input.unanswered && input.unanswered.notes !== undefined ? normNotes(input.unanswered.notes) : undefined;
  if (!notesConflict) {
    if (ln === bn) {
      // Not changed here: take theirs (but never retype what the person has, e.g. a trailing space).
      if (sn !== bn) {
        if (sentNotes !== sn) fromOthers = true;
        notes = sn;
      }
    } else if (sn === ln || sn === bn || sentNotes === sn) {
      // Clean, or the person's newer text is still to be saved.
    } else notesConflict = { mine: ln, theirs: sn, by: server.notesBy ?? null };
  }
  if (input.serverNotesConflict) notesConflict = { ...input.serverNotesConflict, mine: ln };

  return { rows, notes, sync: { base: server.rows, version: server.version, notes: server.notes }, conflicts, notesConflict, fromOthers };
}

/** "Mike" from "Mike Smith" — conflicts and presence use first names. */
export const firstName = (name: string | null | undefined): string => (name ?? '').trim().split(/\s+/)[0] || 'Someone';

// ── Voice fill on a shared list ─────────────────────────────────────────────

/** A voice fill's changes to the list, so Undo can take back exactly those (and nothing else). */
export interface DraftVoiceEdit {
  /** Changed and removed rows as they were before, by id */
  before: Record<string, DraftRow>;
  /** The row order before the voice fill (ids) */
  beforeOrder: string[];
  /** Changed and added rows as the voice fill left them, by id */
  after: Record<string, DraftRow>;
  added: string[];
  removed: string[];
}

type VoiceRowOp<V> = { op: 'add' | 'update' | 'remove'; index?: number; values?: V };

/**
 * Applies a voice fill's row changes. The AI numbered the rows as they were when the person spoke
 * (`ids`, in that order); the list may have changed since (other people's lines come in while the
 * AI works), so changes go to rows by id, never by position.
 */
export function applyVoiceOps<V>(
  rows: DraftRow[],
  ids: string[],
  ops: VoiceRowOp<V>[],
  update: (row: DraftRow, values: V) => DraftRow,
  make: (values: V) => DraftRow,
): { rows: DraftRow[]; edit: DraftVoiceEdit } {
  const edit: DraftVoiceEdit = { before: {}, beforeOrder: rows.map((r) => r.id), after: {}, added: [], removed: [] };
  let next = [...rows];
  for (const op of ops) {
    const id = op.index != null ? ids[op.index] : undefined;
    const i = id ? next.findIndex((r) => r.id === id) : -1;
    if (op.op === 'update' && i >= 0 && op.values) {
      edit.before[id!] ??= next[i]!;
      next[i] = update(next[i]!, op.values);
      edit.after[id!] = next[i]!;
    } else if (op.op === 'remove' && i >= 0) {
      edit.before[id!] ??= next[i]!;
      delete edit.after[id!];
      edit.removed.push(id!);
      next = next.filter((r) => r.id !== id);
    }
  }
  for (const op of ops) {
    if (op.op !== 'add' || !op.values) continue;
    const row = make(op.values);
    next.push(row);
    edit.added.push(row.id);
    edit.after[row.id] = row;
  }
  return { rows: next, edit };
}

/**
 * Undo of a voice fill: takes back only what it did. Lines it added are removed and lines it
 * changed go back to how they were, unless they have been changed again since (by this person or
 * anyone else); lines it removed come back in their place. Everything else, such as lines other
 * people added meanwhile, stays as it is.
 */
export function undoVoiceOps(rows: DraftRow[], edit: DraftVoiceEdit): DraftRow[] {
  const added = new Set(edit.added);
  const removed = new Set(edit.removed);
  const untouchedSince = (r: DraftRow) => !!edit.after[r.id] && sameContent(r, edit.after[r.id]!);
  const kept = rows
    .filter((r) => !(added.has(r.id) && untouchedSince(r)))
    .map((r) => (edit.before[r.id] && !removed.has(r.id) && untouchedSince(r) ? withMarksOf(edit.before[r.id]!, { ...r, ...contentOf(edit.before[r.id]!) }) : r));
  const have = new Map(kept.map((r) => [r.id, r]));
  const back = edit.removed.filter((id) => !have.has(id));
  if (!back.length) return kept;
  const was = edit.beforeOrder.filter((id) => have.has(id) || back.includes(id)).map((id) => have.get(id) ?? edit.before[id]!);
  return weave(kept, was, (r) => r.id);
}

// ── Voice memory on a shared list ───────────────────────────────────────────
//
// A voice fill marks the fields it filled on each row (VOICE_TAG, see voice-memory.ts; in memory
// only, never saved), so a later fix by the person can be learned. On a shared list the marks
// follow rows by id, never by position, and only this person's own saved text is ever learned.

type VoiceMarks = Record<string, string>;
const marksOf = (r: object): VoiceMarks | undefined => (r as { [VOICE_TAG]?: VoiceMarks })[VOICE_TAG];
const fieldText = (r: object, k: string) => String((r as Record<string, unknown>)[k] ?? '').trim();

/** `to` with the voice marks `from` has (none if `from` has none). */
function withMarksOf<R extends object>(from: object, to: R): R {
  const { [VOICE_TAG]: _drop, ...rest } = to as R & { [VOICE_TAG]?: VoiceMarks };
  void _drop;
  const marks = marksOf(from);
  return (marks ? { ...rest, [VOICE_TAG]: marks } : rest) as R;
}

/**
 * Keeps the voice marks on the rows after a merge (others' changes coming in, or the answer to a
 * save), by row id: copies taken from the server have none. A field whose text changed in the merge
 * loses its mark: that is someone else's text now, so a later edit of it is no fix of what voice heard.
 */
export function carryVoiceMarks(prev: DraftRow[], next: DraftRow[]): DraftRow[] {
  const was = new Map(prev.filter((r) => marksOf(r)).map((r) => [r.id, r]));
  if (!was.size) return next;
  return next.map((r) => {
    const p = was.get(r.id);
    if (!p || marksOf(r)) return r;
    const kept = Object.entries(marksOf(p)!).filter(([k]) => fieldText(r, k) === fieldText(p, k));
    return kept.length ? { ...r, [VOICE_TAG]: Object.fromEntries(kept) } : r;
  });
}

/**
 * The rows voice memory learns from: this person's own saved rows that voice filled in, as saved
 * (the server's copy, last changed by them) with the voice marks from the editor. Text that only
 * the editor has (not saved yet) and rows merged in from others never count. A row someone else
 * changed since keeps the copy this person last saved (`prev`); rows no longer on the list drop out.
 */
export function ownVoiceRows(prev: DraftRow[], saved: DraftRow[], local: DraftRow[], userId: string): DraftRow[] {
  const editor = new Map(local.filter((r) => marksOf(r)).map((r) => [r.id, r]));
  const before = new Map(prev.map((r) => [r.id, r]));
  const out: DraftRow[] = [];
  for (const s of saved) {
    if (s.editedById === userId) {
      const l = editor.get(s.id);
      if (l) out.push(withMarksOf(l, { ...s }));
    } else {
      const p = before.get(s.id);
      if (p) out.push(p);
    }
  }
  return out;
}
