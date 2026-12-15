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
//    real work. The only row written directly is the bare vendor invoice for each SAMPLE PDF
//    (what receiveInvoice makes before its AI read); its details are then typed in through
//    editApInvoice, which runs the real matching.
//  - Quietly (lib/quiet.ts): no emails go out (they are kept as DISCARDED with a note),
//    no notifications are made, nothing is pushed, no live refreshes are sent. Its own POs and
//    loads that are already due are marked as chased/reminded, so the hourly jobs don't email
//    about made-up work; later ones, and the person's own work, follow the normal flow.
//  - In the background: the first sign-in stays fast. Home and the guided course say
//    "Setting up your sample data…" until it is done.
//  - Safely: a failure never blocks the sign-up. It is logged and recorded in the error
//    log (Platform › Errors), and the trial simply has less sample data. Home and a sandbox
//    timer retry a failed or dead run, a few times in all.
//  - Once: Organization.settings.sampleData is the marker; each step is written to a ledger
//    (PlatformSetting "sandbox-sample:<orgId>") as it finishes, so a retry carries on where it
//    stopped. A step cut off part-way runs again, so each one first looks for what it already
//    made (the audit trail marks the sample data's changes with the client "sample-data"), or
//    what the person already did with that sample record, and carries on from there.
//  - Inside the trial organization only, so deleteOrganizationCompletely removes it all (it
//    stops a run still going first).
//
// The guided course (course.ts) ignores everything up to sampleData.until (the end of the first
// run) and inside each retry's window, so the sample data never ticks a step; acting on a sample
// record afterwards does, and so does what the person did before a retry.

import { newDraftRowId, type CourseStepKey, type PostPoLoadInput, type Role } from '@supplyline/core/models';
import { formatCad } from '@supplyline/core/domain';
import { paths } from '@supplyline/core/routes';
import { accessOf, type AuthContext } from '../lib/auth';
import { db } from '../lib/db';
import { isSandbox } from '../lib/env';
import { publish } from '../lib/events';
import { runAsSampleData } from '../lib/quiet';
import { audit } from '../lib/audit';
import { renderVendorInvoicePdf } from '../pdf/vendor-invoice-pdf';
import { saveBudget } from './accounting';
import { markPmWeeklySent } from './report-builder';
import { apAction, decide, editApInvoice, getApInvoice } from './ap';
import { createBol, issueBol, receiveBol } from './bols';
import { postLoad } from './board';
import { createCostCode } from './cost-codes';
import { createEquipment } from './equipment';
import { recordError } from './errors';
import { saveUpload } from './files';
import { makePlannedLoads, saveTrailer, setLineSize } from './loads';
import { createDraft, parseDraftRows, saveDraft, submitOrder } from './orders';
import { pickUpAtVendor, poForBol, postPoToLoadBoard } from './po-bol';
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
  /**
   * Everything up to this moment is sample data: set when the FIRST run finishes (or fails, or is
   * found dead), and never moved later, so the person's own work after it keeps counting.
   */
  until?: string;
  /** When the current (or last) run started. */
  startedAt?: string;
  /** Written after each step: a run that has said nothing for SAMPLE_STALE_MS has died. */
  heartbeatAt?: string;
  attempts?: number;
  error?: string;
  /** Each retry's [start, end]: what happened inside these windows is sample data too. */
  windows?: { from: string; to: string }[];
}

/** Organization.settings.sampleData, or null for trials made before sample data (and live organizations). */
export function sampleDataOf(settings: unknown): SampleDataState | null {
  const v = (settings as { sampleData?: Partial<SampleDataState> } | null)?.sampleData;
  if (!v || (v.state !== 'seeding' && v.state !== 'done' && v.state !== 'failed')) return null;
  const str = (x: unknown) => (typeof x === 'string' ? x : undefined);
  return {
    state: v.state,
    until: str(v.until),
    startedAt: str(v.startedAt),
    heartbeatAt: str(v.heartbeatAt),
    attempts: typeof v.attempts === 'number' ? v.attempts : 0,
    error: str(v.error),
    windows: Array.isArray(v.windows) ? v.windows.filter((w) => typeof w?.from === 'string' && typeof w?.to === 'string') : [],
  };
}

/** A run that has said nothing for this long is taken to have died (the server restarted) and may be retried. */
export const SAMPLE_STALE_MS = 5 * 60_000;
/** A dead run may have finished part of one more step after its last heartbeat: that long is still sample data. */
const STEP_SLACK_MS = 2 * 60_000;
/** Runs in all (the first one and retries). */
export const SAMPLE_MAX_ATTEMPTS = 3;

const lastSign = (cur: SampleDataState) => Date.parse(cur.heartbeatAt ?? cur.startedAt ?? '') || 0;
const isStale = (cur: SampleDataState) => cur.state === 'seeding' && Date.now() - lastSign(cur) >= SAMPLE_STALE_MS;
const iso = (t: number) => new Date(t).toISOString();

/**
 * The marker once a run has ended (finished, failed, or found dead at `endedAt`): the first run
 * sets `until`; a retry keeps it and adds its own window instead.
 */
function ended(cur: SampleDataState, state: SampleDataStateName, endedAt: number, error?: string): SampleDataState {
  const out: SampleDataState = { state, attempts: cur.attempts ?? 0, startedAt: cur.startedAt, windows: cur.windows ?? [] };
  if (cur.until) {
    out.until = cur.until;
    out.windows = [...(cur.windows ?? []), { from: cur.startedAt ?? iso(endedAt), to: iso(endedAt) }];
  } else out.until = iso(endedAt);
  if (error) out.error = error.slice(0, 300);
  return out;
}
/** A run found dead: it may have done a little after its last heartbeat. */
const endedDead = (cur: SampleDataState, state: SampleDataStateName) => ended(cur, state, Math.min(Date.now(), lastSign(cur) + STEP_SLACK_MS));

