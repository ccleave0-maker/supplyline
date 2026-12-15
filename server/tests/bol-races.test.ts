// Two people (or a retry after a lost reply) acting on the same load at the same moment.
// Each test runs the two calls together (Promise.allSettled) and checks that the check and
// the change happened as one step: nothing is counted, taken, put back or sent twice.

import { afterAll, describe, expect, it } from 'vitest';
import { emptyDraftRow, type BolDetail, type BolInput } from '@supplyline/core/models';
import { db } from '../src/lib/db';
import { availableLots, cancelBol, createBol, getBol, issueBol, receiveBol, shipBol, updateBol } from '../src/services/bols';
import { createDraft, saveDraft, submitOrder } from '../src/services/orders';
import { postPoToLoadBoard } from '../src/services/po-bol';
import { createPo, issuePo } from '../src/services/purchasing';
import { localToday, rescheduleBol, sendDeliveryReminders } from '../src/services/schedule';
import { saveStockCheck } from '../src/services/yard';
import { makeOrg, makeUser, uid } from './helpers';

afterAll(() => db.$disconnect());

const row = (description: string, quantity: string) => ({ ...emptyDraftRow('JS'), description, quantity, uom: 'EA' });
const locOf = async (siteId: string) => (await db.shippingLocation.findFirstOrThrow({ where: { siteId } })).id;
const addDays = (d: string, n: number) => new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
const settled = async <T,>(...calls: Promise<T>[]) => {
  const r = await Promise.allSettled(calls);
  return { ok: r.filter((x) => x.status === 'fulfilled').length, errors: r.filter((x): x is PromiseRejectedResult => x.status === 'rejected').map((x) => String(x.reason?.message ?? x.reason)) };
};
const lotQty = async (lotId: string) => Number((await db.inventoryLot.findUniqueOrThrow({ where: { id: lotId } })).qtyAvailable);

async function setup() {
  const o = await makeOrg();
  const { auth: site } = await makeUser(o.org.id, ['SITE'], o.a.id, [o.jobA.id]);
  const { auth: yard } = await makeUser(o.org.id, ['YARD'], o.a.id, [o.yard.id]);
  const { auth: yard2 } = await makeUser(o.org.id, ['YARD'], o.a.id, [o.yard.id]);
  const { auth: buyer } = await makeUser(o.org.id, ['PROCUREMENT'], o.a.id);
  const { id } = await createDraft(site, o.jobA.id);
  await saveDraft(site, id, { rows: [row('20M rebar', '10'), row('Tie wire', '5')] });
  const order = (await submitOrder(site, id)).order;
  await saveStockCheck(yard, order.id, { yardId: o.yard.id, lines: order.lines.map((l) => ({ lineId: l.id, qtyAvailable: Number(l.quantity) })) });
  const yardLoc = await locOf(o.yard.id);
  const jobLoc = await locOf(o.jobA.id);
  const lots = await availableLots(yard, yardLoc);
  const rebar = lots.find((l) => l.description === '20M rebar')!;
  const wire = lots.find((l) => l.description === 'Tie wire')!;
  const input = (date: string | null, lines: { lotId: string; qty: number }[], extra: Partial<BolInput> = {}): BolInput => ({
    companyId: o.a.id,
    ...extra,
    stops: [
      { key: 'p', kind: 'PICKUP', locationId: yardLoc, plannedDate: date },
      { key: 'd', kind: 'DROP', locationId: jobLoc, plannedDate: date },
    ],
    lines: lines.map((l) => ({ ...l, pickupKey: 'p', dropKey: 'd' })),
  });
  /** The editor's copy of a draft, as BolEditScreen sends it back. */
  const edited = (b: BolDetail, patch: Partial<BolInput> = {}, qty?: number): BolInput => ({
    companyId: b.companyId,
    carrierContactId: b.carrier?.id ?? null,
    driverName: b.driverName,
    truckUnit: b.truckUnit,
    notes: b.notes,
    baseUpdatedAt: b.updatedAt,
    stops: b.stops.map((s) => ({ key: s.id, kind: s.kind, locationId: s.location.id, plannedDate: s.plannedDate, plannedTime: s.plannedTime })),
    lines: b.lines.map((l) => ({ lotId: l.lotId!, qty: qty ?? l.qty, pickupKey: l.pickupStopId, dropKey: l.dropStopId })),
    ...patch,
  });
  return { ...o, yardSite: o.yard, site, yard, yard2, buyer, order, yardLoc, jobLoc, rebar, wire, input, edited };
}

