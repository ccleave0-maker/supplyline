import { afterAll, describe, expect, it } from 'vitest';
import { emptyDraftRow, type DraftRow } from '@supplyline/core/models';
import { db } from '../src/lib/db';
import { createDraft, deleteDraft, getOrder, saveDraft, submitOrder } from '../src/services/orders';
import { listDeleted, restoreDeleted } from '../src/services/trash';
import { draftPresence, PRESENCE_WINDOW_MS } from '../src/services/draft-presence';
import { makeOrg, makeUser } from './helpers';

afterAll(() => db.$disconnect());

const row = (description: string, quantity = '1', initials = 'MB'): DraftRow => ({ ...emptyDraftRow(initials), description, quantity, uom: 'EA' });
/** As an older installed app sends rows it made itself: no id. */
const oldRow = (description: string, quantity = '1', initials = 'MB') => {
  const { id: _id, ...rest } = row(description, quantity, initials);
  return rest;
};
const texts = (rows: DraftRow[]) => rows.map((r) => r.description);

async function setup() {
  const o = await makeOrg();
  const mike = { ...(await makeUser(o.org.id, ['SITE'], o.a.id, [o.jobA.id])).auth, name: 'Mike Brown', sessionId: 'mike-phone' };
  const sue = { ...(await makeUser(o.org.id, ['SITE'], o.a.id, [o.jobA.id])).auth, name: 'Sue Lee', sessionId: 'sue-pc' };
  const yard = (await makeUser(o.org.id, ['YARD'], o.a.id, [o.jobA.id])).auth;
  const otherJob = (await makeUser(o.org.id, ['SITE'], o.b.id, [o.jobB.id])).auth;
  const admin = (await makeUser(o.org.id, ['ADMIN'], null)).auth;
  const { id } = await createDraft(mike, o.jobA.id);
  return { ...o, mike, sue, yard, otherJob, admin, id };
}