const markerJson = (settings: unknown) => (settings && typeof settings === 'object' ? ((settings as Record<string, unknown>).sampleData ?? null) : null);

/** Replaces settings.sampleData only if it is still exactly `before` (two servers, or a double click). Other settings are never touched. */
async function swapMarker(orgId: string, before: unknown, next: SampleDataState): Promise<boolean> {
  const n = before
    ? await db.$executeRaw`UPDATE "Organization" SET "settings" = jsonb_set("settings", '{sampleData}', ${JSON.stringify(next)}::jsonb, true) WHERE "id" = ${orgId} AND "settings"->'sampleData' = ${JSON.stringify(before)}::jsonb`
    : await db.$executeRaw`UPDATE "Organization" SET "settings" = jsonb_set(COALESCE("settings", '{}'::jsonb), '{sampleData}', ${JSON.stringify(next)}::jsonb, true) WHERE "id" = ${orgId} AND ("settings"->'sampleData') IS NULL`;
  return n === 1;
}

/** Ends this run's marker (only while it is still this run's: a server that took over a dead run owns it now). */
async function finishMarker(orgId: string, attempt: number, state: SampleDataStateName, error?: string) {
  const org = await db.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
  const cur = org ? sampleDataOf(org.settings) : null;
  if (!cur || cur.state !== 'seeding' || cur.attempts !== attempt) return;
  await swapMarker(orgId, markerJson(org!.settings), ended(cur, state, Date.now(), error));
}