/** A milk run: rebar to the job, tie wire to a laydown area — two drop stops. */
async function milkRun(s: Awaited<ReturnType<typeof setup>>) {
  const laydown = await db.shippingLocation.create({ data: { organizationId: s.org.id, companyId: s.a.id, businessName: `Laydown ${uid()}` } });
  const b = await createBol(s.yard, {
    companyId: s.a.id,
    stops: [
      { key: 'p', kind: 'PICKUP', locationId: s.yardLoc, plannedDate: null },
      { key: 'd1', kind: 'DROP', locationId: s.jobLoc, plannedDate: null },
      { key: 'd2', kind: 'DROP', locationId: laydown.id, plannedDate: null },
    ],
    lines: [
      { lotId: s.rebar.lotId, qty: 10, pickupKey: 'p', dropKey: 'd1' },
      { lotId: s.wire.lotId, qty: 5, pickupKey: 'p', dropKey: 'd2' },
    ],
  });
  return issueBol(s.yard, b.id);
}
const receiveAll = (s: { yard: Parameters<typeof receiveBol>[0] }, b: BolDetail, stopId: string, who = s.yard) =>
  receiveBol(who, b.id, { stopId, lines: b.lines.filter((l) => l.dropStopId === stopId).map((l) => ({ bolLineId: l.id, qtyReceived: l.qty, damaged: false })) });

