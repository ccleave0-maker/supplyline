import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULT_PURCHASING, emptyDraftRow, type PoInput } from '@supplyline/core/models';
import { db } from '../src/lib/db';
import { createEquipment } from '../src/services/equipment';
import { createDraft, saveDraft, submitOrder } from '../src/services/orders';
import { getPoNumbering, savePoNumbering } from '../src/services/po-numbers';
import { assignPo } from '../src/services/procurement';
import { createPo, decideApproval, getPo, getPoPdf, issuePo, issuePoWithoutEmail, listPos, savePurchasingSettings, sendPoToVendor, suggestPoNumber, updatePo } from '../src/services/purchasing';
import { updateSite } from '../src/services/sites';
import { makeOrg, makeUser, uid } from './helpers';

afterAll(() => db.$disconnect());

const status = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as { status?: number }).status ?? (e as Error).message;
  }
};

async function setup(opts: { approvalLimit?: number } = {}) {
  const o = await makeOrg();
  const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
  const { auth: buyerA } = await makeUser(o.org.id, ['PROCUREMENT'], o.a.id);
  const { auth: buyerB } = await makeUser(o.org.id, ['PROCUREMENT'], o.b.id);
  const { auth: pm, user: pmUser } = await makeUser(o.org.id, ['SITE'], o.a.id, [o.jobA.id]);
  await updateSite(admin, o.jobA.id, { projectManagerId: pmUser.id });
  for (const c of [o.a, o.b]) await savePurchasingSettings(admin, c.id, { ...DEFAULT_PURCHASING, poPrefix: `${c.code}-`, poNextNumber: 5001, approvalLimit: opts.approvalLimit ?? null });
  const vendor = await db.contact.create({ data: { organizationId: o.org.id, type: 'VENDOR', name: 'Sales desk', businessName: 'Coastal Steel', email: `sales-${uid()}@example.com` } });
  const input = (over: Partial<PoInput> = {}): PoInput => ({
    companyId: o.a.id,
    poNumber: '',
    vendorName: 'Coastal Steel',
    vendorContactId: vendor.id,
    siteId: o.jobA.id,
    expectedDate: '2026-11-20',
    deliverToYardId: o.yard.id,
    lines: [{ description: 'Pipe pile 324 mm', qty: 10, uom: 'EA', unitCost: 50 }],
    ...over,
  });
  return { ...o, admin, buyerA, buyerB, pm, pmUser, vendor, input };
}