/** This run is still alive (and still the one that owns the marker). False: stop (the trial was deleted, or another server took over). */
async function heartbeat(orgId: string, attempt: number): Promise<boolean> {
  const n = await db.$executeRaw`UPDATE "Organization" SET "settings" = jsonb_set("settings", '{sampleData,heartbeatAt}', to_jsonb(${new Date().toISOString()}::text), true)
    WHERE "id" = ${orgId} AND "settings"->'sampleData'->>'state' = 'seeding' AND ("settings"->'sampleData'->>'attempts')::int = ${attempt}`;
  return n === 1;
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
  if (cur?.state === 'seeding' && !isStale(cur)) return null;
  // A dead run is closed first (its cutoff or window), so the person's work since then keeps counting.
  const base = cur?.state === 'seeding' ? endedDead(cur, 'failed') : cur;
  const now = new Date().toISOString();
  const next: SampleDataState = { state: 'seeding', startedAt: now, heartbeatAt: now, attempts, windows: base?.windows ?? [], ...(base?.until ? { until: base.until } : {}) };
  return (await swapMarker(orgId, markerJson(org.settings), next)) ? attempts : null;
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
/** Tests: make the run fail when it reaches this step (before it), or inside it after its first change ('during'). */
let failAt: { step: string; when: 'before' | 'during' } | null = null;
export function failSampleDataAtStepForTests(step: string | null, when: 'before' | 'during' = 'before') {
  failAt = step ? { step, when } : null;
}
const running = new Map<string, Promise<SampleDataStateName | 'skipped'>>();
/** Settles once the run in progress has taken the job (or found it isn't its to do). */
const claimed = new Map<string, Promise<void>>();
/** The run in progress for this organization in this server (tests wait for it). */
export function sampleDataRun(orgId: string): Promise<SampleDataStateName | 'skipped'> | null {
  return running.get(orgId) ?? null;
}

/** Thrown inside a run that must stop quietly: the trial is being deleted, or another server took the run over. */
class SampleDataStopped extends Error {}
const stopping = new Set<string>();

/**
 * Before a trial is deleted: stops its sample data run in this server (at the next step) and
 * waits for it, so nothing is written for an organization that's gone.
 */
export async function stopSampleData(orgId: string): Promise<void> {
  const run = running.get(orgId);
  if (!run) return;
  stopping.add(orgId);
  try {
    await run.catch(() => undefined);
  } finally {
    stopping.delete(orgId);
  }
}

/** Called once a trial has been made: fills it with sample data (see the mode). Never throws. */
export async function startSampleData(orgId: string, userId: string): Promise<void> {
  if (mode === 'off' || !isSandbox()) return;
  const run = fillSampleData(orgId, userId);
  if (mode === 'await') await run;
  else {
    void run;
    // The marker says "seeding" before sign-up returns, so Home shows it's being set up from the first look.
    await claimed.get(orgId);
  }
}

/**
 * If the last run failed, or died with the server, try again (in the background, a limited
 * number of times). A dead run with no attempts left is marked failed, so the trial isn't left
 * "setting up" for good. Returns the retry (null when there's nothing to do).
 */
export function retrySampleDataIfStuck(orgId: string, settings: unknown): Promise<SampleDataStateName | 'skipped'> | null {
  if (mode === 'off' || !isSandbox() || running.has(orgId)) return null;
  const cur = sampleDataOf(settings);
  if (!cur || cur.state === 'done') return null;
  if (cur.state === 'seeding' && !isStale(cur)) return null;
  if ((cur.attempts ?? 0) >= SAMPLE_MAX_ATTEMPTS) {
    if (cur.state !== 'seeding') return null;
    return swapMarker(orgId, markerJson(settings), endedDead(cur, 'failed')).then(
      () => 'skipped' as const,
      () => 'skipped' as const,
    );
  }
  return (async () => {
    const admin = await db.user.findFirst({ where: { organizationId: orgId, roles: { has: 'ADMIN' }, active: true, deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true } });
    return admin ? await fillSampleData(orgId, admin.id) : ('skipped' as const);
  })().catch(() => 'skipped' as const);
}

/**
 * The sandbox's own timer (instrumentation.ts) and tests: retry every trial whose sample data
 * failed or died (the course card isn't the only way back: it may be hidden), one at a time.
 */
export async function retryStuckSampleData(opts: { onlyIds?: string[] } = {}): Promise<number> {
  if (mode === 'off' || !isSandbox()) return 0;
  const orgs = (
    await db.organization.findMany({
      where: { settings: { path: ['sandboxTrial'], equals: true }, OR: [{ trialEndsAt: null }, { trialEndsAt: { gt: new Date() } }], ...(opts.onlyIds ? { id: { in: opts.onlyIds } } : {}) },
      select: { id: true, settings: true },
    })
  ).filter((o) => ['seeding', 'failed'].includes(sampleDataOf(o.settings)?.state ?? ''));
  let n = 0;
  for (const o of orgs) {
    const run = retrySampleDataIfStuck(o.id, o.settings);
    if (run && (await run) !== 'skipped') n++;
  }
  return n;
}

/**
 * Makes the sample data now (quietly), once. Returns 'done', 'failed', or 'skipped' when it
 * is already done or another run has it. Never throws: a failure is logged and recorded.
 */
export function fillSampleData(orgId: string, userId: string): Promise<SampleDataStateName | 'skipped'> {
  const existing = running.get(orgId);
  if (existing) return existing;
  let onClaimed = () => {};
  claimed.set(orgId, new Promise<void>((r) => (onClaimed = r)));
  const run = (async (): Promise<SampleDataStateName | 'skipped'> => {
    let attempt: number | null = null;
    try {
      attempt = await claim(orgId).finally(() => onClaimed());
      if (attempt == null) return 'skipped';
      await runAsSampleData(() => new SampleBuilder(orgId, userId, attempt!).build());
      await finishMarker(orgId, attempt, 'done');
      // One refresh for the apps already open (nothing was published while it was being made).
      publish(orgId, { type: 'order.changed', orderId: '', siteId: '', companyId: '' });
      return 'done';
    } catch (e) {
      // Stopped on purpose (the trial is being deleted, or another server took over), or the trial is gone: nothing to record.
      if (e instanceof SampleDataStopped || !(await db.organization.count({ where: { id: orgId } }).catch(() => 0))) return 'skipped';
      const err = e as Error;
      console.error('[sandbox] sample data failed', orgId, err);
      await recordError({ source: 'SERVER', message: `Sandbox sample data failed: ${err?.message ?? String(e)}`, stack: err?.stack ?? null, path: 'sandbox/sample-data', organizationId: orgId, userId }).catch(() => undefined);
      if (attempt != null) await finishMarker(orgId, attempt, 'failed', err?.message ?? String(e)).catch(() => undefined);
      return 'failed';
    } finally {
      onClaimed();
      running.delete(orgId);
      claimed.delete(orgId);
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
    clientApp: SAMPLE_CLIENT,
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
  const p = { ...((row?.value as { pointers?: Record<string, { label: string; link: string }> } | null)?.pointers ?? {}) } as Partial<Record<CourseStepKey, { label: string; link: string }>>;
  // Trials whose sample data was made before the ordering steps: point at the sample job all the same.
  if (row && (!p.placeOrder || !p.voiceOrder)) {
    const job = await db.site.findFirst({ where: { organizationId: orgId, type: 'JOB', jobNumber: ORDER_JOB }, select: { id: true, name: true } });
    if (job) for (const [k, v] of Object.entries(orderPointers(job)) as [CourseStepKey, { label: string; link: string }][]) p[k] ??= v;
  }
  return p;
}

/** The sample job the ordering steps point at. */
const ORDER_JOB = '2401';
function orderPointers(job: { id: string; name: string }): Partial<Record<CourseStepKey, { label: string; link: string }>> {
  return {
    placeOrder: { label: `a new list for ${job.name} (job ${ORDER_JOB})`, link: paths.orderNew(job.id) },
    // The job's lists, not a new one: a draft from the step before can be used (no extra empty drafts).
    voiceOrder: { label: `the order lists for ${job.name}: open a draft (or start one) and tap 🎤 Talk`, link: paths.orders(job.id) },
  };
}

// ───────────────────────── The sample data ─────────────────────────

const ledgerKey = (orgId: string) => `sandbox-sample:${orgId}`;
/** How the audit trail names the sample data (trialAuth's clientApp): every change it makes is recorded with it. */
const SAMPLE_CLIENT = 'sample-data';
/** The audit actions that make a BOL (createBol, ship-direct BOLs, PO loads). */
const BOL_CREATED = ['bol.create', 'bol.create_direct', 'bol.create_from_po'];
/** The audit actions that make a PO (the PO screen, the Buying screen). */
const PO_CREATED = ['po.create', 'procurement.assign_po'];
/** On every sample invoice. */
const SAMPLE_INVOICE_NOTE = 'Sample invoice (made up for this trial).';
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
    private attempt: number,
  ) {}

  private d(k: number) {
    return addDays(this.today, k);
  }

  /** The step running now (for the tests' failure in the middle of a step). */
  private current: string | null = null;

  /**
   * Runs a step once: a retry skips steps already done and reuses what they returned. A step
   * that was cut off part-way (an error, or the server stopping) has no ledger entry, so it runs
   * again: every step first looks for what it already made (or what the person already did with
   * that sample record) and carries on from there, so running it twice never makes things twice.
   */
  private async step<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (key in this.ledger.steps) return this.ledger.steps[key] as T;
    if (stopping.has(this.orgId)) throw new SampleDataStopped('Stopped');
    if (failAt?.step === key && failAt.when === 'before') throw new Error(`Test failure at sample step ${key}`);
    this.current = key;
    const v = await fn();
    this.current = null;
    this.ledger.steps[key] = v === undefined ? null : v;
    await this.save();
    // Still alive, and still this run's job (the trial wasn't deleted, no other server took over).
    if (!(await heartbeat(this.orgId, this.attempt))) throw new SampleDataStopped('The sample data run was taken over or the trial is gone');
    return v;
  }

  /** Tests: fail here, inside the step, after its first change. */
  private midStep() {
    if (failAt?.when === 'during' && failAt.step === this.current) throw new Error(`Test failure inside sample step ${this.current}`);
  }

  /** The ledger, written only while the organization still exists (a deleted trial leaves nothing behind). */
  private async save() {
    const key = ledgerKey(this.orgId);
    const value = JSON.stringify(JSON.parse(JSON.stringify(this.ledger)));
    const n = await db.$executeRaw`INSERT INTO "PlatformSetting" ("key", "value", "updatedAt") SELECT ${key}, ${value}::jsonb, now() WHERE EXISTS (SELECT 1 FROM "Organization" WHERE "id" = ${this.orgId})
      ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = now()`;
    if (n !== 1) throw new SampleDataStopped('The trial is gone');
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
    try {
      await this.setup();
      await this.work();
    } finally {
      // Also when a run stops part-way: what it made so far mustn't be chased by the hourly jobs either.
      await this.quietFollowUps().catch(() => undefined);
    }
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
    // Making the trial person a PM must not set off the Sunday "Weekly update" emails today.
    await this.step('pmWeekly:quiet', async () => (await markPmWeeklySent(this.orgId), true));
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
        const found = await db.trailer.findFirst({ where: { organizationId: this.orgId, unitNumber: t.unitNumber }, select: { id: true } });
        if (found) return found;
        const v = await saveTrailer(a, null, { ...t, carrierContactId: this.carrierId, maxHeightM: 4.15, maxWidthM: 2.6, notes: 'Northern Haul Ltd. (sample)' });
        return { id: v.id };
      });
      this.trailers.push(r.id);
    }
  }

  // ── Order lists ──
  private async orderList(key: string, jobNumber: string, rows: Row[], opts: { submit: boolean; notes?: string }) {
    const site = this.j(jobNumber);
    const { id } = await this.step(`${key}:draft`, async () => {
      // A draft made by a run that stopped before writing it down: the empty one is reused.
      const empty = (await db.orderForm.findMany({ where: { organizationId: this.orgId, siteId: site.id, status: 'DRAFT', notes: null, draftRows: { equals: [] } }, select: { id: true } })).map((o) => o.id);
      const mine = (await this.sampleMade('OrderForm', ['order.create_draft'], empty))[0];
      return mine ? { id: mine } : createDraft(this.auth, site.id);
    });
    await this.step(`${key}:save`, async () => {
      const draft = await db.orderForm.findUniqueOrThrow({ where: { id }, select: { status: true, draftVersion: true, draftRows: true } });
      if (draft.status !== 'DRAFT') return true;
      // A rerun of this step finds the lines already there: the list is replaced, not added to twice.
      const had = parseDraftRows(draft.draftRows);
      await saveDraft(this.auth, id, {
        baseVersion: draft.draftVersion,
        notes: opts.notes ?? null,
        delete: had.map((r) => r.id),
        upsert: rows.map((r) => ({ id: newDraftRowId(), description: r.d, quantity: String(r.q), uom: r.u, costCode: r.cc, orderedByInitials: this.initials, requiredOnSite: this.d(3) })),
      });
      return true;
    });
    if (!opts.submit) return { id, lines: [] as string[] };
    await this.step(`${key}:submit`, async () => {
      if ((await db.orderForm.findUniqueOrThrow({ where: { id }, select: { status: true } })).status === 'DRAFT') await submitOrder(this.auth, id);
      return true;
    });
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

  /**
   * Buying: order-list lines onto a new PO to the yard. Returns the PO id. Still to come
   * (`ordered` not given): from the Buying screen (assignPo, which commits it today). Already due:
   * on the PO screen with the list's lines (createPo + issuePo), so it can be dated when it was
   * really ordered (the Buying screen always orders today, which would put the ETA before it).
   */
  private async buy(key: string, orderId: string, vendorName: string, eta: string, lines: { lineId: string; qty: number; unitCost: number }[], ordered?: string) {
    const find = async () => {
      const pos = (await db.purchaseOrderLine.findMany({ where: { orderLineId: lines[0]!.lineId, purchaseOrder: { organizationId: this.orgId } }, select: { purchaseOrderId: true } })).map((l) => l.purchaseOrderId);
      return (await this.sampleMade('PurchaseOrder', PO_CREATED, [...new Set(pos)]))[0] ?? null;
    };
    if (!ordered)
      return this.step(key, async () => {
        // Bought by a run that stopped before writing it down: that PO.
        const found = await find();
        if (found) return found;
        await assignPo(this.auth, orderId, { poNumber: '', poNumberAuto: true, vendorName, vendorEta: eta, yardId: this.yard.id, lines });
        const made = (await find())!;
        await this.quietPo(made);
        return made;
      });
    const form = await db.orderForm.findUniqueOrThrow({ where: { id: orderId }, select: { companyId: true, site: { select: { jobNumber: true } } } });
    const ols = await db.orderLine.findMany({ where: { id: { in: lines.map((l) => l.lineId) } }, select: { id: true, description: true, uom: true } });
    const code = [...this.company.entries()].find(([, id]) => id === form.companyId)![0];
    return this.po(key, {
      company: code,
      vendor: vendorName,
      jobNumber: form.site.jobNumber,
      toYard: true,
      ordered,
      expected: eta,
      lines: lines.map((l) => {
        const ol = ols.find((x) => x.id === l.lineId)!;
        return { orderLineId: l.lineId, description: ol.description, qty: l.qty, uom: ol.uom, unitCost: l.unitCost };
      }),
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
      // Made by a run that stopped before writing it down: the same vendor, target and first line.
      const first = p.lines[0]!;
      const candidates = await db.purchaseOrder.findMany({
        where: {
          organizationId: this.orgId,
          companyId: this.co(p.company),
          vendor: { name: p.vendor },
          siteId: p.jobNumber ? this.j(p.jobNumber).id : null,
          equipmentId: p.unit ? this.units.get(p.unit)! : null,
          lines: { some: { lineNo: 1, description: first.description, qty: first.qty, ...(first.orderLineId ? { orderLineId: first.orderLineId } : {}) } },
        },
        select: { id: true },
      });
      const found = (await this.sampleMade('PurchaseOrder', PO_CREATED, candidates.map((c) => c.id)))[0];
      if (found) return found;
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
    if (!opts.draft)
      await this.step(`${key}:issue`, async () => {
        if ((await db.purchaseOrder.findUniqueOrThrow({ where: { id }, select: { status: true } })).status === 'DRAFT') await issuePo(this.auth, id, { emailVendor: true });
        await this.quietPo(id);
        return true;
      });
    return id;
  }

  private async poLines(poId: string) {
    return db.purchaseOrderLine.findMany({ where: { purchaseOrderId: poId }, orderBy: { lineNo: 'asc' }, select: { id: true, qty: true, unitCost: true, description: true, uom: true, orderLineId: true } });
  }

  /** Received at the yard: the whole PO, or `qty` per line. */
  private async receive(key: string, poId: string, qty?: number[]) {
    await this.step(key, async () => {
      // Already received (by a run that stopped before writing it down, or by the person, who may try the sample PO first).
      if (await db.yardReceipt.findFirst({ where: { purchaseOrderId: poId, returnBolId: null }, select: { id: true } })) return true;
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
      // Made by a run that stopped before writing it down: the BOL already carrying these lots.
      const found = await this.bolWithLots(p.lots.map((l) => l.lotId));
      if (found) return found;
      // Only what is still there (the person may have shipped some of it already).
      const lots = await this.stillThere(p.lots);
      if (!lots.length) return null;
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
        lines: lots.map((l) => ({ lotId: l.lotId, qty: l.qty, pickupKey: 'p', dropKey: 'd' })),
      });
      await this.quietBols([b.id]);
      return b.id;
    });
    if (!id) return null;
    if (!opts.draft)
      await this.step(`${key}:issue`, async () => {
        if ((await db.billOfLading.findUniqueOrThrow({ where: { id }, select: { status: true } })).status === 'DRAFT') await issueBol(this.auth, id, { ship: true });
        return true;
      });
    if (opts.receive) await this.receiveOnSite(`${key}:receive`, id);
    return id;
  }

  /** The BOL that already carries any of these lots (null: none). */
  private async bolWithLots(lotIds: string[]) {
    if (!lotIds.length) return null;
    const bols = (await db.bOLLine.findMany({ where: { sourceLotId: { in: lotIds }, bol: { organizationId: this.orgId } }, select: { bolId: true } })).map((l) => l.bolId);
    return (await this.sampleBols(bols))[0] ?? null;
  }

  /** These lots, trimmed to what is still available (gone ones left out). */
  private async stillThere(lots: { lotId: string; qty: number }[]) {
    const now = await db.inventoryLot.findMany({ where: { id: { in: lots.map((l) => l.lotId) }, status: 'IN_STOCK' }, select: { id: true, qtyAvailable: true } });
    return lots.map((l) => ({ lotId: l.lotId, qty: Math.min(l.qty, Number(now.find((x) => x.id === l.lotId)?.qtyAvailable ?? 0)) })).filter((l) => l.qty > 0);
  }

  /** Everything on the BOL arrives at its drop stop(s) (stops already received, by an earlier run or the person, are left alone). */
  private async receiveOnSite(key: string, bolId: string) {
    await this.step(key, async () => {
      const { status } = await db.billOfLading.findUniqueOrThrow({ where: { id: bolId }, select: { status: true } });
      if (status !== 'ISSUED' && status !== 'PARTIALLY_RECEIVED') return true;
      const stops = await db.bolStop.findMany({ where: { bolId, kind: 'DROP', siteReceipts: { none: {} } }, orderBy: { seq: 'asc' }, select: { id: true } });
      for (const s of stops) {
        const lines = await db.bOLLine.findMany({ where: { bolId, dropStopId: s.id }, select: { id: true, qty: true } });
        if (lines.length) await receiveBol(this.auth, bolId, { stopId: s.id, notes: null, lines: lines.map((l) => ({ bolLineId: l.id, qtyReceived: Number(l.qty), damaged: false, note: null })) });
      }
      return true;
    });
  }

  /**
   * A vendor invoice, as if it had arrived as a file and nobody had an AI read it: a SAMPLE PDF
   * saved like an uploaded invoice and the bare invoice made for it (what receiveInvoice does
   * before its AI read), then the details typed in through editApInvoice, which writes the lines,
   * records it and runs the real matching (rematch: approval, or needs review). Taxes follow the
   * PO (GST 5% + PST 7% in BC).
   */
  private async invoice(
    key: string,
    p: { company: string; vendor: string; number: string; date: string; poId: string | null; poNumberOnInvoice?: string | null; lines: InvLine[]; notes?: string },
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
      const fileName = `SAMPLE invoice ${p.number} - ${p.vendor}.pdf`;
      const details = {
        vendorName: p.vendor,
        invoiceNumber: p.number,
        invoiceDate: p.date,
        dueDate: addDays(p.date, 30),
        poNumberText: poNumber,
        subtotal,
        gst,
        pst,
        total,
        notes: [SAMPLE_INVOICE_NOTE, p.notes].filter(Boolean).join(' '),
        lines: p.lines.map((l) => ({ description: l.description, qty: l.qty, uom: l.uom, unitPrice: l.unitPrice, amount: cents(l.qty * l.unitPrice) })),
      };

      // Made by a run that stopped before writing it down: this sample invoice (the number and the
      // PO on it tell the deliberate duplicate apart). Finish typing it in if that didn't happen.
      const same = await db.apInvoice.findMany({
        where: { organizationId: this.orgId, companyId, invoiceNumber: p.number, poNumberText: poNumber },
        select: { id: true, status: true, _count: { select: { lines: true } } },
      });
      const ours = await this.sampleMade('ApInvoice', ['ap.receive'], same.map((i) => i.id));
      const made = same.find((i) => ours.includes(i.id));
      if (made) {
        if (made.status === 'RECEIVED' || made._count.lines === 0) await editApInvoice(this.auth, made.id, details);
        return made.id;
      }

      // The file (a run that stopped right after saving it leaves one with no invoice: reuse it).
      const files = await db.fileAsset.findMany({ where: { organizationId: this.orgId, companyId, kind: 'AP_INVOICE', fileName }, select: { id: true, fileName: true } });
      const used = new Set((await db.apInvoice.findMany({ where: { fileId: { in: files.map((f) => f.id) } }, select: { fileId: true } })).map((i) => i.fileId));
      let file = files.find((f) => !used.has(f.id)) ?? null;
      if (!file) {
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
        file = await saveUpload({ organizationId: this.orgId, companyId, uploadedById: this.userId, kind: 'AP_INVOICE', file: new File([new Uint8Array(pdf)], fileName, { type: 'application/pdf' }), maxBytes: 30 * 1_048_576 });
      }
      // The bare invoice, as receiveInvoice makes it (the number and PO go on now, so a retry can find it).
      const inv = await db.apInvoice.create({ data: { organizationId: this.orgId, companyId, fileId: file.id, receivedVia: 'UPLOAD', createdById: this.userId, matchIssues: [], invoiceNumber: p.number, poNumberText: poNumber, vendorName: p.vendor } });
      await audit(db, this.auth, 'ap.receive', 'ApInvoice', inv.id, null, { fileName: file.fileName, via: 'UPLOAD', sample: true });
      this.midStep();
      // Typed in by hand (no AI read): editApInvoice writes the lines and runs the matching.
      await editApInvoice(this.auth, inv.id, details);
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
    await this.step(key, async () => {
      // Only an approved one (already paid, or the person did something else with it: leave it).
      if ((await db.apInvoice.findUniqueOrThrow({ where: { id: invoiceId }, select: { status: true } })).status === 'APPROVED') await apAction(this.auth, invoiceId, { action: 'MARK_PAID', note: null, paidOn, paymentRef: ref });
      return true;
    });
  }

  private async reject(key: string, invoiceId: string, reason: string) {
    await this.step(key, async () => {
      // Only one still waiting for someone to decide (already rejected, or the person dealt with it: leave it).
      if (['NEEDS_REVIEW', 'IN_APPROVAL', 'RECEIVED'].includes((await db.apInvoice.findUniqueOrThrow({ where: { id: invoiceId }, select: { status: true } })).status))
        await apAction(this.auth, invoiceId, { action: 'REJECT', note: reason, paidOn: null, paymentRef: null });
      return true;
    });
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

  // ── Finding what the sample data already made (so a step can run twice) ──

  /** Of these ids, the ones the sample data made: the audit trail records each change with the client "sample-data". */
  private async sampleMade(entityType: string, actions: string[], ids: string[]): Promise<string[]> {
    if (!ids.length) return [];
    const rows = await db.auditLog.findMany({ where: { organizationId: this.orgId, entityType, action: { in: actions }, entityId: { in: ids }, clientApp: SAMPLE_CLIENT }, select: { entityId: true } });
    const made = new Set(rows.map((r) => r.entityId));
    return ids.filter((id) => made.has(id));
  }

  /** Of these BOLs, the ones the sample data made (oldest first; cancelled ones left out). */
  private async sampleBols(ids: string[]) {
    const live = (await db.billOfLading.findMany({ where: { id: { in: [...new Set(ids)] }, organizationId: this.orgId, status: { not: 'CANCELLED' } }, orderBy: { createdAt: 'asc' }, select: { id: true } })).map((b) => b.id);
    return this.sampleMade('BillOfLading', BOL_CREATED, live);
  }

  /** The sample load with this title (a load posted on the board, or the milk run), if it was already made. */
  private async titled(title: string): Promise<string | null> {
    const ids = (await db.billOfLading.findMany({ where: { organizationId: this.orgId, title }, select: { id: true } })).map((b) => b.id);
    return (await this.sampleBols(ids))[0] ?? null;
  }

  /** What is set up at the vendor for this PO (lots made for a vendor pickup), with the BOLs carrying each. */
  private async atVendor(poId: string) {
    const lineIds = (await this.poLines(poId)).map((l) => l.id);
    const rows = await db.inventoryLot.findMany({ where: { purchaseOrderLineId: { in: lineIds }, source: 'VENDOR' }, orderBy: { createdAt: 'asc' }, select: { id: true, locationId: true, qtyAvailable: true, bolLines: { select: { bolId: true } } } });
    return rows.map((r) => ({ id: r.id, locationId: r.locationId, qtyAvailable: Number(r.qtyAvailable), bolIds: r.bolLines.map((b) => b.bolId) }));
  }

  /** Every vendor pickup set up for this PO was the sample data's (not the person's). */
  private async stagedBySample(poId: string) {
    const rows = await db.auditLog.findMany({ where: { organizationId: this.orgId, entityType: 'PurchaseOrder', entityId: poId, action: 'bol.vendor_pickup' }, select: { clientApp: true } });
    return rows.length > 0 && rows.every((r) => r.clientApp === SAMPLE_CLIENT);
  }

  /**
   * The PO posted to the load board (postPoToLoadBoard: set up at the vendor, then a planned load).
   * Already posted: that load. Set up at the vendor by a run that stopped before the load was made:
   * that half is undone first, so posting works again. Nothing left to pick up (the person already
   * received it or put it on a load): skipped.
   */
  private async postToBoard(key: string, poId: string, input: PostPoLoadInput) {
    return this.step(key, async () => {
      const at = await this.atVendor(poId);
      const onLoad = at.flatMap((l) => l.bolIds);
      if (onLoad.length) return (await this.sampleBols(onLoad))[0] ?? null;
      const orphans = at.filter((l) => !l.bolIds.length).map((l) => l.id);
      if (orphans.length) {
        if (!(await this.stagedBySample(poId))) return null;
        await db.inventoryLot.deleteMany({ where: { id: { in: orphans }, bolLines: { none: {} }, children: { none: {} } } });
      }
      if (!(await poForBol(this.auth, poId)).lines.some((l) => l.canPickUpAtVendor > 0)) return null;
      return (await postPoToLoadBoard(this.auth, poId, input)).bolId;
    });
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
    ], d(-12));
    const P2 = await this.buy('P2', L1.id, 'Coastal Rebar & Mesh', d(-7), [
      { lineId: L1.lines[2]!, qty: 240, unitCost: 14.8 },
      { lineId: L1.lines[3]!, qty: 10, unitCost: 42 },
    ], d(-11));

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
    const P4 = await this.buy('P4', L3.id, 'Fraser Valley Steel Supply', d(-3), [{ lineId: L3.lines[0]!, qty: 40, unitCost: 1960 }], d(-8));
    const P5 = await this.buy('P5', L3.id, 'Coastal Rebar & Mesh', d(-2), [{ lineId: L3.lines[1]!, qty: 120, unitCost: 23.5 }], d(-6));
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
    ], d(-7));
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
    const P15 = await this.buy('P15', L5.id, 'Cascade Aggregates', d(-2), [{ lineId: L5.lines[2]!, qty: 8, unitCost: 310 }], d(-5));

    // Equipment POs (the unit number goes in front) and a general shop PO for no job and no unit
    // (the PO numbering gives it "EQ" in front).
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
    const P11 = await this.po('P11', {
      company: 'CRP', vendor: 'Valley Heavy Equipment Parts', toYard: true, ordered: d(-5), expected: d(-2),
      notes: 'General shop supplies for the fleet, kept at the yard (not charged to one unit).',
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
    await this.step('P12:cancel', async () => {
      const po = await db.purchaseOrder.findUniqueOrThrow({ where: { id: P12 }, select: { status: true, yardReceipts: { select: { id: true }, take: 1 } } });
      if (po.status === 'ISSUED' && !po.yardReceipts.length) await cancelPo(a, P12);
      return true;
    });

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
    await this.postToBoard('P6:post', P6, { priority: 'HIGH', pickupDate: d(1), deliveryDate: d(2), notes: 'Supplier can load from 7 am.' });
    const B7 = await this.postToBoard('P16:post', P16, { priority: 'EMERGENCY', pickupDate: d(0), deliveryDate: d(0), notes: 'Crane is waiting for these.' });
    const B12 = await this.step('B12', async () => {
      const at = await this.atVendor(P19);
      // Made by a run that stopped before writing it down: that BOL.
      const made = await this.sampleBols(at.flatMap((l) => l.bolIds));
      if (made[0]) return made[0];
      // Set up at the vendor by a run that stopped before the BOL was made: those lots, rather than another 45 T.
      const left = at.filter((l) => !l.bolIds.length && l.qtyAvailable > 0);
      let staged: { locationId: string; lots: { lotId: string; qty: number }[] };
      if (left.length && (await this.stagedBySample(P19))) staged = { locationId: left[0]!.locationId, lots: left.map((l) => ({ lotId: l.id, qty: l.qtyAvailable })) };
      else {
        const view = await poForBol(a, P19);
        const want = view.lines.map((l) => ({ poLineId: l.poLineId, qty: Math.min(45, l.canPickUpAtVendor) })).filter((l) => l.qty > 0);
        // The person already received it or put it on a load: nothing to pick up.
        if (!want.length) return null;
        staged = await pickUpAtVendor(a, P19, want);
      }
      this.midStep();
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
      return b.id;
    });
    if (B12)
      await this.step('B12:issue', async () => {
        if ((await db.billOfLading.findUniqueOrThrow({ where: { id: B12 }, select: { status: true } })).status === 'DRAFT') await issueBol(a, B12);
        return true;
      });
    await this.ship('B17', { company: 'SVP', jobNumber: '4401', lots: (await this.stepLots('B17', () => lots({ orderLineIds: [L5.lines[2]!] }))).map((l) => ({ ...l, qty: Math.min(4, l.qty) })), pickup: d(0), drop: d(1), priority: 'EMERGENCY', notes: 'Paving crew starts tomorrow — tack coat needed first thing.' }, { draft: true });
    await this.step('B18', async () => {
      const made = await this.sampleBols((await db.bOLLine.findMany({ where: { sourceLot: { orderLineId: L3.lines[2]! }, bol: { organizationId: this.orgId, status: { not: 'CANCELLED' } } }, select: { bolId: true } })).map((l) => l.bolId));
      if (made[0]) return made[0];
      const mats = await lots({ orderLineIds: [L3.lines[2]!] });
      if (!mats.length || !this.trailers[0]) return null;
      const r = await makePlannedLoads(a, { trailerId: this.trailers[0], companyId: this.co('CRP'), pickupLocationId: this.yard.locationId, dropLocationId: this.j('2402').locationId, pickupDate: d(3), deliveryDate: d(4), carrierContactId: this.carrierId, loads: [mats] });
      return r.ids[0] ?? null;
    });
    await this.step('B9', async () => (await this.titled('Crane mats back to the yard')) ?? (await postLoad(a, { companyId: this.co('CRP'), title: 'Crane mats back to the yard', priority: 'NORMAL', pickupLocationId: this.j('2401').locationId, dropLocationId: this.yard.locationId, pickupDate: d(3), deliveryDate: d(3), notes: 'About 10 mats; forklift on site.' })).id);
    await this.step('B10', async () => (await this.titled('Empty pipe racks to the yard')) ?? (await postLoad(a, { companyId: this.co('NSE'), title: 'Empty pipe racks to the yard', priority: 'ANYTIME', pickupLocationId: this.j('3301').locationId, dropLocationId: this.yard.locationId, pickupDate: d(6), deliveryDate: d(6), notes: null })).id);
    await this.step('B20', async () => (await this.titled('Move excavator VE460 to Harbour Seawall')) ?? (await postLoad(a, { companyId: this.co('CRP'), title: 'Move excavator VE460 to Harbour Seawall', priority: 'HIGH', pickupLocationId: this.j('2401').locationId, dropLocationId: this.j('2402').locationId, pickupDate: d(5), deliveryDate: d(5), notes: 'Lowboy needed (46 t).' })).id);
    // A milk run: the yard → two jobs, with typed-in items and shop stock for the unit.
    await this.step('B11', async () => {
      const made = await this.titled('Milk run: Riverside Bridge, then Harbour Seawall');
      if (made) return made;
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
    // (Only what has arrived is billed: the HDPE pipe and couplers at the yard, half the tack coat.)
    const I21 = await this.invoice('I21', { company: 'NSE', vendor: 'Pacific Pipe & Fittings', number: 'PPF-3420', date: d(-2), poId: P7, lines: await this.billed(P7, [15, 0]) });
    await this.approve('I21:approve', I21);
    await this.pay('I21:pay', I21, d(0), 'Cheque 2087');
    const I17 = await this.invoice('I17', { company: 'NSE', vendor: 'Pacific Pipe & Fittings', number: 'PPF-3427', date: d(-1), poId: P7, lines: await this.billed(P7, [0, 30]) });
    await this.approve('I17:approve', I17);
    const I27 = await this.invoice('I27', { company: 'SVP', vendor: 'Cascade Aggregates', number: 'CA-77152', date: d(-1), poId: P15, lines: await this.billed(P15, [4]) });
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
    for (const [key, v] of Object.entries(orderPointers(this.j(ORDER_JOB)))) this.point(key as CourseStepKey, v.label, v.link);
    this.point('loadBoard', 'the load board (today’s emergency: shackles for Harbour Seawall)', paths.loadBoard());
    this.point('poShip', `${await label(P13)} (draft, ship direct)`, paths.po(P13));
    this.point('poYard', `${await label(P14)} (draft, to the yard)`, paths.po(P14));
    // (Not P6: it's on the load board, set up for a pickup at the vendor.)
    this.point('yard', `${await label(P5)} (still to arrive)`, paths.yardReceive(await this.poLabel(P5)));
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
    void [B1, B7, L6, P19];
  }

  /** The lots for a BOL, worked out once (a retry reuses them rather than looking again). */
  private async stepLots(key: string, fn: () => Promise<{ lotId: string; qty: number }[]>) {
    return this.step(`${key}:lots`, fn);
  }

  /**
   * The hourly jobs would chase the sample POs and remind about the sample loads that are
   * already due or past (they're backdated) — emails about made-up work as soon as the trial
   * starts. Those are marked as already done. Only the sample data's own records (the audit trail
   * says which), never the person's, and only what's already due: sample POs and loads due later
   * in the trial are chased and reminded about normally, like real work.
   */
  private async quietFollowUps() {
    const now = new Date();
    const today = new Date(`${this.today}T00:00:00Z`);
    const poIds = (await db.auditLog.findMany({ where: { organizationId: this.orgId, entityType: 'PurchaseOrder', action: { in: PO_CREATED }, clientApp: SAMPLE_CLIENT }, select: { entityId: true } })).map((r) => r.entityId);
    const bolIds = (await db.auditLog.findMany({ where: { organizationId: this.orgId, entityType: 'BillOfLading', action: { in: BOL_CREATED }, clientApp: SAMPLE_CLIENT }, select: { entityId: true } })).map((r) => r.entityId);
    const pos = await db.purchaseOrder.findMany({ where: { id: { in: poIds }, organizationId: this.orgId, status: 'ISSUED', expectedDate: { lte: today } }, select: { id: true } });
    for (const p of pos) await this.quietPo(p.id, now);
    await this.quietBols(bolIds, now);
  }

  /**
   * One sample PO marked as already chased (and told overdue), if it is issued and already due.
   * Done in the step that issues it, not only at the end: the hourly follow-up job runs while the
   * sample data is still being made (or straight after a restart part-way through), and would
   * otherwise email the vendor and the yard about it. quietFollowUps repeats it as a safety net.
   */
  private async quietPo(id: string, now = new Date()) {
    const today = new Date(`${this.today}T00:00:00Z`);
    const p = await db.purchaseOrder.findFirst({ where: { id, organizationId: this.orgId, status: 'ISSUED', expectedDate: { lte: today } }, select: { expectedDate: true } });
    if (p) await db.purchaseOrder.update({ where: { id }, data: { chasedForDate: p.expectedDate, ...(p.expectedDate! < today ? { overdueNotifiedAt: now } : {}) } });
  }

  /** Sample loads' stops that are already due, marked as reminded (see quietPo). */
  private async quietBols(bolIds: string[], now = new Date()) {
    const today = new Date(`${this.today}T00:00:00Z`);
    await db.bolStop.updateMany({ where: { bolId: { in: bolIds }, bol: { organizationId: this.orgId }, reminderSentAt: null, plannedDate: { lte: today } }, data: { reminderSentAt: now } });
  }
}