describe('draft loads: whole-list editor', () => {
  it('a save from an editor opened before someone else saved is refused, not a silent wipe (state F8, quantities Q4)', async () => {
    const s = await setup();
    const draft = await createBol(s.yard, s.input('2026-11-03', [{ lotId: s.rebar.lotId, qty: 2 }]));
    const openedByA = await getBol(s.yard, draft.id);
    const openedByB = await getBol(s.yard2, draft.id);
    // B books the truck and saves first.
    await updateBol(s.yard2, draft.id, s.edited(openedByB, { driverName: 'Sam Lee', truckUnit: 'T-7' }));
    // A, still on the old copy, changes the quantity: refused with a clear message, B's truck stays.
    await expect(updateBol(s.yard, draft.id, s.edited(openedByA, {}, 3))).rejects.toMatchObject({
      status: 409,
      message: 'Someone else changed this load while you were editing. Reload to see their changes.',
    });
    const now = await getBol(s.yard, draft.id);
    expect([now.driverName, now.truckUnit, now.lines[0]!.qty]).toEqual(['Sam Lee', 'T-7', 2]);
    // After reloading, A's save goes through; an older app that sends no version still saves.
    await updateBol(s.yard, draft.id, s.edited(now, {}, 3));
    await updateBol(s.yard, draft.id, { ...s.edited(await getBol(s.yard, draft.id), {}, 4), baseUpdatedAt: undefined });
    expect((await getBol(s.yard, draft.id)).lines[0]!.qty).toBe(4);
  });

  it('a stale editor can’t undo a move made on the schedule board (editors F3)', async () => {
    const s = await setup();
    const draft = await createBol(s.yard, s.input('2026-11-04', []));
    const opened = await getBol(s.yard, draft.id);
    await rescheduleBol(s.yard2, draft.id, { shiftDays: 1, notify: false });
    await expect(updateBol(s.yard, draft.id, s.edited(opened, { driverName: 'Pat' }))).rejects.toMatchObject({ status: 409 });
    expect((await getBol(s.yard, draft.id)).stops.map((x) => x.plannedDate)).toEqual(['2026-11-05', '2026-11-05']);
  });

  it('saving a draft doesn’t send the "delivery tomorrow" reminder again; a new date does (editors F1, jobs F1)', async () => {
    const s = await setup();
    const now = new Date();
    const tomorrow = addDays(localToday(now), 1);
    const draft = await createBol(s.yard, s.input(tomorrow, [{ lotId: s.rebar.lotId, qty: 1 }]));
    const reminders = () => db.emailOutbox.count({ where: { relatedId: draft.id, subject: { startsWith: 'Delivery tomorrow' } } });
    await sendDeliveryReminders(now, { anyHour: true });
    expect(await reminders()).toBe(1);
    // The dispatcher adds the driver and another item that afternoon.
    await updateBol(s.yard, draft.id, s.edited(await getBol(s.yard, draft.id), { driverName: 'Sam Lee', lines: [
      { lotId: s.rebar.lotId, qty: 1, pickupKey: draft.stops[0]!.id, dropKey: draft.stops[1]!.id },
      { lotId: s.wire.lotId, qty: 2, pickupKey: draft.stops[0]!.id, dropKey: draft.stops[1]!.id },
    ] }));
    await sendDeliveryReminders(now, { anyHour: true });
    expect(await reminders()).toBe(1);
    // Moving the delivery to another day in the editor clears it, so the new day gets its reminder.
    const b = await getBol(s.yard, draft.id);
    await updateBol(s.yard, draft.id, s.edited(b, { stops: b.stops.map((x) => ({ key: x.id, kind: x.kind, locationId: x.location.id, plannedDate: addDays(tomorrow, 1), plannedTime: null })) }));
    expect((await db.bolStop.findMany({ where: { bolId: draft.id } })).every((x) => x.reminderSentAt === null)).toBe(true);
  });

  it('issuing while a save of the draft lands uses the saved lines, and a save after issuing is refused (editors F3, state F7, jobs F1)', async () => {
    const s = await setup();
    for (let i = 0; i < 4; i++) {
      const before = await lotQty(s.rebar.lotId);
      const draft = await createBol(s.yard, s.input('2026-11-06', [{ lotId: s.rebar.lotId, qty: 2 }]));
      const opened = await getBol(s.yard2, draft.id);
      await settled(updateBol(s.yard2, draft.id, s.edited(opened, {}, 1)), issueBol(s.yard, draft.id));
      const b = await getBol(s.yard, draft.id);
      expect(b.status).toBe('ISSUED');
      // What left the yard is exactly what the issued BOL says.
      expect(before - (await lotQty(s.rebar.lotId))).toBe(b.lines[0]!.qty);
      await cancelBol(s.yard, draft.id);
    }
  });

  // Today the company's BOL-number counter already queues two issues of the same company (and a lot
  // belongs to one company), so this held before too; the lot is now also taken out only if it's there.
  it('two loads taking the last of one lot can’t both be issued (state F7, quantities Q10)', async () => {
    const s = await setup();
    const a = await createBol(s.yard, s.input('2026-11-07', [{ lotId: s.rebar.lotId, qty: 10 }]));
    const b = await createBol(s.yard2, s.input('2026-11-07', [{ lotId: s.rebar.lotId, qty: 10 }]));
    const r = await settled(issueBol(s.yard, a.id), issueBol(s.yard2, b.id));
    expect(r.ok).toBe(1);
    expect(r.errors[0]).toMatch(/Only 0 EA of "20M rebar" is left/);
    expect(await lotQty(s.rebar.lotId)).toBe(0);
  });
});

