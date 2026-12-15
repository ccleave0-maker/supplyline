// Two people (or two runs of a timer) acting on the same purchase order at the same moment.
import { afterAll, describe, expect, it } from 'vitest';
import { rebaseEditorLines } from '@supplyline/core/domain';
import { DEFAULT_PURCHASING, emptyDraftRow, type PoInput } from '@supplyline/core/models';
import { db } from '../src/lib/db';
import { lockRow } from '../src/lib/locks';
import { saveTemplate } from '../src/services/mail';
import { createDraft, saveDraft, submitOrder } from '../src/services/orders';
import { assignPo } from '../src/services/procurement';
import { cancelPo, closePo, createPo, decideApproval, getPo, issuePo, runPoFollowUps, savePurchasingSettings, sendPoToVendor, updatePo } from '../src/services/purchasing';
import { todayLocal } from '../src/services/project';
import { updateSite } from '../src/services/sites';
import { makeOrg, makeUser, uid } from './helpers';

afterAll(() => db.$disconnect());

async function setup(settings: Partial<typeof DEFAULT_PURCHASING> = {}) {
  const o = await makeOrg();
  const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
  const { auth: buyer } = await makeUser(o.org.id, ['PROCUREMENT'], o.a.id);
  const { auth: buyer2 } = await makeUser(o.org.id, ['PROCUREMENT'], o.a.id);
  const { auth: site } = await makeUser(o.org.id, ['SITE'], o.a.id, [o.jobA.id]);
  const { auth: pm, user: pmUser } = await makeUser(o.org.id, ['SITE'], o.a.id, [o.jobA.id]);
  await db.site.update({ where: { id: o.jobA.id }, data: { province: 'BC' } });
  await updateSite(admin, o.jobA.id, { projectManagerId: pmUser.id });
  await db.companyEmailRecipient.create({ data: { companyId: o.a.id, kind: 'YARD', email: `yard-${uid()}@example.com` } });
  await savePurchasingSettings(admin, o.a.id, { ...DEFAULT_PURCHASING, ...settings });
  const vendor = await db.contact.create({ data: { organizationId: o.org.id, type: 'VENDOR', name: 'Sales desk', businessName: 'Coastal Steel', email: `sales-${uid()}@example.com` } });
  const input = (over: Partial<PoInput> = {}): PoInput => ({
    companyId: o.a.id,
    poNumber: `T-${uid()}`,
    vendorName: 'Coastal Steel',
    vendorContactId: vendor.id,
    siteId: o.jobA.id,
    expectedDate: '2026-11-20',
    deliverToYardId: o.yard.id,
    emailVendor: false,
    lines: [
      { description: 'Pipe pile 324 mm', qty: 10, uom: 'EA', unitCost: 100 },
      { description: 'Splice plate', qty: 4, uom: 'EA', unitCost: 25 },
    ],
    ...over,
  });
  return { ...o, admin, buyer, buyer2, site, pm, pmUser, vendor, input };
}
type S = Awaited<ReturnType<typeof setup>>;

/** What the PO editor would send back for `po`, as opened (lines with their ids). */
const editorInput = (s: S, po: Awaited<ReturnType<typeof getPo>>, over: Partial<PoInput> = {}): PoInput => ({
  ...s.input({ poNumber: po.poNumber, expectedDate: po.expectedDate }),
  lines: po.lines.map((l) => ({ id: l.id, orderLineId: l.orderLineId, description: l.description, qty: l.qty, uom: l.uom, unitCost: l.unitCost })),
  baseVersion: po.version,
  ...over,
});

/**
 * Another transaction that has started writing and not finished yet: `write` runs, then it waits
 * until `finish()` is called, then `after` runs and it commits. `holding` resolves once `write` ran.
 */