describe('PO numbers: job number + PO + one count shared by all companies', () => {
  it('shares one climbing count across the companies of an organization, and moves past typed numbers', async () => {
    const s = await setup();
    // Defaults: today's per-company prefix numbering, nothing held.
    expect(await getPoNumbering(s.admin)).toMatchObject({ style: 'PREFIX', holdUntilEmailed: false });
    expect((await suggestPoNumber(s.buyerA, s.a.id, { siteId: s.jobA.id })).poNumber).toBe('AAA-5001');

    await savePoNumbering(s.admin, { style: 'JOB', nextCount: 123, holdUntilEmailed: false });
    // Company A, job 2249 → PO0123; company B, job 26-BC249 → the next count, PO0124.
    const first = await suggestPoNumber(s.buyerA, s.a.id, { siteId: s.jobA.id });
    expect(first.poNumber).toBe('2249-PO0123');
    await createPo(s.buyerA, s.input({ poNumber: first.poNumber }));
    const second = await suggestPoNumber(s.buyerB, s.b.id, { siteId: s.jobB.id });
    expect(second.poNumber).toBe('26-BC249-PO0124');
    await createPo(s.buyerB, s.input({ companyId: s.b.id, siteId: s.jobB.id, deliverToYardId: null, poNumber: second.poNumber }));

    // A number typed by hand moves the shared count past it, for every company.
    await createPo(s.buyerA, s.input({ poNumber: '2249-PO0200' }));
    expect((await suggestPoNumber(s.buyerB, s.b.id, { siteId: s.jobB.id })).poNumber).toBe('26-BC249-PO0201');
    // A count is never used twice in the organization, even on another company's job.
    await expect(createPo(s.buyerB, s.input({ companyId: s.b.id, siteId: s.jobB.id, deliverToYardId: null, poNumber: '26-BC249-PO0200' }))).rejects.toThrow(/already used/);
    await expect(createPo(s.buyerA, s.input({ poNumber: '2249-po0200' }))).rejects.toThrow(/already exists/);

    // Job numbers lose their spaces; no job and no unit = a general equipment PO (EQ), with a note.
    await db.site.update({ where: { id: s.jobA.id }, data: { jobNumber: '26 BC 265' } });
    expect((await suggestPoNumber(s.buyerA, s.a.id, { siteId: s.jobA.id })).poNumber).toBe('26BC265-PO0201');
    const none = await suggestPoNumber(s.buyerA, s.a.id);
    expect([none.poNumber, none.note]).toEqual(['EQ-PO0201', expect.stringMatching(/EQ/)]);

    // Equipment POs: the unit number in front + the same shared count (spaces removed).
    const unit = await createEquipment(s.admin, { companyId: s.a.id, unitNumber: 'VE 460', description: 'Excavator', pstExempt: false });
    expect((await suggestPoNumber(s.buyerA, s.a.id, { equipmentId: unit.id })).poNumber).toBe('VE460-PO0201');

    // Buying (order-list lines onto a PO) goes through the same numbering: a typed number moves the count.
    const { id: draftId } = await createDraft(s.admin, s.jobA.id);
    await saveDraft(s.admin, draftId, { rows: [{ ...emptyDraftRow('JS'), description: 'Rebar', quantity: '10', uom: 'EA' }] });
    const order = (await submitOrder(s.admin, draftId)).order;
    await assignPo(s.buyerA, order.id, { poNumber: '26BC265-PO0300', vendorName: 'Coastal Steel', lines: [{ lineId: order.lines[0]!.id, qty: 4, unitCost: 10 }] });
    expect((await suggestPoNumber(s.buyerB, s.b.id, { siteId: s.jobB.id })).poNumber).toBe('26-BC249-PO0301');

    // The next count can only move forward past counts already used; only admins set it.
    expect(await getPoNumbering(s.admin)).toMatchObject({ lastUsedCount: 300, upcomingCount: 301 });
    await expect(savePoNumbering(s.admin, { style: 'JOB', nextCount: 250, holdUntilEmailed: false })).rejects.toThrow(/more than 300/);
    expect(await status(savePoNumbering(s.buyerA, { style: 'JOB', nextCount: 900, holdUntilEmailed: false }))).toBe(403);
    await savePoNumbering(s.admin, { style: 'JOB', nextCount: 1000, holdUntilEmailed: false });
    expect((await suggestPoNumber(s.buyerA, s.a.id, { siteId: s.jobA.id })).poNumber).toBe('26BC265-PO1000');

    // Another organization counts on its own.
    const other = await setup();
    await savePoNumbering(other.admin, { style: 'JOB', nextCount: 1, holdUntilEmailed: false });
    expect((await suggestPoNumber(other.buyerB, other.b.id, { siteId: other.jobB.id })).poNumber).toBe('26-BC249-PO0001');
    await createPo(other.buyerA, other.input({ poNumber: '2249-PO0001' }));
    expect((await suggestPoNumber(s.buyerA, s.a.id, { siteId: s.jobA.id })).poNumber).toBe('26BC265-PO1000');
  });
});

