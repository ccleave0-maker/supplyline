import { afterAll, describe, expect, it } from 'vitest';
import { emptyDraftRow } from '@supplyline/core/models';
import type { AuthContext } from '../src/lib/auth';
import { db } from '../src/lib/db';
import { getBudget } from '../src/services/accounting';
import { availableLots, createBol, createReturn, getBol, issueBol, lotsAtSite, receiveBol } from '../src/services/bols';
import { createCostCode, listCostCodes, updateCostCode } from '../src/services/cost-codes';
import { getJobCosts, myJobs } from '../src/services/job-costs';
import { createDraft, saveDraft, submitOrder } from '../src/services/orders';
import { poShipping, postPoToLoadBoard } from '../src/services/po-bol';
import { bolLinesForPoLines, invoicedAgainstPos, yardReceivedByPoLine } from '../src/services/po-facts';
import { canSeePrices, createPo, issuePo, supplierInvoiceContactFor, vendorApContact } from '../src/services/purchasing';
import { getRepositoryBolPdf, getRepositoryPoPdf, listRepository, listUnmatchedInvoices, requestMissingInvoice } from '../src/services/repository';
import { syncShippingLocation, updateSite } from '../src/services/sites';
import { createReceipt } from '../src/services/yard';
import { makeOrg, makeUser, uid } from './helpers';

afterAll(() => db.$disconnect());

const locOf = async (siteId: string) => (await db.shippingLocation.findFirstOrThrow({ where: { siteId } })).id;
const d = (v: string) => new Date(`${v}T00:00:00Z`);

async function setup() {
  const o = await makeOrg();
  const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
  const { auth: buyer } = await makeUser(o.org.id, ['PROCUREMENT'], o.a.id);
  const { auth: ap } = await makeUser(o.org.id, ['AP'], o.a.id);
  const { auth: pm, user: pmUser } = await makeUser(o.org.id, ['SITE'], o.a.id, [o.jobA.id]);
  const { auth: yardUser } = await makeUser(o.org.id, ['YARD'], o.a.id, [o.yard.id]);
  const { auth: otherBuyer } = await makeUser(o.org.id, ['PROCUREMENT'], o.b.id);
  const { auth: siteCrew } = await makeUser(o.org.id, ['SITE'], o.a.id, [o.jobA.id]);
  await updateSite(admin, o.jobA.id, { projectManagerId: pmUser.id });
  const jobA2 = await db.site.create({ data: { organizationId: o.org.id, companyId: o.a.id, type: 'JOB', jobNumber: '3001', name: 'Job A2' } });
  await db.$transaction((tx) => syncShippingLocation(tx, jobA2.id));
  // Cost codes with categories (one without).
  await createCostCode(admin, o.a.id, { code: '300', description: 'Piles', category: 'Piling' });
  await createCostCode(admin, o.a.id, { code: '310', description: 'Plates', category: 'Steel' });
  await createCostCode(admin, o.a.id, { code: '400', description: 'Misc' });
  // Vendor people: the vendor's own contact, who we ordered with, and the vendor's accounts (AP) contact.
  const vendorContact = await db.contact.create({ data: { organizationId: o.org.id, type: 'VENDOR', name: 'Sam Sales', businessName: 'Coastal Steel', email: 'sales@coastal.example.com' } });
  const supplier = await db.contact.create({ data: { organizationId: o.org.id, type: 'VENDOR', name: 'Olive Orders', businessName: 'Coastal Steel', email: 'orders@coastal.example.com' } });
  await db.contact.create({ data: { organizationId: o.org.id, type: 'VENDOR', name: 'Alex Accounts', businessName: 'Coastal Steel', email: 'ar@coastal.example.com', isApContact: true } });
  const prairie = await db.contact.create({ data: { organizationId: o.org.id, type: 'VENDOR', name: 'Pat Prairie', businessName: 'Prairie Supply', email: 'pat@prairie.example.com' } });
  return { ...o, jobA2, admin, buyer, ap, pm, pmUser, yardUser, otherBuyer, siteCrew, vendorContact, supplier, prairie };
}
type S = Awaited<ReturnType<typeof setup>>;

async function invoice(s: S, poId: string, f: { number: string; status: string; kind?: 'INVOICE' | 'CREDIT'; lines: { poLineId: string | null; amount: number }[]; siteId?: string | null; costCode?: string; rejected?: boolean; subtotal?: number; fileId?: string }) {
  const subtotal = f.subtotal ?? f.lines.reduce((t, l) => t + l.amount, 0);
  return db.apInvoice.create({
    data: {
      organizationId: s.org.id,
      companyId: s.a.id,
      kind: f.kind ?? 'INVOICE',
      status: f.status as never,
      vendorName: 'Coastal Steel',
      invoiceNumber: f.number,
      invoiceDate: d('2026-11-20'),
      purchaseOrderId: poId || null,
      siteId: f.siteId === undefined ? s.jobA.id : f.siteId,
      costCode: f.costCode ?? null,
      subtotal,
      total: subtotal * 1.05,
      gst: subtotal * 0.05,
      pst: 0,
      fileId: f.fileId ?? null,
      ...(f.rejected ? { rejectedReason: 'Wrong price on line 2', rejectedAt: new Date(), rejectionSentAt: new Date(), rejectionSentTo: 'ar@coastal.example.com' } : {}),
      lines: { create: f.lines.map((l, i) => ({ lineNo: i + 1, description: `Line ${i + 1}`, amount: l.amount, poLineId: l.poLineId })) },
    },
  });
}

