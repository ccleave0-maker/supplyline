import { describe, expect, it } from 'vitest';
import type { DraftRow } from '../models/order';
import {
  applyDraftChanges,
  applyLegacySave,
  applyVoiceOps,
  carryVoiceMarks,
  draftChangesSince,
  dropRemovedConflicts,
  DRAFT_HISTORY_KEPT,
  ownVoiceRows,
  rebaseDraft,
  undoVoiceOps,
  weave,
  withRowIds,
  type DraftState,
  type DraftSync,
} from './draft-merge';
import { tagVoiceChanges, untagVoiceRows, VOICE_TAG, voiceCorrections } from './voice-memory';

const mike = { userId: 'u-mike', name: 'Mike Brown' };
const sue = { userId: 'u-sue', name: 'Sue Lee' };
const t0 = new Date('2026-12-14T10:00:00Z');
const later = (min: number) => new Date(t0.getTime() + min * 60_000);

const row = (id: string, description: string, quantity = '1', extra: Partial<DraftRow> = {}): DraftRow => ({
  id,
  description,
  quantity,
  uom: 'EA',
  costCode: '',
  orderedByInitials: 'MB',
  requiredOnSite: '',
  ...extra,
});
const empty = (): DraftState => ({ rows: [], version: 0, notes: null, notesBy: null, notesById: null, notesAt: null, removed: [] });
const texts = (s: { rows: DraftRow[] }) => s.rows.map((r) => r.description);
const lines = (s: { rows: DraftRow[] }) => s.rows.map((r) => `${r.description}:${r.quantity}`);
const ann = { userId: 'u-ann', name: 'Ann Smith' };
const bob = { userId: 'u-bob', name: 'Bob King' };

describe('applyDraftChanges (server merge)', () => {
  it('keeps both people’s new rows when they save from the same version', () => {
    const a = applyDraftChanges(empty(), { baseVersion: 0, upsert: [row('a', 'Rebar')], delete: [] }, mike, t0);
    const b = applyDraftChanges(a.state, { baseVersion: 0, upsert: [row('b', 'Tie wire')], delete: [] }, sue, later(1));
    expect(texts(b.state)).toEqual(['Rebar', 'Tie wire']);
    expect(b.state.version).toBe(2);
    expect(b.conflicts).toEqual([]);
    expect(b.state.rows[1]).toMatchObject({ lastEditedBy: 'Sue Lee', editedById: 'u-sue', rev: 2 });
  });

  it('a row both changed is a conflict: the saved copy stays and both copies come back', () => {
    const a = applyDraftChanges(empty(), { baseVersion: 0, upsert: [row('a', 'Rebar')], delete: [] }, mike, t0).state;
    const m = applyDraftChanges(a, { baseVersion: 1, upsert: [{ ...row('a', 'Rebar 15M'), baseRev: 1 }], delete: [] }, mike, later(1)).state;
    const s = applyDraftChanges(m, { baseVersion: 1, upsert: [{ ...row('a', 'Rebar 20M'), baseRev: 1 }], delete: [] }, sue, later(2));
    expect(s.changed).toBe(false);
    expect(s.state.version).toBe(2);
    expect(texts(s.state)).toEqual(['Rebar 15M']);
    expect(s.conflicts).toEqual([expect.objectContaining({ id: 'a', kind: 'bothChanged', by: 'Mike Brown', theirs: expect.objectContaining({ description: 'Rebar 15M' }), mine: expect.objectContaining({ description: 'Rebar 20M' }) })]);
  });

  it('removing a row someone else changed meanwhile is a conflict, not a silent delete', () => {
    const a = applyDraftChanges(empty(), { baseVersion: 0, upsert: [row('a', 'Rebar')], delete: [] }, mike, t0).state;
    const m = applyDraftChanges(a, { baseVersion: 1, upsert: [{ ...row('a', 'Rebar 15M'), baseRev: 1 }], delete: [] }, mike, later(1)).state;
    const s = applyDraftChanges(m, { baseVersion: 1, upsert: [], delete: [{ id: 'a', baseRev: 1 }] }, sue, later(2));
    expect(texts(s.state)).toEqual(['Rebar 15M']);
    expect(s.conflicts[0]).toMatchObject({ id: 'a', kind: 'youRemoved', mine: null });
  });

  it('changing a row someone else removed is a conflict', () => {
    const a = applyDraftChanges(empty(), { baseVersion: 0, upsert: [row('a', 'Rebar')], delete: [] }, mike, t0).state;
    const m = applyDraftChanges(a, { baseVersion: 1, upsert: [], delete: ['a'] }, mike, later(1)).state;
    const s = applyDraftChanges(m, { baseVersion: 1, upsert: [{ ...row('a', 'Rebar 20M'), baseRev: 1 }], delete: [] }, sue, later(2));
    expect(s.state.rows).toEqual([]);
    expect(s.conflicts[0]).toMatchObject({ id: 'a', kind: 'theyRemoved', by: 'Mike Brown' });
  });

  it('notes follow the same rule', () => {
    const a = applyDraftChanges(empty(), { baseVersion: 0, upsert: [], delete: [], notes: 'Deliver to gate 2', notesBase: null }, mike, t0).state;
    expect(a.notesBy).toBe('Mike Brown');
    const s = applyDraftChanges(a, { baseVersion: 0, upsert: [], delete: [], notes: 'Call before', notesBase: null }, sue, later(1));
    expect(s.state.notes).toBe('Deliver to gate 2');
    expect(s.notesConflict).toEqual({ mine: 'Call before', theirs: 'Deliver to gate 2', by: 'Mike Brown' });
    const ok = applyDraftChanges(a, { baseVersion: 1, upsert: [], delete: [], notes: 'Deliver to gate 2. Call before', notesBase: 'Deliver to gate 2' }, sue, later(1));
    expect(ok.state.notes).toBe('Deliver to gate 2. Call before');
  });

  it('nothing changed: no new version', () => {
    const a = applyDraftChanges(empty(), { baseVersion: 0, upsert: [row('a', 'Rebar')], delete: [] }, mike, t0).state;
    const s = applyDraftChanges(a, { baseVersion: 1, upsert: [{ ...row('a', 'Rebar'), baseRev: 1 }], delete: [], order: ['a'] }, mike, later(1));
    expect(s.changed).toBe(false);
    expect(s.state.version).toBe(1);
  });

  it('the app’s order wins for its rows; rows it doesn’t know keep their place', () => {
    expect(weave([{ id: 'b' }, { id: 'a' }], [{ id: 'a' }, { id: 'x' }, { id: 'b' }], (r) => r.id).map((r) => r.id)).toEqual(['b', 'a', 'x']);
    expect(weave([{ id: 'a' }], [{ id: 'x' }, { id: 'a' }], (r) => r.id).map((r) => r.id)).toEqual(['x', 'a']);
  });
});

