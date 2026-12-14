import type { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LiveEvent } from '@supplyline/core/models';
import { db } from '../src/lib/db';
import { env } from '../src/lib/env';
import '../src/lib/events';
import { resetRateLimits } from '../src/lib/rate-limit';
import { SAMPLE_EMAIL_NOTE } from '../src/lib/quiet';
import { apAction, decide, getApInvoice } from '../src/services/ap';
import { listBoard } from '../src/services/board';
import { getBol, receiveBol } from '../src/services/bols';
import { getCourse } from '../src/services/course';
import { getJobCosts } from '../src/services/job-costs';
import { orgPoNumbering } from '../src/services/po-numbers';
import { todayLocal } from '../src/services/project';
import { issuePo } from '../src/services/purchasing';
import { listRepository } from '../src/services/repository';
import { createSandboxTrial, deleteOrganizationCompletely } from '../src/services/sandbox';
import { pickUpAtVendor } from '../src/services/po-bol';
import { runPmWeekly } from '../src/services/report-builder';
import { failSampleDataAtStepForTests, fillSampleData, retryStuckSampleData, SAMPLE_MAX_ATTEMPTS, sampleDataOf, sampleDataRun, setSampleDataMode, trialAuth } from '../src/services/sandbox-sample';
import { createReceipt, saveStockCheck, stockCheckQueue } from '../src/services/yard';
import { uid } from './helpers';

// env() is read once and cached: flip the sandbox switch on the cached settings (restored after).
const setSandbox = (on: boolean) => {
  env().SANDBOX_MODE = on ? 'on' : 'off';
};
beforeAll(() => setSandbox(true));
beforeEach(() => {
  resetRateLimits();
  setSandbox(true);
});
afterEach(() => {
  setSampleDataMode('off');
  failSampleDataAtStepForTests(null);
});

const created = new Set<string>();
afterAll(async () => {
  for (const id of created) await deleteOrganizationCompletely(id).catch(() => undefined);
  setSandbox(false);
  setSampleDataMode('background');
});

const LONG = 240_000;
const email = () => `sample-${uid()}@example.com`;

/** A new trial, with its sample data made before this returns (or in the background, or not at all). */
async function trial(mode: 'await' | 'background' | 'off' = 'await') {
  setSampleDataMode(mode);
  const t = await createSandboxTrial({ name: 'Pat Sample', email: email(), companyName: 'Sample Trial Co' }, 'platform');
  if (!t.created) throw new Error('expected a new trial');
  created.add(t.organizationId);
  return { orgId: t.organizationId, userId: t.userId, auth: await trialAuth(t.organizationId, t.userId) };
}

const marker = async (orgId: string) => sampleDataOf((await db.organization.findUniqueOrThrow({ where: { id: orgId } })).settings);
const setMarker = (orgId: string, value: object) => db.$executeRaw`UPDATE "Organization" SET "settings" = jsonb_set("settings", '{sampleData}', ${JSON.stringify(value)}::jsonb, true) WHERE id = ${orgId}`;
const ledger = async (orgId: string) => ((await db.platformSetting.findUniqueOrThrow({ where: { key: `sandbox-sample:${orgId}` } })).value as { steps: Record<string, unknown> }).steps;

/** Counts of everything the sample data makes, by kind and status. */
async function mix(orgId: string) {
  const group = (rows: { status: string }[]): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const r of rows) out[r.status] = (out[r.status] ?? 0) + 1;
    return out;
  };
  const where = { organizationId: orgId };
  const select = { status: true } as const;
  return {
    orderForms: group(await db.orderForm.findMany({ where, select })),
    pos: group(await db.purchaseOrder.findMany({ where, select })),
    bols: group(await db.billOfLading.findMany({ where, select })),
    invoices: group(await db.apInvoice.findMany({ where, select })),
    receipts: await db.yardReceipt.count({ where: { organizationId: orgId } }),
    siteReceipts: await db.siteReceipt.count({ where: { organizationId: orgId } }),
    equipment: await db.equipment.count({ where: { organizationId: orgId } }),
    trailers: await db.trailer.count({ where: { organizationId: orgId } }),
  };
}
const total = (m: Record<string, number>) => Object.values(m).reduce((a, b) => a + b, 0);