describe('Buying: the suggested PO number', () => {
  it('kept as suggested, it always starts a new PO with the next free count, even if someone just used that number', async () => {
    const s = await setup();
    await savePoNumbering(s.admin, { style: 'JOB', nextCount: 50, holdUntilEmailed: false });
    const { id: draftId } = await createDraft(s.admin, s.jobA.id);
    await saveDraft(s.admin, draftId, { rows: [{ ...emptyDraftRow('JS'), description: 'Rebar', quantity: '10', uom: 'EA' }, { ...emptyDraftRow('JS'), description: 'Tie wire', quantity: '2', uom: 'EA' }] });
    const order = (await submitOrder(s.admin, draftId)).order;
    const suggested = (await suggestPoNumber(s.buyerA, s.a.id, { siteId: s.jobA.id })).poNumber;
    expect(suggested).toBe('2249-PO0050');
    // Another buyer takes that number first.
    const other = await createPo(s.buyerA, s.input({ poNumber: suggested }));
    const after = await assignPo(s.buyerA, order.id, { poNumber: suggested, poNumberAuto: true, vendorName: 'Coastal Steel', lines: [{ lineId: order.lines[0]!.id, qty: 4, unitCost: 10 }] });
    expect(after.lines[0]!.pos.map((p) => p.poNumber)).toEqual(['2249-PO0051']);
    expect((await getPo(s.buyerA, other.id)).lines).toHaveLength(1);
    // A number typed by hand still adds to that existing PO.
    const typed = await assignPo(s.buyerA, order.id, { poNumber: suggested, vendorName: 'Coastal Steel', lines: [{ lineId: order.lines[1]!.id, qty: 2, unitCost: 3 }] });
    expect(typed.lines[1]!.pos.map((p) => p.purchaseOrderId)).toEqual([other.id]);
  });
});

