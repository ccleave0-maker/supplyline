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
import { failSampleDataAtStepForTests, fillSampleData, sampleDataOf, sampleDataRun, setSampleDataMode, trialAuth } from '../src/services/sandbox-sample';
import { saveStockCheck, stockCheckQueue } from '../src/services/yard';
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
    // The hourly jobs won't chase the supplier, remind about deliveries or say a PO is overdue for sample data.
    expect(await db.purchaseOrder.count({ where: { organizationId: t.orgId, status: 'ISSUED', expectedDate: { not: null }, OR: [{ chasedForDate: null }, { overdueNotifiedAt: null }] } })).toBe(0);
    expect(await db.bolStop.count({ where: { bol: { organizationId: t.orgId }, reminderSentAt: null } })).toBe(0);
  });

  it('a second run changes nothing', async () => {
    const before = await mix(t.orgId);
    expect(await fillSampleData(t.orgId, t.userId)).toBe('skipped');
    expect(await mix(t.orgId)).toEqual(before);
  });

  it('the course: nothing ticks from the sample data; pointers to sample records; the person acting on them counts', async () => {
    const c = await getCourse(t.auth);
    expect([c.doneCount, c.sampleData]).toEqual([0, 'done']);
    expect(c.steps.filter((s) => s.sample).length).toBeGreaterThanOrEqual(10);
    const pointer = (key: string) => c.steps.find((s) => s.key === key)!.sample!;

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
    failSampleDataAtStepForTests('P7');
    const t = await trial('await');
    // The trial is there and usable.
    expect(await db.user.findUniqueOrThrow({ where: { id: t.userId } })).toMatchObject({ active: true, organizationId: t.orgId });
    const m = await marker(t.orgId);
    expect(m).toMatchObject({ state: 'failed', attempts: 1 });
    expect(m!.until).toBeTruthy();
    // (The shared error log keeps one row per distinct error, with its first organization: find it by its message.)
    const err = await db.errorEvent.findFirst({ where: { message: { contains: 'Test failure at sample step P7' }, lastAt: { gt: new Date(Date.now() - 120_000) } } });
    expect(err?.message).toMatch(/^Sandbox sample data failed: Test failure at sample step P7/);
    // Part of it was made; nothing ticks the course.
    expect(await db.purchaseOrder.count({ where: { organizationId: t.orgId } })).toBeGreaterThan(0);
    expect((await getCourse(t.auth)).doneCount).toBe(0);

    // The retry carries on from where it stopped: the same totals as a run that never failed.
    failSampleDataAtStepForTests(null);
    setSampleDataMode('await');
    expect(await fillSampleData(t.orgId, t.userId)).toBe('done');
    expect(await marker(t.orgId)).toMatchObject({ state: 'done', attempts: 2 });
    const m2 = await mix(t.orgId);
    expect([total(m2.orderForms), total(m2.pos), total(m2.invoices)]).toEqual([8, 20, 18]);
    expect(await db.equipment.count({ where: { organizationId: t.orgId } })).toBe(2);
    expect(await db.costCode.count({ where: { company: { organizationId: t.orgId } } })).toBe(9);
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