function openTransaction(write: (tx: Parameters<Parameters<typeof db.$transaction>[0]>[0]) => Promise<unknown>, after?: (tx: Parameters<Parameters<typeof db.$transaction>[0]>[0]) => Promise<unknown>) {
  let finish!: () => void;
  let ready!: () => void;
  const gate = new Promise<void>((r) => (finish = r));
  const holding = new Promise<void>((r) => (ready = r));
  const done = db.$transaction(
    async (tx) => {
      await write(tx);
      ready();
      await gate;
      if (after) await after(tx);
    },
    { timeout: 30_000 },
  );
  return { holding, finish, done };
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const settled = async (ps: Promise<unknown>[]) => {
  const r = await Promise.allSettled(ps);
  return { ok: r.filter((x) => x.status === 'fulfilled').length, errors: r.flatMap((x) => (x.status === 'rejected' ? [String((x.reason as Error).message)] : [])) };
};

describe('PO editor saves over the PO it opened (F2, Q5)', () => {
  it('two editors opened on the same PO: the second save is refused instead of deleting the first one’s line', async () => {
    const s = await setup();
    const opened = await getPo(s.buyer, (await createPo(s.buyer, s.input())).id);
    // A adds a line; B changes a price. Both opened the same copy and save at once.
    const a = editorInput(s, opened, { lines: [...editorInput(s, opened).lines, { description: 'Extra bolts', qty: 50, uom: 'EA', unitCost: 1 }] });
    const b = editorInput(s, opened, { lines: editorInput(s, opened).lines.map((l, i) => (i === 0 ? { ...l, unitCost: 90 } : l)) });
    const r = await settled([updatePo(s.buyer, opened.id, a), updatePo(s.buyer2, opened.id, b)]);
    expect(r.ok).toBe(1);
    expect(r.errors).toEqual(['Someone else changed this PO while you were editing. Reload to see their changes.']);
    const now = await getPo(s.buyer, opened.id);
    // Whoever won, their change is all there (nothing half-merged, nothing lost silently).
    const won = now.lines.length === 3 ? 'A' : 'B';
    if (won === 'A') expect(now.lines.map((l) => [l.description, l.unitCost])).toEqual([['Pipe pile 324 mm', 100], ['Splice plate', 25], ['Extra bolts', 1]]);
    else expect(now.lines.map((l) => [l.description, l.unitCost])).toEqual([['Pipe pile 324 mm', 90], ['Splice plate', 25]]);
    // Reloaded, the loser can save.
    const again = await updatePo(s.buyer2, opened.id, editorInput(s, now, { notes: 'Reloaded first' }));
    expect(again.notes).toBe('Reloaded first');
  });

  it('lines Buying added to the PO by number are not wiped by an editor opened before', async () => {
    const s = await setup();
    const po = await issuePo(s.buyer, (await createPo(s.buyer, s.input())).id);
    const opened = await getPo(s.buyer, po.id);
    // Meanwhile, Buying puts an order-list line on this PO by its number.
    const { id: draftId } = await createDraft(s.site, s.jobA.id);
    await saveDraft(s.site, draftId, { rows: [{ ...emptyDraftRow('JS'), description: '20M rebar', quantity: '8', uom: 'EA' }] });
    const order = (await submitOrder(s.site, draftId)).order;
    await assignPo(s.buyer2, order.id, { poNumber: po.poNumber, vendorName: 'Coastal Steel', lines: [{ lineId: order.lines[0]!.id, qty: 8, unitCost: 5 }] });
    const changed = editorInput(s, opened, { lines: editorInput(s, opened).lines.map((l, i) => (i === 0 ? { ...l, unitCost: 95 } : l)) });
    await expect(updatePo(s.buyer, po.id, changed)).rejects.toThrow(/Someone else changed this PO while you were editing/);
    const now = await getPo(s.buyer, po.id);
    expect(now.lines.map((l) => l.description)).toContain('20M rebar');
    expect(now.revision).toBe(0);
  });

  it('an editor opened while the PO waited for approval can’t flip the approved PO back to Pending, or unlink its lines', async () => {
    const s = await setup({ approvalLimit: 500 });
    const pending = await issuePo(s.buyer, (await createPo(s.buyer, s.input())).id);
    expect(pending.status).toBe('PENDING_APPROVAL');
    const opened = await getPo(s.buyer, pending.id);
    await decideApproval(s.pm, pending.id, { approve: true });
    const issued = await getPo(s.buyer, pending.id);
    expect(issued.status).toBe('ISSUED');
    expect(issued.lines.every((l) => l.orderLineId)).toBe(true);
    await expect(updatePo(s.buyer, pending.id, editorInput(s, opened, { expectedDate: '2026-11-27' }))).rejects.toThrow(/Someone else changed this PO/);
    expect((await getPo(s.buyer, pending.id)).status).toBe('ISSUED');
    // An older screen that sends no version still can't unlink the lines issuing made.
    const old = editorInput(s, opened, { baseVersion: undefined, expectedDate: '2026-11-27' });
    const saved = await updatePo(s.admin, pending.id, old);
    expect(saved.status).toBe('ISSUED');
    expect(saved.lines.map((l) => l.orderLineId)).toEqual(issued.lines.map((l) => l.orderLineId));
  });

  it('a single editor saves as before, again and again (with the version it gets back)', async () => {
    const s = await setup();
    let po = await getPo(s.buyer, (await createPo(s.buyer, s.input())).id);
    po = await updatePo(s.buyer, po.id, editorInput(s, po, { notes: 'one' }));
    po = await updatePo(s.buyer, po.id, editorInput(s, po, { notes: 'two' }));
    expect(po.notes).toBe('two');
    // Chase-up markers and "sent to the vendor" don't count as someone else's change.
    await db.purchaseOrder.update({ where: { id: po.id }, data: { followUpQueuedAt: new Date(), vendorSentAt: new Date() } });
    po = await updatePo(s.buyer, po.id, editorInput(s, po, { notes: 'three' }));
    expect(po.notes).toBe('three');
  });

  it('a colleague pressing "Send to vendor" while the editor is open doesn’t block the save', async () => {
    const s = await setup();
    const po = await issuePo(s.buyer, (await createPo(s.buyer, s.input({ emailVendor: false }))).id);
    expect(po.emailVendor).toBe(false);
    const opened = await getPo(s.buyer, po.id);
    await sendPoToVendor(s.buyer2, po.id);
    const saved = await updatePo(s.buyer, po.id, editorInput(s, opened, { notes: 'Deliver after 7 AM' }));
    expect(saved.notes).toBe('Deliver after 7 AM');
  });

  it('the screen saves again over its own save when issuing fails (no false "someone else changed it")', async () => {
    const s = await setup({ approvalLimit: 10_000 });
    const opened = await getPo(s.buyer, (await createPo(s.buyer, s.input())).id);
    // The screen's rows: the two lines it opened, a blank row, and a new line with no price yet.
    type Row = { id?: string; orderLineId: string | null; orderLabel: string | null; description: string; qty: string; cost: string };
    const blank = (r: Row) => !r.description.trim() && !r.qty.trim();
    let rows: Row[] = [
      ...opened.lines.map((l) => ({ id: l.id, orderLineId: l.orderLineId, orderLabel: l.orderLabel, description: l.description, qty: String(l.qty), cost: String(l.unitCost) })),
      { orderLineId: null, orderLabel: null, description: '', qty: '', cost: '' },
      { orderLineId: null, orderLabel: null, description: 'Shackle', qty: '2', cost: '' },
    ];
    let version = opened.version;
    const send = () =>
      editorInput(s, opened, {
        baseVersion: version,
        lines: rows.filter((r) => !blank(r)).map((r) => ({ id: r.id, orderLineId: r.orderLineId, description: r.description, qty: Number(r.qty), uom: 'EA', unitCost: r.cost ? Number(r.cost) : null })),
      });
    // Save & issue: the save goes through, issuing is refused (a line has no price).
    const first = await updatePo(s.buyer, opened.id, send());
    rows = rebaseEditorLines(rows, blank, first.lines)!;
    version = first.version;
    await expect(issuePo(s.buyer, opened.id)).rejects.toThrow(/Enter a unit price on every line/);
    // They type the price and press Save & issue again: their own save is the starting point.
    rows = rows.map((r) => (r.description === 'Shackle' ? { ...r, cost: '30' } : r));
    const second = await updatePo(s.buyer, opened.id, send());
    expect(second.lines.map((l) => [l.description, l.unitCost])).toEqual([['Pipe pile 324 mm', 100], ['Splice plate', 25], ['Shackle', 30]]);
    expect(second.lines.find((l) => l.description === 'Shackle')!.id).toBe(first.lines.find((l) => l.description === 'Shackle')!.id);
    expect((await issuePo(s.buyer, opened.id)).status).toBe('ISSUED');
  });

  it('a line change from Buying still being saved when the editor saves: the editor is refused, the change is kept', async () => {
    const s = await setup();
    const po = await issuePo(s.buyer, (await createPo(s.buyer, s.input())).id);
    const opened = await getPo(s.buyer, po.id);
    const first = opened.lines[0]!;
    // Buying changes line 1's quantity 10 -> 12 (the line is written, the rest of its save still running).
    const buying = openTransaction((tx) => tx.purchaseOrderLine.update({ where: { id: first.id }, data: { qty: 12 } }));
    await buying.holding;
    const save = updatePo(s.buyer, po.id, editorInput(s, opened, { notes: 'Call before delivery' }));
    const result = save.then(
      () => 'saved',
      (e: Error) => e.message,
    );
    await pause(300);
    buying.finish();
    await buying.done;
    expect(await result).toBe('Someone else changed this PO while you were editing. Reload to see their changes.');
    expect(Number((await db.purchaseOrderLine.findUniqueOrThrow({ where: { id: first.id } })).qty)).toBe(12);
  });

  it('a line removed from Buying while the editor saves: a plain "someone else changed it", not a server error', async () => {
    const s = await setup();
    const po = await issuePo(s.buyer, (await createPo(s.buyer, s.input())).id);
    const opened = await getPo(s.buyer, po.id);
    const second = opened.lines[1]!;
    const buying = openTransaction((tx) => tx.purchaseOrderLine.delete({ where: { id: second.id } }));
    await buying.holding;
    const result = updatePo(s.buyer, po.id, editorInput(s, opened, { notes: 'Call before delivery' })).then(
      () => 'saved',
      (e: Error) => e.message,
    );
    await pause(300);
    buying.finish();
    await buying.done;
    expect(await result).toBe('Someone else changed this PO while you were editing. Reload to see their changes.');
    expect(await db.purchaseOrderLine.count({ where: { purchaseOrderId: po.id } })).toBe(1);
  });
});

describe('PO status changes are claimed in one step (F16, F17)', () => {
  it('approve and send back at the same moment: one wins, an issued PO never goes back to Draft', async () => {
    const s = await setup({ approvalLimit: 500 });
    const pending = await issuePo(s.buyer, (await createPo(s.buyer, s.input())).id);
    const r = await settled([decideApproval(s.admin, pending.id, { approve: true }), decideApproval(s.pm, pending.id, { approve: false, note: 'Second quote' })]);
    expect(r.ok).toBe(1);
    const po = await db.purchaseOrder.findUniqueOrThrow({ where: { id: pending.id } });
    if (po.status === 'ISSUED') expect(po.issuedAt).toBeTruthy();
    else expect([po.status, po.issuedAt]).toEqual(['DRAFT', null]);
    // The audit log says "approved" only if it was.
    expect(await db.auditLog.count({ where: { entityId: pending.id, action: 'po.approve' } })).toBe(po.status === 'ISSUED' ? 1 : 0);
  });

  it('approving from a screen opened before the PO was edited and sent again is refused', async () => {
    const s = await setup({ approvalLimit: 500 });
    const pending = await issuePo(s.buyer, (await createPo(s.buyer, s.input())).id);
    const seen = await getPo(s.pm, pending.id);
    expect(seen.totals?.subtotal).toBe(1100);
    // The issuer edits it (back to Draft), quadruples the quantities and issues it again.
    const editing = await getPo(s.buyer, pending.id);
    await updatePo(s.buyer, pending.id, editorInput(s, editing, { lines: editorInput(s, editing).lines.map((l) => ({ ...l, qty: l.qty * 4 })) }));
    expect((await issuePo(s.buyer, pending.id)).status).toBe('PENDING_APPROVAL');
    await expect(decideApproval(s.pm, pending.id, { approve: true, version: seen.version })).rejects.toThrow('This PO changed after you opened it. Reload to see the changes.');
    expect((await db.purchaseOrder.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe('PENDING_APPROVAL');
    expect(await db.auditLog.count({ where: { entityId: pending.id, action: 'po.approve' } })).toBe(0);
    // Reloaded, the PM approves what they now see.
    const now = await getPo(s.pm, pending.id);
    expect(now.totals?.subtotal).toBe(4400);
    expect((await decideApproval(s.pm, pending.id, { approve: true, version: now.version })).status).toBe('ISSUED');
  });

  it('lines added to a draft while it is being issued are not issued past the approval limit', async () => {
    const s = await setup({ approvalLimit: 1500 });
    const draft = await createPo(s.buyer, s.input()); // $1,100: under the limit
    // A colleague's save is adding $1,000 of lines (written, not finished) when the buyer presses Issue.
    const edit = openTransaction(async (tx) => {
      await lockRow(tx, 'PurchaseOrder', draft.id);
      await tx.purchaseOrderLine.create({ data: { purchaseOrderId: draft.id, lineNo: 3, description: 'Crane hire', qty: 1, uom: 'DAY', unitCost: 1000 } });
    });
    await edit.holding;
    const result = issuePo(s.buyer, draft.id).then(
      (p) => p.status,
      (e: Error) => e.message,
    );
    await pause(300);
    edit.finish();
    await edit.done;
    expect(await result).toBe('This PO changed after you opened it. Reload to see the changes.');
    const po = await db.purchaseOrder.findUniqueOrThrow({ where: { id: draft.id } });
    expect([po.status, po.approvedById]).toEqual(['DRAFT', null]);
    // Pressed again, the $2,100 PO goes for approval.
    expect((await issuePo(s.buyer, draft.id)).status).toBe('PENDING_APPROVAL');
  });

  it('approving while Buying changes the price of one of its list lines: both go through (no deadlock)', async () => {
    const s = await setup({ approvalLimit: 500 });
    const { id: draftId } = await createDraft(s.site, s.jobA.id);
    await saveDraft(s.site, draftId, { rows: [{ ...emptyDraftRow('JS'), description: 'Tie wire', quantity: '5', uom: 'ROLL' }] });
    const order = (await submitOrder(s.site, draftId)).order;
    const listLine = order.lines[0]!;
    // One line from the job's list, one typed (issuing adds it to the same list).
    const po = await createPo(s.buyer, s.input({ lines: [{ orderLineId: listLine.id, description: 'Tie wire', qty: 5, uom: 'ROLL', unitCost: 20 }, { description: 'Form oil', qty: 10, uom: 'PAIL', unitCost: 60 }] }));
    expect((await issuePo(s.buyer, po.id)).status).toBe('PENDING_APPROVAL');
    // Buying's price change: the order line first, then the list (as recomputeLines does).
    const buying = openTransaction(
      (tx) => tx.orderLine.update({ where: { id: listLine.id }, data: { unitCost: 19 } }),
      (tx) => tx.orderForm.update({ where: { id: order.id }, data: { updatedAt: new Date() } }),
    );
    await buying.holding;
    const approve = decideApproval(s.pm, po.id, { approve: true });
    await pause(500);
    buying.finish();
    const r = await settled([approve, buying.done]);
    expect(r).toEqual({ ok: 2, errors: [] });
    expect((await db.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).status).toBe('ISSUED');
  });

  it('two Issue presses on an over-limit PO send one approval request', async () => {
    const s = await setup({ approvalLimit: 500 });
    const draft = await createPo(s.buyer, s.input());
    const r = await settled([issuePo(s.buyer, draft.id), issuePo(s.buyer2, draft.id)]);
    expect(r.ok).toBe(1);
    expect(await db.emailOutbox.count({ where: { relatedId: draft.id, templateKey: 'PO_APPROVAL_REQUEST' } })).toBe(1);
    expect(await db.notification.count({ where: { userId: s.pmUser.id, type: 'po_approval', link: { contains: draft.id } } })).toBe(1);
  });

  it('cancel and "mark complete" at the same moment: one wins', async () => {
    const s = await setup();
    const po = await issuePo(s.buyer, (await createPo(s.buyer, s.input())).id);
    const r = await settled([cancelPo(s.buyer, po.id), closePo(s.admin, po.id)]);
    expect(r.ok).toBe(1);
    const now = await db.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } });
    expect(now.status === 'CANCELLED' ? now.completedAt : now.cancelledAt).toBeNull();
  });
});

