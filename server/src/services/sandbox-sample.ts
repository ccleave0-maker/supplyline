// Sample data for a new sandbox trial (SANDBOX_MODE=on only).
//
// Every trial starts with the made-up companies, yard, jobs and suppliers from sandbox.ts.
// Right after the trial is made, this fills it with a week of believable work so every
// screen has something on it: order lists at every stage, purchase orders, yard receipts,
// bills of lading and loads on the load board, and vendor invoices (with SAMPLE PDFs) that
// are clean, partly billed, approved, paid, in trouble or rejected.
//
// How it is made:
//  - Through the real services (order lists, buying, POs, the yard, BOLs, the load board,
//    AP matching and approval), as the trial's admin, so the samples behave exactly like
//    real work. Rows are written directly only where Bowron has no service for it (vendor
//    invoices arrive as files read by the AI), and the follow-up helpers still run after.
//  - Quietly (lib/quiet.ts): no emails go out (they are kept as DISCARDED with a note),
//    no notifications are made, nothing is pushed, no live refreshes are sent.
//  - In the background: the first sign-in stays fast. Home and the guided course say
//    "Setting up your sample data…" until it is done.
//  - Safely: a failure never blocks the sign-up. It is logged and recorded in the error
//    log (Platform › Errors), and the trial simply has less sample data.
//  - Once: Organization.settings.sampleData is the marker ({ state, until }); each step
//    is written to a ledger (PlatformSetting "sandbox-sample:<orgId>") as it finishes, so
//    a retry carries on where it stopped instead of making things twice.
//  - Inside the trial organization only, so deleteOrganizationCompletely removes it all.
//
// The guided course (course.ts) ignores everything up to sampleData.until, so the sample
// data never ticks a step; acting on a sample record afterwards does.

import type { CourseStepKey, Role } from '@supplyline/core/models';
import { counterKeys, formatCad, formatJobPoNumber } from '@supplyline/core/domain';
import { paths } from '@supplyline/core/routes';
import { accessOf, type AuthContext } from '../lib/auth';
import { currentCounter } from '../lib/counters';
import { db } from '../lib/db';
import { isSandbox } from '../lib/env';
import { publish } from '../lib/events';
import { runAsSampleData } from '../lib/quiet';
import { audit } from '../lib/audit';
import { renderVendorInvoicePdf } from '../pdf/vendor-invoice-pdf';
import { saveBudget } from './accounting';
import { apAction, decide, getApInvoice, rematch } from './ap';
import { createBol, issueBol, receiveBol } from './bols';
import { postLoad } from './board';
import { createCostCode } from './cost-codes';
import { createEquipment } from './equipment';
import { recordError } from './errors';
import { saveUpload } from './files';
import { makePlannedLoads, saveTrailer, setLineSize } from './loads';
import { createDraft, saveDraft, submitOrder } from './orders';
import { pickUpAtVendor, postPoToLoadBoard } from './po-bol';
import { savePoNumbering } from './po-numbers';
import { assignPo } from './procurement';
import { todayLocal } from './project';
import { cancelPo, createPo, issuePo } from './purchasing';
import { updateSite } from './sites';
import { createReceipt, saveStockCheck } from './yard';

// ───────────────────────── The marker ─────────────────────────

export type SampleDataStateName = 'seeding' | 'done' | 'failed';
export interface SampleDataState {
  state: SampleDataStateName;
  /** Everything up to this moment is sample data (set when it finishes, or fails). */
  until?: string;
  startedAt?: string;
  attempts?: number;
  error?: string;
}

/** Organization.settings.sampleData, or null for trials made before sample data (and live organizations). */
export function sampleDataOf(settings: unknown): SampleDataState | null {
  const v = (settings as { sampleData?: Partial<SampleDataState> } | null)?.sampleData;
  if (!v || (v.state !== 'seeding' && v.state !== 'done' && v.state !== 'failed')) return null;
  return {
    state: v.state,
    until: typeof v.until === 'string' ? v.until : undefined,
    startedAt: typeof v.startedAt === 'string' ? v.startedAt : undefined,
    attempts: typeof v.attempts === 'number' ? v.attempts : 0,
    error: typeof v.error === 'string' ? v.error : undefined,
  };
}

/** A run that has said nothing for this long is taken to have died (the server restarted) and may be retried. */
export const SAMPLE_STALE_MS = 5 * 60_000;
/** Runs in all (the first one and retries). */
export const SAMPLE_MAX_ATTEMPTS = 3;

/** Writes settings.sampleData on its own (other settings are never overwritten). */
async function writeMarker(orgId: string, value: SampleDataState) {
  await db.$executeRaw`UPDATE "Organization" SET "settings" = jsonb_set(COALESCE("settings", '{}'::jsonb), '{sampleData}', ${JSON.stringify(value)}::jsonb, true) WHERE "id" = ${orgId}`;
}

/**
 * Takes the job of making the sample data, atomically: only when there is none yet, or the
 * last run failed or died, and the attempts aren't used up. Returns the attempt number, or null.
 */
async function claim(orgId: string): Promise<number | null> {
  const org = await db.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
  if (!org) return null;
  const cur = sampleDataOf(org.settings);
  const attempts = (cur?.attempts ?? 0) + 1;
  if (cur?.state === 'done' || attempts > SAMPLE_MAX_ATTEMPTS) return null;
  if (cur?.state === 'seeding' && Date.now() - Date.parse(cur.startedAt ?? '') < SAMPLE_STALE_MS) return null;
  const next: SampleDataState = { state: 'seeding', startedAt: new Date().toISOString(), attempts };
  // Only if nobody else changed the marker in between (two servers, or a double click).
  const before = org.settings && typeof org.settings === 'object' ? ((org.settings as Record<string, unknown>).sampleData ?? null) : null;
  const n = before
    ? await db.$executeRaw`UPDATE "Organization" SET "settings" = jsonb_set("settings", '{sampleData}', ${JSON.stringify(next)}::jsonb, true) WHERE "id" = ${orgId} AND "settings"->'sampleData' = ${JSON.stringify(before)}::jsonb`
    : await db.$executeRaw`UPDATE "Organization" SET "settings" = jsonb_set(COALESCE("settings", '{}'::jsonb), '{sampleData}', ${JSON.stringify(next)}::jsonb, true) WHERE "id" = ${orgId} AND ("settings"->'sampleData') IS NULL`;
  return n === 1 ? attempts : null;
}

// ───────────────────────── Running it ─────────────────────────

/** How createSandboxTrial runs it: in the background (normal), awaited, or not at all (tests). */
export type SampleDataMode = 'background' | 'await' | 'off';
let mode: SampleDataMode = 'background';
/** Tests: choose how new trials get their sample data. Returns the previous mode. */
export function setSampleDataMode(m: SampleDataMode): SampleDataMode {
  const prev = mode;
  mode = m;
  return prev;
}
/** Tests: make the run fail when it reaches this step (null: don't). */
let failAt: string | null = null;
export function failSampleDataAtStepForTests(step: string | null) {
  failAt = step;
}
const running = new Map<string, Promise<SampleDataStateName | 'skipped'>>();
/** The run in progress for this organization in this server (tests wait for it). */
export function sampleDataRun(orgId: string): Promise<SampleDataStateName | 'skipped'> | null {
  return running.get(orgId) ?? null;
}

/** Called once a trial has been made: fills it with sample data (see the mode). Never throws. */
export async function startSampleData(orgId: string, userId: string): Promise<void> {
  if (mode === 'off' || !isSandbox()) return;
  const run = fillSampleData(orgId, userId);
  if (mode === 'await') await run;
  else void run;
}

/**
 * The course screen asks: if the last run failed, or died with the server, try again
 * (in the background, a limited number of times).
 */
