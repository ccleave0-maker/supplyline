import { describe, expect, it } from 'vitest';
import type { DraftRow } from '../models/order';
import { applyDraftChanges, applyLegacySave, draftChangesSince, rebaseDraft, weave, withRowIds, type DraftState } from './draft-merge';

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