describe('issued loads', () => {
  it('two people receiving the same stop at once make one receipt (state F4, quantities Q1)', async () => {
    const s = await setup();
    const b = await issueBol(s.yard, (await createBol(s.yard, s.input(null, [{ lotId: s.rebar.lotId, qty: 4 }]))).id);
    const drop = b.stops.find((x) => x.kind === 'DROP')!;
    const r = await settled(receiveAll(s, b, drop.id), receiveAll(s, b, drop.id, s.yard2));
    expect(r.ok).toBe(1);
    expect(await db.siteReceipt.count({ where: { bolId: b.id } })).toBe(1);
    const atJob = await db.inventoryLot.findMany({ where: { locationId: s.jobLoc, parentLotId: s.rebar.lotId } });
    expect(atJob.reduce((t, l) => t + Number(l.qtyIn), 0)).toBe(4);
    const item = await db.siteInventoryItem.findFirstOrThrow({ where: { orderLineId: s.order.lines.find((l) => l.description === '20M rebar')!.id } });
    expect(Number(item.qtyReceived)).toBe(4);
  });

  it('a milk-run stop that is already received can’t be received again (retry after a lost reply) (state F4, quantities Q1)', async () => {
    const s = await setup();
    const b = await milkRun(s);
    const [d1, d2] = b.stops.filter((x) => x.kind === 'DROP');
    await receiveAll(s, b, d1!.id);
    // The phone never got the answer and the foreman presses Save again on the same form.
    await expect(receiveAll(s, b, d1!.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/^This stop was already received by Test YARD at .+\. Reload to see it\.$/) });
    expect((await getBol(s.yard, b.id)).stops.find((x) => x.id === d1!.id)!.canReceive).toBe(false);
    await receiveAll(s, b, d2!.id);
    expect((await getBol(s.yard, b.id)).status).toBe('RECEIVED');
    expect(await db.siteReceipt.count({ where: { bolId: b.id } })).toBe(2);
  });

  it('both stops of a milk run received at the same moment close the BOL (quantities Q1)', async () => {
    const s = await setup();
    const b = await milkRun(s);
    const [d1, d2] = b.stops.filter((x) => x.kind === 'DROP');
    const r = await settled(receiveAll(s, b, d1!.id), receiveAll(s, b, d2!.id, s.yard2));
    expect(r.ok).toBe(2);
    expect((await getBol(s.yard, b.id)).status).toBe('RECEIVED');
  });

  it('cancelling twice at once puts the stock back once (state F6, quantities Q10)', async () => {
    const s = await setup();
    const start = await lotQty(s.rebar.lotId);
    const b = await issueBol(s.yard, (await createBol(s.yard, s.input(null, [{ lotId: s.rebar.lotId, qty: 6 }]))).id);
    expect(await lotQty(s.rebar.lotId)).toBe(start - 6);
    const r = await settled(cancelBol(s.yard, b.id), cancelBol(s.yard2, b.id));
    expect(r.ok).toBe(1);
    expect(r.errors[0]).toMatch(/already been cancelled/);
    expect(await lotQty(s.rebar.lotId)).toBe(start);
    const item = await db.siteInventoryItem.findFirstOrThrow({ where: { orderLineId: s.order.lines.find((l) => l.description === '20M rebar')!.id } });
    expect(Number(item.qtyShipped)).toBe(0);
  });

  it('a cancel crossing a receive: only one of them happens (state F6, quantities Q10)', async () => {
    const s = await setup();
    const start = await lotQty(s.rebar.lotId);
    const b = await issueBol(s.yard, (await createBol(s.yard, s.input(null, [{ lotId: s.rebar.lotId, qty: 6 }]))).id);
    const drop = b.stops.find((x) => x.kind === 'DROP')!;
    const r = await settled<unknown>(cancelBol(s.yard, b.id), receiveAll(s, b, drop.id, s.yard2));
    expect(r.ok).toBe(1);
    const after = await getBol(s.yard, b.id);
    const atJob = (await db.inventoryLot.findMany({ where: { locationId: s.jobLoc, parentLotId: s.rebar.lotId } })).reduce((t, l) => t + Number(l.qtyIn), 0);
    if (after.status === 'CANCELLED') expect([await lotQty(s.rebar.lotId), atJob]).toEqual([start, 0]);
    else expect([after.status, await lotQty(s.rebar.lotId), atJob]).toEqual(['RECEIVED', start - 6, 6]);
  });

  it('"truck left" pressed twice at once sends the notices once (quantities Q10)', async () => {
    const s = await setup();
    const b = await issueBol(s.yard, (await createBol(s.yard, s.input(null, [{ lotId: s.rebar.lotId, qty: 1 }]))).id);
    const r = await settled(shipBol(s.yard, b.id), shipBol(s.yard2, b.id));
    expect(r.ok).toBe(1);
    expect(r.errors[0]).toMatch(/on the way/);
    expect(await db.auditLog.count({ where: { action: 'bol.ship', entityId: b.id } })).toBe(1);
  });
});