describe('withRowIds', () => {
  it('gives rows saved before rows had ids the same id every time', () => {
    const old = [{ description: 'Rebar' }, { description: 'Wire' }] as never[];
    expect(withRowIds(old).map((r) => r.id)).toEqual(['legacy-1', 'legacy-2']);
    expect(withRowIds(old).map((r) => r.id)).toEqual(['legacy-1', 'legacy-2']);
    expect(withRowIds([{ id: 'a' }, { id: 'a' }] as never[]).map((r) => r.id)).toEqual(['a', 'a-2']);
  });
});

describe('applyLegacySave (older apps send the whole list)', () => {
  const strip = (r: DraftRow) => ({ ...r, id: undefined, rev: undefined });

  it('a single person gets exactly what they sent, as before', () => {
    let s = empty();
    const one = applyLegacySave(s, { rows: [strip(row('', 'Rebar')), strip(row('', 'Wire'))], notes: 'Gate 2' }, null, mike, t0);
    s = one.state;
    expect(texts(s)).toEqual(['Rebar', 'Wire']);
    expect(s.notes).toBe('Gate 2');
    // Edit one, remove one, add one, all in one save (the old app never had ids for its own rows).
    const two = applyLegacySave(s, { rows: [strip(row('', 'Rebar 15M')), strip(row('', 'Nails'))], notes: null }, one.view, mike, later(1));
    expect(texts(two.state)).toEqual(['Rebar 15M', 'Nails']);
    expect(two.state.notes).toBeNull();
    // With no record of the last save (first save of a session), still exactly what was sent.
    const three = applyLegacySave(two.state, { rows: [strip(row('', 'Nails'))] }, null, mike, later(2));
    expect(texts(three.state)).toEqual(['Nails']);
  });

  it('doesn’t remove rows someone else added since the old app loaded', () => {
    // The old app loaded the list (with ids, as the server sends them) when it had one row.
    const start = applyDraftChanges(empty(), { baseVersion: 0, upsert: [row('a', 'Rebar')], delete: [] }, mike, t0).state;
    const loaded = start.rows.map((r) => ({ ...r }));
    // Sue (current app) adds a row.
    const withSue = applyDraftChanges(start, { baseVersion: 1, upsert: [row('s', 'Sue’s plywood')], delete: [] }, sue, later(1)).state;
    // Mike's old app saves its view: his row changed, plus a new one, and no Sue row.
    const first = applyLegacySave(withSue, { rows: [{ ...loaded[0]!, quantity: '5' }, strip(row('', 'Mike’s nails'))] }, null, mike, later(2));
    expect(texts(first.state)).toEqual(['Rebar', 'Sue’s plywood', 'Mike’s nails']);
    expect(first.state.rows[0]!.quantity).toBe('5');
    // And it keeps working on later saves (the server remembers what that app last sent).
    const second = applyLegacySave(first.state, { rows: [{ ...loaded[0]!, quantity: '6' }, strip(row('', 'Mike’s nails'))] }, first.view, mike, later(3));
    expect(texts(second.state)).toEqual(['Rebar', 'Sue’s plywood', 'Mike’s nails']);
    expect(second.state.rows[0]!.quantity).toBe('6');
    // Removing his own row still works.
    const third = applyLegacySave(second.state, { rows: [{ ...loaded[0]!, quantity: '6' }] }, second.view, mike, later(4));
    expect(texts(third.state)).toEqual(['Rebar', 'Sue’s plywood']);
  });

  it('a row the old app changed that someone else also changed: both versions are kept', () => {
    const start = applyDraftChanges(empty(), { baseVersion: 0, upsert: [row('a', 'Rebar')], delete: [] }, mike, t0).state;
    const loaded = { ...start.rows[0]! };
    const sueEdit = applyDraftChanges(start, { baseVersion: 1, upsert: [{ ...row('a', 'Rebar 20M'), baseRev: 1 }], delete: [] }, sue, later(1)).state;
    const first = applyLegacySave(sueEdit, { rows: [loaded] }, null, mike, later(2));
    expect(texts(first.state)).toEqual(['Rebar 20M']); // he didn't change it: Sue's stands
    const second = applyLegacySave(first.state, { rows: [{ ...loaded, description: 'Rebar 15M' }] }, first.view, mike, later(3));
    expect(texts(second.state)).toEqual(['Rebar 20M', 'Rebar 15M']);
    // Typing more changes his copy, not Sue's, and makes no more copies.
    const third = applyLegacySave(second.state, { rows: [{ ...loaded, description: 'Rebar 15M x 6m' }] }, second.view, mike, later(4));
    expect(texts(third.state)).toEqual(['Rebar 20M', 'Rebar 15M x 6m']);
  });

  it('old rows someone else made long ago can still be removed by an old app', () => {
    const start = applyDraftChanges(empty(), { baseVersion: 0, upsert: [row('s', 'Sue’s old line')], delete: [] }, sue, t0).state;
    const r = applyLegacySave(start, { rows: [] }, null, mike, later(13 * 60));
    expect(r.state.rows).toEqual([]);
  });

  it('one person on an older phone and the web: the phone’s first save keeps their own web work', () => {
    const start = applyDraftChanges(empty(), { baseVersion: 0, upsert: [row('a', 'Rebar', '5')], delete: [] }, ann, t0).state;
    const phone = start.rows.map((r) => ({ ...r })); // the older phone app opens the list
    // On the web Ann changes the quantity and adds a line.
    const web = applyDraftChanges(start, { baseVersion: 1, upsert: [{ ...row('a', 'Rebar', '50'), baseRev: 1 }, row('w', 'Web line')], delete: [] }, ann, later(1)).state;
    // Back on the phone she adds a line: its first save, with the old copy of Rebar.
    const r = applyLegacySave(web, { rows: [...phone, strip(row('', 'Phone line'))] }, null, ann, later(2));
    expect(lines(r.state)).toEqual(['Rebar:50', 'Web line:1', 'Phone line:1']);
    // The phone's next save (it still shows Rebar 5) changes nothing of hers either.
    const r2 = applyLegacySave(r.state, { rows: [...phone, strip(row('', 'Phone line', '2'))] }, r.view, ann, later(3));
    expect(lines(r2.state)).toEqual(['Rebar:50', 'Web line:1', 'Phone line:2']);
  });

  it('an older app’s edit of a row someone else changed after it loaded is kept as a new line, even on its first save', () => {
    const start = applyDraftChanges(empty(), { baseVersion: 0, upsert: [row('a', 'Rebar', '5')], delete: [] }, bob, t0).state;
    const loaded = { ...start.rows[0]! };
    const bob6 = applyDraftChanges(start, { baseVersion: 1, upsert: [{ ...row('a', 'Rebar', '6'), baseRev: 1 }], delete: [] }, bob, later(1)).state;
    expect(bob6.history).toEqual([{ id: 'a', rev: 1, c: expect.objectContaining({ quantity: '5' }) }]);
    const r = applyLegacySave(bob6, { rows: [{ ...loaded, quantity: '99' }] }, null, ann, later(2));
    expect(r.changed).toBe(true);
    expect(lines(r.state)).toEqual(['Rebar:6', 'Rebar:99']);
    // When the copy it started from is no longer known, a text the row never had still counts as a change.
    const forgotten = { ...bob6, history: [] };
    expect(lines(applyLegacySave(forgotten, { rows: [{ ...loaded, quantity: '99' }] }, null, ann, later(2)).state)).toEqual(['Rebar:6', 'Rebar:99']);
    // ...but an old copy it simply hasn't refreshed is not.
    expect(lines(applyLegacySave(bob6, { rows: [loaded] }, null, ann, later(2)).state)).toEqual(['Rebar:6']);
  });

  it('earlier row content is remembered for a while', () => {
    let st = applyDraftChanges(empty(), { baseVersion: 0, upsert: [row('a', 'Rebar', '0')], delete: [] }, bob, t0).state;
    for (let i = 1; i <= DRAFT_HISTORY_KEPT + 5; i++) {
      st = applyDraftChanges(st, { baseVersion: st.version, upsert: [{ ...row('a', 'Rebar', String(i)), baseRev: st.version }], delete: [] }, bob, later(i)).state;
    }
    expect(st.history).toHaveLength(DRAFT_HISTORY_KEPT);
    expect(st.history!.at(-1)).toMatchObject({ id: 'a', rev: st.version - 1 });
  });

  it('a first save long after the older app opened the list keeps rows others added since', () => {
    const start = applyDraftChanges(empty(), { baseVersion: 0, upsert: [row('a', 'Rebar')], delete: [] }, ann, t0).state;
    const loaded = start.rows.map((r) => ({ ...r })); // opened at 7:00
    const withBob = applyDraftChanges(start, { baseVersion: 1, upsert: [row('b', 'Bob line')], delete: [] }, bob, later(10)).state;
    const r = applyLegacySave(withBob, { rows: [...loaded, strip(row('', 'Ann line'))] }, null, ann, later(13 * 60 + 10));
    expect(texts(r.state)).toEqual(['Rebar', 'Bob line', 'Ann line']);
    // A row it certainly had (its rev is no newer than the rows it sent) can still be removed.
    const r2 = applyLegacySave(withBob, { rows: [{ ...withBob.rows[1]! }] }, null, ann, later(13 * 60 + 10));
    expect(texts(r2.state)).toEqual(['Bob line']);
  });

  it('with a saved view, removing a row it had from a reload (not in its last save) works', () => {
    const start = applyDraftChanges(empty(), { baseVersion: 0, upsert: [row('a', 'Rebar')], delete: [] }, ann, t0).state;
    const monday = applyLegacySave(start, { rows: start.rows.map((r) => ({ ...r })) }, null, ann, later(1));
    const withBob = applyDraftChanges(monday.state, { baseVersion: monday.state.version, upsert: [row('b', 'Bob line')], delete: [] }, bob, later(60)).state;
    const carol = applyDraftChanges(withBob, { baseVersion: withBob.version, upsert: [{ ...row('a', 'Rebar 15M'), baseRev: 1 }], delete: [] }, sue, later(70)).state;
    // Tuesday: Ann's app reopens the list (it gets both lines) and she removes Bob's line.
    const reopened = carol.rows.map((r) => ({ ...r }));
    const tue = applyLegacySave(carol, { rows: [reopened[0]!] }, monday.view, ann, later(24 * 60));
    expect(texts(tue.state)).toEqual(['Rebar 15M']);
    // If nothing it sends is as new as Bob's line, the server can't tell "removed" from "never had it":
    // the line is kept rather than risk deleting someone's work.
    const unsure = applyLegacySave(withBob, { rows: [withBob.rows[0]!] }, monday.view, ann, later(24 * 60));
    expect(texts(unsure.state)).toEqual(['Rebar', 'Bob line']);
  });

  it('notes changed by both are both kept, and typing more does not repeat them', () => {
    const start = applyDraftChanges(empty(), { baseVersion: 0, upsert: [], delete: [], notes: 'Gate 2' }, sue, t0).state;
    const first = applyLegacySave(start, { rows: [], notes: 'Gate 2' }, null, mike, later(1));
    expect(first.state.notes).toBe('Gate 2');
    const sueAgain = applyDraftChanges(first.state, { baseVersion: first.state.version, upsert: [], delete: [], notes: 'Gate 2 after 7am', notesBase: 'Gate 2' }, sue, later(2)).state;
    const m1 = applyLegacySave(sueAgain, { rows: [], notes: 'Gate 2, call Mike' }, first.view, mike, later(3));
    expect(m1.state.notes).toBe('Gate 2 after 7am\n\nGate 2, call Mike');
    const m2 = applyLegacySave(m1.state, { rows: [], notes: 'Gate 2, call Mike 555-0100' }, m1.view, mike, later(4));
    expect(m2.state.notes).toBe('Gate 2 after 7am\n\nGate 2, call Mike 555-0100');
  });
});

