// Two people (or one retried save) acting on the same yard / buying records at the same moment.
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULT_PURCHASING, emptyDraftRow } from '@supplyline/core/models';
import { db } from '../src/lib/db';
import { availableLots, createBol, issueBol } from '../src/services/bols';
import { createDraft, saveDraft, submitOrder } from '../src/services/orders';
import { assignPo, getProcurementOrder, updatePoLine } from '../src/services/procurement';
import { cancelPo, decideApproval, savePurchasingSettings } from '../src/services/purchasing';
import { createReceipt, lookupForReceiving, saveStockCheck } from '../src/services/yard';
import { makeOrg, makeUser, uid } from './helpers';

afterAll(() => db.$disconnect());

const row = (description: string, quantity: string, uom = 'EA') => ({ ...emptyDraftRow('JS'), description, quantity, uom });

async function setup(settings: Partial<typeof DEFAULT_PURCHASING> = {}) {
  const o = await makeOrg();
  const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
  const { auth: site } = await makeUser(o.org.id, ['SITE'], o.a.id, [o.jobA.id]);
  const { auth: yard } = await makeUser(o.org.id, ['YARD'], o.a.id, [o.yard.id]);
  const { auth: yard2 } = await makeUser(o.org.id, ['YARD'], o.a.id, [o.yard.id]);
  const { auth: buyer } = await makeUser(o.org.id, ['PROCUREMENT'], o.a.id);
  const { auth: buyer2 } = await makeUser(o.org.id, ['PROCUREMENT'], o.a.id);
  await savePurchasingSettings(admin, o.a.id, { ...DEFAULT_PURCHASING, ...settings });
  const { id } = await createDraft(site, o.jobA.id);
  await saveDraft(site, id, { rows: [row('20M rebar', '10'), row('Tie wire', '5', 'ROLL')] });
  const order = (await submitOrder(site, id)).order;
  return { ...o, yardSite: o.yard, admin, site, yard, yard2, buyer, buyer2, order, l1: order.lines[0]!, l2: order.lines[1]! };
}

const yardLots = (lineId: string) => db.inventoryLot.findMany({ where: { orderLineId: lineId, source: 'YARD_STOCK' } });

/** L1 on a new, issued PO for 10 @ $10; returns the PO line. */
async function bought(s: Awaited<ReturnType<typeof setup>>) {
  const poNumber = `R-${uid()}`;
  const view = await assignPo(s.buyer, s.order.id, { poNumber, vendorName: 'Coastal Steel', yardId: s.yardSite.id, lines: [{ lineId: s.l1.id, qty: 10, unitCost: 10 }] });
  const pos = view.lines.find((l) => l.id === s.l1.id)!.pos;
  const pl = pos[pos.length - 1]!;
  return { poNumber, poLineId: pl.poLineId, purchaseOrderId: pl.purchaseOrderId };
}