describe('PO numbers held until the PO is emailed to the supplier', () => {
  it('drafts have no real number; issuing needs the supplier email, numbers it and sends it straight away', async () => {
    const s = await setup();
    await savePoNumbering(s.admin, { style: 'JOB', nextCount: 500, holdUntilEmailed: true });
    expect(await suggestPoNumber(s.buyerA, s.a.id, { siteId: s.jobA.id })).toMatchObject({ poNumber: '', held: true });

    const draft = await createPo(s.buyerA, s.input({ poNumber: 'TYPED-1' }));
    expect(draft.numberHeld).toBe(true);
    expect(draft.poNumber).toMatch(/^~HELD~/);
    expect((await getPoPdf(s.buyerA, draft.id, false)).fileName).toBe('PO-DRAFT.pdf');
    // Editing keeps it waiting for its number.
    expect((await updatePo(s.buyerA, draft.id, s.input({ poNumber: '2249-PO0999', notes: 'Edited' }))).numberHeld).toBe(true);

    // No supplier email: a clear 400.
    const noEmail = await createPo(s.buyerA, s.input({ vendorName: 'Nobody Supply', vendorContactId: null }));
    await expect(issuePo(s.buyerA, noEmail.id)).rejects.toThrow(/supplier’s email/);
    expect(await status(issuePo(s.buyerA, noEmail.id))).toBe(400);
    expect((await getPo(s.buyerA, noEmail.id)).status).toBe('DRAFT');

    // With an email: numbered now, and PO_TO_VENDOR goes out at once (its template says "review first").
    const po = await issuePo(s.buyerA, draft.id, { emailVendor: false });
    expect([po.status, po.poNumber, po.numberHeld, po.emailVendor]).toEqual(['ISSUED', '2249-PO0500', false, true]);
    const mail = await db.emailOutbox.findFirstOrThrow({ where: { relatedId: po.id, templateKey: 'PO_TO_VENDOR' } });
    expect([mail.status, mail.to, mail.subject]).toEqual(['SENT', [s.vendor.email], expect.stringContaining('2249-PO0500')]);
    expect(po.vendorSentAt).toBeTruthy();
    expect(po.vendorEmailFailed).toBe(false);
    expect((await getPoPdf(s.buyerA, po.id, false)).fileName).toBe('PO-2249-PO0500.pdf');
    // Resending also goes straight out, and says who it went to (the PO keeps that after a reload).
    const resent = await sendPoToVendor(s.buyerA, po.id);
    expect([resent.state, resent.to]).toEqual(['SENT', s.vendor.email]);
    expect((await getPo(s.buyerA, po.id)).vendorEmail).toMatchObject({ state: 'SENT', to: s.vendor.email, at: expect.any(String) });
    // A later copy that fails says so, even though an earlier one was sent (vendorSentAt stays set).
    await db.emailOutbox.updateMany({ where: { id: (await db.emailOutbox.findFirstOrThrow({ where: { relatedId: po.id, templateKey: 'PO_TO_VENDOR' }, orderBy: { createdAt: 'desc' } })).id }, data: { status: 'FAILED' } });
    const failed = await getPo(s.buyerA, po.id);
    expect([failed.vendorEmail?.state, !!failed.vendorSentAt, failed.vendorEmailFailed]).toEqual(['FAILED', true, true]);
    await db.emailOutbox.updateMany({ where: { relatedId: po.id, templateKey: 'PO_TO_VENDOR', status: 'FAILED' }, data: { status: 'SENT' } });

    // The supplier contact on the PO is used when the vendor has no email.
    const supplier = await db.contact.create({ data: { organizationId: s.org.id, type: 'VENDOR', name: 'Order desk', email: `orders-${uid()}@example.com` } });
    await updatePo(s.buyerA, noEmail.id, s.input({ vendorName: 'Nobody Supply', vendorContactId: null, supplierContactId: supplier.id }));
    const second = await issuePo(s.buyerA, noEmail.id);
    expect(second.poNumber).toBe('2249-PO0501');
    expect((await db.emailOutbox.findFirstOrThrow({ where: { relatedId: second.id, templateKey: 'PO_TO_VENDOR' } })).to).toEqual([supplier.email]);
  });

  it('send to vendor with no address on file: held in Emails to review, and the PO page says so', async () => {
    const s = await setup();
    const draft = await createPo(s.buyerA, s.input({ vendorName: 'Nobody Supply', vendorContactId: null, poNumber: 'NOMAIL-1' }));
    const issued = await issuePo(s.buyerA, draft.id, { emailVendor: false });
    expect(issued.vendorEmail).toEqual({ state: 'NONE', to: null, at: null });
    const r = await sendPoToVendor(s.buyerA, draft.id);
    expect([r.state, r.to]).toEqual(['HELD', null]);
    expect(r.po.vendorEmail).toEqual({ state: 'HELD', to: null, at: null });
    expect((await getPo(s.buyerA, draft.id)).vendorEmail?.state).toBe('HELD');
  });

  it('over the approval limit: no number while waiting; the number is given (and the PO emailed) at approval', async () => {
    const s = await setup({ approvalLimit: 100 });
    await savePoNumbering(s.admin, { style: 'JOB', nextCount: 42, holdUntilEmailed: true });
    const draft = await createPo(s.buyerA, s.input());
    let po = await issuePo(s.buyerA, draft.id);
    expect([po.status, po.numberHeld]).toEqual(['PENDING_APPROVAL', true]);
    const note = await db.notification.findFirstOrThrow({ where: { userId: s.pmUser.id, type: 'po_approval' } });
    expect(note.title).not.toMatch(/~HELD~/);
    po = await decideApproval(s.pm, po.id, { approve: true });
    expect([po.status, po.poNumber]).toEqual(['ISSUED', '2249-PO0042']);
    expect((await db.emailOutbox.findFirstOrThrow({ where: { relatedId: po.id, templateKey: 'PO_TO_VENDOR' } })).status).toBe('SENT');
    expect((await listPos(s.buyerA, { show: 'all' })).find((p) => p.id === po.id)?.numberHeld).toBe(false);
  });

  it('buying from order lists: a new PO has no number until it is issued and emailed', async () => {
    const s = await setup();
    await savePoNumbering(s.admin, { style: 'JOB', nextCount: 7, holdUntilEmailed: true });
    const { id: draftId } = await createDraft(s.admin, s.jobA.id);
    await saveDraft(s.admin, draftId, { rows: [{ ...emptyDraftRow('JS'), description: 'Rebar', quantity: '10', uom: 'EA' }] });
    const order = (await submitOrder(s.admin, draftId)).order;
    const line = { lineId: order.lines[0]!.id, qty: 4, unitCost: 10 };
    // The vendor has no contact with an email yet.
    await expect(assignPo(s.buyerA, order.id, { poNumber: '', vendorName: 'Coastal Steel', lines: [line] })).rejects.toThrow(/supplier’s email/);
    await expect(assignPo(s.buyerA, order.id, { poNumber: 'MADE-UP-1', vendorName: 'Coastal Steel', lines: [line] })).rejects.toThrow(/leave PO # empty/);
    await db.vendor.create({ data: { companyId: s.a.id, name: 'Coastal Steel', contactId: s.vendor.id } });
    const after = await assignPo(s.buyerA, order.id, { poNumber: '', vendorName: 'Coastal Steel', lines: [line] });
    expect(after.lines[0]!.pos.map((p) => [p.poNumber, p.poStatus])).toEqual([['2249-PO0007', 'ISSUED']]);
  });

  it('an admin can issue without emailing, with a reason; others get 403', async () => {
    const s = await setup();
    const draft = await createPo(s.buyerA, s.input({ vendorName: 'Nobody Supply', vendorContactId: null, poNumber: 'AAA-7000' }));
    // Not in hold mode: nothing to bypass.
    expect(await status(issuePoWithoutEmail(s.admin, draft.id, 'Phoned the order in'))).toBe(409);
    await savePoNumbering(s.admin, { style: 'PREFIX', nextCount: 1, holdUntilEmailed: true });
    const held = await createPo(s.buyerA, s.input({ vendorName: 'Nobody Supply', vendorContactId: null }));
    expect((await getPo(s.admin, held.id)).can.issueWithoutEmail).toBe(true);
    expect((await getPo(s.buyerA, held.id)).can.issueWithoutEmail).toBe(false);
    expect(await status(issuePoWithoutEmail(s.buyerA, held.id, 'Phoned the order in'))).toBe(403);
    expect(await status(issuePoWithoutEmail(s.admin, held.id, 'abc'))).toBe(400);
    const po = await issuePoWithoutEmail(s.admin, held.id, 'Phoned the order in to the counter');
    // PREFIX style: the company's prefix + next number, past the one typed earlier.
    expect([po.status, po.poNumber, po.emailVendor]).toEqual(['ISSUED', 'AAA-7001', false]);
    expect(po.numberBypass).toMatchObject({ reason: 'Phoned the order in to the counter', byName: 'Test ADMIN' });
    expect(await db.emailOutbox.count({ where: { relatedId: po.id, templateKey: 'PO_TO_VENDOR' } })).toBe(0);
    const log = await db.auditLog.findFirstOrThrow({ where: { entityId: po.id, action: 'po.number_without_email' } });
    expect([log.userId, log.after]).toEqual([s.admin.userId, { reason: 'Phoned the order in to the counter' }]);
    const row = await db.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } });
    expect([row.numberBypassReason, row.numberBypassedById, !!row.numberBypassedAt]).toEqual(['Phoned the order in to the counter', s.admin.userId, true]);
  });
});