describe('sample data in a new trial', () => {
  let t: Awaited<ReturnType<typeof trial>>;
  let events: LiveEvent[];
  beforeAll(async () => {
    setSandbox(true);
    events = [];
    // Live updates are published per organization, and the organization doesn't exist yet: listen to the bus itself.
    const bus = (globalThis as unknown as { supplylineBus: EventEmitter }).supplylineBus;
    const onEvent = (e: { event: LiveEvent }) => events.push(e.event);
    bus.on('event', onEvent);
    t = await trial('await');
    bus.off('event', onEvent);
  }, LONG);

  it('finishes, and marks the organization: done, with the moment it finished', async () => {
    const m = await marker(t.orgId);
    expect(m?.state).toBe('done');
    expect(Date.parse(m!.until!)).toBeLessThanOrEqual(Date.now());
    expect(await db.errorEvent.count({ where: { organizationId: t.orgId } })).toBe(0);
  });

  it('has the expected mix of order lists, POs, BOLs and invoices', async () => {
    const m = await mix(t.orgId);
    // Eight order lists: one draft, the rest submitted / in progress / complete.
    expect(total(m.orderForms)).toBe(8);
    expect(m.orderForms.DRAFT).toBe(1);
    // About twenty POs: committed, complete (invoiced in full), cancelled, and two drafts.
    expect(total(m.pos)).toBe(20);
    expect(m.pos).toMatchObject({ DRAFT: 2, CANCELLED: 1, CLOSED: 3 });
    expect(m.pos.ISSUED).toBe(14);
    // BOLs: received, on the way, and drafts on the load board.
    expect(total(m.bols)).toBeGreaterThanOrEqual(16);
    expect(m.bols.RECEIVED).toBeGreaterThanOrEqual(5);
    expect(m.bols.ISSUED).toBeGreaterThanOrEqual(3);
    expect(m.bols.DRAFT).toBeGreaterThanOrEqual(7);
    // Invoices: approved, paid, waiting for approval, needing review, rejected.
    expect(total(m.invoices)).toBe(18);
    expect(m.invoices).toMatchObject({ APPROVED: 6, PAID: 3, IN_APPROVAL: 3, NEEDS_REVIEW: 4, REJECTED: 2 });
    expect([m.equipment, m.trailers]).toEqual([2, 3]);
    expect(m.receipts).toBe(9);
    expect(m.siteReceipts).toBeGreaterThanOrEqual(6);
  });

  it('sets the trial up: job-style PO numbers from 101, AP contacts, units, PMs, budgets, cost code categories', async () => {
    expect(await orgPoNumbering(t.orgId)).toMatchObject({ style: 'JOB', holdUntilEmailed: false });
    const numbers = (await db.purchaseOrder.findMany({ where: { organizationId: t.orgId }, select: { poNumber: true, equipmentId: true, siteId: true } })).map((p) => p.poNumber);
    expect(numbers.every((n) => /-PO0\d{3}$/.test(n))).toBe(true);
    expect(Math.min(...numbers.map((n) => Number(n.slice(-4))))).toBe(101);
    // Equipment POs: the unit number in front; one general "EQ" PO.
    expect(numbers.filter((n) => n.startsWith('VE460-PO')).length).toBeGreaterThanOrEqual(1);
    expect(numbers.filter((n) => n.startsWith('EX-212-PO')).length).toBe(1);
    expect(numbers.filter((n) => n.startsWith('EQ-PO')).length).toBe(1);
    expect(new Set(numbers).size).toBe(numbers.length);

    const vendors = await db.contact.findMany({ where: { organizationId: t.orgId, type: 'VENDOR' } });
    expect(vendors.length).toBeGreaterThanOrEqual(5);
    expect(vendors.every((c) => c.isApContact && c.email?.endsWith('@example.com'))).toBe(true);
    expect((await db.equipment.findMany({ where: { organizationId: t.orgId }, select: { unitNumber: true } })).map((e) => e.unitNumber).sort()).toEqual(['EX-212', 'VE460']);
    const managed = await db.site.findMany({ where: { organizationId: t.orgId, projectManagerId: t.userId } });
    expect(managed).toHaveLength(2);
    for (const s of managed) expect(await db.jobBudget.count({ where: { siteId: s.id } })).toBeGreaterThanOrEqual(3);
    const codes = await db.costCode.findMany({ where: { company: { organizationId: t.orgId } } });
    expect(codes.length).toBeGreaterThanOrEqual(8);
    expect(codes.every((c) => !!c.category)).toBe(true);
    // Sizes and weights on order lines, for the load builder.
    expect(await db.orderLine.count({ where: { organizationId: t.orgId, unitWeightKg: { not: null }, lengthM: { not: null } } })).toBeGreaterThanOrEqual(8);
  });

  it('links up: a PO comes from an order list, was received, shipped on a BOL to the job, and invoiced', async () => {
    const closed = await db.purchaseOrder.findMany({
      where: { organizationId: t.orgId, status: 'CLOSED', deliverToYardId: { not: null } },
      include: { lines: { include: { orderLine: { include: { orderForm: true, bolLines: { include: { bol: true } } } } } }, apInvoices: true },
    });
    expect(closed.length).toBeGreaterThanOrEqual(2);
    for (const po of closed) {
      expect(po.lines.every((l) => l.orderLine?.orderForm.status !== 'DRAFT')).toBe(true);
      const bols = po.lines.flatMap((l) => l.orderLine?.bolLines.map((b) => b.bol) ?? []);
      expect(bols.some((b) => b.status === 'RECEIVED')).toBe(true);
      expect(po.apInvoices.length).toBeGreaterThanOrEqual(1);
      expect(po.apInvoices.every((i) => ['APPROVED', 'PAID'].includes(i.status))).toBe(true);
    }
    // Partly billed: several invoices on one PO.
    expect(closed.some((p) => p.apInvoices.length >= 2)).toBe(true);
  });

  it('the sample records agree with each other: ordered before due, billed only once arrived, the shop PO on no unit', async () => {
    const pos = await db.purchaseOrder.findMany({ where: { organizationId: t.orgId, status: { not: 'DRAFT' } }, include: { yardReceipts: true, apInvoices: true } });
    expect(pos.every((p) => !p.orderedDate || !p.expectedDate || p.orderedDate <= p.expectedDate)).toBe(true);
    for (const p of pos.filter((x) => x.apInvoices.some((i) => ['APPROVED', 'PAID'].includes(i.status)))) {
      const arrived = p.yardReceipts.length > 0 || (p.directBolId && (await db.billOfLading.findUniqueOrThrow({ where: { id: p.directBolId } })).status === 'RECEIVED');
      expect(arrived, p.poNumber).toBeTruthy();
    }
    const eq = pos.find((p) => p.poNumber.startsWith('EQ-PO'))!;
    expect([eq.siteId, eq.equipmentId]).toEqual([null, null]);
    expect(eq.notes).toMatch(/not charged to one unit/);
    // The tour's "receive at the yard" names only a PO still to arrive at the yard (not one already set up for a vendor pickup).
    const yardStep = (await getCourse(t.auth)).steps.find((x) => x.key === 'yard')!;
    const named = pos.filter((p) => yardStep.sample!.label.includes(p.poNumber));
    expect(named).toHaveLength(1);
    expect([named[0]!.yardReceipts.length, await db.inventoryLot.count({ where: { source: 'VENDOR', purchaseOrderLineId: { in: (await db.purchaseOrderLine.findMany({ where: { purchaseOrderId: named[0]!.id } })).map((l) => l.id) } } })]).toEqual([0, 0]);
  });

  it('every invoice has a SAMPLE PDF saved like an uploaded one, and matched invoices know their job', async () => {
    const invoices = await db.apInvoice.findMany({ where: { organizationId: t.orgId } });
    const files = await db.fileAsset.findMany({ where: { id: { in: invoices.map((i) => i.fileId!).filter(Boolean) } } });
    expect(files).toHaveLength(invoices.length);
    expect(files.every((f) => f.kind === 'AP_INVOICE' && f.mimeType === 'application/pdf' && f.fileName.startsWith('SAMPLE'))).toBe(true);
    const local = files.filter((f) => f.provider === 'LOCAL');
    expect(local.every((f) => existsSync(path.resolve(process.cwd(), '.storage', f.storageKey)))).toBe(true);
    for (const i of invoices.filter((x) => x.purchaseOrderId)) {
      const po = await db.purchaseOrder.findUniqueOrThrow({ where: { id: i.purchaseOrderId! } });
      if (po.siteId) expect(i.siteId, i.invoiceNumber!).toBe(po.siteId);
    }
    // The problems a reviewer should see.
    const issues = invoices.filter((i) => i.status === 'NEEDS_REVIEW').flatMap((i) => i.matchIssues).join('\n');
    expect(issues).toMatch(/price/);
    expect(issues).toMatch(/but the PO is for/);
    expect(issues).toMatch(/duplicate/);
    expect(issues).toMatch(/No PO number/);
    // The two rejected ones have their letter to the supplier on record (kept, not sent).
    for (const i of invoices.filter((x) => x.status === 'REJECTED')) {
      expect(i.rejectionSentAt).toBeTruthy();
      expect(await db.emailOutbox.count({ where: { relatedType: 'ap_invoice', relatedId: i.id, templateKey: 'AP_REJECTION' } })).toBe(1);
    }
  });

  it('the load board, the stock checks, the repository and the PM view all have work on them', async () => {
    // Load board (default window: today and the next 21 days): every priority, posted loads, a milk run.
    const board = await listBoard(t.auth);
    expect(board.length).toBeGreaterThanOrEqual(8);
    expect(new Set(board.map((b) => b.priority))).toEqual(new Set(['EMERGENCY', 'HIGH', 'NORMAL', 'ANYTIME']));
    expect(board.filter((b) => b.title).length).toBeGreaterThanOrEqual(4);
    expect(board.some((b) => b.stops.filter((s) => s.kind === 'DROP').length >= 2)).toBe(true);
    const today = todayLocal();
    const week = new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
    const dates = board.flatMap((b) => b.stops.map((s) => s.date)).filter((x): x is string => !!x);
    // Each load is due within the trial's week (a ship-direct load may have left the vendor yesterday).
    expect(board.every((b) => b.stops.some((s) => !!s.date && s.date >= today && s.date < week))).toBe(true);
    expect(new Set(dates).size).toBeGreaterThanOrEqual(4);
    // A typed-in item on the milk run.
    expect(await db.bOLLine.count({ where: { bol: { organizationId: t.orgId }, manual: true } })).toBeGreaterThanOrEqual(2);
    // Yard stock left for the load builder.
    expect(await db.inventoryLot.count({ where: { organizationId: t.orgId, status: 'IN_STOCK', qtyAvailable: { gt: 0 }, location: { site: { type: 'YARD' } } } })).toBeGreaterThanOrEqual(3);

    // Two lists waiting for the yard's stock check.
    expect((await stockCheckQueue(t.auth)).length).toBe(2);

    // Repository: received POs with no invoice show as missing.
    const repo = await listRepository(t.auth, { invoiceState: 'MISSING' });
    expect(repo.rows.length).toBeGreaterThanOrEqual(2);
    expect(repo.rows.every((r) => r.missingInvoice)).toBe(true);
    const all = await listRepository(t.auth, {});
    expect(new Set(all.rows.map((r) => r.invoiceState))).toEqual(expect.objectContaining(new Set(['FULL', 'MISSING', 'IN_APPROVAL', 'REJECTED'])));

    // PM view: the trial's admin manages two jobs, with real figures.
    for (const s of await db.site.findMany({ where: { organizationId: t.orgId, projectManagerId: t.userId } })) {
      const v = await getJobCosts(t.auth, s.id);
      expect(v.totals!.budget).toBeGreaterThan(0);
      expect(v.totals!.committed).toBeGreaterThan(0);
      expect(v.totals!.invoicedAgainstCommitments).toBeGreaterThan(0);
      expect(v.site.projectManagerName).toBe('Pat Sample');
    }
  });

  it('was quiet: nothing sent, no notifications, no live updates, no follow-ups waiting to email about it', async () => {
    const mail = await db.emailOutbox.findMany({ where: { organizationId: t.orgId } });
    expect(mail.length).toBeGreaterThan(10);
    expect(mail.every((m) => m.status === 'DISCARDED' && m.error === SAMPLE_EMAIL_NOTE && m.sentAt === null)).toBe(true);
    expect(await db.notification.count({ where: { user: { organizationId: t.orgId } } })).toBe(0);
    // Only the one refresh sent when it finished, so open apps show it.
    expect(events).toEqual([{ type: 'order.changed', orderId: '', siteId: '', companyId: '' }]);
    // The hourly jobs won't chase the supplier or say a PO is overdue for sample POs already due (they're backdated) …
    const today = new Date(`${todayLocal()}T00:00:00Z`);
    const issued = await db.purchaseOrder.findMany({ where: { organizationId: t.orgId, status: 'ISSUED', expectedDate: { not: null } } });
    const due = issued.filter((p) => p.expectedDate! <= today);
    expect(due.length).toBeGreaterThanOrEqual(3);
    expect(due.every((p) => p.chasedForDate?.getTime() === p.expectedDate!.getTime())).toBe(true);
    expect(due.filter((p) => p.expectedDate! < today).every((p) => p.overdueNotifiedAt)).toBe(true);
    // … but the ones due later in the trial are followed up normally, like real work.
    const later = issued.filter((p) => p.expectedDate! > today);
    expect(later.length).toBeGreaterThanOrEqual(3);
    expect(later.every((p) => !p.chasedForDate && !p.overdueNotifiedAt)).toBe(true);
    // Delivery reminders: loads already due are marked; ones planned for later aren't.
    expect(await db.bolStop.count({ where: { bol: { organizationId: t.orgId }, plannedDate: { lte: today }, reminderSentAt: null } })).toBe(0);
    expect(await db.bolStop.count({ where: { bol: { organizationId: t.orgId }, plannedDate: { gt: today }, reminderSentAt: null } })).toBeGreaterThan(0);
  });

  it('making the trial person a PM sends no "Weekly update" today, even on the update day', async () => {
    // Make today the organization's update day, from midnight, so the timer would send now if it could.
    const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(new Intl.DateTimeFormat('en-CA', { timeZone: env().SCHEDULE_TIMEZONE, weekday: 'short' }).format(new Date()));
    const org = await db.organization.findUniqueOrThrow({ where: { id: t.orgId }, select: { settings: true } });
    await db.organization.update({ where: { id: t.orgId }, data: { settings: { ...(org.settings as object), pmWeekly: { enabled: true, weekday, hour: 0 } } } });
    await runPmWeekly();
    expect(await db.emailOutbox.count({ where: { organizationId: t.orgId, relatedType: 'pm_weekly' } })).toBe(0);
    await db.organization.update({ where: { id: t.orgId }, data: { settings: org.settings as object } });
  });

  it('a second run changes nothing', async () => {
    const before = await mix(t.orgId);
    expect(await fillSampleData(t.orgId, t.userId)).toBe('skipped');
    expect(await mix(t.orgId)).toEqual(before);
  });

  it('the course: nothing ticks from the sample data; pointers to sample records; the person acting on them counts', async () => {
    const c = await getCourse(t.auth);
    expect([c.doneCount, c.sampleData]).toEqual([0, 'done']);
    expect(c.steps.filter((s) => s.sample).length).toBeGreaterThanOrEqual(12);
    const pointer = (key: string) => c.steps.find((s) => s.key === key)!.sample!;
    // The ordering steps point at the sample job Riverside Bridge (2401): a new list to type an order,
    // then that job's lists for voice (a draft from the step before can be used: no extra empty drafts).
    const job2401 = await db.site.findFirstOrThrow({ where: { organizationId: t.orgId, jobNumber: '2401' } });
    expect(pointer('placeOrder').link).toBe(`/orders/?siteId=${job2401.id}&new=1`);
    expect(pointer('voiceOrder').link).toBe(`/orders/?siteId=${job2401.id}`);
    for (const key of ['placeOrder', 'voiceOrder']) expect(pointer(key).label).toMatch(/Riverside Bridge Abutments/);
    // The step titles open Order lists, which makes no draft by itself.
    for (const key of ['placeOrder', 'voiceOrder']) expect(c.steps.find((s) => s.key === key)!.link).toBe('/orders/');

    // Approve the sample invoice waiting for approval.
    const approveId = new URL(pointer('approve').link, 'http://x').searchParams.get('id')!;
    const inv = await getApInvoice(t.auth, approveId);
    expect(inv.status).toBe('IN_APPROVAL');
    const step = inv.approvals.find((a) => a.kind === 'MAIN' && a.decision === 'PENDING')!;
    await decide(t.auth, approveId, { approvalId: step.id, decision: 'APPROVED', note: null });
    // Reject the one with the wrong price (the letter is recorded: sent to the trial's admin, in the sandbox).
    const rejectId = new URL(pointer('reject').link, 'http://x').searchParams.get('id')!;
    expect((await getApInvoice(t.auth, rejectId)).status).toBe('NEEDS_REVIEW');
    await apAction(t.auth, rejectId, { action: 'REJECT', note: 'The price is not the PO price.' });
    // Commit and send the ship-direct draft.
    const draftId = new URL(pointer('poShip').link, 'http://x').searchParams.get('id')!;
    await issuePo(t.auth, draftId, { emailVendor: true });
    // A stock check on a list waiting for the yard.
    const waiting = (await stockCheckQueue(t.auth))[0]!;
    await saveStockCheck(t.auth, waiting.orderId, { yardId: waiting.yards[0]!.id, lines: waiting.lines.map((l) => ({ lineId: l.lineId, qtyAvailable: 0 })) });
    // Receive the load that's on its way.
    const bolId = new URL(pointer('site').link, 'http://x').searchParams.get('id')!;
    const bol = await getBol(t.auth, bolId);
    const drop = bol.stops.find((s) => s.kind === 'DROP')!;
    await receiveBol(t.auth, bolId, { stopId: drop.id, lines: bol.lines.filter((l) => l.dropStopId === drop.id).map((l) => ({ bolLineId: l.id, qtyReceived: l.qty, damaged: false })) });

    const after = await getCourse(t.auth);
    expect(after.steps.filter((s) => s.done).map((s) => s.key)).toEqual(['poShip', 'site', 'stockCheck', 'approve', 'reject']);
    // These were real actions, so they behave normally again: the rejection letter was really sent (to the admin, in the sandbox).
    const letter = await db.emailOutbox.findFirstOrThrow({ where: { relatedType: 'ap_invoice', relatedId: rejectId, templateKey: 'AP_REJECTION' }, orderBy: { createdAt: 'desc' } });
    expect(letter.status).toBe('SENT');
    expect(letter.error).toBeNull();
  }, LONG);

  it('trials whose sample data was made before the ordering steps still get pointers for them', async () => {
    const key = `sandbox-sample:${t.orgId}`;
    const row = await db.platformSetting.findUniqueOrThrow({ where: { key } });
    const v = row.value as { steps: unknown; pointers: Record<string, unknown> };
    const { placeOrder, voiceOrder, ...older } = v.pointers;
    expect(placeOrder && voiceOrder).toBeTruthy();
    try {
      await db.platformSetting.update({ where: { key }, data: { value: { ...v, pointers: older } as object } });
      const c = await getCourse(t.auth);
      expect(c.steps.find((s) => s.key === 'placeOrder')!.sample).toEqual(placeOrder);
      expect(c.steps.find((s) => s.key === 'voiceOrder')!.sample).toEqual(voiceOrder);
      expect(c.steps.find((s) => s.key === 'approve')!.sample).toEqual(v.pointers.approve);
    } finally {
      await db.platformSetting.update({ where: { key }, data: { value: v as object } });
    }
  });

  it('trial deletion removes everything the sample data made, with nothing left over', async () => {
    const orgId = t.orgId;
    const users = await db.user.findMany({ where: { organizationId: orgId }, select: { id: true, email: true } });
    const companies = await db.company.findMany({ where: { organizationId: orgId }, select: { id: true } });
    const sites = await db.site.findMany({ where: { organizationId: orgId }, select: { id: true } });
    const files = await db.fileAsset.findMany({ where: { organizationId: orgId, provider: 'LOCAL' }, select: { storageKey: true } });
    expect(files.length).toBeGreaterThan(20);
    expect(await db.platformSetting.count({ where: { key: `sandbox-sample:${orgId}` } })).toBe(1);
    expect(await db.counter.count({ where: { key: `po-org:${orgId}` } })).toBe(1);

    await deleteOrganizationCompletely(orgId);
    created.delete(orgId);

    const tables = await db.$queryRawUnsafe<{ table: string }[]>(
      `SELECT table_name AS "table" FROM information_schema.columns WHERE table_schema = current_schema() AND column_name = 'organizationId'`,
    );
    for (const { table } of tables) {
      const n = (await db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${table}" WHERE "organizationId" = $1`, orgId))[0]!.n;
      expect(n, table).toBe(0);
    }
    expect(await db.platformSetting.count({ where: { key: { contains: orgId } } })).toBe(0);
    expect(await db.counter.count({ where: { OR: [orgId, ...companies.map((c) => c.id), ...sites.map((s) => s.id)].map((id) => ({ key: { endsWith: `:${id}` } })) } })).toBe(0);
    expect(await db.notification.count({ where: { userId: { in: users.map((u) => u.id) } } })).toBe(0);
    expect(await db.emailOutbox.count({ where: { to: { hasSome: users.map((u) => u.email) } } })).toBe(0);
    expect(files.some((f) => existsSync(path.resolve(process.cwd(), '.storage', f.storageKey)))).toBe(false);
  }, LONG);
});

describe('making the sample data', () => {
  it('runs in the background: sign-up returns first, the course says it is being set up, then it finishes', async () => {
    const t0 = Date.now();
    const t = await trial('background');
    const run = sampleDataRun(t.orgId);
    expect(run).not.toBeNull();
    // Sign-up didn't wait for the sample data.
    expect(await db.apInvoice.count({ where: { organizationId: t.orgId } })).toBeLessThan(18);
    const during = await getCourse(t.auth);
    expect([during.sampleData, during.doneCount]).toEqual(['seeding', 0]);
    expect(during.steps.every((s) => s.sample === null)).toBe(true);
    expect(await run).toBe('done');
    expect(Date.now() - t0).toBeLessThan(LONG);
    const after = await getCourse(t.auth);
    expect(after.sampleData).toBe('done');
    expect(after.steps.some((s) => s.sample)).toBe(true);
  }, LONG);

  it('a failure never blocks the sign-up: it is recorded for the platform owner, and a retry carries on without making anything twice', async () => {
    failSampleDataAtStepForTests('P7:create');
    const t = await trial('await');
    // The trial is there and usable.
    expect(await db.user.findUniqueOrThrow({ where: { id: t.userId } })).toMatchObject({ active: true, organizationId: t.orgId });
    const m = await marker(t.orgId);
    expect(m).toMatchObject({ state: 'failed', attempts: 1 });
    expect(m!.until).toBeTruthy();
    // (The shared error log keeps one row per distinct error, with its first organization: find it by its message.)
    const err = await db.errorEvent.findFirst({ where: { message: { contains: 'Test failure at sample step P7:create' }, lastAt: { gt: new Date(Date.now() - 120_000) } } });
    expect(err?.message).toMatch(/^Sandbox sample data failed: Test failure at sample step P7:create/);
    // Part of it was made; nothing ticks the course.
    expect(await db.purchaseOrder.count({ where: { organizationId: t.orgId } })).toBeGreaterThan(0);
    expect((await getCourse(t.auth)).doneCount).toBe(0);

    // The retry carries on from where it stopped: the same totals as a run that never failed.
    failSampleDataAtStepForTests(null);
    setSampleDataMode('await');
    expect(await fillSampleData(t.orgId, t.userId)).toBe('done');
    const m1 = await marker(t.orgId);
    expect(m1).toMatchObject({ state: 'done', attempts: 2 });
    // The cutoff stays where the first run ended (the person's work since then keeps counting); the retry has its own window.
    expect(m1!.until).toBe(m!.until);
    expect(m1!.windows).toHaveLength(1);
    expect(Date.parse(m1!.windows![0]!.from)).toBeGreaterThan(Date.parse(m!.until!));
    const m2 = await mix(t.orgId);
    expect([total(m2.orderForms), total(m2.pos), total(m2.invoices)]).toEqual([8, 20, 18]);
    expect(await db.equipment.count({ where: { organizationId: t.orgId } })).toBe(2);
    expect(await db.costCode.count({ where: { company: { organizationId: t.orgId } } })).toBe(9);
  }, LONG);

  it('a run cut off inside a step, or a sample record the person already used, is picked up on a retry without making anything twice', async () => {
    // 1. The first run stops just before receiving P1 …
    failSampleDataAtStepForTests('P1:receive');
    const t = await trial('await');
    const first = await marker(t.orgId);
    expect(first).toMatchObject({ state: 'failed', attempts: 1 });
    const steps = await ledger(t.orgId);
    const [P1, P6, P19] = [steps['P1:create'] as string, steps['P6'] as string, steps['P19'] as string];
    // … the person receives P1 at the yard themselves (the trial is usable while it's being filled) …
    const yard = await db.site.findFirstOrThrow({ where: { organizationId: t.orgId, type: 'YARD' } });
    const p1 = await db.purchaseOrderLine.findMany({ where: { purchaseOrderId: P1 } });
    await createReceipt(t.auth, { yardId: yard.id, purchaseOrderId: P1, lines: p1.map((l) => ({ poLineId: l.id, qtyReceived: Number(l.qty), problem: false })) });
    // … and P6 is left set up at the vendor with no load, as if the server stopped inside "Post to load board".
    const p6 = await db.purchaseOrderLine.findMany({ where: { purchaseOrderId: P6 } });
    await pickUpAtVendor(t.auth, P6, p6.map((l) => ({ poLineId: l.id, qty: Number(l.qty) })));

    // 2. A retry fails inside the vendor pickup (after setting up 45 T at the vendor, before its BOL) …
    setSampleDataMode('await');
    failSampleDataAtStepForTests('B12', 'during');
    expect(await fillSampleData(t.orgId, t.userId)).toBe('failed');
    // … 3. and the next inside a vendor invoice (after the bare invoice is made, before its details are typed in).
    failSampleDataAtStepForTests('I5', 'during');
    expect(await fillSampleData(t.orgId, t.userId)).toBe('failed');
    expect(await marker(t.orgId)).toMatchObject({ state: 'failed', attempts: SAMPLE_MAX_ATTEMPTS });
    expect(await fillSampleData(t.orgId, t.userId)).toBe('skipped');
    // 4. (Test only: one more go.)
    failSampleDataAtStepForTests(null);
    await setMarker(t.orgId, { ...(await marker(t.orgId)), attempts: SAMPLE_MAX_ATTEMPTS - 1 });
    expect(await fillSampleData(t.orgId, t.userId)).toBe('done');

    // Exactly what a run that never failed makes.
    const m = await mix(t.orgId);
    expect([total(m.orderForms), total(m.pos), total(m.invoices)]).toEqual([8, 20, 18]);
    expect(m.invoices).toMatchObject({ APPROVED: 6, PAID: 3, IN_APPROVAL: 3, NEEDS_REVIEW: 4, REJECTED: 2 });
    expect(m.receipts).toBe(9);
    expect(await db.yardReceipt.count({ where: { purchaseOrderId: P1 } })).toBe(1);
    // P6: everything once at the vendor, all on one load.
    const vendorLots = async (poId: string) =>
      db.inventoryLot.findMany({ where: { source: 'VENDOR', purchaseOrderLineId: { in: (await db.purchaseOrderLine.findMany({ where: { purchaseOrderId: poId } })).map((l) => l.id) } }, include: { bolLines: true } });
    const l6 = await vendorLots(P6);
    expect(l6.reduce((a, l) => a + Number(l.qtyIn), 0)).toBe(18);
    expect(new Set(l6.flatMap((l) => l.bolLines.map((b) => b.bolId))).size).toBe(1);
    expect(l6.every((l) => l.bolLines.length === 1)).toBe(true);
    // P19: 45 T at the vendor, once, on one issued BOL.
    const l19 = await vendorLots(P19);
    expect(l19.reduce((a, l) => a + Number(l.qtyIn), 0)).toBe(45);
    const b12 = [...new Set(l19.flatMap((l) => l.bolLines.map((b) => b.bolId)))];
    expect(b12).toHaveLength(1);
    expect((await db.billOfLading.findUniqueOrThrow({ where: { id: b12[0]! } })).status).toBe('ISSUED');
    // The invoice cut off half-made: one, typed in, waiting for approval; no stray PDFs.
    const i5 = await db.apInvoice.findMany({ where: { organizationId: t.orgId, invoiceNumber: 'FVS-48420' }, include: { lines: true } });
    expect(i5).toHaveLength(1);
    expect([i5[0]!.status, i5[0]!.lines.length]).toEqual(['IN_APPROVAL', 1]);
    expect(await db.fileAsset.count({ where: { organizationId: t.orgId, kind: 'AP_INVOICE', fileName: { startsWith: 'SAMPLE invoice' } } })).toBe(18);

    // The cutoff stayed where the first run ended: receiving P1 was the person's own work, and still counts.
    const after = await marker(t.orgId);
    expect(after!.until).toBe(first!.until);
    expect(after!.windows).toHaveLength(3);
    expect((await getCourse(t.auth)).steps.filter((s) => s.done).map((s) => s.key)).toEqual(['yard']);
  }, LONG);

  it('deleting a trial while its sample data is still being made stops it first, and leaves nothing behind', async () => {
    const t = await trial('background');
    const run = sampleDataRun(t.orgId)!;
    // Let it make a few things first.
    for (let i = 0; i < 400 && !(await db.purchaseOrder.count({ where: { organizationId: t.orgId } })); i++) await new Promise((r) => setTimeout(r, 50));
    expect(await db.purchaseOrder.count({ where: { organizationId: t.orgId } })).toBeGreaterThan(0);
    await deleteOrganizationCompletely(t.orgId);
    created.delete(t.orgId);
    expect(await run).toBe('skipped');
    expect(await db.organization.count({ where: { id: t.orgId } })).toBe(0);
    expect(await db.platformSetting.count({ where: { key: { contains: t.orgId } } })).toBe(0);
    expect(await db.errorEvent.count({ where: { organizationId: t.orgId } })).toBe(0);
  }, LONG);

  it('the sandbox timer retries a run that died; one that died on its last attempt is marked failed instead of "setting up" for good', async () => {
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    // Died on its last attempt, 15 minutes ago: failed, its window ending shortly after its last sign of life.
    const a = await trial('off');
    setSampleDataMode('await');
    const [until, startedAt, heartbeatAt] = [ago(30), ago(20), ago(15)];
    await setMarker(a.orgId, { state: 'seeding', attempts: SAMPLE_MAX_ATTEMPTS, startedAt, heartbeatAt, until, windows: [] });
    expect(await retryStuckSampleData({ onlyIds: [a.orgId] })).toBe(0);
    const ma = await marker(a.orgId);
    expect(ma).toMatchObject({ state: 'failed', attempts: SAMPLE_MAX_ATTEMPTS, until });
    expect(ma!.windows).toEqual([{ from: startedAt, to: new Date(Date.parse(heartbeatAt) + 2 * 60_000).toISOString() }]);
    expect((await getCourse(a.auth)).sampleData).toBe('failed');

    // The first run died (no cutoff yet): the timer runs it again, and the cutoff is where the dead run stopped, not now.
    const b = await trial('off');
    setSampleDataMode('await');
    await setMarker(b.orgId, { state: 'seeding', attempts: 1, startedAt: ago(12), heartbeatAt: ago(10) });
    expect(await retryStuckSampleData({ onlyIds: [b.orgId] })).toBe(1);
    const mb = await marker(b.orgId);
    expect(mb).toMatchObject({ state: 'done', attempts: 2 });
    expect(Date.parse(mb!.until!)).toBeLessThan(Date.now() - 7 * 60_000);
    expect(await db.apInvoice.count({ where: { organizationId: b.orgId } })).toBe(18);
    // A live run (recent heartbeat) is left alone.
    await setMarker(b.orgId, { state: 'seeding', attempts: 1, startedAt: ago(12), heartbeatAt: ago(1) });
    expect(await retryStuckSampleData({ onlyIds: [b.orgId] })).toBe(0);
    expect((await marker(b.orgId))!.state).toBe('seeding');
  }, LONG);

  it('gives up after a few attempts, and never runs on the live site', async () => {
    const t = await trial('off');
    expect(await marker(t.orgId)).toBeNull();
    await db.$executeRaw`UPDATE "Organization" SET "settings" = jsonb_set("settings", '{sampleData}', '{"state":"failed","attempts":3}'::jsonb) WHERE id = ${t.orgId}`;
    expect(await fillSampleData(t.orgId, t.userId)).toBe('skipped');
    expect(await db.purchaseOrder.count({ where: { organizationId: t.orgId } })).toBe(0);
    try {
      setSandbox(false);
      setSampleDataMode('await');
      const { startSampleData } = await import('../src/services/sandbox-sample');
      await db.$executeRaw`UPDATE "Organization" SET "settings" = "settings" - 'sampleData' WHERE id = ${t.orgId}`;
      await startSampleData(t.orgId, t.userId);
      expect(await marker(t.orgId)).toBeNull();
    } finally {
      setSandbox(true);
    }
  });
});