export function retrySampleDataIfStuck(orgId: string, settings: unknown): void {
  if (mode === 'off' || running.has(orgId)) return;
  const cur = sampleDataOf(settings);
  if (!cur || cur.state === 'done' || (cur.attempts ?? 0) >= SAMPLE_MAX_ATTEMPTS) return;
  if (cur.state === 'seeding' && Date.now() - Date.parse(cur.startedAt ?? '') < SAMPLE_STALE_MS) return;
  void (async () => {
    const admin = await db.user.findFirst({ where: { organizationId: orgId, roles: { has: 'ADMIN' }, active: true, deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true } });
    if (admin) await fillSampleData(orgId, admin.id);
  })().catch(() => undefined);
}

/**
 * Makes the sample data now (quietly), once. Returns 'done', 'failed', or 'skipped' when it
 * is already done or another run has it. Never throws: a failure is logged and recorded.
 */
export function fillSampleData(orgId: string, userId: string): Promise<SampleDataStateName | 'skipped'> {
  const existing = running.get(orgId);
  if (existing) return existing;
  const run = (async (): Promise<SampleDataStateName | 'skipped'> => {
    let attempt: number | null = null;
    try {
      attempt = await claim(orgId);
      if (attempt == null) return 'skipped';
      await runAsSampleData(() => new SampleBuilder(orgId, userId).build());
      await writeMarker(orgId, { state: 'done', until: new Date().toISOString(), attempts: attempt });
      // One refresh for the apps already open (nothing was published while it was being made).
      publish(orgId, { type: 'order.changed', orderId: '', siteId: '', companyId: '' });
      return 'done';
    } catch (e) {
      const err = e as Error;
      console.error('[sandbox] sample data failed', orgId, err);
      await recordError({ source: 'SERVER', message: `Sandbox sample data failed: ${err?.message ?? String(e)}`, stack: err?.stack ?? null, path: 'sandbox/sample-data', organizationId: orgId, userId });
      if (attempt != null) await writeMarker(orgId, { state: 'failed', until: new Date().toISOString(), attempts: attempt, error: (err?.message ?? String(e)).slice(0, 300) }).catch(() => undefined);
      return 'failed';
    } finally {
      running.delete(orgId);
    }
  })();
  running.set(orgId, run);
  return run;
}

/** The trial's own admin, as the services see a signed-in person. */
export async function trialAuth(orgId: string, userId: string): Promise<AuthContext> {
  const u = await db.user.findFirstOrThrow({ where: { id: userId, organizationId: orgId }, include: { organization: { select: { settings: true } } } });
  return {
    sessionId: 'sample-data',
    userId: u.id,
    orgId,
    companyId: u.companyId,
    email: u.email,
    name: u.name,
    roles: u.roles as Role[],
    isPlatformOwner: false,
    clientApp: 'sample-data',
    clientVersion: null,
    extraCompanyIds: u.extraCompanyIds,
    activeCompanyId: null,
    procurementScope: 'ALL',
    access: accessOf(u.organization.settings),
  };
}

/** New trials number POs job-style ("2401-PO0101"), counting from 101, given as soon as a PO is committed. */
export async function setTrialPoNumbering(auth: AuthContext) {
  await savePoNumbering(auth, { style: 'JOB', nextCount: 101, holdUntilEmailed: false });
}

/**
 * Sample records the guided course points at (by key), for "try it on this one" links.
 * Read from the ledger; missing when the sample data isn't there (yet).
 */
export async function samplePointers(orgId: string): Promise<Partial<Record<CourseStepKey, { label: string; link: string }>>> {
  const row = await db.platformSetting.findUnique({ where: { key: ledgerKey(orgId) } });
  const p = (row?.value as { pointers?: Record<string, { label: string; link: string }> } | null)?.pointers ?? {};
  return p as Partial<Record<CourseStepKey, { label: string; link: string }>>;
}

// ───────────────────────── The sample data ─────────────────────────