describe('shared draft order lists', () => {
  it('two people saving at the same time keep both people’s rows, and the version goes up', async () => {
    const { mike, sue, id } = await setup();
    const start = await getOrder(mike, id);
    expect(start.draftVersion).toBe(0);
    const [a, b] = await Promise.all([
      saveDraft(mike, id, { baseVersion: 0, upsert: [row('Mike’s rebar')] }),
      saveDraft(sue, id, { baseVersion: 0, upsert: [row('Sue’s plywood', '4', 'SL')] }),
    ]);
    expect([a.version, b.version].sort()).toEqual([1, 2]);
    const after = await getOrder(sue, id);
    expect(texts(after.draftRows).sort()).toEqual(['Mike’s rebar', 'Sue’s plywood']);
    expect(after.draftVersion).toBe(2);
    expect(after.lineCount).toBe(2);
    // Each row keeps its "ordered by" initials and says who last changed it.
    const sues = after.draftRows.find((r) => r.description === 'Sue’s plywood')!;
    expect(sues).toMatchObject({ orderedByInitials: 'SL', lastEditedBy: 'Sue Lee', editedById: sue.userId });
    expect(sues.editedAt).toBeTruthy();
    // A save that changes nothing doesn't bump the version.
    const same = await saveDraft(mike, id, { baseVersion: 2, upsert: [{ ...sues, baseRev: sues.rev }] });
    expect(same.version).toBe(2);
  });

  it('the same row changed by both: a conflict comes back and nothing is lost', async () => {
    const { mike, sue, id } = await setup();
    const first = await saveDraft(mike, id, { baseVersion: 0, upsert: [row('Rebar 15M', '10')] });
    const r = first.rows[0]!;
    await saveDraft(mike, id, { baseVersion: first.version, upsert: [{ ...r, quantity: '12', baseRev: r.rev }] });
    const sueSave = await saveDraft(sue, id, { baseVersion: first.version, upsert: [{ ...r, quantity: '20', baseRev: r.rev }] });
    expect(sueSave.conflicts).toEqual([
      expect.objectContaining({ id: r.id, kind: 'bothChanged', by: 'Mike Brown', theirs: expect.objectContaining({ quantity: '12' }), mine: expect.objectContaining({ quantity: '20' }) }),
    ]);
    expect((await getOrder(mike, id)).draftRows.map((x) => x.quantity)).toEqual(['12']);
    // Sue picks "keep mine": she saves again on top of Mike's version.
    const kept = await saveDraft(sue, id, { baseVersion: sueSave.version, upsert: [{ ...r, quantity: '20', baseRev: sueSave.rows[0]!.rev }] });
    expect(kept.conflicts).toEqual([]);
    expect(kept.rows.map((x) => x.quantity)).toEqual(['20']);
  });

  it('removing a row someone else just changed is a conflict, not a silent delete', async () => {
    const { mike, sue, id } = await setup();
    const first = await saveDraft(mike, id, { baseVersion: 0, upsert: [row('Tie wire')] });
    const r = first.rows[0]!;
    await saveDraft(mike, id, { baseVersion: first.version, upsert: [{ ...r, quantity: '3', baseRev: r.rev }] });
    const del = await saveDraft(sue, id, { baseVersion: first.version, delete: [{ id: r.id, baseRev: r.rev }] });
    expect(del.conflicts).toEqual([expect.objectContaining({ id: r.id, kind: 'youRemoved' })]);
    expect((await getOrder(mike, id)).draftRows).toHaveLength(1);
    // And changing a row someone else removed is a conflict too.
    const fresh = await getOrder(mike, id);
    await saveDraft(mike, id, { baseVersion: fresh.draftVersion, delete: [{ id: r.id, baseRev: fresh.draftRows[0]!.rev }] });
    const edit = await saveDraft(sue, id, { baseVersion: fresh.draftVersion, upsert: [{ ...fresh.draftRows[0]!, quantity: '9', baseRev: fresh.draftRows[0]!.rev }] });
    expect(edit.conflicts).toEqual([expect.objectContaining({ id: r.id, kind: 'theyRemoved', by: 'Mike Brown' })]);
    expect((await getOrder(mike, id)).draftRows).toHaveLength(0);
  });

  it('notes: two people changing them is a conflict', async () => {
    const { mike, sue, id } = await setup();
    const a = await saveDraft(mike, id, { baseVersion: 0, notes: 'Deliver to gate 2', notesBase: null });
    expect(a.notesBy).toBe('Mike Brown');
    const b = await saveDraft(sue, id, { baseVersion: 0, notes: 'Call first', notesBase: null });
    expect(b.notesConflict).toEqual({ mine: 'Call first', theirs: 'Deliver to gate 2', by: 'Mike Brown' });
    expect((await getOrder(sue, id)).notes).toBe('Deliver to gate 2');
  });

  it('an older app’s whole-list save doesn’t remove another person’s new rows', async () => {
    const { mike, sue, id } = await setup();
    // Mike (older app) opens the list with one row; the server sends ids, which the older app keeps.
    await saveDraft(mike, id, { rows: [oldRow('Rebar')] });
    const loaded = (await getOrder(mike, id)).draftRows;
    // Sue (current app) adds a line.
    const v = (await getOrder(sue, id)).draftVersion;
    await saveDraft(sue, id, { baseVersion: v, upsert: [row('Sue’s plywood', '4', 'SL')] });
    // Mike's older app autosaves its view, which never got Sue's line.
    await saveDraft(mike, id, { rows: [{ ...loaded[0]!, quantity: '5' }, oldRow('Nails')], notes: null });
    await saveDraft(mike, id, { rows: [{ ...loaded[0]!, quantity: '6' }, oldRow('Nails', '2')], notes: null });
    const after = await getOrder(sue, id);
    expect(texts(after.draftRows)).toEqual(['Rebar', 'Sue’s plywood', 'Nails']);
    expect(after.draftRows.map((r) => r.quantity)).toEqual(['6', '4', '2']);
  });

  it('one person on an older phone app and the current web app: the phone’s first save keeps their web work', async () => {
    const { mike, id } = await setup();
    const web = { ...mike, sessionId: 'mike-web' };
    const a = await saveDraft(web, id, { baseVersion: 0, upsert: [row('Rebar', '5')] });
    // The phone (older app) opens the list now.
    const phone = (await getOrder(mike, id)).draftRows;
    // On the web he changes the quantity and adds a line.
    const r = a.rows[0]!;
    await saveDraft(web, id, { baseVersion: a.version, upsert: [{ ...r, quantity: '50', baseRev: r.rev }, row('Web line')] });
    // Back on the phone he adds a line: the phone's first save, with its old copy of Rebar.
    await saveDraft(mike, id, { rows: [...phone, oldRow('Phone line')] });
    const o = await getOrder(mike, id);
    expect(o.draftRows.map((x) => `${x.description}:${x.quantity}`)).toEqual(['Rebar:50', 'Web line:1', 'Phone line:1']);
  });

  it('a shared list past 500 lines: a clear refusal, and the saved list is unchanged', async () => {
    const { mike, sue, id } = await setup();
    const full = await saveDraft(mike, id, { baseVersion: 0, upsert: Array.from({ length: 500 }, (_, i) => row(`Line ${i + 1}`)) });
    expect(full.rows).toHaveLength(500);
    await expect(saveDraft(sue, id, { baseVersion: 0, upsert: [row('One more', '1', 'SL')] })).rejects.toMatchObject({
      status: 400,
      code: 'draft_too_long',
      message: expect.stringMatching(/reached 500 lines\. Start a new list for the rest/),
    });
    const o = await getOrder(sue, id);
    expect([o.draftRows.length, o.draftVersion]).toEqual([500, 1]);
    // Changing a line still works.
    const first = o.draftRows[0]!;
    const ok = await saveDraft(sue, id, { baseVersion: 1, upsert: [{ ...first, quantity: '3', baseRev: first.rev }] });
    expect(ok.rows[0]!.quantity).toBe('3');
  });

  it('a single person on an older app gets exactly what they sent, as before', async () => {
    const { mike, id } = await setup();
    const one = await saveDraft(mike, id, { rows: [oldRow('Rebar', '10'), oldRow('Wire', '2')], notes: 'Gate 2' });
    expect(one).toMatchObject({ ok: true, version: 1 });
    expect(typeof one.savedAt).toBe('string');
    await saveDraft(mike, id, { rows: [oldRow('Rebar', '12'), oldRow('Nails', '1')], notes: null });
    let o = await getOrder(mike, id);
    expect(o.draftRows.map((r) => `${r.description} ${r.quantity}`)).toEqual(['Rebar 12', 'Nails 1']);
    expect(o.notes).toBeNull();
    await saveDraft(mike, id, { rows: [] });
    o = await getOrder(mike, id);
    expect(o.draftRows).toEqual([]);
    expect(o.draftVersion).toBe(3);
  });

  it('rows saved before rows had ids get ids when read', async () => {
    const { mike, id } = await setup();
    await db.orderForm.update({ where: { id }, data: { draftRows: [oldRow('Old line'), oldRow('Another')] } });
    const o = await getOrder(mike, id);
    expect(o.draftRows.map((r) => r.id)).toEqual(['legacy-1', 'legacy-2']);
    // A current app can change one of them by that id.
    const s = await saveDraft(mike, id, { baseVersion: o.draftVersion, upsert: [{ ...o.draftRows[1]!, quantity: '7', baseRev: 0 }] });
    expect(s.rows.map((r) => `${r.id} ${r.quantity}`)).toEqual(['legacy-1 1', 'legacy-2 7']);
  });

  it('submit takes the merged list, and a stale version shows the final list first', async () => {
    const { mike, sue, id } = await setup();
    const a = await saveDraft(mike, id, { baseVersion: 0, upsert: [row('Rebar', '10')] });
    await saveDraft(sue, id, { baseVersion: 0, upsert: [row('Plywood', '4', 'SL')] });
    // Mike last saw version a.version; Sue saved since.
    await expect(submitOrder(mike, id, { version: a.version })).rejects.toMatchObject({ status: 409, code: 'draft_changed', details: { version: 2 } });
    expect((await getOrder(mike, id)).status).toBe('DRAFT');
    const done = await submitOrder(mike, id, { version: 2 });
    expect(done.order.lines.map((l) => l.description).sort()).toEqual(['Plywood', 'Rebar']);
    // Saving after submit is refused, as before.
    await expect(saveDraft(sue, id, { baseVersion: 2, upsert: [row('Late')] })).rejects.toMatchObject({ status: 409 });
  });

  it('older apps submit without a version, as before', async () => {
    const { mike, id } = await setup();
    await saveDraft(mike, id, { rows: [oldRow('Rebar', '10')] });
    const done = await submitOrder(mike, id);
    expect(done.order.lines).toHaveLength(1);
  });

  it('permissions are unchanged: viewers can’t save, other jobs can’t see it', async () => {
    const { yard, otherJob, id } = await setup();
    await expect(saveDraft(yard, id, { baseVersion: 0, upsert: [row('No')] })).rejects.toMatchObject({ status: 403 });
    await expect(saveDraft(otherJob, id, { baseVersion: 0, upsert: [row('No')] })).rejects.toMatchObject({ status: 404 });
    await expect(draftPresence(otherJob, id, { clientId: 'client-other-1' })).rejects.toMatchObject({ status: 404 });
    // Bad shapes are refused.
    await expect(saveDraft(yard, id, { nonsense: true } as never)).rejects.toThrow();
  });

  it('a deleted draft can still be restored, with or without shared-editing details', async () => {
    const { mike, admin, id, jobA } = await setup();
    await deleteDraft(mike, id); // never saved: no details yet
    await restoreDeleted(admin, (await listDeleted(admin)).find((x) => x.entityType === 'ORDER_DRAFT')!.id);
    await saveDraft(mike, id, { baseVersion: 0, upsert: [row('Rebar')], notes: 'Gate 2' });
    await deleteDraft(mike, id);
    await restoreDeleted(admin, (await listDeleted(admin)).find((x) => x.entityType === 'ORDER_DRAFT')!.id);
    const back = await getOrder(mike, id);
    expect([back.siteId, texts(back.draftRows), back.draftVersion, back.notesBy]).toEqual([jobA.id, ['Rebar'], 1, 'Mike Brown']);
  });

  it('shows who else has the draft open in the last 45 seconds', async () => {
    const { mike, sue, id } = await setup();
    const t = Date.now();
    await draftPresence(mike, id, { clientId: 'mike-phone-1' }, t);
    const s = await draftPresence(sue, id, { clientId: 'sue-pc-1' }, t + 1000);
    expect(s.editing).toEqual([{ name: 'Mike', you: false }]);
    expect(s.version).toBe(0);
    // Mike on a second device.
    const m2 = await draftPresence(mike, id, { clientId: 'mike-pc-2' }, t + 2000);
    expect(m2.editing).toEqual(expect.arrayContaining([{ name: 'You on another device', you: true }, { name: 'Sue', you: false }]));
    // Mike's phone closes the list; later Sue's heartbeat is all that's left.
    await draftPresence(mike, id, { clientId: 'mike-phone-1', leaving: true }, t + 3000);
    const late = await draftPresence(sue, id, { clientId: 'sue-pc-1' }, t + 2000 + PRESENCE_WINDOW_MS + 1);
    expect(late.editing).toEqual([]);
  });
});