describe('the app side', () => {
  it('sends only what changed since the last copy from the server', () => {
    const base = [row('a', 'Rebar', '1', { rev: 1 }), row('b', 'Wire', '1', { rev: 1 })];
    const local = [row('a', 'Rebar', '2'), row('n', 'Nails'), row('blank', '', '', { uom: '' })];
    const ch = draftChangesSince({ base, version: 3, notes: null }, local, '');
    expect(ch).toMatchObject({
      baseVersion: 3,
      upsert: [expect.objectContaining({ id: 'a', quantity: '2', baseRev: 1 }), expect.objectContaining({ id: 'n', baseRev: null })],
      delete: [{ id: 'b', baseRev: 1 }],
      order: ['a', 'n'],
    });
    expect(ch).not.toHaveProperty('notes');
    expect(draftChangesSince({ base, version: 3, notes: 'x' }, base, ' x ')).toBeNull();
    expect(draftChangesSince({ base, version: 3, notes: null }, [row('a', 'Rebar', '9', { rev: 1 }), base[1]!], null, { rows: new Set(['a']) })).toBeNull();
  });

  it('takes other people’s rows in without touching rows with unsaved edits', () => {
    const base = [row('a', 'Rebar', '1', { rev: 1 }), row('b', 'Wire', '1', { rev: 1 }), row('c', 'Nails', '1', { rev: 1 })];
    const local = [row('a', 'Rebar', '5', { rev: 1 }), row('b', 'Wire', '1', { rev: 1 }), row('c', 'Nails', '1', { rev: 1 }), row('mine', 'My new line')];
    const server = {
      version: 4,
      notes: null,
      rows: [
        row('a', 'Rebar', '1', { rev: 1 }),
        row('x', 'Their new line', '1', { rev: 3, lastEditedBy: 'Sue Lee' }),
        row('b', 'Wire 16ga', '1', { rev: 4, lastEditedBy: 'Sue Lee' }),
      ],
    };
    const rb = rebaseDraft({ local, localNotes: '', sync: { base, version: 2, notes: null }, server });
    expect(rb.rows.map((r) => `${r.id}:${r.description}:${r.quantity}`)).toEqual(['a:Rebar:5', 'x:Their new line:1', 'b:Wire 16ga:1', 'mine:My new line:1']);
    expect(rb.conflicts).toEqual({});
    expect(rb.fromOthers).toBe(true);
    expect(rb.sync.version).toBe(4);
    // Next save sends only this person's edit and new line.
    const ch = draftChangesSince(rb.sync, rb.rows, rb.notes)!;
    expect(ch.upsert!.map((u) => u.id)).toEqual(['a', 'mine']);
    expect(ch.delete).toEqual([]);
  });

  it('a row this person is editing that someone else changed becomes a conflict', () => {
    const base = [row('a', 'Rebar', '1', { rev: 1 })];
    const rb = rebaseDraft({
      local: [row('a', 'Rebar', '5', { rev: 1 })],
      localNotes: null,
      sync: { base, version: 1, notes: null },
      server: { version: 2, notes: null, rows: [row('a', 'Rebar', '7', { rev: 2, lastEditedBy: 'Sue Lee' })] },
    });
    expect(rb.rows[0]!.quantity).toBe('5');
    expect(rb.conflicts.a).toMatchObject({ kind: 'bothChanged', by: 'Sue Lee', theirs: expect.objectContaining({ quantity: '7' }) });
    expect(draftChangesSince(rb.sync, rb.rows, null, { rows: new Set(Object.keys(rb.conflicts)) })).toBeNull();
  });

  it('after a save, this person’s own changes are not mistaken for someone else’s', () => {
    const base = [row('a', 'Rebar', '1', { rev: 1 })];
    const local = [row('a', 'Rebar', '5', { rev: 1 })];
    const sent = draftChangesSince({ base, version: 1, notes: null }, local, null)!;
    // They typed more while the save was on its way.
    const now = [row('a', 'Rebar', '50', { rev: 1 })];
    const rb = rebaseDraft({ local: now, localNotes: null, sync: { base, version: 1, notes: null }, server: { version: 2, notes: null, rows: [row('a', 'Rebar', '5', { rev: 2 })] }, sent });
    expect(rb.rows[0]!.quantity).toBe('50');
    expect(rb.conflicts).toEqual({});
    expect(rb.fromOthers).toBe(false);
    expect(draftChangesSince(rb.sync, rb.rows, null)!.upsert).toEqual([expect.objectContaining({ id: 'a', quantity: '50', baseRev: 2 })]);
  });

  it('a removal someone else made comes in; a removal of a row being edited is a conflict', () => {
    const base = [row('a', 'Rebar', '1', { rev: 1 }), row('b', 'Wire', '1', { rev: 1 })];
    const rb = rebaseDraft({
      local: [row('a', 'Rebar', '1', { rev: 1 }), row('b', 'Wire 12ga', '1', { rev: 1 })],
      localNotes: null,
      sync: { base, version: 1, notes: null },
      server: { version: 2, notes: null, rows: [] },
    });
    expect(rb.rows.map((r) => r.id)).toEqual(['b']);
    expect(rb.conflicts.b).toMatchObject({ kind: 'theyRemoved' });
  });

  it('removing a line that has a conflict note settles it: the removal is saved', () => {
    const base = [row('a', 'Rebar', '1', { rev: 1 }), row('b', 'Wire', '1', { rev: 1 })];
    const rb = rebaseDraft({
      local: [row('a', 'Rebar', '5', { rev: 1 }), base[1]!],
      localNotes: null,
      sync: { base, version: 1, notes: null },
      server: { version: 2, notes: null, rows: [row('a', 'Rebar', '7', { rev: 2, lastEditedBy: 'Mike Brown' }), base[1]!] },
    });
    expect(Object.keys(rb.conflicts)).toEqual(['a']);
    const local = rb.rows.filter((r) => r.id !== 'a'); // Ann presses ✕ on the line instead of picking
    const left = dropRemovedConflicts(rb.conflicts, local);
    expect(left).toEqual({});
    expect(dropRemovedConflicts(rb.conflicts, rb.rows)).toBe(rb.conflicts);
    expect(draftChangesSince(rb.sync, local, null, { rows: new Set(Object.keys(left)) })!.delete).toEqual([{ id: 'a', baseRev: 2 }]);
  });

  it('a save whose answer never came: its own rows aren’t taken for someone else’s change', () => {
    const sync = { base: [], version: 0, notes: null };
    const sent = draftChangesSince(sync, [row('a', 'Rebar 15')], null)!;
    // The server applied it, but the answer was lost; Ann typed more meanwhile.
    const saved = applyDraftChanges(empty(), sent, ann, t0).state;
    const local = [row('a', 'Rebar 15M')];
    const rb = rebaseDraft({ local, localNotes: null, sync, server: saved, unanswered: sent });
    expect(rb.conflicts).toEqual({});
    expect(rb.fromOthers).toBe(false);
    const next = draftChangesSince(rb.sync, rb.rows, rb.notes)!;
    const after = applyDraftChanges(saved, next, ann, later(1));
    expect(after.conflicts).toEqual([]);
    expect(texts(after.state)).toEqual(['Rebar 15M']);
    // Without the catch-up, the same save is a conflict with herself (what used to happen).
    expect(applyDraftChanges(saved, draftChangesSince(sync, local, null)!, ann, later(1)).conflicts).toHaveLength(1);
  });

  it('a change sent and then typed back before the answer is not undone', () => {
    const base = [row('a', 'Rebar', '1', { rev: 1 })];
    const sent = draftChangesSince({ base, version: 1, notes: null }, [row('a', 'Rebar', '5', { rev: 1 })], null)!;
    const rb = rebaseDraft({ local: base, localNotes: null, sync: { base, version: 1, notes: null }, server: { version: 2, notes: null, rows: [row('a', 'Rebar', '5', { rev: 2 })] }, sent });
    expect(rb.rows[0]!.quantity).toBe('1');
    expect(draftChangesSince(rb.sync, rb.rows, null)!.upsert).toEqual([expect.objectContaining({ quantity: '1', baseRev: 2 })]);
  });

  it('notes: theirs come in unless the person is changing them; both changed is a conflict', () => {
    const sync = { base: [], version: 1, notes: 'Gate 2' };
    expect(rebaseDraft({ local: [], localNotes: 'Gate 2', sync, server: { rows: [], version: 2, notes: 'Gate 3', notesBy: 'Sue' } }).notes).toBe('Gate 3');
    // A trailing space being typed is never wiped.
    expect(rebaseDraft({ local: [], localNotes: 'Gate 2 ', sync, server: { rows: [], version: 2, notes: 'Gate 2' } }).notes).toBe('Gate 2 ');
    const c = rebaseDraft({ local: [], localNotes: 'Gate 4', sync, server: { rows: [], version: 2, notes: 'Gate 3', notesBy: 'Sue' } });
    expect(c.notes).toBe('Gate 4');
    expect(c.notesConflict).toEqual({ mine: 'Gate 4', theirs: 'Gate 3', by: 'Sue' });
  });
});