describe('sending the PO to the vendor (F15)', () => {
  it('a copy held with no address is discarded when the PO is sent again, so it can’t go out twice', async () => {
    const s = await setup();
    const noEmail = await db.contact.create({ data: { organizationId: s.org.id, type: 'VENDOR', name: 'Front desk', businessName: 'Coastal Steel', email: null } });
    const po = await issuePo(s.buyer, (await createPo(s.buyer, s.input({ vendorContactId: noEmail.id, emailVendor: true }))).id);
    const held = await db.emailOutbox.findFirstOrThrow({ where: { relatedId: po.id, templateKey: 'PO_TO_VENDOR' } });
    expect([held.status, held.to]).toEqual(['REVIEW', []]);
    await db.contact.update({ where: { id: noEmail.id }, data: { email: `desk-${uid()}@example.com` } });
    await sendPoToVendor(s.buyer, po.id);
    const copies = await db.emailOutbox.findMany({ where: { relatedId: po.id, templateKey: 'PO_TO_VENDOR' }, orderBy: { createdAt: 'asc' } });
    expect(copies.map((c) => c.status)).toEqual(['DISCARDED', 'REVIEW']);
  });

  it('two "Send to vendor" presses at once send it once; a revised PO can go straight after', async () => {
    const s = await setup();
    await saveTemplate(s.admin, s.a.id, 'PO_TO_VENDOR', { subject: 'PO {{poNumber}}', body: 'Please supply the attached PO.', mode: 'AUTO' });
    const po = await issuePo(s.buyer, (await createPo(s.buyer, s.input())).id);
    const r = await settled([sendPoToVendor(s.buyer, po.id), sendPoToVendor(s.buyer2, po.id)]);
    expect(r.ok).toBe(1);
    expect(r.errors).toEqual(['This PO was just sent to the vendor. Wait a couple of minutes before sending it again.']);
    expect(await db.emailOutbox.count({ where: { relatedId: po.id, templateKey: 'PO_TO_VENDOR', status: 'SENT' } })).toBe(1);
    // Edited after it went (Rev 1): the revised PO goes out right away.
    const opened = await getPo(s.buyer, po.id);
    await updatePo(s.buyer, po.id, editorInput(s, opened, { notes: 'Changed the delivery time' }));
    expect((await sendPoToVendor(s.buyer, po.id)).state).toBe('SENT');
    expect(await db.emailOutbox.count({ where: { relatedId: po.id, templateKey: 'PO_TO_VENDOR', status: 'SENT' } })).toBe(2);
  });

  it('sent to an old address: once the contact is corrected it can be sent again straight away', async () => {
    const s = await setup();
    await saveTemplate(s.admin, s.a.id, 'PO_TO_VENDOR', { subject: 'PO {{poNumber}}', body: 'Please supply the attached PO.', mode: 'AUTO' });
    const po = await issuePo(s.buyer, (await createPo(s.buyer, s.input())).id);
    expect((await sendPoToVendor(s.buyer, po.id)).state).toBe('SENT');
    // Same address again: still refused.
    await expect(sendPoToVendor(s.buyer, po.id)).rejects.toThrow('This PO was just sent to the vendor. Wait a couple of minutes before sending it again.');
    const corrected = `orders-${uid()}@example.com`;
    await db.contact.update({ where: { id: s.vendor.id }, data: { email: corrected } });
    const again = await sendPoToVendor(s.buyer, po.id);
    expect([again.state, again.to]).toEqual(['SENT', corrected]);
  });
});