/** PO 1: from an order list, delivered to the yard, received there, then shipped to the job (one BOL leg). */
async function poFromList(s: S) {
  const { id: orderId } = await createDraft(s.pm, s.jobA.id);
  await saveDraft(s.pm, orderId, {
    rows: [
      { ...emptyDraftRow('PM'), description: '324mm pipe pile', quantity: '10', uom: 'EA', costCode: '300' },
      { ...emptyDraftRow('PM'), description: 'Splice plate', quantity: '4', uom: 'EA', costCode: '310' },
    ],
  });
  const order = (await submitOrder(s.pm, orderId)).order;
  const po = await createPo(s.buyer, {
    companyId: s.a.id,
    poNumber: `A-${uid()}`,
    vendorName: 'Coastal Steel',
    vendorContactId: s.vendorContact.id,
    supplierContactId: s.supplier.id,
    siteId: s.jobA.id,
    deliverToYardId: s.yard.id,
    orderedDate: '2026-11-01',
    expectedDate: '2026-11-10',
    lines: [
      { orderLineId: order.lines[0]!.id, description: '324mm pipe pile', qty: 10, uom: 'EA', unitCost: 100 },
      { orderLineId: order.lines[1]!.id, description: 'Splice plate', qty: 4, uom: 'EA', unitCost: 25 },
    ],
  });
  await issuePo(s.buyer, po.id, { emailVendor: false });
  const lines = await db.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id }, orderBy: { lineNo: 'asc' } });
  await createReceipt(s.yardUser, { yardId: s.yard.id, purchaseOrderId: po.id, lines: lines.map((l) => ({ poLineId: l.id, qtyReceived: Number(l.qty), problem: false })) });
  const yardLoc = await locOf(s.yard.id);
  const lots = (await availableLots(s.yardUser, yardLoc)).filter((l) => ['324mm pipe pile', 'Splice plate'].includes(l.description));
  const bol = await createBol(s.yardUser, {
    companyId: s.a.id,
    stops: [
      { key: 'p', kind: 'PICKUP', locationId: yardLoc, plannedDate: '2026-11-12' },
      { key: 'd', kind: 'DROP', locationId: await locOf(s.jobA.id), plannedDate: '2026-11-14' },
    ],
    lines: lots.map((l) => ({ lotId: l.lotId, qty: l.qtyAvailable, pickupKey: 'p', dropKey: 'd' })),
  });
  await issueBol(s.yardUser, bol.id);
  return { po, orderId, lines, bolId: bol.id };
}

/** PO 2: typed lines, picked up at the vendor on our load board into the yard, then on to the job (two BOL legs). */
async function twoLegPo(s: S) {
  const po = await createPo(s.buyer, {
    companyId: s.a.id,
    poNumber: `B-${uid()}`,
    vendorName: 'Prairie Supply',
    vendorContactId: s.prairie.id,
    siteId: s.jobA.id,
    deliverToYardId: s.yard.id,
    orderedDate: '2026-11-03',
    expectedDate: '2026-11-20',
    lines: [{ description: 'Form ties', qty: 50, uom: 'EA', unitCost: 2, costCode: '400' }],
  });
  await issuePo(s.buyer, po.id, { emailVendor: false });
  const { bolId: leg1 } = await postPoToLoadBoard(s.buyer, po.id, { priority: 'NORMAL', pickupDate: '2026-11-05', deliveryDate: '2026-11-06' });
  await issueBol(s.yardUser, leg1);
  const b1 = await getBol(s.yardUser, leg1);
  const yardStop = b1.stops.find((x) => x.kind === 'DROP')!;
  await receiveBol(s.yardUser, leg1, { stopId: yardStop.id, lines: b1.lines.map((l) => ({ bolLineId: l.id, qtyReceived: l.qty, damaged: false })) });
  const yardLoc = await locOf(s.yard.id);
  const lot = (await availableLots(s.yardUser, yardLoc)).find((l) => l.description === 'Form ties')!;
  const leg2 = await createBol(s.yardUser, {
    companyId: s.a.id,
    stops: [
      { key: 'p', kind: 'PICKUP', locationId: yardLoc, plannedDate: '2026-11-25' },
      { key: 'd', kind: 'DROP', locationId: await locOf(s.jobA.id), plannedDate: '2026-11-27' },
    ],
    lines: [{ lotId: lot.lotId, qty: lot.qtyAvailable, pickupKey: 'p', dropKey: 'd' }],
  });
  await issueBol(s.yardUser, leg2.id);
  const line = await db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po.id } });
  return { po, leg1, leg2: leg2.id, line, lotId: lot.lotId };
}

const rowOf = async (auth: AuthContext, poId: string, q: Record<string, unknown> = {}) => (await listRepository(auth, { pageSize: 100, ...q })).rows.find((r) => r.id === poId);