describe('voice fill on a shared list', () => {
  const update = (r: DraftRow, v: Record<string, string>) => ({ ...r, ...v });
  const make = (v: Record<string, string>) => row(`v-${v.description}`, v.description ?? '', v.quantity ?? '1');

  it('changes go to the rows the AI was shown, even if other lines came in meanwhile', () => {
    const shown = [row('a', 'Rebar'), row('b', 'Wire'), row('c', 'Nails')];
    const ids = shown.map((r) => r.id);
    // Mike's line arrives above Ann's line 3 while the AI works.
    const now = [row('a', 'Rebar'), row('b', 'Wire'), row('m', 'Tie wire'), row('c', 'Nails')];
    const r = applyVoiceOps(now, ids, [{ op: 'remove', index: 2 }, { op: 'update', index: 0, values: { quantity: '9' } }], update, make);
    expect(lines(r)).toEqual(['Rebar:9', 'Wire:1', 'Tie wire:1']);
  });

  it('Undo takes back only what the voice fill did', () => {
    const before = [row('a', 'Rebar'), row('b', 'Wire'), row('c', 'Nails')];
    const v = applyVoiceOps(before, before.map((r) => r.id), [{ op: 'update', index: 0, values: { quantity: '9' } }, { op: 'remove', index: 1 }, { op: 'add', values: { description: 'Plywood' } }], update, make);
    expect(lines(v)).toEqual(['Rebar:9', 'Nails:1', 'Plywood:1']);
    // Mike adds two lines, and someone changes Nails, before Ann presses Undo.
    const later = [...v.rows.slice(0, 1), row('m1', 'Mike one'), { ...v.rows[1]!, quantity: '4' }, v.rows[2]!, row('m2', 'Mike two')];
    const undone = undoVoiceOps(later, v.edit);
    expect(lines({ rows: undone })).toEqual(['Rebar:1', 'Wire:1', 'Mike one:1', 'Nails:4', 'Mike two:1']);
    // A line the voice fill changed that was changed again since is left as it is.
    const edited = [{ ...v.rows[0]!, quantity: '12' }, ...v.rows.slice(1)];
    expect(lines({ rows: undoVoiceOps(edited, v.edit) })[0]).toBe('Rebar:12');
  });
});