describe('issuing typed lines onto the job’s list (F24)', () => {
  it('two POs issued at once both add their lines to the latest list, with different line numbers', async () => {
    const s = await setup();
    const { id: draftId } = await createDraft(s.site, s.jobA.id);
    await saveDraft(s.site, draftId, { rows: [{ ...emptyDraftRow('JS'), description: 'Tie wire', quantity: '5', uom: 'ROLL' }] });
    const order = (await submitOrder(s.site, draftId)).order;
    const one = await createPo(s.buyer, s.input({ lines: [{ description: 'Form oil', qty: 2, uom: 'PAIL', unitCost: 50 }] }));
    const two = await createPo(s.buyer2, s.input({ lines: [{ description: 'Snap ties', qty: 100, uom: 'EA', unitCost: 1 }] }));
    const r = await settled([issuePo(s.buyer, one.id), issuePo(s.buyer2, two.id)]);
    expect(r).toEqual({ ok: 2, errors: [] });
    const lines = await db.orderLine.findMany({ where: { orderFormId: order.id }, orderBy: { lineNo: 'asc' } });
    expect(lines.map((l) => l.lineNo)).toEqual([1, 2, 3]);
    expect(lines.slice(1).map((l) => l.description).sort()).toEqual(['Form oil', 'Snap ties']);
  });
});