describe('order & invoice repository', () => {
  it('links each PO to its order list, invoices (several, approved and rejected), BOLs, emails, ship-to and ETA', async () => {
    const s = await setup();
    const p1 = await poFromList(s);
    const approved = await invoice(s, p1.po.id, { number: `INV-${uid()}`, status: 'APPROVED', lines: [{ poLineId: p1.lines[0]!.id, amount: 1000 }] });
    const rejected = await invoice(s, p1.po.id, { number: `INV-${uid()}`, status: 'REJECTED', lines: [{ poLineId: p1.lines[1]!.id, amount: 120 }], rejected: true });

    const row = (await rowOf(s.buyer, p1.po.id))!;
    expect(row.orderLists).toEqual([{ id: p1.orderId, label: 'JOB#2249 LIST#1', madeFromPo: false }]);
    expect(row.target).toBe('JOB#2249 Job A');
    expect(row.status).toBe('ISSUED');
    expect(row.received).toBe('FULL');
    expect(row.vendorName).toBe('Coastal Steel');
    expect(row.vendorContact).toBe('Sam Sales');
    expect(row.emails.map((e) => e.email).sort()).toEqual(['ar@coastal.example.com', 'orders@coastal.example.com', 'sales@coastal.example.com']);
    expect(row.shipTo).toContain('Shared Yard');
    // ETA to site: the BOL bringing it to the job, not the PO's expected date.
    expect([row.eta, row.etaFrom]).toEqual(['2026-11-14', 'BOL']);
    expect(row.bols).toHaveLength(1);
    expect(row.bols[0]).toMatchObject({ id: p1.bolId, status: 'ISSUED', toSite: true, deliveryDate: '2026-11-14' });
    expect(row.bols[0]!.label).toMatch(/^BOL #\d+$/);
    expect(row.paperwork).toHaveLength(1);
    expect(row.paperwork[0]!.yardName).toBe('Shared Yard');
    // Invoices: both, with status, rejection reason and when the letter went.
    expect(row.invoices.map((i) => [i.id, i.status])).toEqual([
      [approved.id, 'APPROVED'],
      [rejected.id, 'REJECTED'],
    ]);
    const rej = row.invoices.find((i) => i.id === rejected.id)!;
    expect(rej.rejectedReason).toBe('Wrong price on line 2');
    expect(rej.rejectionSentAt).not.toBeNull();
    expect(row.invoices[0]!.amount).toBe(1000);
    // Money: committed 1,100; invoiced 1,000 (the rejected one doesn't count); 100 still open.
    expect(row.money).toMatchObject({ committed: 1100, invoiced: 1000, invoicedAgainstLines: 1000, openCommitment: 100 });
    expect(row.money!.totals.subtotal).toBe(1100);
    expect(row.costCodes).toEqual(['300', '310']);
    expect(row.category).toBe('Piling, Steel');
    // It has arrived and isn't invoiced in full: missing an invoice.
    expect(row.missingInvoice).toBe(true);
    expect(row.invoiceState).toBe('MISSING');
    expect(row.canRequestInvoice).toBe(true);
  });

  it('follows material through the yard: a two-leg move (vendor → yard → job) still links to the PO', async () => {
    const s = await setup();
    const p2 = await twoLegPo(s);
    // Receiving at the yard keeps the PO line on the lot (so the next leg links straight to it).
    const lot = await db.inventoryLot.findUniqueOrThrow({ where: { id: p2.lotId } });
    expect(lot.source).toBe('TRANSFER');
    expect(lot.purchaseOrderLineId).toBe(p2.line.id);
    const leg2Line = await db.bOLLine.findFirstOrThrow({ where: { bolId: p2.leg2 } });
    expect(leg2Line.purchaseOrderLineId).toBe(p2.line.id);

    let row = (await rowOf(s.buyer, p2.po.id))!;
    expect(row.bols.map((b) => b.id).sort()).toEqual([p2.leg1, p2.leg2].sort());
    expect(row.bols.find((b) => b.id === p2.leg2)!.toSite).toBe(true);
    expect(row.bols.find((b) => b.id === p2.leg1)!.toSite).toBe(false);
    expect([row.eta, row.etaFrom]).toEqual(['2026-11-27', 'BOL']);
    expect(row.received).toBe('FULL');
    // Typed lines joined the job's latest order list, which shows here.
    expect(row.orderLists).toHaveLength(1);
    expect(row.emails).toEqual([{ email: 'pat@prairie.example.com', who: 'Vendor contact: Pat Prairie' }]);

    // Records made before the fix (no PO line on the moved lot or the next leg) are found by following the lots.
    await db.inventoryLot.update({ where: { id: p2.lotId }, data: { purchaseOrderLineId: null } });
    await db.bOLLine.update({ where: { id: leg2Line.id }, data: { purchaseOrderLineId: null } });
    row = (await rowOf(s.buyer, p2.po.id))!;
    expect(row.bols.map((b) => b.id).sort()).toEqual([p2.leg1, p2.leg2].sort());
    expect(row.eta).toBe('2026-11-27');
  });

  it('a list made from the PO shows as its order list; equipment POs are "Equipment", no codes "Uncategorised"', async () => {
    const s = await setup();
    const po = await createPo(s.buyer, { companyId: s.a.id, poNumber: `C-${uid()}`, vendorName: 'Coastal Steel', siteId: s.jobA2.id, lines: [{ description: 'Anchor bolts', qty: 8, uom: 'EA', unitCost: 5 }] });
    await issuePo(s.buyer, po.id, { emailVendor: false });
    const made = await db.orderForm.findFirstOrThrow({ where: { sourcePurchaseOrderId: po.id } });
    const row = (await rowOf(s.buyer, po.id))!;
    expect(row.orderLists).toEqual([{ id: made.id, label: 'JOB#3001 LIST#1', madeFromPo: true }]);
    expect(row.category).toBe('Uncategorised');
    const unit = await db.equipment.create({ data: { organizationId: s.org.id, companyId: s.a.id, unitNumber: 'EX-1', description: 'Excavator' } });
    const eq = await createPo(s.buyer, { companyId: s.a.id, poNumber: `E-${uid()}`, vendorName: 'Coastal Steel', equipmentId: unit.id, lines: [{ description: 'Filters', qty: 2, uom: 'EA', unitCost: 40, costCode: '300' }] });
    expect((await rowOf(s.buyer, eq.id))!.category).toBe('Equipment');
    // A code's category can be changed on the cost codes screen.
    const codes = await listCostCodes(s.admin, s.a.id);
    const c400 = codes.find((c) => c.code === '400')!;
    expect(c400.category).toBeNull();
    expect((await updateCostCode(s.admin, s.a.id, c400.id, { category: 'Formwork' })).category).toBe('Formwork');
    await expect(updateCostCode(s.pm, s.a.id, c400.id, { category: 'Nope' })).rejects.toThrow();
  });

  it('filters, sorts and pages', async () => {
    const s = await setup();
    const p1 = await poFromList(s);
    const p2 = await twoLegPo(s);
    const draft = await createPo(s.buyer, { companyId: s.a.id, poNumber: `D-${uid()}`, vendorName: 'Coastal Steel', siteId: s.jobA.id, orderedDate: '2026-12-01', lines: [{ description: 'Rebar chairs', qty: 100, uom: 'EA', unitCost: 1, costCode: '310' }] });
    const inv = await invoice(s, p2.po.id, { number: `PR-${uid()}`, status: 'IN_APPROVAL', lines: [{ poLineId: p2.line.id, amount: 100 }] });
    const ids = (r: { rows: { id: string }[] }) => r.rows.map((x) => x.id);

    expect(ids(await listRepository(s.buyer, { status: 'DRAFT' }))).toEqual([draft.id]);
    expect(ids(await listRepository(s.buyer, { status: 'ISSUED,CLOSED', sort: 'poNumber', dir: 'asc' }))).toEqual([p1.po.id, p2.po.id]);
    expect(ids(await listRepository(s.buyer, { invoiceState: 'MISSING' }))).toEqual([p1.po.id]);
    expect(ids(await listRepository(s.buyer, { invoiceState: 'IN_APPROVAL' }))).toEqual([p2.po.id]);
    expect(ids(await listRepository(s.buyer, { invoiceState: 'NONE' }))).toEqual([draft.id]);
    expect(ids(await listRepository(s.buyer, { costCode: '310', sort: 'poNumber', dir: 'asc' }))).toEqual([p1.po.id, draft.id]);
    expect(ids(await listRepository(s.buyer, { category: 'Piling' }))).toEqual([p1.po.id]);
    expect(ids(await listRepository(s.buyer, { vendor: 'prairie' }))).toEqual([p2.po.id]);
    expect(ids(await listRepository(s.buyer, { from: '2026-11-02', to: '2026-11-30' }))).toEqual([p2.po.id]);
    // Text search: PO #, vendor, line text, invoice #, list # and BOL #.
    expect(ids(await listRepository(s.buyer, { q: inv.invoiceNumber! }))).toEqual([p2.po.id]);
    expect(ids(await listRepository(s.buyer, { q: 'chairs' }))).toEqual([draft.id]);
    expect(ids(await listRepository(s.buyer, { q: 'LIST#1', sort: 'poNumber', dir: 'asc' }))).toEqual([p1.po.id, p2.po.id]);
    const bolNo = (await db.billOfLading.findUniqueOrThrow({ where: { id: p1.bolId } })).bolNumber!;
    expect(ids(await listRepository(s.buyer, { q: `BOL #${bolNo}` }))).toContain(p1.po.id);
    // Sorts: total (largest first), ETA, vendor; and paging.
    expect(ids(await listRepository(s.buyer, { sort: 'total', dir: 'desc' }))).toEqual([p1.po.id, draft.id, p2.po.id]);
    expect(ids(await listRepository(s.buyer, { sort: 'eta', dir: 'asc' }))).toEqual([p1.po.id, p2.po.id, draft.id]);
    expect(ids(await listRepository(s.buyer, { sort: 'vendor', dir: 'desc' }))[0]).toBe(p2.po.id);
    const page2 = await listRepository(s.buyer, { sort: 'poNumber', dir: 'asc', pageSize: 2, page: 2 });
    expect([page2.total, page2.page, ids(page2)]).toEqual([3, 2, [draft.id]]);
    const first = await listRepository(s.buyer, {});
    expect(first.options.vendors).toEqual(['Coastal Steel', 'Prairie Supply']);
    expect(first.options.categories).toEqual(['Piling', 'Steel', 'Uncategorised']);
    expect(first.options.costCodes).toEqual(['300', '310', '400']);
  });

  it('hides money from people who may not see prices', async () => {
    const s = await setup();
    const p1 = await poFromList(s);
    await invoice(s, p1.po.id, { number: `INV-${uid()}`, status: 'APPROVED', lines: [{ poLineId: p1.lines[0]!.id, amount: 1000 }] });
    const row = (await rowOf(s.yardUser, p1.po.id))!;
    expect(row.showPrices).toBe(false);
    expect(row.money).toBeNull();
    expect(row.invoices[0]!.amount).toBeNull();
    // The job's PM sees prices on their own job.
    expect((await rowOf(s.pm, p1.po.id))!.money!.committed).toBe(1100);
    // Sorting by total doesn't reveal the order of prices someone can't see.
    expect((await listRepository(s.yardUser, { sort: 'total' })).rows.every((r) => r.money === null)).toBe(true);
  });

  it('shows AP the PO money for their companies (repository only); site and yard people without price rights still don’t see it', async () => {
    const s = await setup();
    const p1 = await poFromList(s);
    const p2 = await twoLegPo(s);
    await invoice(s, p1.po.id, { number: `INV-${uid()}`, status: 'APPROVED', lines: [{ poLineId: p1.lines[0]!.id, amount: 1000 }] });
    // AP isn't one of the company's price roles, but sees the money here.
    const row = (await rowOf(s.ap, p1.po.id))!;
    expect(row.showPrices).toBe(true);
    expect(row.money).toMatchObject({ committed: 1100, invoiced: 1000, openCommitment: 100 });
    expect(row.money!.totals.subtotal).toBe(1100);
    expect(row.invoices[0]!.amount).toBe(1000);
    // Sorting by total works for AP (highest first; PO 2 is $100 before tax).
    const byTotal = await listRepository(s.ap, { sort: 'total', dir: 'desc' });
    expect(byTotal.rows.map((r) => r.id)).toEqual([p1.po.id, p2.po.id]);
    expect(byTotal.rows.every((r) => r.money !== null)).toBe(true);
    // The priced PO copy, through the repository.
    expect((await getRepositoryPoPdf(s.ap, p1.po.id, false)).bytes.length).toBeGreaterThan(500);
    // A yard user (sees the PO through their yard) and the job's crew still see no money.
    const yardRow = (await rowOf(s.yardUser, p1.po.id))!;
    expect([yardRow.showPrices, yardRow.money, yardRow.invoices[0]!.amount]).toEqual([false, null, null]);
    await expect(getRepositoryPoPdf(s.yardUser, p1.po.id, false)).rejects.toThrow(/prices/);
    await expect(listRepository(s.siteCrew, { siteId: s.jobA.id })).rejects.toThrow();
    // The PO screens keep their own rule: AP still gets no prices there.
    const full = await db.purchaseOrder.findUniqueOrThrow({ where: { id: p1.po.id }, include: { company: true, site: true } });
    expect(canSeePrices(s.ap, full)).toBe(false);
    expect((await getJobCosts(s.ap, s.jobA.id)).showPrices).toBe(false);
  });

  it('scopes by job and company: a PM sees only their job; another company never leaks', async () => {
    const s = await setup();
    const p1 = await poFromList(s);
    const other = await createPo(s.otherBuyer, { companyId: s.b.id, poNumber: `X-${uid()}`, vendorName: 'Coastal Steel', siteId: s.jobB.id, lines: [{ description: 'Other', qty: 1, uom: 'EA', unitCost: 9 }] });
    const onA2 = await createPo(s.buyer, { companyId: s.a.id, poNumber: `F-${uid()}`, vendorName: 'Coastal Steel', siteId: s.jobA2.id, lines: [{ description: 'Elsewhere', qty: 1, uom: 'EA', unitCost: 9 }] });
    const ids = (r: { rows: { id: string }[] }) => r.rows.map((x) => x.id).sort();

    expect(ids(await listRepository(s.pm, {}))).toEqual([p1.po.id]);
    expect(ids(await listRepository(s.pm, { siteId: s.jobA.id }))).toEqual([p1.po.id]);
    await expect(listRepository(s.pm, { siteId: s.jobA2.id })).rejects.toThrow();
    await expect(listRepository(s.pm, { siteId: s.jobB.id })).rejects.toThrow();
    // A site crew member (not the PM) can't open the job's repository.
    await expect(listRepository(s.siteCrew, { siteId: s.jobA.id })).rejects.toThrow();
    await expect(listRepository(s.siteCrew, {})).rejects.toThrow();
    // Procurement and AP of company A: A's POs only; company B's buyer: B's only.
    expect(ids(await listRepository(s.buyer, {}))).toEqual([p1.po.id, onA2.id].sort());
    expect(ids(await listRepository(s.ap, {}))).toEqual([p1.po.id, onA2.id].sort());
    expect(ids(await listRepository(s.otherBuyer, {}))).toEqual([other.id]);
    await expect(listRepository(s.otherBuyer, { siteId: s.jobA.id })).rejects.toThrow();
    expect(ids(await listRepository(s.buyer, { companyId: s.b.id }))).toEqual([]);
    await expect(requestMissingInvoice(s.otherBuyer, p1.po.id)).rejects.toThrow(/not found/i);
  });

  it('shows invoices with no PO in their own section (company-wide)', async () => {
    const s = await setup();
    const loose = await invoice(s, '', { number: `NOPO-${uid()}`, status: 'NEEDS_REVIEW', lines: [{ poLineId: null, amount: 75 }], siteId: null });
    const list = await listUnmatchedInvoices(s.ap, {});
    expect(list.map((i) => i.id)).toEqual([loose.id]);
    expect(list[0]!.amount).toBe(75); // AP sees amounts here (not one of the company's price roles)
    expect((await listUnmatchedInvoices(s.buyer, {}))[0]!.amount).toBe(75);
    expect(await listUnmatchedInvoices(s.otherBuyer, {})).toEqual([]);
  });

  it('"Missing invoice" emails the vendor’s accounts contact, else the supplier contact, else the vendor contact; holds it with no address', async () => {
    const s = await setup();
    const p1 = await poFromList(s);
    const r1 = await requestMissingInvoice(s.ap, p1.po.id, { note: 'Our records show it arrived on Nov 14.' });
    expect(r1).toMatchObject({ state: 'SENT', to: 'ar@coastal.example.com' });
    const out = await db.emailOutbox.findFirstOrThrow({ where: { relatedType: 'purchase_order', relatedId: p1.po.id, templateKey: 'AP_MISSING_INVOICE' } });
    expect(out.to).toEqual(['ar@coastal.example.com']);
    expect(out.subject).toContain(p1.po.poNumber);
    expect(out.bodyText).toContain('Our records show it arrived');
    expect(out.bodyText).toContain('$1,155.00'); // the PO total with tax (BC: GST 5%, PST exempt? no: job has no province → BC default)
    expect(await db.auditLog.count({ where: { entityId: p1.po.id, action: 'po.invoice_request' } })).toBe(1);
    const row = (await rowOf(s.ap, p1.po.id))!;
    expect(row.invoiceRequestedAt).not.toBeNull();
    expect(row.invoiceRequestHeld).toBe(false);

    // The recipient choice (shared with the rejection letter): accounts contact → supplier contact → vendor contact.
    const base = { organizationId: s.org.id, companyId: s.a.id };
    expect((await supplierInvoiceContactFor({ ...base, supplierContactId: s.supplier.id, vendor: { name: 'Coastal Steel', contactId: s.vendorContact.id } }))?.via).toBe('AP_CONTACT');
    expect(await supplierInvoiceContactFor({ ...base, supplierContactId: s.supplier.id, vendor: { name: 'Other Vendor', contactId: s.vendorContact.id } })).toMatchObject({ email: 'orders@coastal.example.com', via: 'SUPPLIER_CONTACT' });
    expect(await supplierInvoiceContactFor({ ...base, supplierContactId: null, vendor: { name: 'Prairie Supply', contactId: s.prairie.id } })).toMatchObject({ email: 'pat@prairie.example.com', via: 'VENDOR_CONTACT' });
    expect(await supplierInvoiceContactFor({ ...base, supplierContactId: null, vendor: { name: 'Nobody Ltd', contactId: null } })).toBeNull();
    // Only an exact name match ("Coastal Steel Rentals" isn't Coastal Steel), and never another company's accounts contact.
    expect(await supplierInvoiceContactFor({ ...base, supplierContactId: null, vendor: { name: 'Coastal Steel Rentals', contactId: null } })).toBeNull();
    await db.contact.create({ data: { organizationId: s.org.id, companyId: s.b.id, type: 'VENDOR', name: 'B Accounts', businessName: 'Prairie Supply', email: 'ar-b@prairie.example.com', isApContact: true } });
    expect(await supplierInvoiceContactFor({ ...base, supplierContactId: null, vendor: { name: 'Prairie Supply', contactId: s.prairie.id } })).toMatchObject({ email: 'pat@prairie.example.com', via: 'VENDOR_CONTACT' });
    expect(await supplierInvoiceContactFor({ ...base, companyId: s.b.id, supplierContactId: null, vendor: { name: 'Prairie Supply', contactId: s.prairie.id } })).toMatchObject({ email: 'ar-b@prairie.example.com', via: 'AP_CONTACT' });

    // No address anywhere: held for review with a clear message.
    const lonely = await createPo(s.buyer, { companyId: s.a.id, poNumber: `N-${uid()}`, vendorName: 'Nobody Ltd', siteId: s.jobA.id, expectedDate: '2026-01-05', lines: [{ description: 'Thing', qty: 1, uom: 'EA', unitCost: 10 }] });
    await issuePo(s.buyer, lonely.id, { emailVendor: false });
    expect((await rowOf(s.buyer, lonely.id))!.missingInvoice).toBe(true); // ETA has passed
    const r2 = await requestMissingInvoice(s.buyer, lonely.id);
    expect(r2.state).toBe('HELD');
    expect(r2.message).toMatch(/No email address on file/);
    const held = await db.emailOutbox.findFirstOrThrow({ where: { relatedType: 'purchase_order', relatedId: lonely.id, templateKey: 'AP_MISSING_INVOICE' } });
    expect(held.status).toBe('REVIEW');
    expect((await rowOf(s.buyer, lonely.id))!.invoiceRequestHeld).toBe(true);

    // Only procurement / AP may ask; drafts and POs invoiced in full can't be asked about.
    await expect(requestMissingInvoice(s.pm, p1.po.id)).rejects.toThrow(/procurement and AP/);
    const draft = await createPo(s.buyer, { companyId: s.a.id, poNumber: `Q-${uid()}`, vendorName: 'Coastal Steel', siteId: s.jobA.id, lines: [{ description: 'x', qty: 1, uom: 'EA', unitCost: 1 }] });
    await expect(requestMissingInvoice(s.buyer, draft.id)).rejects.toThrow(/committed/);
    await invoice(s, p1.po.id, { number: `INV-${uid()}`, status: 'APPROVED', lines: [{ poLineId: p1.lines[0]!.id, amount: 1000 }, { poLineId: p1.lines[1]!.id, amount: 100 }] });
    await expect(requestMissingInvoice(s.buyer, p1.po.id)).rejects.toThrow(/invoiced in full/);
    expect((await rowOf(s.buyer, p1.po.id))!.invoiceState).toBe('FULL');
  });
});

describe('PM view: job costs & materials', () => {
  it('works out committed, invoiced against commitments, open commitment, other costs and remaining (a small worked example)', async () => {
    const s = await setup();
    const p1 = await poFromList(s); // 300: 10 × $100 = $1,000 · 310: 4 × $25 = $100
    await db.jobBudget.createMany({ data: [{ siteId: s.jobA.id, costCode: '300', amount: 2000 }, { siteId: s.jobA.id, costCode: '310', amount: 500 }] });
    await invoice(s, p1.po.id, { number: `INV-${uid()}`, status: 'APPROVED', lines: [{ poLineId: p1.lines[0]!.id, amount: 600 }] });
    await invoice(s, p1.po.id, { number: `CR-${uid()}`, status: 'PAID', kind: 'CREDIT', lines: [{ poLineId: p1.lines[0]!.id, amount: 100 }] });
    await invoice(s, p1.po.id, { number: `INV-${uid()}`, status: 'IN_APPROVAL', lines: [{ poLineId: p1.lines[1]!.id, amount: 100 }] }); // not approved: not counted
    await invoice(s, '', { number: `CONC-${uid()}`, status: 'APPROVED', lines: [{ poLineId: null, amount: 200 }], costCode: '300' }); // no PO: other cost

    const v = await getJobCosts(s.pm, s.jobA.id);
    expect(v.showPrices).toBe(true);
    const c300 = v.byCostCode!.find((r) => r.costCode === '300')!;
    expect(c300).toMatchObject({ budget: 2000, committed: 1000, invoicedAgainstCommitments: 500, openCommitment: 500, otherCosts: 200, remaining: 800, category: 'Piling', over: false });
    const c310 = v.byCostCode!.find((r) => r.costCode === '310')!;
    expect(c310).toMatchObject({ budget: 500, committed: 100, invoicedAgainstCommitments: 0, openCommitment: 100, otherCosts: 0, remaining: 400 });
    expect(v.totals).toMatchObject({ budget: 2500, committed: 1100, invoicedAgainstCommitments: 500, openCommitment: 600, otherCosts: 200, remaining: 1200 });
    expect(v.byPo).toEqual([expect.objectContaining({ poId: p1.po.id, committed: 1100, invoicedAgainstCommitments: 500, openCommitment: 600, orderLists: [{ id: p1.orderId, label: 'JOB#2249 LIST#1', madeFromPo: false }] })]);
    // The repository uses the same rule for the PO's open commitment.
    expect((await rowOf(s.pm, p1.po.id))!.money).toMatchObject({ invoicedAgainstLines: 500, openCommitment: 600 });
    // BudgetCard's numbers are unchanged (committed gross, actual = all approved invoices).
    const budget = await getBudget(s.pm, s.jobA.id);
    expect(budget.rows.find((r) => r.costCode === '300')).toMatchObject({ committed: 1000, actual: 700 });

    // Materials: everything arrived at the yard and is on the way to the job.
    expect(v.received.map((l) => l.description).sort()).toEqual(['324mm pipe pile', 'Splice plate']);
    expect(v.onOrder).toEqual([]);
    expect(v.onTheWay.map((b) => b.id)).toEqual([p1.bolId]);
    expect(v.received[0]!.onTheWay).toBe(v.received[0]!.ordered);
  });

  it('lists what is on order and overdue; hides money without prices; only for the PM, PO viewers and AP', async () => {
    const s = await setup();
    const po = await createPo(s.buyer, { companyId: s.a.id, poNumber: `G-${uid()}`, vendorName: 'Coastal Steel', siteId: s.jobA.id, expectedDate: '2026-01-10', lines: [{ description: 'Waler beam', qty: 3, uom: 'EA', unitCost: 300, costCode: '310' }] });
    await issuePo(s.buyer, po.id, { emailVendor: false });
    const v = await getJobCosts(s.pm, s.jobA.id);
    expect(v.onOrder.map((l) => [l.description, l.outstanding, l.eta])).toEqual([['Waler beam', 3, '2026-01-10']]);
    expect(v.overdue.map((l) => l.poId)).toEqual([po.id]);
    const yardView = await getJobCosts(s.yardUser, s.jobA.id);
    expect([yardView.showPrices, yardView.byCostCode, yardView.totals]).toEqual([false, null, null]);
    await expect(getJobCosts(s.siteCrew, s.jobA.id)).rejects.toThrow();
    await expect(getJobCosts(s.otherBuyer, s.jobA.id)).rejects.toThrow();
    expect((await myJobs(s.pm)).map((j) => [j.id, j.openPos, j.overdue])).toEqual([[s.jobA.id, 1, 1]]);
    expect(await myJobs(s.buyer)).toEqual([]);
  });
});

describe('review fixes', () => {
  const fileFor = (s: S) => db.fileAsset.create({ data: { organizationId: s.org.id, companyId: s.a.id, provider: 'LOCAL', storageKey: `test/${uid()}.pdf`, fileName: 'invoice.pdf', mimeType: 'application/pdf', sizeBytes: 10, kind: 'AP_INVOICE' } });

  it('gives invoice copies only to people who see prices (or AP); the unmatched section keeps to what AP shows them', async () => {
    const s = await setup();
    const p1 = await poFromList(s);
    await invoice(s, p1.po.id, { number: `INV-${uid()}`, status: 'APPROVED', lines: [{ poLineId: p1.lines[0]!.id, amount: 1000 }], fileId: (await fileFor(s)).id });
    expect((await rowOf(s.yardUser, p1.po.id))!.invoices[0]!.fileUrl).toBeNull();
    expect((await rowOf(s.buyer, p1.po.id))!.invoices[0]!.fileUrl).not.toBeNull();
    // AP isn't a price role here, but works the invoices (and sees their copies in AP anyway).
    expect((await rowOf(s.ap, p1.po.id))!.invoices[0]!.fileUrl).not.toBeNull();

    await invoice(s, '', { number: `NOPO-${uid()}`, status: 'NEEDS_REVIEW', lines: [{ poLineId: null, amount: 75 }], siteId: null, fileId: (await fileFor(s)).id });
    expect(await listUnmatchedInvoices(s.yardUser, {})).toEqual([]);
    expect((await listUnmatchedInvoices(s.ap, {}))[0]!.fileUrl).not.toBeNull();
  });

  it('lets AP open the PO and BOL copies through the repository, and links only the pages they can open', async () => {
    const s = await setup();
    const p1 = await poFromList(s);
    const apRow = (await rowOf(s.ap, p1.po.id))!;
    expect([apRow.canOpenPo, apRow.bols[0]!.canOpen]).toEqual([false, false]);
    const buyerRow = (await rowOf(s.buyer, p1.po.id))!;
    expect([buyerRow.canOpenPo, buyerRow.bols[0]!.canOpen]).toEqual([true, true]);

    const packing = await getRepositoryPoPdf(s.ap, p1.po.id, true);
    expect(packing.bytes.length).toBeGreaterThan(500);
    // AP has the priced copy too (they see the PO's money in the repository).
    expect((await getRepositoryPoPdf(s.ap, p1.po.id, false)).bytes.length).toBeGreaterThan(500);
    expect((await getRepositoryPoPdf(s.buyer, p1.po.id, false)).bytes.length).toBeGreaterThan(500);
    const bol = await getRepositoryBolPdf(s.ap, p1.po.id, p1.bolId);
    expect(bol.bytes.length).toBeGreaterThan(500);
    // Only a BOL that moved this PO, and only a PO they see here.
    const p2 = await twoLegPo(s);
    await expect(getRepositoryBolPdf(s.ap, p1.po.id, p2.leg1)).rejects.toThrow(/not found/i);
    await expect(getRepositoryPoPdf(s.otherBuyer, p1.po.id, true)).rejects.toThrow(/not found/i);
    await expect(getRepositoryBolPdf(s.otherBuyer, p1.po.id, p1.bolId)).rejects.toThrow(/not found/i);
  });

  it('an invoice on the PO that isn’t matched line by line draws the commitment down instead of counting twice', async () => {
    const s = await setup();
    const p1 = await poFromList(s); // 300: $1,000 · 310: $100
    await db.jobBudget.createMany({ data: [{ siteId: s.jobA.id, costCode: '300', amount: 2000 }, { siteId: s.jobA.id, costCode: '310', amount: 500 }] });
    // Keyed header-only for half the PO: spread over the lines by value (500 + 50).
    await invoice(s, p1.po.id, { number: `INV-${uid()}`, status: 'APPROVED', lines: [], subtotal: 550 });
    let v = await getJobCosts(s.pm, s.jobA.id);
    expect(v.byCostCode!.find((r) => r.costCode === '300')).toMatchObject({ committed: 1000, invoicedAgainstCommitments: 500, openCommitment: 500, otherCosts: 0, remaining: 1000 });
    expect(v.byCostCode!.find((r) => r.costCode === '310')).toMatchObject({ committed: 100, invoicedAgainstCommitments: 50, openCommitment: 50, otherCosts: 0, remaining: 400 });
    expect((await rowOf(s.buyer, p1.po.id))!.money).toMatchObject({ invoiced: 550, invoicedAgainstLines: 550, openCommitment: 550 });

    // The rest, with one line matched and one left unmatched: invoiced in full, nothing open, nothing counted as other costs.
    await invoice(s, p1.po.id, { number: `INV-${uid()}`, status: 'APPROVED', lines: [{ poLineId: p1.lines[0]!.id, amount: 500 }, { poLineId: null, amount: 50 }] });
    v = await getJobCosts(s.pm, s.jobA.id);
    expect(v.totals).toMatchObject({ committed: 1100, invoicedAgainstCommitments: 1100, openCommitment: 0, otherCosts: 0, remaining: 1400 });
    expect((await rowOf(s.buyer, p1.po.id))!.money).toMatchObject({ invoiced: 1100, invoicedAgainstLines: 1100, openCommitment: 0 });
  });

  it('"On the way" leaves out returns; "My jobs" counts overdue and open POs the same way as the job page', async () => {
    const s = await setup();
    const p2 = await twoLegPo(s); // arrived at the yard (from the vendor), leg 2 to the job issued
    let v = await getJobCosts(s.pm, s.jobA.id);
    expect(v.received[0]!.onTheWay).toBe(50);
    expect(v.onTheWay.map((b) => b.id)).toEqual([p2.leg2]);
    // Everything has arrived (the PO stays issued until invoiced): nothing overdue, nothing to come.
    expect(v.overdue).toEqual([]);
    expect((await myJobs(s.pm)).map((j) => [j.openPos, j.overdue])).toEqual([[0, 0]]);

    const b2 = await getBol(s.pm, p2.leg2);
    await receiveBol(s.pm, p2.leg2, { stopId: b2.stops.find((x) => x.kind === 'DROP')!.id, lines: b2.lines.map((l) => ({ bolLineId: l.id, qtyReceived: l.qty, damaged: false })) });
    const lot = (await lotsAtSite(s.pm, s.jobA.id)).find((l) => l.description === 'Form ties')!;
    const ret = await createReturn(s.pm, { siteId: s.jobA.id, yardId: s.yard.id, lines: [{ lotId: lot.lotId, qty: 10 }] });
    v = await getJobCosts(s.pm, s.jobA.id);
    expect(v.onTheWay.map((b) => b.id)).not.toContain(ret.id);
    expect(v.received[0]!.onTheWay).toBe(0);
    // The repository still lists the return among the PO's BOLs.
    expect((await rowOf(s.buyer, p2.po.id))!.bols.map((b) => b.id)).toContain(ret.id);
  });

  it('leaves the PO page’s Shipping panel as it was for yard-received POs (a later return isn’t one of its loads)', async () => {
    const s = await setup();
    const p1 = await poFromList(s); // received at the yard, then BOL yard → job
    const b = await getBol(s.pm, p1.bolId);
    await receiveBol(s.pm, p1.bolId, { stopId: b.stops.find((x) => x.kind === 'DROP')!.id, lines: b.lines.map((l) => ({ bolLineId: l.id, qtyReceived: l.qty, damaged: false })) });
    const lot = (await lotsAtSite(s.pm, s.jobA.id)).find((l) => l.description === '324mm pipe pile')!;
    expect((await db.inventoryLot.findUniqueOrThrow({ where: { id: lot.lotId } })).purchaseOrderLineId).toBeNull();
    const ret = await createReturn(s.pm, { siteId: s.jobA.id, yardId: s.yard.id, lines: [{ lotId: lot.lotId, qty: 2 }] });
    expect(await poShipping(s.buyer, p1.po.id)).toMatchObject({ state: 'NONE', loads: [] });
    // The repository still follows the material: both legs show there.
    expect((await rowOf(s.buyer, p1.po.id))!.bols.map((x) => x.id).sort()).toEqual([p1.bolId, ret.id].sort());
  });

  it('labels order lists the same way in the PM view and the repository (each with its own job)', async () => {
    const s = await setup();
    const p1 = await poFromList(s);
    const v = await getJobCosts(s.buyer, s.jobA.id);
    const lists = v.byPo!.find((p) => p.poId === p1.po.id)!.orderLists;
    expect(lists).toEqual([{ id: p1.orderId, label: 'JOB#2249 LIST#1', madeFromPo: false }]);
    expect((await rowOf(s.buyer, p1.po.id))!.orderLists).toEqual(lists);
    expect(v.received[0]!.orderLabel).toMatch(/^JOB#2249 LIST#1 L/);
  });

  it('copes with long id lists (queried in chunks, under the limit on values per statement)', async () => {
    const ids = Array.from({ length: 40_000 }, (_, i) => `missing-${i}`);
    await expect(bolLinesForPoLines(ids)).resolves.toEqual([]);
    await expect(yardReceivedByPoLine(ids)).resolves.toEqual(new Map());
    expect((await invoicedAgainstPos([{ id: 'missing-po', lines: ids.map((id) => ({ id, qty: 1, unitCost: 1 })) }])).size).toBe(0);
  });

  it('sorts by ordered date and pages in the database (any number of POs), with the same filter choices', async () => {
    const s = await setup();
    const p1 = await poFromList(s); // ordered Nov 1
    const p2 = await twoLegPo(s); // ordered Nov 3
    const undated = await createPo(s.buyer, { companyId: s.a.id, poNumber: `Z-${uid()}`, vendorName: 'Coastal Steel', siteId: s.jobA.id, lines: [{ description: 'Undated', qty: 1, uom: 'EA', unitCost: 1, costCode: '310' }] });
    const ids = (r: { rows: { id: string }[] }) => r.rows.map((x) => x.id);
    expect(ids(await listRepository(s.buyer, { sort: 'orderedDate', dir: 'asc' }))).toEqual([p1.po.id, p2.po.id, undated.id]);
    expect(ids(await listRepository(s.buyer, { sort: 'orderedDate', dir: 'desc' }))).toEqual([p2.po.id, p1.po.id, undated.id]);
    const page = await listRepository(s.buyer, { sort: 'orderedDate', dir: 'asc', pageSize: 1, page: 2 });
    expect([page.total, ids(page), page.truncated]).toEqual([3, [p2.po.id], false]);
    expect(page.rows[0]!.bols.length).toBe(2); // the page still gets the full facts
    expect(page.options).toEqual((await listRepository(s.buyer, { sort: 'total' })).options);
  });

  it('picks the vendor’s accounts contact with an email first', () => {
    const contacts = [
      { id: 'c1', name: 'Acme Billing', businessName: 'Acme', email: null, companyId: null },
      { id: 'c2', name: 'Acme AR', businessName: 'Acme', email: 'ar@acme.example.com', companyId: null },
      { id: 'c3', name: 'Acme Rentals AR', businessName: 'Acme Rentals', email: 'ar@acmerentals.example.com', companyId: null },
      { id: 'c4', name: 'Acme AR (B)', businessName: 'Acme', email: 'ar-b@acme.example.com', companyId: 'B' },
    ];
    expect(vendorApContact(contacts, { name: 'Acme' }, 'A')?.id).toBe('c2');
    expect(vendorApContact(contacts, { name: 'Acme' }, 'B')?.id).toBe('c4'); // the company's own before a shared one
    expect(vendorApContact([contacts[0]!], { name: 'Acme' })?.id).toBe('c1');
    expect(vendorApContact([contacts[2]!], { name: 'Acme' })).toBeNull(); // "Acme Rentals" isn't "Acme"
    expect(vendorApContact([contacts[0]!, contacts[2]!], { name: 'Acme', contactId: 'c3' })?.id).toBe('c3'); // the vendor's own contact
  });

  it('"Missing invoice": only when it is missing, once a day, failed sends show as failed, and no $0 for unpriced POs', async () => {
    const s = await setup();
    // Not arrived, ETA still to come: nothing to ask for.
    const later = await createPo(s.buyer, { companyId: s.a.id, poNumber: `T-${uid()}`, vendorName: 'Coastal Steel', siteId: s.jobA.id, expectedDate: '2099-01-01', lines: [{ description: 'Later', qty: 1, uom: 'EA', unitCost: 10 }] });
    await issuePo(s.buyer, later.id, { emailVendor: false });
    await expect(requestMissingInvoice(s.ap, later.id)).rejects.toThrow(/no invoice to ask for yet/);

    // An unpriced PO past its ETA: asked once; a second ask the same day is refused.
    const unpriced = await createPo(s.buyer, { companyId: s.a.id, poNumber: `U-${uid()}`, vendorName: 'Coastal Steel', siteId: s.jobA.id, expectedDate: '2026-01-05', lines: [{ description: 'Quote to follow', qty: 1, uom: 'EA', unitCost: null }] });
    await issuePo(s.buyer, unpriced.id, { emailVendor: false });
    expect((await requestMissingInvoice(s.ap, unpriced.id)).state).toBe('SENT');
    const out = await db.emailOutbox.findFirstOrThrow({ where: { relatedId: unpriced.id, templateKey: 'AP_MISSING_INVOICE' } });
    expect(out.bodyText).toContain('for the material on this order');
    expect(out.bodyText).not.toContain('$0.00');
    await expect(requestMissingInvoice(s.buyer, unpriced.id)).rejects.toThrow(/less than a day ago/);

    // A send that failed doesn't count as asked: it shows as failed and can be asked again.
    await db.emailOutbox.update({ where: { id: out.id }, data: { status: 'FAILED' } });
    const row = (await rowOf(s.ap, unpriced.id))!;
    expect(row.invoiceRequestedAt).toBeNull();
    expect(row.invoiceRequestFailedAt).not.toBeNull();
    expect((await requestMissingInvoice(s.ap, unpriced.id)).state).toBe('SENT');
    const again = (await rowOf(s.ap, unpriced.id))!;
    expect([again.invoiceRequestedAt != null, again.invoiceRequestFailedAt]).toEqual([true, null]);
  });
});