const ledgerKey = (orgId: string) => `sandbox-sample:${orgId}`;
const DAY = 86_400_000;
const addDays = (v: string, k: number) => new Date(new Date(`${v}T00:00:00Z`).getTime() + k * DAY).toISOString().slice(0, 10);
const longDate = (v: string) => new Date(`${v}T12:00:00Z`).toLocaleDateString('en-CA', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
const cents = (x: number) => Math.round(x * 100) / 100;

type Row = { d: string; q: number; u: string; cc: string; size?: { kg: number; l: number; w: number; h: number; stack?: boolean } };
type InvLine = { description: string; qty: number; uom: string; unitPrice: number };

class SampleBuilder {
  private auth!: AuthContext;
  private ledger: { steps: Record<string, unknown>; pointers: Record<string, { label: string; link: string }> } = { steps: {}, pointers: {} };
  private today = todayLocal();
  private company = new Map<string, string>();
  private job = new Map<string, { id: string; companyId: string; locationId: string; name: string }>();
  private yard!: { id: string; locationId: string };
  private vendor = new Map<string, { contactId: string | null }>();
  private carrierId: string | null = null;
  private initials = 'SB';

  constructor(
    private orgId: string,
    private userId: string,
  ) {}

  private d(k: number) {
    return addDays(this.today, k);
  }

  /** Runs a step once: a retry skips steps already done and reuses what they returned. */
  private async step<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (key in this.ledger.steps) return this.ledger.steps[key] as T;
    if (failAt === key) throw new Error(`Test failure at sample step ${key}`);
    const v = await fn();
    this.ledger.steps[key] = v === undefined ? null : v;
    await this.save();
    return v;
  }

  private async save() {
    const key = ledgerKey(this.orgId);
    const value = JSON.parse(JSON.stringify(this.ledger));
    await db.platformSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
  }

  private point(key: CourseStepKey, label: string, link: string) {
    this.ledger.pointers[key] = { label, link };
  }

  async build() {
    const row = await db.platformSetting.findUnique({ where: { key: ledgerKey(this.orgId) } });
    if (row?.value && typeof row.value === 'object') {
      const v = row.value as { steps?: Record<string, unknown>; pointers?: Record<string, { label: string; link: string }> };
      this.ledger = { steps: v.steps ?? {}, pointers: v.pointers ?? {} };
    }
    this.auth = await trialAuth(this.orgId, this.userId);
    const me = await db.user.findUniqueOrThrow({ where: { id: this.userId }, select: { initials: true } });
    if (/^[A-Z]{1,4}$/i.test(me.initials ?? '')) this.initials = me.initials!.toUpperCase();
    await this.lookups();
    await this.setup();
    await this.work();
    await this.quietFollowUps();
    await this.save();
  }

  // ── What the trial already has (sandbox.ts made it) ──
  private async lookups() {
    const org = this.orgId;
    for (const c of await db.company.findMany({ where: { organizationId: org }, select: { id: true, code: true } })) this.company.set(c.code, c.id);
    const sites = await db.site.findMany({ where: { organizationId: org }, select: { id: true, type: true, jobNumber: true, companyId: true, name: true } });
    const loc = async (siteId: string) => (await db.shippingLocation.findFirstOrThrow({ where: { organizationId: org, siteId }, select: { id: true } })).id;
    for (const s of sites) {
      if (s.type === 'JOB' && s.companyId) this.job.set(s.jobNumber, { id: s.id, companyId: s.companyId, locationId: await loc(s.id), name: s.name });
      if (s.type === 'YARD' && !this.yard) this.yard = { id: s.id, locationId: await loc(s.id) };
    }
    if (!this.yard) throw new Error('The trial has no yard');
    const contacts = await db.contact.findMany({ where: { organizationId: org }, select: { id: true, type: true, businessName: true } });
    for (const c of contacts) {
      if (c.type === 'VENDOR' && c.businessName) this.vendor.set(c.businessName, { contactId: c.id });
      if (c.type === 'TRUCKING' && !this.carrierId) this.carrierId = c.id;
    }
  }

  private co(code: string) {
    const id = this.company.get(code);
    if (!id) throw new Error(`No company ${code}`);
    return id;
  }
  private j(jobNumber: string) {
    const s = this.job.get(jobNumber);
    if (!s) throw new Error(`No job ${jobNumber}`);
    return s;
  }

  // ── Equipment, cost codes, PMs and budgets, trailers ──
  private units = new Map<string, string>();
  private trailers: string[] = [];

  private async setup() {
    const a = this.auth;
    const units = [
      { key: 'VE460', company: 'CRP', description: 'Volvo EC460 excavator', make: 'Volvo', model: 'EC460', year: 2019, category: 'Excavator' },
      { key: 'EX-212', company: 'NSE', description: 'Komatsu PC210LC excavator', make: 'Komatsu', model: 'PC210LC', year: 2021, category: 'Excavator' },
    ];
    for (const u of units) {
      const r = await this.step(`unit:${u.key}`, async () => {
        const companyId = this.co(u.company);
        const found = await db.equipment.findFirst({ where: { companyId, unitNumber: u.key }, select: { id: true } });
        return found ?? (await createEquipment(a, { companyId, unitNumber: u.key, description: u.description, make: u.make, model: u.model, year: u.year, category: u.category }));
      });
      this.units.set(u.key, r.id);
    }

    const codes: { company: string; code: string; description: string; category: string }[] = [
      { company: 'CRP', code: '31-620', description: 'Piling', category: 'Piling' },
      { company: 'CRP', code: '03-210', description: 'Reinforcing steel', category: 'Concrete & rebar' },
      { company: 'CRP', code: '05-120', description: 'Structural steel', category: 'Steel' },
      { company: 'CRP', code: '01-500', description: 'Site general', category: 'General conditions' },
      { company: 'NSE', code: '33-410', description: 'Storm sewer', category: 'Pipe & utilities' },
      { company: 'NSE', code: '31-230', description: 'Fill & aggregates', category: 'Aggregates' },
      { company: 'NSE', code: '01-500', description: 'Site general', category: 'General conditions' },
      { company: 'SVP', code: '32-120', description: 'Asphalt & base', category: 'Paving' },
      { company: 'SVP', code: '31-230', description: 'Fill & aggregates', category: 'Aggregates' },
    ];
    for (const c of codes)
      await this.step(`code:${c.company}:${c.code}`, async () => {
        const companyId = this.co(c.company);
        if (await db.costCode.findFirst({ where: { companyId, siteId: null, code: c.code, active: true } })) return true;
        await createCostCode(a, companyId, { code: c.code, description: c.description, category: c.category, siteId: null });
        return true;
      });

    // The person trying Bowron is the PM on two jobs, so the PM view (job costs) has figures.
    const budgets: Record<string, { costCode: string; amount: number }[]> = {
      '2401': [
        { costCode: '31-620', amount: 95_000 },
        { costCode: '03-210', amount: 18_000 },
        { costCode: '05-120', amount: 12_000 },
        { costCode: '01-500', amount: 6_500 },
      ],
      '3301': [
        { costCode: '33-410', amount: 32_000 },
        { costCode: '31-230', amount: 14_000 },
        { costCode: '01-500', amount: 5_000 },
      ],
    };
    for (const [jobNumber, rows] of Object.entries(budgets)) {
      const site = this.j(jobNumber);
      await this.step(`pm:${jobNumber}`, async () => (await updateSite(a, site.id, { projectManagerId: this.userId, clientName: jobNumber === '2401' ? 'Fraser Valley Regional District' : 'Maple Heights Developments Ltd.' }), true));
      await this.step(`budget:${jobNumber}`, async () => (await saveBudget(a, site.id, { rows: rows.map((r) => ({ ...r, notes: null })) }), true));
    }

    const trailers = [
      { name: '53′ step deck', kind: 'STEP_DECK' as const, unitNumber: 'NH-53SD', deckLengthM: 16.15, deckWidthM: 2.59, deckHeightM: 1.0, maxPayloadKg: 22_000 },
      { name: '48′ flat deck', kind: 'FLATDECK' as const, unitNumber: 'NH-48F', deckLengthM: 14.63, deckWidthM: 2.59, deckHeightM: 1.52, maxPayloadKg: 21_000 },
      { name: 'Super B-train', kind: 'B_TRAIN' as const, unitNumber: 'NH-SB2', deckLengthM: 18.9, deckWidthM: 2.59, deckHeightM: 1.52, maxPayloadKg: 38_500 },
    ];
    for (const t of trailers) {
      const r = await this.step(`trailer:${t.name}`, async () => {
        const v = await saveTrailer(a, null, { ...t, carrierContactId: this.carrierId, maxHeightM: 4.15, maxWidthM: 2.6, notes: 'Northern Haul Ltd. (sample)' });
        return { id: v.id };
      });
      this.trailers.push(r.id);
    }
  }

  // ── Order lists ──
  private async orderList(key: string, jobNumber: string, rows: Row[], opts: { submit: boolean; notes?: string }) {
    const site = this.j(jobNumber);
    const { id } = await this.step(`${key}:draft`, () => createDraft(this.auth, site.id));
    await this.step(`${key}:save`, async () => {
      await saveDraft(this.auth, id, {
        notes: opts.notes ?? null,
        rows: rows.map((r) => ({ description: r.d, quantity: String(r.q), uom: r.u, costCode: r.cc, orderedByInitials: this.initials, requiredOnSite: this.d(3) })),
      });
      return true;
    });
    if (!opts.submit) return { id, lines: [] as string[] };
    await this.step(`${key}:submit`, async () => (await submitOrder(this.auth, id), true));
    const lines = (await db.orderLine.findMany({ where: { orderFormId: id }, orderBy: { lineNo: 'asc' }, select: { id: true } })).map((l) => l.id);
    // Sizes and weights, for the load builder.
    for (const [i, r] of rows.entries())
      if (r.size && lines[i])
        await this.step(`${key}:size:${i}`, async () => (await setLineSize(this.auth, lines[i]!, { unitWeightKg: r.size!.kg, lengthM: r.size!.l, widthM: r.size!.w, heightM: r.size!.h, stackable: r.size!.stack ?? true }), true));
    return { id, lines };
  }

  private async stockCheck(key: string, orderId: string, lines: string[], available: number[] = []) {
    await this.step(`${key}:stock`, async () => (await saveStockCheck(this.auth, orderId, { yardId: this.yard.id, lines: lines.map((lineId, i) => ({ lineId, qtyAvailable: available[i] ?? 0 })) }), true));
  }

  /** Buying: order-list lines onto a new PO to the yard (assignPo issues it). Returns the PO id. */
  private async buy(key: string, orderId: string, vendorName: string, eta: string, lines: { lineId: string; qty: number; unitCost: number }[]) {
    return this.step(key, async () => {
      await assignPo(this.auth, orderId, { poNumber: '', poNumberAuto: true, vendorName, vendorEta: eta, yardId: this.yard.id, lines });
      const pl = await db.purchaseOrderLine.findFirstOrThrow({ where: { orderLineId: lines[0]!.lineId }, orderBy: { id: 'desc' }, select: { purchaseOrderId: true } });
      return pl.purchaseOrderId;
    });
  }

  /** A PO made on the PO screen (typed lines or lines from a list); committed unless `draft`. */
  private async po(
    key: string,
    p: {
      company: string;
      vendor: string;
      jobNumber?: string;
      unit?: string;
      toYard?: boolean;
      shipDirect?: boolean;
      ordered: string;
      expected: string;
      poNumber?: string;
      notes?: string;
      lines: { orderLineId?: string; description: string; qty: number; uom: string; unitCost: number; costCode?: string }[];
    },
    opts: { draft?: boolean } = {},
  ) {
    const id = await this.step(`${key}:create`, async () => {
      const r = await createPo(this.auth, {
        companyId: this.co(p.company),
        poNumber: p.poNumber ?? '',
        poNumberAuto: !p.poNumber,
        vendorName: p.vendor,
        vendorContactId: this.vendor.get(p.vendor)?.contactId ?? null,
        siteId: p.jobNumber ? this.j(p.jobNumber).id : null,
        equipmentId: p.unit ? this.units.get(p.unit)! : null,
        orderedDate: p.ordered,
        expectedDate: p.expected,
        deliverToYardId: p.toYard ? this.yard.id : null,
        shipDirect: !!p.shipDirect,
        notes: p.notes ?? null,
        emailVendor: true,
        lines: p.lines.map((l) => ({ orderLineId: l.orderLineId ?? null, description: l.description, qty: l.qty, uom: l.uom, unitCost: l.unitCost, costCode: l.costCode ?? null, offListReason: l.orderLineId ? null : 'Bought straight from the PO screen' })),
      });
      return r.id;
    });
    if (!opts.draft) await this.step(`${key}:issue`, async () => (await issuePo(this.auth, id, { emailVendor: true }), true));
    return id;
  }

  private async poLines(poId: string) {
    return db.purchaseOrderLine.findMany({ where: { purchaseOrderId: poId }, orderBy: { lineNo: 'asc' }, select: { id: true, qty: true, unitCost: true, description: true, uom: true, orderLineId: true } });
  }

  /** Received at the yard: the whole PO, or `qty` per line. */
  private async receive(key: string, poId: string, qty?: number[]) {
    await this.step(key, async () => {
      const lines = await this.poLines(poId);
      await createReceipt(this.auth, { yardId: this.yard.id, purchaseOrderId: poId, notes: null, lines: lines.map((l, i) => ({ poLineId: l.id, qtyReceived: qty?.[i] ?? Number(l.qty), problem: false, problemNote: null })) });
      return true;
    });
  }

  /** What's at the yard (available) for these order lines / this PO. */
  private async yardLots(f: { orderLineIds?: string[]; poId?: string }) {
    const poLineIds = f.poId ? (await this.poLines(f.poId)).map((l) => l.id) : [];
    return db.inventoryLot.findMany({
      where: {
        organizationId: this.orgId,
        locationId: this.yard.locationId,
        qtyAvailable: { gt: 0 },
        OR: [...(f.orderLineIds?.length ? [{ orderLineId: { in: f.orderLineIds } }] : []), ...(poLineIds.length ? [{ purchaseOrderLineId: { in: poLineIds } }, { yardReceiptLine: { purchaseOrderLineId: { in: poLineIds } } }] : [])],
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, qtyAvailable: true, companyId: true },
    });
  }

  /** A BOL from the yard to a job with these lots; issued and on its way unless `draft`, received on site if `receive`. */
  private async ship(
    key: string,
    p: { company: string; jobNumber: string; lots: { lotId: string; qty: number }[]; pickup: string; drop: string; trailer?: number; priority?: 'EMERGENCY' | 'HIGH' | 'NORMAL' | 'ANYTIME'; notes?: string },
    opts: { draft?: boolean; receive?: boolean } = {},
  ) {
    const id = await this.step(`${key}:create`, async () => {
      const b = await createBol(this.auth, {
        companyId: this.co(p.company),
        carrierContactId: this.carrierId,
        driverName: opts.draft ? null : 'Sam Ortega',
        truckUnit: opts.draft ? null : 'T-14',
        trailerId: p.trailer != null ? this.trailers[p.trailer] ?? null : null,
        priority: p.priority ?? 'NORMAL',
        notes: p.notes ?? null,
        stops: [
          { key: 'p', kind: 'PICKUP', locationId: this.yard.locationId, plannedDate: p.pickup, plannedTime: '07:00' },
          { key: 'd', kind: 'DROP', locationId: this.j(p.jobNumber).locationId, plannedDate: p.drop, plannedTime: null },
        ],
        lines: p.lots.map((l) => ({ lotId: l.lotId, qty: l.qty, pickupKey: 'p', dropKey: 'd' })),
      });
      return b.id;
    });
    if (!opts.draft) await this.step(`${key}:issue`, async () => (await issueBol(this.auth, id, { ship: true }), true));
    if (opts.receive) await this.receiveOnSite(`${key}:receive`, id);
    return id;
  }

  /** Everything on the BOL arrives at its drop stop(s). */
  private async receiveOnSite(key: string, bolId: string) {
    await this.step(key, async () => {
      const stops = await db.bolStop.findMany({ where: { bolId, kind: 'DROP' }, orderBy: { seq: 'asc' }, select: { id: true } });
      for (const s of stops) {
        const lines = await db.bOLLine.findMany({ where: { bolId, dropStopId: s.id }, select: { id: true, qty: true } });
        if (lines.length) await receiveBol(this.auth, bolId, { stopId: s.id, notes: null, lines: lines.map((l) => ({ bolLineId: l.id, qtyReceived: Number(l.qty), damaged: false, note: null })) });
      }
      return true;
    });
  }

  /**
   * A vendor invoice, as if it had arrived as a file: a SAMPLE PDF saved like an uploaded
   * invoice, the details typed in (no AI), then the real matching (rematch) decides whether it
   * goes to approval or needs review. Taxes follow the PO (GST 5% + PST 7% in BC).
   */
  private async invoice(
    key: string,
    p: { company: string; vendor: string; number: string; date: string; poId: string | null; poNumberOnInvoice?: string | null; lines: InvLine[] },
  ) {
    return this.step(key, async () => {
      const companyId = this.co(p.company);
      const po = p.poId ? await db.purchaseOrder.findUniqueOrThrow({ where: { id: p.poId }, include: { site: { select: { jobNumber: true, name: true } }, equipment: { select: { unitNumber: true } } } }) : null;
      const subtotal = cents(p.lines.reduce((t, l) => t + l.qty * l.unitPrice, 0));
      const gstRate = po ? Number(po.hstRate ?? 0) || Number(po.gstRate ?? 0.05) : 0.05;
      const pstRate = po ? (po.pstExempt ? 0 : Number(po.pstRate ?? 0)) : 0.07;
      const gst = cents(subtotal * gstRate);
      const pst = cents(subtotal * pstRate);
      const total = cents(subtotal + gst + pst);
      const poNumber = p.poNumberOnInvoice !== undefined ? p.poNumberOnInvoice : (po?.poNumber ?? null);
      const company = await db.company.findUniqueOrThrow({ where: { id: companyId }, select: { name: true } });
      const contact = this.vendor.get(p.vendor)?.contactId ? await db.contact.findUnique({ where: { id: this.vendor.get(p.vendor)!.contactId! }, select: { email: true } }) : null;
      const pdf = await renderVendorInvoicePdf({
        vendor: { name: p.vendor, address: 'Langley, BC', email: contact?.email ?? null, gstNumber: '81234 5678 RT0001' },
        billTo: `${company.name}\nAccounts payable`,
        invoiceNumber: p.number,
        invoiceDate: longDate(p.date),
        dueDate: longDate(addDays(p.date, 30)),
        poNumber,
        job: po?.site ? `${po.site.jobNumber} ${po.site.name}` : po?.equipment ? `Unit ${po.equipment.unitNumber}` : null,
        lines: p.lines.map((l) => ({ description: l.description, qty: String(l.qty), uom: l.uom, unitPrice: formatCad(l.unitPrice), amount: formatCad(cents(l.qty * l.unitPrice)) })),
        subtotal: formatCad(subtotal),
        gst: formatCad(gst),
        pst: pst ? formatCad(pst) : null,
        total: formatCad(total),
      });
      const file = await saveUpload({
        organizationId: this.orgId,
        companyId,
        uploadedById: this.userId,
        kind: 'AP_INVOICE',
        file: new File([new Uint8Array(pdf)], `SAMPLE invoice ${p.number} - ${p.vendor}.pdf`, { type: 'application/pdf' }),
        maxBytes: 30 * 1_048_576,
      });
      const inv = await db.apInvoice.create({
        data: {
          organizationId: this.orgId,
          companyId,
          fileId: file.id,
          receivedVia: 'UPLOAD',
          createdById: this.userId,
          vendorName: p.vendor,
          invoiceNumber: p.number,
          invoiceDate: new Date(`${p.date}T00:00:00Z`),
          poNumberText: poNumber,
          subtotal,
          gst,
          pst,
          total,
          matchIssues: [],
          notes: 'Sample invoice (made up for this trial).',
          lines: { create: p.lines.map((l, i) => ({ lineNo: i + 1, description: l.description, qty: l.qty, uom: l.uom, unitPrice: l.unitPrice, amount: cents(l.qty * l.unitPrice) })) },
        },
      });
      await audit(db, this.auth, 'ap.receive', 'ApInvoice', inv.id, null, { fileName: file.fileName, via: 'UPLOAD', sample: true });
      await rematch(this.auth, inv.id);
      return inv.id;
    });
  }

  /** Approves every remaining main step (the trial's admin can act on any step). */
  private async approve(key: string, invoiceId: string) {
    await this.step(key, async () => {
      for (let i = 0; i < 6; i++) {
        const inv = await getApInvoice(this.auth, invoiceId);
        if (inv.status !== 'IN_APPROVAL') break;
        const next = inv.approvals.find((a) => a.kind === 'MAIN' && a.decision === 'PENDING');
        if (!next) break;
        await decide(this.auth, invoiceId, { approvalId: next.id, decision: 'APPROVED', note: null });
      }
      return true;
    });
  }

  private async pay(key: string, invoiceId: string, paidOn: string, ref: string) {
    await this.step(key, async () => (await apAction(this.auth, invoiceId, { action: 'MARK_PAID', note: null, paidOn, paymentRef: ref }), true));
  }

  private async reject(key: string, invoiceId: string, reason: string) {
    await this.step(key, async () => (await apAction(this.auth, invoiceId, { action: 'REJECT', note: reason, paidOn: null, paymentRef: null }), true));
  }

  /** Invoice lines for a PO, from its own lines (qty per line; 0 leaves a line off). */
  private async billed(poId: string, qty: (number | null)[], price?: (unit: number, i: number) => number): Promise<InvLine[]> {
    const lines = await this.poLines(poId);
    return lines
      .map((l, i) => ({ l, i, q: qty[i] === null ? Number(l.qty) : (qty[i] ?? 0) }))
      .filter((x) => x.q > 0)
      .map(({ l, i, q }) => ({ description: l.description ?? 'Item', qty: q, uom: l.uom ?? 'EA', unitPrice: price ? price(Number(l.unitCost ?? 0), i) : Number(l.unitCost ?? 0) }));
  }

  private async poLabel(poId: string) {
    return (await db.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, select: { poNumber: true } })).poNumber;
  }

  // ── A week of work ──
  private async work() {
    const a = this.auth;
    const d = (k: number) => this.d(k);
    const all = (lines: string[]) => lines.map(() => null);

    // 1. Riverside Bridge (2401): bought, received at the yard, shipped, received on site, invoiced in full.
    const L1 = await this.orderList('L1', '2401', [
      { d: 'HP 310x110 steel H-pile, 15 m', q: 16, u: 'EA', cc: '31-620', size: { kg: 1650, l: 15, w: 0.31, h: 0.31 } },
      { d: 'Pile driving shoes, HP 310', q: 16, u: 'EA', cc: '31-620', size: { kg: 28, l: 0.4, w: 0.31, h: 0.31 } },
      { d: '15M rebar, 12 m lengths', q: 240, u: 'EA', cc: '03-210', size: { kg: 18.8, l: 12, w: 0.02, h: 0.02 } },
      { d: 'Rebar chairs, 75 mm', q: 10, u: 'BOX', cc: '03-210' },
    ], { submit: true, notes: 'Abutment A piles and rebar' });
    await this.stockCheck('L1', L1.id, L1.lines);
    const P1 = await this.buy('P1', L1.id, 'Fraser Valley Steel Supply', d(-8), [
      { lineId: L1.lines[0]!, qty: 16, unitCost: 2850 },
      { lineId: L1.lines[1]!, qty: 16, unitCost: 185 },
    ]);
    const P2 = await this.buy('P2', L1.id, 'Coastal Rebar & Mesh', d(-7), [
      { lineId: L1.lines[2]!, qty: 240, unitCost: 14.8 },
      { lineId: L1.lines[3]!, qty: 10, unitCost: 42 },
    ]);

    // 2. Maple Heights (3301): the supplier delivered straight to the job (ship direct).
    const L2 = await this.orderList('L2', '3301', [
      { d: '300 mm PVC storm pipe SDR35, 4 m', q: 45, u: 'EA', cc: '33-410', size: { kg: 38, l: 4, w: 0.33, h: 0.33 } },
      { d: '300 mm PVC gasketed coupling', q: 45, u: 'EA', cc: '33-410' },
      { d: '1050 mm concrete manhole riser', q: 4, u: 'EA', cc: '33-410', size: { kg: 1100, l: 1.2, w: 1.2, h: 0.6, stack: false } },
    ], { submit: true, notes: 'Phase 1 storm main' });
    await this.stockCheck('L2', L2.id, L2.lines);
    const P3 = await this.po('P3', {
      company: 'NSE', vendor: 'Pacific Pipe & Fittings', jobNumber: '3301', shipDirect: true, ordered: d(-9), expected: d(-4),
      lines: [
        { orderLineId: L2.lines[0], description: '300 mm PVC storm pipe SDR35, 4 m', qty: 45, uom: 'EA', unitCost: 168 },
        { orderLineId: L2.lines[1], description: '300 mm PVC gasketed coupling', qty: 45, uom: 'EA', unitCost: 36 },
        { orderLineId: L2.lines[2], description: '1050 mm concrete manhole riser', qty: 4, uom: 'EA', unitCost: 640 },
      ],
    });

    // 3. Harbour Seawall (2402): part received, overdue, on order, posted to the load board, yard stock, still to buy.
    const L3 = await this.orderList('L3', '2402', [
      { d: 'AZ 26 steel sheet pile, 14 m', q: 40, u: 'EA', cc: '31-620', size: { kg: 1100, l: 14, w: 0.63, h: 0.3 } },
      { d: '20M rebar, 12 m lengths', q: 120, u: 'EA', cc: '03-210', size: { kg: 28.3, l: 12, w: 0.02, h: 0.02 } },
      { d: 'Timber crane mats, 1.2 x 6 m', q: 12, u: 'EA', cc: '01-500', size: { kg: 900, l: 6, w: 1.2, h: 0.3 } },
      { d: 'Steel walers, W310x60, 9 m', q: 18, u: 'EA', cc: '05-120', size: { kg: 545, l: 9, w: 0.31, h: 0.31 } },
      { d: 'Marine-grade epoxy coating kit', q: 6, u: 'KIT', cc: '05-120' },
    ], { submit: true, notes: 'Seawall stage 2' });
    await this.stockCheck('L3', L3.id, L3.lines, [0, 0, 6, 0, 0]);
    const P4 = await this.buy('P4', L3.id, 'Fraser Valley Steel Supply', d(-3), [{ lineId: L3.lines[0]!, qty: 40, unitCost: 1960 }]);
    const P5 = await this.buy('P5', L3.id, 'Coastal Rebar & Mesh', d(-2), [{ lineId: L3.lines[1]!, qty: 120, unitCost: 23.5 }]);
    const P6 = await this.buy('P6', L3.id, 'Fraser Valley Steel Supply', d(2), [{ lineId: L3.lines[3]!, qty: 18, unitCost: 1240 }]);

    // 4. Hillcrest Storm Main (3302): received at the yard and on the truck; a cancelled PO; a vendor pickup.
    const L4 = await this.orderList('L4', '3302', [
      { d: '600 mm HDPE storm pipe, 6 m', q: 30, u: 'EA', cc: '33-410', size: { kg: 160, l: 6, w: 0.7, h: 0.7 } },
      { d: '600 mm HDPE coupler', q: 30, u: 'EA', cc: '33-410' },
      { d: 'Catch basin frame & grate', q: 6, u: 'EA', cc: '33-410' },
      { d: '19 mm clear crush', q: 90, u: 'T', cc: '31-230', size: { kg: 1000, l: 1, w: 1, h: 0.6, stack: false } },
    ], { submit: true, notes: 'Storm main, Hillcrest Rd.' });
    await this.stockCheck('L4', L4.id, L4.lines);
    const P7 = await this.buy('P7', L4.id, 'Pacific Pipe & Fittings', d(-3), [
      { lineId: L4.lines[0]!, qty: 30, unitCost: 412 },
      { lineId: L4.lines[1]!, qty: 30, unitCost: 58 },
    ]);
    const P12 = await this.buy('P12', L4.id, 'Pacific Pipe & Fittings', d(4), [{ lineId: L4.lines[2]!, qty: 6, unitCost: 385 }]);
    const P19 = await this.buy('P19', L4.id, 'Cascade Aggregates', d(5), [{ lineId: L4.lines[3]!, qty: 90, unitCost: 38 }]);

    // 5. Main Street (4401): direct deliveries (one in, one on the way) and tack coat at the yard.
    const L5 = await this.orderList('L5', '4401', [
      { d: '25 mm road base gravel', q: 220, u: 'T', cc: '32-120' },
      { d: 'Pit-run sand fill', q: 140, u: 'T', cc: '31-230' },
      { d: 'Asphalt tack coat, 205 L drum', q: 8, u: 'DRUM', cc: '32-120', size: { kg: 210, l: 0.6, w: 0.6, h: 0.9, stack: false } },
    ], { submit: true, notes: 'Base course, blocks 100–300' });
    await this.stockCheck('L5', L5.id, L5.lines);
    const P8 = await this.po('P8', {
      company: 'SVP', vendor: 'Cascade Aggregates', jobNumber: '4401', shipDirect: true, ordered: d(-6), expected: d(-2),
      lines: [{ orderLineId: L5.lines[0], description: '25 mm road base gravel', qty: 220, uom: 'T', unitCost: 27.5 }],
    });
    const P20 = await this.po('P20', {
      company: 'SVP', vendor: 'Cascade Aggregates', jobNumber: '4401', shipDirect: true, ordered: d(-1), expected: d(2),
      lines: [{ orderLineId: L5.lines[1], description: 'Pit-run sand fill', qty: 140, uom: 'T', unitCost: 19 }],
    });
    const P15 = await this.buy('P15', L5.id, 'Cascade Aggregates', d(-2), [{ lineId: L5.lines[2]!, qty: 8, unitCost: 310 }]);

    // Equipment POs (the unit number goes in front) and a general shop PO ("EQ").
    const P9 = await this.po('P9', {
      company: 'CRP', vendor: 'Valley Heavy Equipment Parts', unit: 'VE460', toYard: true, ordered: d(-6), expected: d(-3),
      lines: [
        { description: 'Hydraulic hose kit, EC460', qty: 2, uom: 'KIT', unitCost: 640 },
        { description: 'Bucket teeth set (9)', qty: 1, uom: 'SET', unitCost: 1150 },
      ],
    });
    const P10 = await this.po('P10', {
      company: 'NSE', vendor: 'Valley Heavy Equipment Parts', unit: 'EX-212', toYard: true, ordered: d(-2), expected: d(2),
      lines: [{ description: 'Track roller, PC210', qty: 4, uom: 'EA', unitCost: 385 }],
    });
    const eqNumber = await this.step('P11:number', async () => formatJobPoNumber(null, (await currentCounter(db, counterKeys.organizationPo(this.orgId))) + 1));
    const P11 = await this.po('P11', {
      company: 'CRP', vendor: 'Valley Heavy Equipment Parts', unit: 'VE460', toYard: true, ordered: d(-5), expected: d(-2), poNumber: eqNumber,
      notes: 'General shop supplies for the fleet (charged to the yard, not one unit).',
      lines: [
        { description: 'Shop grease, 10 kg pail', qty: 6, uom: 'PAIL', unitCost: 96 },
        { description: 'Engine oil 15W-40, 205 L drum', qty: 1, uom: 'DRUM', unitCost: 1180 },
      ],
    });

    // Typed straight onto job POs (they join the job's order list when committed).
    const P16 = await this.po('P16', {
      company: 'CRP', vendor: 'Fraser Valley Steel Supply', jobNumber: '2402', ordered: d(-1), expected: d(0),
      lines: [{ description: 'Lifting shackles, 17 t', qty: 8, uom: 'EA', unitCost: 265, costCode: '01-500' }],
    });
    // Its line joined the job's list; the yard has checked it (none in stock), so only the new lists wait for a stock check.
    await this.step('P16:stock', async () => {
      const lines = (await this.poLines(P16)).map((l) => l.orderLineId).filter((x): x is string => !!x);
      const form = lines.length ? await db.orderLine.findUniqueOrThrow({ where: { id: lines[0]! }, select: { orderFormId: true } }) : null;
      if (form) await saveStockCheck(a, form.orderFormId, { yardId: this.yard.id, lines: lines.map((lineId) => ({ lineId, qtyAvailable: 0 })) });
      return true;
    });
    const P17 = await this.po('P17', {
      company: 'NSE', vendor: 'Fraser Valley Steel Supply', jobNumber: '3301', toYard: true, ordered: d(-7), expected: d(-4),
      lines: [{ description: 'Steel trench plates, 2.4 x 3.6 m', qty: 4, uom: 'EA', unitCost: 1450, costCode: '01-500' }],
    });
    const P18 = await this.po('P18', {
      company: 'CRP', vendor: 'Coastal Rebar & Mesh', jobNumber: '2401', toYard: true, ordered: d(-6), expected: d(-4),
      lines: [{ description: 'Rebar couplers, 15M', qty: 150, uom: 'EA', unitCost: 7.25, costCode: '03-210' }],
    });

    // Two drafts for the guided course: one to ship direct, one to the yard.
    const P13 = await this.po('P13', {
      company: 'NSE', vendor: 'Pacific Pipe & Fittings', jobNumber: '3302', shipDirect: true, ordered: d(0), expected: d(4),
      notes: 'Sample draft: commit it and send it to the vendor (the guided course).',
      lines: [
        { description: '450 mm HDPE storm pipe, 6 m', qty: 12, uom: 'EA', unitCost: 268, costCode: '33-410' },
        { description: '450 mm HDPE coupler', qty: 12, uom: 'EA', unitCost: 41, costCode: '33-410' },
      ],
    }, { draft: true });
    const P14 = await this.po('P14', {
      company: 'CRP', vendor: 'Coastal Rebar & Mesh', jobNumber: '2401', toYard: true, ordered: d(0), expected: d(3),
      notes: 'Sample draft: commit it and send it to the vendor (the guided course).',
      lines: [
        { description: '10M rebar, 6 m lengths', qty: 300, uom: 'EA', unitCost: 5.9, costCode: '03-210' },
        { description: 'Tie wire, 3.5 lb coil', qty: 20, uom: 'EA', unitCost: 9.5, costCode: '03-210' },
      ],
    }, { draft: true });

    // A PO cancelled before anything came (the line goes back to "to buy").
    await this.step('P12:cancel', async () => (await cancelPo(a, P12), true));

    // At the yard.
    await this.receive('P1:receive', P1);
    await this.receive('P2:receive', P2);
    await this.receive('P4:receive', P4, [20]);
    await this.receive('P7:receive', P7);
    await this.receive('P15:receive', P15);
    await this.receive('P9:receive', P9);
    await this.receive('P11:receive', P11);
    await this.receive('P17:receive', P17);
    await this.receive('P18:receive', P18);

    const lots = async (f: { orderLineIds?: string[]; poId?: string }) => (await this.yardLots(f)).map((l) => ({ lotId: l.id, qty: Number(l.qtyAvailable) }));
    const lineIdsOf = async (poId: string) => (await this.poLines(poId)).map((l) => l.orderLineId).filter((x): x is string => !!x);

    // Bills of lading: shipped and received on site …
    const B1 = await this.ship('B1', { company: 'CRP', jobNumber: '2401', lots: await this.stepLots('B1', () => lots({ orderLineIds: L1.lines })), pickup: d(-5), drop: d(-5), trailer: 0 }, { receive: true });
    await this.ship('B13', { company: 'CRP', jobNumber: '2402', lots: await this.stepLots('B13', async () => lots({ orderLineIds: await lineIdsOf(P4) })), pickup: d(-2), drop: d(-2), trailer: 1 }, { receive: true });
    await this.ship('B14', { company: 'NSE', jobNumber: '3301', lots: await this.stepLots('B14', async () => lots({ orderLineIds: await lineIdsOf(P17) })), pickup: d(-3), drop: d(-3) }, { receive: true });
    await this.ship('B15', { company: 'CRP', jobNumber: '2401', lots: await this.stepLots('B15', async () => lots({ orderLineIds: await lineIdsOf(P18) })), pickup: d(-3), drop: d(-3) }, { receive: true });
    // … on the way …
    const B5 = await this.ship('B5', { company: 'NSE', jobNumber: '3302', lots: await this.stepLots('B5', async () => lots({ orderLineIds: await lineIdsOf(P7) })), pickup: d(0), drop: d(1), trailer: 1, priority: 'HIGH' });
    // … and the ship-direct deliveries (Bowron made those BOLs when the POs were committed).
    const direct = async (poId: string) => (await db.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, select: { directBolId: true } })).directBolId;
    const B2 = await direct(P3);
    if (B2) await this.receiveOnSite('B2:receive', B2);
    const B3 = await direct(P8);
    if (B3) await this.receiveOnSite('B3:receive', B3);

    // The load board: POs posted for pickup, planned loads, a milk run, a vendor pickup, load-builder loads.
    await this.step('P6:post', async () => (await postPoToLoadBoard(a, P6, { priority: 'HIGH', pickupDate: d(1), deliveryDate: d(2), notes: 'Supplier can load from 7 am.' })).bolId);
    const B7 = await this.step('P16:post', async () => (await postPoToLoadBoard(a, P16, { priority: 'EMERGENCY', pickupDate: d(0), deliveryDate: d(0), notes: 'Crane is waiting for these.' })).bolId);
    await this.step('B12', async () => {
      const lines = await this.poLines(P19);
      const staged = await pickUpAtVendor(a, P19, lines.map((l) => ({ poLineId: l.id, qty: 45 })));
      const b = await createBol(a, {
        companyId: this.co('NSE'),
        carrierContactId: this.carrierId,
        trailerId: this.trailers[2] ?? null,
        priority: 'NORMAL',
        notes: `Vendor pickup — first 45 T of PO ${await this.poLabel(P19)} at Cascade Aggregates.`,
        stops: [
          { key: 'p', kind: 'PICKUP', locationId: staged.locationId, plannedDate: d(1), plannedTime: '06:30' },
          { key: 'd', kind: 'DROP', locationId: this.j('3302').locationId, plannedDate: d(1), plannedTime: null },
        ],
        lines: staged.lots.map((l) => ({ lotId: l.lotId, qty: l.qty, pickupKey: 'p', dropKey: 'd' })),
      });
      await issueBol(a, b.id);
      return b.id;
    });
    await this.ship('B17', { company: 'SVP', jobNumber: '4401', lots: (await this.stepLots('B17', () => lots({ orderLineIds: [L5.lines[2]!] }))).map((l) => ({ ...l, qty: Math.min(4, l.qty) })), pickup: d(0), drop: d(1), priority: 'EMERGENCY', notes: 'Paving crew starts tomorrow — tack coat needed first thing.' }, { draft: true });
    await this.step('B18', async () => {
      const mats = await lots({ orderLineIds: [L3.lines[2]!] });
      if (!mats.length || !this.trailers[0]) return null;
      const r = await makePlannedLoads(a, { trailerId: this.trailers[0], companyId: this.co('CRP'), pickupLocationId: this.yard.locationId, dropLocationId: this.j('2402').locationId, pickupDate: d(3), deliveryDate: d(4), carrierContactId: this.carrierId, loads: [mats] });
      return r.ids[0] ?? null;
    });
    await this.step('B9', async () => (await postLoad(a, { companyId: this.co('CRP'), title: 'Crane mats back to the yard', priority: 'NORMAL', pickupLocationId: this.j('2401').locationId, dropLocationId: this.yard.locationId, pickupDate: d(3), deliveryDate: d(3), notes: 'About 10 mats; forklift on site.' })).id);
    await this.step('B10', async () => (await postLoad(a, { companyId: this.co('NSE'), title: 'Empty pipe racks to the yard', priority: 'ANYTIME', pickupLocationId: this.j('3301').locationId, dropLocationId: this.yard.locationId, pickupDate: d(6), deliveryDate: d(6), notes: null })).id);
    await this.step('B20', async () => (await postLoad(a, { companyId: this.co('CRP'), title: 'Move excavator VE460 to Harbour Seawall', priority: 'HIGH', pickupLocationId: this.j('2401').locationId, dropLocationId: this.j('2402').locationId, pickupDate: d(5), deliveryDate: d(5), notes: 'Lowboy needed (46 t).' })).id);
    // A milk run: the yard → two jobs, with typed-in items and shop stock for the unit.
    await this.step('B11', async () => {
      const grease = (await this.yardLots({ poId: P11 }))[0];
      const b = await createBol(a, {
        companyId: this.co('CRP'),
        priority: 'NORMAL',
        title: 'Milk run: Riverside Bridge, then Harbour Seawall',
        notes: 'Typed-in items and shop stock — no order list.',
        stops: [
          { key: 'y', kind: 'PICKUP', locationId: this.yard.locationId, plannedDate: d(2), plannedTime: '06:00' },
          { key: 'a', kind: 'DROP', locationId: this.j('2401').locationId, plannedDate: d(2), plannedTime: '09:00' },
          { key: 'b', kind: 'DROP', locationId: this.j('2402').locationId, plannedDate: d(2), plannedTime: '14:00' },
        ],
        lines: [
          { manual: { description: 'Safety fence panels, 3 m', uom: 'EA', siteId: this.j('2401').id }, qty: 20, pickupKey: 'y', dropKey: 'a' },
          { manual: { description: 'Spill kit, 95 L', uom: 'EA', siteId: this.j('2402').id }, qty: 2, pickupKey: 'y', dropKey: 'b' },
          ...(grease ? [{ lotId: grease.id, qty: Math.min(2, Number(grease.qtyAvailable)), pickupKey: 'y', dropKey: 'b' }] : []),
        ],
      });
      return b.id;
    });

    // Vendor invoices. Partly billed, approved and paid …
    const I1 = await this.invoice('I1', { company: 'CRP', vendor: 'Fraser Valley Steel Supply', number: 'FVS-48213', date: d(-6), poId: P1, lines: await this.billed(P1, [8, 16]) });
    await this.approve('I1:approve', I1);
    await this.pay('I1:pay', I1, d(-1), 'EFT 10432');
    const I2 = await this.invoice('I2', { company: 'CRP', vendor: 'Fraser Valley Steel Supply', number: 'FVS-48377', date: d(-4), poId: P1, lines: await this.billed(P1, [8, 0]) });
    await this.approve('I2:approve', I2);
    const I3a = await this.invoice('I3a', { company: 'CRP', vendor: 'Coastal Rebar & Mesh', number: 'CRM-20931', date: d(-6), poId: P2, lines: await this.billed(P2, [120, 0]) });
    await this.approve('I3a:approve', I3a);
    await this.pay('I3a:pay', I3a, d(-1), 'EFT 10433');
    const I3b = await this.invoice('I3b', { company: 'CRP', vendor: 'Coastal Rebar & Mesh', number: 'CRM-21004', date: d(-4), poId: P2, lines: await this.billed(P2, [120, 10]) });
    await this.approve('I3b:approve', I3b);
    const I4a = await this.invoice('I4a', { company: 'NSE', vendor: 'Pacific Pipe & Fittings', number: 'PPF-3391', date: d(-4), poId: P3, lines: await this.billed(P3, [null, null, 0]) });
    await this.approve('I4a:approve', I4a);
    const I4b = await this.invoice('I4b', { company: 'NSE', vendor: 'Pacific Pipe & Fittings', number: 'PPF-3402', date: d(-3), poId: P3, lines: await this.billed(P3, [0, 0, null]) });
    await this.approve('I4b:approve', I4b);
    const I21 = await this.invoice('I21', { company: 'CRP', vendor: 'Fraser Valley Steel Supply', number: 'FVS-48501', date: d(-1), poId: P6, lines: await this.billed(P6, [9]) });
    await this.approve('I21:approve', I21);
    await this.pay('I21:pay', I21, d(0), 'Cheque 2087');
    const I17 = await this.invoice('I17', { company: 'NSE', vendor: 'Cascade Aggregates', number: 'CA-77120', date: d(-1), poId: P19, lines: await this.billed(P19, [45]) });
    await this.approve('I17:approve', I17);
    const I27 = await this.invoice('I27', { company: 'CRP', vendor: 'Fraser Valley Steel Supply', number: 'FVS-48544', date: d(0), poId: P16, lines: await this.billed(P16, [4]) });
    await this.approve('I27:approve', I27);
    // … clean ones waiting for approval (one for the guided course) …
    const I5 = await this.invoice('I5', { company: 'CRP', vendor: 'Fraser Valley Steel Supply', number: 'FVS-48420', date: d(-2), poId: P4, lines: await this.billed(P4, [20]) });
    await this.invoice('I6', { company: 'CRP', vendor: 'Valley Heavy Equipment Parts', number: 'VHE-1187', date: d(-2), poId: P9, lines: await this.billed(P9, [null, null]) });
    await this.invoice('I15', { company: 'SVP', vendor: 'Cascade Aggregates', number: 'CA-77166', date: d(0), poId: P20, lines: await this.billed(P20, [null]) });
    // … problems for review (one for the guided course to reject) …
    const I8 = await this.invoice('I8', { company: 'SVP', vendor: 'Cascade Aggregates', number: 'CA-77098', date: d(-1), poId: P8, lines: await this.billed(P8, [null], () => 31.75) });
    await this.invoice('I9', { company: 'NSE', vendor: 'Valley Heavy Equipment Parts', number: 'VHE-1203', date: d(-1), poId: P10, lines: await this.billed(P10, [6]) });
    await this.invoice('I10', { company: 'CRP', vendor: 'Valley Heavy Equipment Parts', number: 'VHE-1187', date: d(-1), poId: P11, lines: await this.billed(P11, [null, null]) });
    await this.invoice('I11', { company: 'SVP', vendor: 'Cascade Aggregates', number: 'CA-77131', date: d(-1), poId: null, poNumberOnInvoice: null, lines: [{ description: 'Asphalt tack coat, 205 L drum', qty: 8, uom: 'DRUM', unitPrice: 310 }] });
    // … and two already rejected, with the letter to the supplier on record.
    const I12 = await this.invoice('I12', { company: 'NSE', vendor: 'Fraser Valley Steel Supply', number: 'FVS-48299', date: d(-3), poId: P17, lines: await this.billed(P17, [null], () => 1595) });
    await this.reject('I12:reject', I12, `The price on the invoice ($1,595.00 a plate) is more than the PO price ($1,450.00). Please send a corrected invoice at the PO price.`);
    const I13 = await this.invoice('I13', { company: 'CRP', vendor: 'Coastal Rebar & Mesh', number: 'CRM-20988', date: d(-3), poId: P18, lines: await this.billed(P18, [200]) });
    await this.reject('I13:reject', I13, 'The invoice bills 200 couplers, but the PO is for 150 and 150 were received. Please send a corrected invoice for 150.');

    // Pointers for the guided course ("try it on this one").
    const label = async (poId: string) => `PO ${await this.poLabel(poId)}`;
    this.point('loadBoard', 'the load board (today’s emergency: shackles for Harbour Seawall)', paths.loadBoard());
    this.point('poShip', `${await label(P13)} (draft, ship direct)`, paths.po(P13));
    this.point('poYard', `${await label(P14)} (draft, to the yard)`, paths.po(P14));
    this.point('yard', `${await label(P6)} or ${await label(P5)} (still to arrive)`, paths.yardReceive(await this.poLabel(P5)));
    this.point('ship', 'the tack coat for Main Street (draft, emergency)', paths.loadBoard());
    this.point('site', B5 ? 'the HDPE pipe on its way to Hillcrest Storm Main' : 'a BOL on its way', paths.bolReceive(B5 ?? undefined));
    const L6 = await this.orderList('L6', '2401', [
      { d: 'HP 310x110 splice plates', q: 32, u: 'EA', cc: '31-620' },
      { d: 'Welding rod E7018, 10 lb', q: 12, u: 'BOX', cc: '05-120' },
      { d: 'Pile cut-off saw blades', q: 6, u: 'EA', cc: '01-500' },
    ], { submit: true, notes: 'Splices for Abutment B' });
    await this.orderList('L7', '3301', [
      { d: '200 mm PVC storm pipe, 4 m', q: 30, u: 'EA', cc: '33-410', size: { kg: 18, l: 4, w: 0.22, h: 0.22 } },
      { d: 'Pipe bedding sand', q: 40, u: 'T', cc: '31-230' },
    ], { submit: true, notes: 'Phase 2 laterals' });
    this.point('stockCheck', 'the lists for Riverside Bridge and Maple Heights waiting for the yard', paths.yardStockChecks());
    await this.orderList('L8', '2402', [
      { d: 'Fender panels, UHMW', q: 10, u: 'EA', cc: '05-120' },
      { d: 'Galvanized anchor bolts, 25 mm', q: 80, u: 'EA', cc: '05-120' },
    ], { submit: false, notes: 'Draft — still being put together' });
    this.point('approve', 'invoice FVS-48420 (Fraser Valley Steel Supply)', paths.apInvoice(I5));
    this.point('reject', 'invoice CA-77098 (Cascade Aggregates, wrong price)', paths.apInvoice(I8));
    this.point('repository', 'Riverside Bridge Abutments', paths.repository({ siteId: this.j('2401').id }));
    this.point('pm', 'Riverside Bridge Abutments (you’re the PM)', paths.jobCosts(this.j('2401').id));
    this.point('orderSheet', 'the first list for Riverside Bridge (received on site)', paths.order(L1.id));
    void [B1, B7, L6];
  }

  /** The lots for a BOL, worked out once (a retry reuses them rather than looking again). */
  private async stepLots(key: string, fn: () => Promise<{ lotId: string; qty: number }[]>) {
    return this.step(`${key}:lots`, fn);
  }

  /**
   * The hourly jobs would chase sample POs with the supplier, remind about sample deliveries
   * and say they're overdue — emails about made-up work. Mark them as already done.
   */
  private async quietFollowUps() {
    const now = new Date();
    const pos = await db.purchaseOrder.findMany({ where: { organizationId: this.orgId, status: 'ISSUED', expectedDate: { not: null } }, select: { id: true, expectedDate: true } });
    for (const p of pos) await db.purchaseOrder.update({ where: { id: p.id }, data: { chasedForDate: p.expectedDate, overdueNotifiedAt: now } });
    await db.bolStop.updateMany({ where: { bol: { organizationId: this.orgId }, reminderSentAt: null }, data: { reminderSentAt: now } });
  }
}