describe('chase-ups run once even when two runs overlap (F25)', () => {
  it('two runs at the same moment chase the supplier once and tell the job once', async () => {
    const s = await setup();
    const today = todayLocal();
    const yesterday = new Date(new Date(`${today}T12:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);
    const po = await issuePo(s.buyer, (await createPo(s.buyer, s.input({ expectedDate: yesterday }))).id);
    await db.siteNotifyRule.create({ data: { siteId: s.jobA.id, userId: s.site.userId, events: ['PO_OVERDUE'] } });
    const at = new Date(`${today}T21:30:00Z`); // after 1 PM in Vancouver
    await Promise.all([runPoFollowUps(at), runPoFollowUps(at)]);
    expect(await db.emailOutbox.count({ where: { relatedId: po.id, templateKey: 'PO_FOLLOWUP_VENDOR' } })).toBe(1);
    expect(await db.emailOutbox.count({ where: { relatedId: po.id, templateKey: 'PO_ARRIVAL_YARD' } })).toBe(1);
    expect(await db.notification.count({ where: { userId: s.buyer.userId, type: 'po_chase', link: { contains: po.id } } })).toBe(1);
    const overdue = await db.notification.findMany({ where: { type: 'po_overdue', link: { contains: po.id } } });
    expect(overdue.map((n) => n.userId)).toEqual([s.site.userId]);
  });
});