describe('voice memory on a shared list', () => {
  const FIELDS = { description: 'description', uom: 'uom' } as const;
  type Values = Record<string, string>;
  /** The order screen's voice fill: marks what voice changed (voice-memory tagVoiceChanges). */
  const voiced = (r: DraftRow, v: Values) => tagVoiceChanges(r, { ...r, ...v }, FIELDS);
  let n = 0;
  const make = (v: Values) => voiced(row(`v${++n}`, '', '', { uom: '' }), v);
  const marks = (r: DraftRow | undefined) => (r as { [VOICE_TAG]?: Record<string, string> } | undefined)?.[VOICE_TAG];

  /** One person's open editor, as the order screen keeps it. */
  interface Editor {
    rows: DraftRow[];
    sync: DraftSync;
    own: DraftRow[];
    who: { userId: string; name: string };
  }
  const open = (srv: DraftState, who: Editor['who']): Editor => ({ rows: srv.rows.map((r) => ({ ...r })), sync: { base: srv.rows, version: srv.version, notes: srv.notes }, own: [], who });
  /** applyRebase on the screen: marks carried by id, own saved rows recorded. */
  const take = (ed: Editor, rb: ReturnType<typeof rebaseDraft>): Editor => {
    const rows = carryVoiceMarks(ed.rows, rb.rows);
    return { ...ed, rows, sync: rb.sync, own: ownVoiceRows(ed.own, rb.sync.base, rows, ed.who.userId) };
  };
  const pull = (srv: DraftState, ed: Editor) => take(ed, rebaseDraft({ local: ed.rows, localNotes: null, sync: ed.sync, server: srv }));
  const save = (srv: DraftState, ed: Editor, at = later(1)): [DraftState, Editor] => {
    const sent = draftChangesSince(ed.sync, ed.rows, null);
    if (!sent) return [srv, ed];
    const res = applyDraftChanges(srv, sent, ed.who, at);
    return [res.state, take(ed, rebaseDraft({ local: ed.rows, localNotes: null, sync: ed.sync, server: res.state, sent, serverConflicts: res.conflicts }))];
  };
  const edit = (ed: Editor, id: string, v: Partial<DraftRow>): Editor => ({ ...ed, rows: ed.rows.map((r) => (r.id === id ? { ...r, ...v } : r)) });
  const learned = (ed: Editor) => voiceCorrections(ed.own, FIELDS).map((p) => `${p.field}:${p.heard}→${p.meant}`);

  /** Ann's list with one line, open on Ann's and Mike's screens. */
  const start = () => {
    const srv = applyDraftChanges(empty(), { baseVersion: 0, upsert: [row('a', 'Rebar 15M', '10')], delete: [] }, ann, t0).state;
    return { srv, annEd: open(srv, ann), mikeEd: open(srv, mike) };
  };

  it('voice marks follow the rows by id through others’ lines and saves, and Ann’s saved fixes are learned', () => {
    let { srv, annEd, mikeEd } = start();
    const shown = annEd.rows.map((r) => r.id); // what the AI numbers
    // Mike adds a line above Ann's while the AI works.
    mikeEd = { ...mikeEd, rows: [row('m', 'Form ply', '4', { uom: 'SHEET' }), ...mikeEd.rows] };
    [srv, mikeEd] = save(srv, mikeEd);
    annEd = pull(srv, annEd);
    expect(annEd.rows.map((r) => r.id)).toEqual(['m', 'a']);
    // Voice: "line 1, unit sticks" (Ann's line, not Mike's that is first now), and a new line.
    const v = applyVoiceOps(annEd.rows, shown, [{ op: 'update', index: 0, values: { uom: 'STICKS' } }, { op: 'add', values: { description: 'Tye wire', uom: 'ROLL' } }], voiced, make);
    annEd = { ...annEd, rows: v.rows };
    expect(marks(annEd.rows.find((r) => r.id === 'm'))).toBeUndefined();
    expect(marks(annEd.rows.find((r) => r.id === 'a'))).toEqual({ uom: 'STICKS' });
    const added = v.edit.added[0]!;
    expect(marks(annEd.rows.find((r) => r.id === added))).toEqual({ description: 'Tye wire', uom: 'ROLL' });

    // The save's answer replaces the rows with the server's copies: the marks stay, and are never sent.
    const sent = draftChangesSince(annEd.sync, annEd.rows, null)!;
    expect(JSON.stringify(sent)).not.toContain(VOICE_TAG);
    [srv, annEd] = save(srv, annEd);
    expect(marks(annEd.rows.find((r) => r.id === 'a'))).toEqual({ uom: 'STICKS' });
    expect(learned(annEd)).toEqual([]); // nothing fixed yet

    // Ann fixes both; until saved, nothing counts (no half-typed words).
    annEd = edit(edit(annEd, 'a', { uom: 'EA' }), added, { description: 'Tie wire' });
    expect(learned(annEd)).toEqual([]);
    [srv, annEd] = save(srv, annEd);
    expect(learned(annEd)).toEqual(['uom:STICKS→EA', 'description:Tye wire→Tie wire']);
    // Mike's copy has no marks: he learns nothing from Ann's fill.
    mikeEd = pull(srv, mikeEd);
    expect(mikeEd.rows.some((r) => marks(r))).toBe(false);
    expect(learned(mikeEd)).toEqual([]);
  });

  it('someone else’s change to a voice-filled line is never learned as this person’s fix', () => {
    let { srv, annEd, mikeEd } = start();
    const v = applyVoiceOps(annEd.rows, ['a'], [{ op: 'add', values: { description: 'Tye wire', uom: 'ROLL' } }, { op: 'add', values: { description: 'Rebar chares' } }], voiced, make);
    annEd = { ...annEd, rows: v.rows };
    const [wire, chairs] = v.edit.added as [string, string];
    [srv, annEd] = save(srv, annEd);
    mikeEd = pull(srv, mikeEd);

    // Ann fixes "Rebar chares" and saves; then Mike changes it again and changes Ann's other line.
    annEd = edit(annEd, chairs, { description: 'Rebar chairs' });
    [srv, annEd] = save(srv, annEd, later(2));
    mikeEd = pull(srv, mikeEd);
    mikeEd = edit(edit(mikeEd, chairs, { description: 'Rebar chairs 2 in' }), wire, { description: 'Tie wire 16ga' });
    [srv, mikeEd] = save(srv, mikeEd, later(3));
    annEd = pull(srv, annEd);

    // Mike's text came in; the marks on the fields he changed are gone.
    expect(annEd.rows.find((r) => r.id === wire)!.description).toBe('Tie wire 16ga');
    expect(marks(annEd.rows.find((r) => r.id === wire))).toEqual({ uom: 'ROLL' });
    expect(marks(annEd.rows.find((r) => r.id === chairs))).toBeUndefined();
    // Ann's own saved fix still counts; Mike's words never do.
    expect(learned(annEd)).toEqual(['description:Rebar chares→Rebar chairs']);

    // Ann now edits the line Mike changed (another field) and saves: still none of Mike's text.
    annEd = edit(annEd, wire, { quantity: '3' });
    [srv, annEd] = save(srv, annEd, later(4));
    expect(learned(annEd)).toEqual(['description:Rebar chares→Rebar chairs']);
    // A line removed from the list drops out.
    annEd = { ...annEd, rows: annEd.rows.filter((r) => r.id !== chairs) };
    [srv, annEd] = save(srv, annEd, later(5));
    expect(learned(annEd)).toEqual([]);
  });

  it('Undo of a voice fill takes its marks back too; lines others added meanwhile stay', () => {
    const typed = row('a', 'Rebar 15M', '10');
    const first = applyVoiceOps([typed], ['a'], [{ op: 'update', index: 0, values: { description: 'Rebar 15M stix' } }], voiced, make);
    expect(marks(first.rows[0])).toEqual({ description: 'Rebar 15M stix' });
    const second = applyVoiceOps(first.rows, ['a'], [{ op: 'update', index: 0, values: { uom: 'STICKS' } }, { op: 'add', values: { description: 'Nails' } }], voiced, make);
    expect(marks(second.rows[0])).toEqual({ description: 'Rebar 15M stix', uom: 'STICKS' });
    const undone = undoVoiceOps([...second.rows, row('m', 'Mike’s line')], second.edit);
    expect(undone.map((r) => r.description)).toEqual(['Rebar 15M stix', 'Mike’s line']);
    expect(marks(undone[0])).toEqual({ description: 'Rebar 15M stix' });
    // Undo of the first fill: the line is the person's own again, with no marks.
    const again = undoVoiceOps(undone, first.edit);
    expect(again[0]!.description).toBe('Rebar 15M');
    expect(marks(again[0])).toBeUndefined();
    expect(untagVoiceRows(again)).toEqual([typed, row('m', 'Mike’s line')]);
  });

  it('carryVoiceMarks keeps marks only on fields the incoming copy did not change', () => {
    const mine = voiced(row('a', 'Rebar', '1', { uom: '' }), { description: 'Rebar stix', uom: 'STICKS' });
    const theirs = row('a', 'Rebar 20M', '1', { uom: 'STICKS', rev: 3 });
    expect(marks(carryVoiceMarks([mine], [theirs])[0])).toEqual({ uom: 'STICKS' });
    expect(marks(carryVoiceMarks([mine], [row('a', 'Rebar 20M', '1', { uom: 'EA' })])[0])).toBeUndefined();
    // Rows without marks, and rows that keep their own object, are left as they are.
    const plain = row('b', 'Wire');
    expect(carryVoiceMarks([plain, mine], [plain, mine])).toEqual([plain, mine]);
  });
});