describe('PO numbers: review fixes', () => {
  it('two saves offered the same count at the same moment never both get it', async () => {
    const s = await setup();
    await savePoNumbering(s.admin, { style: 'JOB', nextCount: 124, holdUntilEmailed: false });
    // Both buyers are offered count 0124, on jobs of different companies, and type it in.
    const a = await suggestPoNumber(s.buyerA, s.a.id, { siteId: s.jobA.id });
    const b = await suggestPoNumber(s.buyerB, s.b.id, { siteId: s.jobB.id });
    expect([a.poNumber, b.poNumber]).toEqual(['2249-PO0124', '26-BC249-PO0124']);
    const typed = await Promise.allSettled([
      createPo(s.buyerA, s.input({ poNumber: a.poNumber })),
      createPo(s.buyerB, s.input({ companyId: s.b.id, siteId: s.jobB.id, deliverToYardId: null, poNumber: b.poNumber })),
    ]);
    expect(typed.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((typed.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.message).toMatch(/already used/);

    // Kept the suggestion (auto): each gets its own count, given at save time.
    const next = await suggestPoNumber(s.buyerA, s.a.id, { siteId: s.jobA.id });
    const kept = await Promise.all([
      createPo(s.buyerA, s.input({ poNumber: next.poNumber, poNumberAuto: true })),
      createPo(s.buyerB, s.input({ companyId: s.b.id, siteId: s.jobB.id, deliverToYardId: null, poNumber: next.poNumber, poNumberAuto: true })),
      createPo(s.buyerA, s.input({ poNumber: next.poNumber, poNumberAuto: true })),
    ]);
    const counts = kept.map((p) => Number(p.poNumber.slice(-4))).sort();
    expect(counts).toEqual([125, 126, 127]);
    expect(kept.find((p) => p.companyId === s.b.id)!.poNumber).toMatch(/^26-BC249-PO012[5-7]$/);

    // Prefix style ignores "auto": the number typed (or kept) is saved as it always was.
    await savePoNumbering(s.admin, { style: 'PREFIX', nextCount: 200, holdUntilEmailed: false });
    expect((await createPo(s.buyerA, s.input({ poNumber: 'AAA-5009', poNumberAuto: true }))).poNumber).toBe('AAA-5009');
  });

  it('a real number that happens to start with "Draft-" is never treated as waiting for its number', async () => {
    const s = await setup();
    const po = await createPo(s.buyerA, s.input({ poNumber: 'Draft-2' }));
    expect([po.poNumber, po.numberHeld]).toEqual(['Draft-2', false]);
    expect((await getPoPdf(s.buyerA, po.id, false)).fileName).toBe('PO-Draft-2.pdf');
    expect((await issuePo(s.buyerA, po.id)).poNumber).toBe('Draft-2');
    // The internal placeholder can't be typed.
    await expect(createPo(s.buyerA, s.input({ poNumber: '~HELD~ABC' }))).rejects.toThrow(/can’t start with/);
  });

  it('turning hold on leaves POs that already have a number alone', async () => {
    const s = await setup({ approvalLimit: 100 });
    const plain = await createPo(s.buyerA, s.input({ vendorName: 'Nobody Supply', vendorContactId: null, poNumber: 'AAA-5005', emailVendor: false, lines: [{ description: 'Bolts', qty: 1, uom: 'EA', unitCost: 10 }] }));
    const big = await createPo(s.buyerA, s.input({ vendorName: 'Nobody Supply', vendorContactId: null, poNumber: 'AAA-5006', emailVendor: false }));
    expect((await issuePo(s.buyerA, big.id)).status).toBe('PENDING_APPROVAL');
    await savePoNumbering(s.admin, { style: 'PREFIX', nextCount: 1, holdUntilEmailed: true });
    // Nothing to bypass on a PO that already has its number.
    expect((await getPo(s.admin, big.id)).can.issueWithoutEmail).toBe(false);
    expect(await status(issuePoWithoutEmail(s.admin, big.id, 'Phoned the order in'))).toBe(409);
    // No supplier email needed, and the "don't email the vendor" choice is kept.
    const issued = await issuePo(s.buyerA, plain.id);
    expect([issued.status, issued.poNumber, issued.emailVendor]).toEqual(['ISSUED', 'AAA-5005', false]);
    const approved = await decideApproval(s.pm, big.id, { approve: true });
    expect([approved.status, approved.poNumber, approved.emailVendor]).toEqual(['ISSUED', 'AAA-5006', false]);
    expect(await db.emailOutbox.count({ where: { relatedId: { in: [plain.id, big.id] }, templateKey: 'PO_TO_VENDOR' } })).toBe(0);
    // New POs wait for their number as usual.
    const waiting = await createPo(s.buyerA, s.input({ poNumber: '' }));
    expect(waiting.numberHeld).toBe(true);
    expect((await getPo(s.admin, waiting.id)).can.issueWithoutEmail).toBe(true);
  });

  it('issuing without emailing is all or nothing: a PO already issued keeps its email choice and gets no bypass record', async () => {
    const s = await setup();
    await savePoNumbering(s.admin, { style: 'JOB', nextCount: 60, holdUntilEmailed: true });
    const draft = await createPo(s.buyerA, s.input());
    const issued = await issuePo(s.buyerA, draft.id);
    expect([issued.poNumber, issued.emailVendor]).toEqual(['2249-PO0060', true]);
    expect(await status(issuePoWithoutEmail(s.admin, draft.id, 'Phoned the order in'))).toBe(409);
    const row = await db.purchaseOrder.findUniqueOrThrow({ where: { id: draft.id } });
    expect([row.emailVendor, row.numberBypassReason]).toEqual([true, null]);
    expect(await db.auditLog.count({ where: { entityId: draft.id, action: 'po.number_without_email' } })).toBe(0);
  });
});