describe('yard stock check (F9, F23, Q9)', () => {
  it('two stock checks of the same list at once make one yard-stock lot, not two', async () => {
    const s = await setup();
    const input = { yardId: s.yardSite.id, lines: [{ lineId: s.l1.id, qtyAvailable: 10 }] };
    await Promise.all([saveStockCheck(s.yard, s.order.id, input), saveStockCheck(s.yard2, s.order.id, input)]);
    const lots = await yardLots(s.l1.id);
    expect(lots.map((l) => [Number(l.qtyIn), Number(l.qtyAvailable)])).toEqual([[10, 10]]);
  });

  it('a stock check saved while a BOL ships from the lot keeps the shipment', async () => {
    const s = await setup();
    await saveStockCheck(s.yard, s.order.id, { yardId: s.yardSite.id, lines: [{ lineId: s.l1.id, qtyAvailable: 10 }] });
    const yardLoc = (await db.shippingLocation.findFirstOrThrow({ where: { siteId: s.yardSite.id } })).id;
    const jobLoc = (await db.shippingLocation.findFirstOrThrow({ where: { siteId: s.jobA.id } })).id;
    const lot = (await availableLots(s.yard, yardLoc)).find((l) => l.description === '20M rebar')!;
    const bol = await createBol(s.yard, {
      companyId: s.a.id,
      stops: [
        { key: 'p', kind: 'PICKUP', locationId: yardLoc },
        { key: 'd', kind: 'DROP', locationId: jobLoc },
      ],
      lines: [{ lotId: lot.lotId, qty: 4, pickupKey: 'p', dropKey: 'd' }],
    });
    // The yard re-saves the same count while the shipper issues the BOL.
    await Promise.all([issueBol(s.yard, bol.id), saveStockCheck(s.yard2, s.order.id, { yardId: s.yardSite.id, lines: [{ lineId: s.l1.id, qtyAvailable: 10 }] })]);
    const after = await yardLots(s.l1.id);
    expect(after.map((l) => [Number(l.qtyIn), Number(l.qtyAvailable)])).toEqual([[10, 6]]);
  });

  it('counting 0 keeps a lot that a planned BOL uses (at 0), so issuing it says there is none left', async () => {
    const s = await setup();
    await saveStockCheck(s.yard, s.order.id, { yardId: s.yardSite.id, lines: [{ lineId: s.l1.id, qtyAvailable: 10 }] });
    const yardLoc = (await db.shippingLocation.findFirstOrThrow({ where: { siteId: s.yardSite.id } })).id;
    const jobLoc = (await db.shippingLocation.findFirstOrThrow({ where: { siteId: s.jobA.id } })).id;
    const lot = (await availableLots(s.yard, yardLoc)).find((l) => l.description === '20M rebar')!;
    const bol = await createBol(s.yard, {
      companyId: s.a.id,
      stops: [
        { key: 'p', kind: 'PICKUP', locationId: yardLoc },
        { key: 'd', kind: 'DROP', locationId: jobLoc },
      ],
      lines: [{ lotId: lot.lotId, qty: 4, pickupKey: 'p', dropKey: 'd' }],
    });
    await saveStockCheck(s.yard, s.order.id, { yardId: s.yardSite.id, lines: [{ lineId: s.l1.id, qtyAvailable: 0 }] });
    const kept = await db.inventoryLot.findUnique({ where: { id: lot.lotId } });
    expect([Number(kept?.qtyIn), Number(kept?.qtyAvailable)]).toEqual([0, 0]);
    expect((await db.bOLLine.findFirstOrThrow({ where: { bolId: bol.id } })).sourceLotId).toBe(lot.lotId);
    await expect(issueBol(s.yard, bol.id)).rejects.toThrow(/Only 0/);
    // A lot nothing points at still goes away at 0.
    await saveStockCheck(s.yard, s.order.id, { yardId: s.yardSite.id, lines: [{ lineId: s.l2.id, qtyAvailable: 5 }] });
    await saveStockCheck(s.yard, s.order.id, { yardId: s.yardSite.id, lines: [{ lineId: s.l2.id, qtyAvailable: 0 }] });
    expect(await yardLots(s.l2.id)).toEqual([]);
  });
});

describe('yard receiving (F5, Q2)', () => {
  it('the same receipt saved twice at once (a retried save) is one receipt and one lot', async () => {
    const s = await setup();
    const { poLineId, purchaseOrderId } = await bought(s);
    const input = { yardId: s.yardSite.id, purchaseOrderId, clientRef: `ref-${uid()}`, lines: [{ poLineId, qtyReceived: 10, problem: false }] };
    const [a, b] = await Promise.all([createReceipt(s.yard, input), createReceipt(s.yard, input)]);
    expect(a.id).toBe(b.id);
    expect(await db.yardReceipt.count({ where: { purchaseOrderId } })).toBe(1);
    expect(await db.inventoryLot.count({ where: { orderLineId: s.l1.id, source: 'PO_RECEIPT' } })).toBe(1);
    // And again after the reply was lost (one after the other): still the same receipt.
    expect((await createReceipt(s.yard, input)).id).toBe(a.id);
  });

  it('a second delivery with the same numbers (a split load) is a second receipt, not taken for a retry', async () => {
    const s = await setup();
    const { poLineId, purchaseOrderId } = await bought(s);
    // Pallet 1 and pallet 2, 5 each, received one after the other: a new lookup each time (a new ref),
    // and an older app that sends no ref at all.
    const pallet = (clientRef?: string) => createReceipt(s.yard, { yardId: s.yardSite.id, purchaseOrderId, clientRef, lines: [{ poLineId, qtyReceived: 5, problem: false }] });
    const first = await pallet(`ref-${uid()}`);
    const second = await pallet(`ref-${uid()}`);
    expect(second.id).not.toBe(first.id);
    const third = await pallet(undefined);
    const fourth = await pallet(undefined);
    expect(new Set([first.id, second.id, third.id, fourth.id]).size).toBe(4);
    const lines = await db.yardReceiptLine.findMany({ where: { purchaseOrderLineId: poLineId } });
    expect(lines.reduce((a, l) => a + Number(l.qtyReceived), 0)).toBe(20);
    expect(await db.inventoryLot.count({ where: { orderLineId: s.l1.id, source: 'PO_RECEIPT' } })).toBe(4);
  });

  it('one person’s ref never returns someone else’s receipt', async () => {
    const s = await setup();
    const { poLineId, purchaseOrderId } = await bought(s);
    const input = { yardId: s.yardSite.id, purchaseOrderId, clientRef: `ref-${uid()}`, lines: [{ poLineId, qtyReceived: 5, problem: false }] };
    const a = await createReceipt(s.yard, input);
    const b = await createReceipt(s.yard2, input);
    expect(b.id).not.toBe(a.id);
  });

  it('two yard people receiving the same PO at once: the second sees what the first received', async () => {
    const s = await setup();
    const { poLineId, purchaseOrderId } = await bought(s);
    const input = { yardId: s.yardSite.id, purchaseOrderId, lines: [{ poLineId, qtyReceived: 10, problem: false }] };
    await Promise.all([createReceipt(s.yard, input), createReceipt(s.yard2, input)]);
    const lines = await db.yardReceiptLine.findMany({ where: { purchaseOrderLineId: poLineId } });
    // Expected 10 on the first, 0 left on the second (so the OVER warning is true), not 10 and 10.
    expect(lines.map((l) => Number(l.qtyExpected)).sort()).toEqual([0, 10]);
  });

  it('a receiving screen opened before the PO was cancelled can’t receive against it', async () => {
    const s = await setup();
    const { poNumber, poLineId, purchaseOrderId } = await bought(s);
    const found = await lookupForReceiving(s.yard, poNumber);
    expect(found.lines.map((l) => l.poLineId)).toEqual([poLineId]);
    await cancelPo(s.buyer, purchaseOrderId);
    await expect(createReceipt(s.yard, { yardId: s.yardSite.id, purchaseOrderId, lines: [{ poLineId, qtyReceived: 10, problem: false }] })).rejects.toThrow(/was cancelled/);
    expect(await db.yardReceipt.count({ where: { purchaseOrderId } })).toBe(0);
  });
});