describe('schedule and reminders', () => {
  it('two reminder runs at the same time remind each stop once (jobs F2/F3)', async () => {
    const s = await setup();
    const now = new Date();
    const b = await createBol(s.yard, s.input(addDays(localToday(now), 1), [{ lotId: s.rebar.lotId, qty: 1 }]));
    await settled(sendDeliveryReminders(now, { anyHour: true }), sendDeliveryReminders(now, { anyHour: true }));
    expect(await db.emailOutbox.count({ where: { relatedId: b.id, subject: { startsWith: 'Delivery tomorrow' } } })).toBe(1);
  });

  it('a load moved to another day while the reminder run is going isn’t marked reminded for the new day (jobs F3)', async () => {
    const s = await setup();
    const now = new Date();
    const tomorrow = addDays(localToday(now), 1);
    for (let i = 0; i < 4; i++) {
      const b = await createBol(s.yard, s.input(tomorrow, [{ lotId: s.rebar.lotId, qty: 1 }]));
      await settled<unknown>(sendDeliveryReminders(now, { anyHour: true }), rescheduleBol(s.yard2, b.id, { shiftDays: 3, notify: false }));
      // Whichever came first, the stop is now three days out, so its reminder is still to come.
      const drop = await db.bolStop.findFirstOrThrow({ where: { bolId: b.id, kind: 'DROP' } });
      expect(drop.plannedDate?.toISOString().slice(0, 10)).toBe(addDays(tomorrow, 3));
      expect(drop.reminderSentAt).toBeNull();
    }
  });

  it('two moves of the same load at once both count, from the stops as they are (quantities Q4)', async () => {
    const s = await setup();
    const b = await createBol(s.yard, s.input('2026-11-10', []));
    const r = await settled(rescheduleBol(s.yard, b.id, { shiftDays: 1, notify: false }), rescheduleBol(s.yard2, b.id, { shiftDays: 1, notify: false }));
    expect(r.ok).toBe(2);
    expect((await getBol(s.yard, b.id)).stops.map((x) => x.plannedDate)).toEqual(['2026-11-12', '2026-11-12']);
  });
});

describe('PO to the load board', () => {
  it('two buyers posting the same PO at once make one planned load (state F22, quantities Q13)', async () => {
    const s = await setup();
    const { id } = await createDraft(s.site, s.jobA.id);
    await saveDraft(s.site, id, { rows: [row('Rebar 25M', '40')] });
    const ord = (await submitOrder(s.site, id)).order;
    const vendorName = `Mill ${uid()}`;
    const newPo = async (qty: number) =>
      issuePo(
        s.buyer,
        (await createPo(s.buyer, { companyId: s.a.id, poNumber: `P-${uid()}`, vendorName, siteId: s.jobA.id, deliverToYardId: s.yardSite.id, orderedDate: null, expectedDate: null, lines: [{ orderLineId: ord.lines[0]!.id, description: 'Rebar 25M', qty, uom: 'EA', unitCost: 12 }] })).id,
      );
    // An earlier PO from this vendor already made the vendor's pick-up location.
    await postPoToLoadBoard(s.buyer, (await newPo(5)).id, { priority: 'NORMAL' });
    const po = await newPo(40);
    const r = await settled(postPoToLoadBoard(s.buyer, po.id, { priority: 'HIGH' }), postPoToLoadBoard(s.buyer, po.id, { priority: 'HIGH' }));
    expect(r.ok).toBe(1);
    expect(r.errors[0]).toMatch(/already received or on a load/);
    const vendorLots = await db.inventoryLot.findMany({ where: { purchaseOrderLineId: po.lines[0]!.id, source: 'VENDOR' } });
    expect(vendorLots.reduce((t, l) => t + Number(l.qtyIn), 0)).toBe(40);
  });
});