describe('Buying (F3, Q3)', () => {
  it('two buyers putting the same line on a PO at once: one PO, the other is told to reload', async () => {
    const s = await setup();
    const seen = (await getProcurementOrder(s.buyer, s.order.id)).lines.find((l) => l.id === s.l1.id)!.pos.map((p) => p.poLineId);
    const buy = (auth: typeof s.buyer, vendorName: string) =>
      assignPo(auth, s.order.id, { poNumber: `R-${uid()}`, vendorName, lines: [{ lineId: s.l1.id, qty: 10, unitCost: 10, seenPoLineIds: seen }] });
    const results = await Promise.allSettled([buy(s.buyer, 'Coastal Steel'), buy(s.buyer2, 'Harbour Supply')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(String(failed.reason)).toMatch(/L\d+ was just put on PO .* \(maybe by your last save\)\. Reload to see what’s left to buy\./);
    expect(await db.purchaseOrderLine.count({ where: { orderLineId: s.l1.id } })).toBe(1);
  });

  it('a stale panel is refused; buying more on purpose (from a fresh view, or an older app) still works', async () => {
    const s = await setup();
    const seen: string[] = [];
    await assignPo(s.buyer, s.order.id, { poNumber: `R-${uid()}`, vendorName: 'Coastal Steel', lines: [{ lineId: s.l1.id, qty: 10, seenPoLineIds: seen }] });
    await expect(
      assignPo(s.buyer2, s.order.id, { poNumber: `R-${uid()}`, vendorName: 'Harbour Supply', lines: [{ lineId: s.l1.id, qty: 10, seenPoLineIds: seen }] }),
    ).rejects.toThrow(/was just put on PO/);
    const now = (await getProcurementOrder(s.buyer2, s.order.id)).lines.find((l) => l.id === s.l1.id)!.pos.map((p) => p.poLineId);
    await assignPo(s.buyer2, s.order.id, { poNumber: `R-${uid()}`, vendorName: 'Harbour Supply', lines: [{ lineId: s.l1.id, qty: 2, seenPoLineIds: now }] });
    await assignPo(s.buyer2, s.order.id, { poNumber: `R-${uid()}`, vendorName: 'Harbour Supply', lines: [{ lineId: s.l1.id, qty: 1 }] });
    expect(await db.purchaseOrderLine.count({ where: { orderLineId: s.l1.id } })).toBe(3);
  });
});

describe('editing one PO line from Buying (F4)', () => {
  it('follows the PO rules: not on a cancelled PO, not below what was received, revision on price changes', async () => {
    const s = await setup();
    const { poLineId, purchaseOrderId } = await bought(s);
    // An ETA-only change is not a revision; a price change on the committed PO is.
    await updatePoLine(s.buyer, poLineId, { vendorEta: '2026-12-20' });
    expect((await db.purchaseOrder.findUniqueOrThrow({ where: { id: purchaseOrderId } })).revision).toBe(0);
    await updatePoLine(s.buyer, poLineId, { unitCost: 12 });
    expect((await db.purchaseOrder.findUniqueOrThrow({ where: { id: purchaseOrderId } })).revision).toBe(1);
    // Changing only the ETA doesn't put an old price back.
    await updatePoLine(s.buyer, poLineId, { vendorEta: '2026-12-21' });
    expect(Number((await db.purchaseOrderLine.findUniqueOrThrow({ where: { id: poLineId } })).unitCost)).toBe(12);

    await createReceipt(s.yard, { yardId: s.yardSite.id, purchaseOrderId, lines: [{ poLineId, qtyReceived: 6, problem: false }] });
    await expect(updatePoLine(s.buyer, poLineId, { qty: 5 })).rejects.toThrow(/6 already received/);
    await updatePoLine(s.buyer, poLineId, { qty: 6 });

    const other = await bought(s);
    await cancelPo(s.buyer, other.purchaseOrderId);
    await expect(updatePoLine(s.buyer, other.poLineId, { vendorEta: '2026-12-22' })).rejects.toThrow(/cancelled/);
  });

  it('two buyers each raising a line at once can’t take the PO over the approval limit together', async () => {
    const s = await setup({ approvalLimit: 1000 });
    const view = await assignPo(s.admin, s.order.id, {
      poNumber: `R-${uid()}`,
      vendorName: 'Coastal Steel',
      lines: [
        { lineId: s.l1.id, qty: 10, unitCost: 40 },
        { lineId: s.l2.id, qty: 5, unitCost: 80 },
      ],
    });
    const p1 = view.lines.find((l) => l.id === s.l1.id)!.pos[0]!;
    const p2 = view.lines.find((l) => l.id === s.l2.id)!.pos[0]!;
    expect(p1.poStatus).toBe('ISSUED');
    // 800 now; each change alone makes 950, both together 1100.
    const results = await Promise.allSettled([updatePoLine(s.buyer, p1.poLineId, { unitCost: 55 }), updatePoLine(s.buyer2, p2.poLineId, { unitCost: 110 })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(String((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason)).toMatch(/over the approval limit/);
  });
});

describe('lock order: POs before order lines, as Purchasing takes them (no deadlocks)', () => {
  const ROUNDS = 6;
  const reasons = (results: PromiseSettledResult<unknown>[]) => results.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map((r) => String(r.reason));

  it('receiving a PO while a buyer cancels it: one wins, the other gets a plain answer', async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const s = await setup();
      const { poLineId, purchaseOrderId } = await bought(s);
      const results = await Promise.allSettled([
        createReceipt(s.yard, { yardId: s.yardSite.id, purchaseOrderId, lines: [{ poLineId, qtyReceived: 10, problem: false }] }),
        cancelPo(s.buyer, purchaseOrderId),
      ]);
      for (const why of reasons(results)) expect(why).toMatch(/was cancelled|been received/);
    }
  });

  it('editing a line price from Buying while the PM approves the PO', async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const s = await setup({ approvalLimit: 50 });
      const view = await assignPo(s.buyer, s.order.id, { poNumber: `R-${uid()}`, vendorName: 'Coastal Steel', lines: [{ lineId: s.l1.id, qty: 10, unitCost: 10 }] });
      const p1 = view.lines.find((l) => l.id === s.l1.id)!.pos[0]!;
      expect(p1.poStatus).toBe('PENDING_APPROVAL');
      const results = await Promise.allSettled([updatePoLine(s.buyer, p1.poLineId, { unitCost: 11 }), decideApproval(s.admin, p1.purchaseOrderId, { approve: true })]);
      for (const why of reasons(results)) expect(why).toMatch(/approval limit/);
    }
  });

  it('adding more of a line to an existing PO while a buyer cancels that PO', async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const s = await setup();
      const { poNumber, purchaseOrderId } = await bought(s);
      const results = await Promise.allSettled([
        assignPo(s.buyer2, s.order.id, { poNumber, vendorName: 'Coastal Steel', yardId: s.yardSite.id, lines: [{ lineId: s.l1.id, qty: 2, unitCost: 10 }] }),
        cancelPo(s.buyer, purchaseOrderId),
      ]);
      for (const why of reasons(results)) expect(why).toMatch(/cancelled|can’t/);
    }
  });
});
