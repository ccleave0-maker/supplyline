import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { COURSE_LOOK_KEYS, COURSE_STEP_KEYS, emptyDraftRow, type CourseStepKey } from '@supplyline/core/models';
import type { AuthContext } from '../src/lib/auth';
import { hashSecret, randomToken } from '../src/lib/crypto';
import { db } from '../src/lib/db';
import { env } from '../src/lib/env';
import { resetRateLimits } from '../src/lib/rate-limit';
import { setClaudeForTests } from '../src/integrations/claude';
import { saveAiSettings, voiceFill } from '../src/services/ai';
import { apAction, decide, getApInvoice, receiveInvoice } from '../src/services/ap';
import { postLoad } from '../src/services/board';
import { availableLots, createBol, getBol, issueBol, receiveBol } from '../src/services/bols';
import { getCourse, markCourseSeen, SAMPLE_GRACE_MS, VOICE_OFF_NOTE } from '../src/services/course';
import { listOutbox, sendOutbox } from '../src/services/mail';
import { createDraft, saveDraft, submitOrder } from '../src/services/orders';
import { createPo, issuePo, sendPoToVendor } from '../src/services/purchasing';
import { syncShippingLocation } from '../src/services/sites';
import { setSampleDataMode } from '../src/services/sandbox-sample';
import { createReceipt, saveStockCheck } from '../src/services/yard';
import { makeOrg, makeUser, uid } from './helpers';

// env() is read once and cached: flip the sandbox switch on the cached settings (restored after).
const setSandbox = (on: boolean) => {
  env().SANDBOX_MODE = on ? 'on' : 'off';
};
// Retrying a trial's sample data is sandbox-sample.test's business: never start a run on these test organizations.
let sampleMode: ReturnType<typeof setSampleDataMode>;
// Pretend Claude (never the real one): every voice fill adds one line.
const fakeClaude = () =>
  setClaudeForTests(async () => ({ input: { set: {}, rowOps: [{ op: 'add', values: { description: '25M rebar, 6 m', quantity: 10, uom: 'EA' } }], summary: 'Added 25M rebar', question: null }, inputTokens: 100, outputTokens: 20 }));
beforeAll(() => {
  setSandbox(true);
  sampleMode = setSampleDataMode('off');
  fakeClaude();
});
afterAll(async () => {
  setSandbox(false);
  setSampleDataMode(sampleMode);
  setClaudeForTests(null);
  await db.$disconnect();
});
beforeEach(() => resetRateLimits());

const pdf = () => new File([new Uint8Array([37, 80, 68, 70, 45, Math.floor(Math.random() * 255), Math.floor(Math.random() * 255)])], 'invoice.pdf', { type: 'application/pdf' });
const locOf = async (siteId: string) => (await db.shippingLocation.findFirstOrThrow({ where: { siteId } })).id;
const doneKeys = async (auth: AuthContext) => (await getCourse(auth)).steps.filter((s) => s.done).map((s) => s.key);
const firstSteps = (n: number): CourseStepKey[] => COURSE_STEP_KEYS.slice(0, n);
const HANDS_ON = COURSE_STEP_KEYS.filter((k) => !(COURSE_LOOK_KEYS as readonly string[]).includes(k));
/** Steps that count only what the person did themselves (not anyone they can see). */
const PERSONAL: CourseStepKey[] = ['placeOrder', 'voiceOrder'];
const AI_KEY = 'sk-ant-api03-test-key-abcdefghijklmnopqrstuvwxyz1234';
const aiSettings = (over = {}) => ({ enabled: true, model: 'claude-sonnet-5-5', apiKey: AI_KEY, monthlyCapCad: null, usdToCad: 1.37, priceInputUsdPerM: 3, priceOutputUsdPerM: 15, sttProvider: 'none' as const, ...over });
const orderSchema = () => ({
  screen: 'order' as const,
  title: 'Order list',
  fields: [],
  rows: { label: 'order lines', canAdd: true, canRemove: true, fields: [{ key: 'description', label: 'Description', type: 'text' as const }, { key: 'quantity', label: 'Quantity', type: 'number' as const }, { key: 'uom', label: 'Unit', type: 'text' as const }] },
});
/** Fills an order list by voice (pretend Claude), as the order screen does; `save` then saves the draft (its autosave). */
async function orderByVoice(who: AuthContext, jobId: string, save = true) {
  const { id } = await createDraft(who, jobId);
  const r = await voiceFill(who, { transcript: 'ten lengths of 25M rebar, six metres, needed Friday', schema: orderSchema(), current: { values: {}, rows: [] }, siteId: jobId });
  if (save) await saveDraft(who, id, { rows: r.rowOps.map((o) => ({ ...emptyDraftRow('TT'), description: String(o.values?.description ?? ''), quantity: String(o.values?.quantity ?? ''), uom: String(o.values?.uom ?? '') })) });
  return id;
}

/** Sets the trial's sample-data marker (what sandbox-sample.ts writes). */
async function marker(orgId: string, value: { state: 'seeding' | 'done' | 'failed'; until?: string; startedAt?: string; heartbeatAt?: string; attempts?: number; windows?: { from: string; to: string }[] }) {
  const o = await db.organization.findUniqueOrThrow({ where: { id: orgId } });
  await db.organization.update({ where: { id: orgId }, data: { settings: { ...(o.settings as object), sampleData: value } } });
}

/** A trial with sample data that finished now: from now on everything is the person's own work (today's rules only). */
const sampleDone = (orgId: string) => marker(orgId, { state: 'done', until: new Date().toISOString(), attempts: 1 });

/** Moves an organization and everything made in it `ms` into the past, as if it had been set up that long ago. */
async function backdate(orgId: string, ms: number) {
  const by = `${ms} milliseconds`;
  await db.$executeRaw`UPDATE "Organization" SET "createdAt" = "createdAt" - ${by}::interval WHERE id = ${orgId}`;
  const shift: [string, string[]][] = [
    ['OrderForm', ['createdAt', 'submittedAt']],
    ['PurchaseOrder', ['createdAt', 'issuedAt', 'vendorSentAt']],
    ['YardReceipt', ['receivedAt']],
    ['BillOfLading', ['createdAt', 'issuedAt']],
    ['SiteReceipt', ['receivedAt']],
    ['ApInvoice', ['createdAt', 'approvedAt', 'rejectedAt']],
  ];
  for (const [table, cols] of shift)
    await db.$executeRawUnsafe(`UPDATE "${table}" SET ${cols.map((c) => `"${c}" = "${c}" - $1::interval`).join(', ')} WHERE "organizationId" = $2`, by, orgId);
  await db.$executeRawUnsafe(
    `UPDATE "ApApproval" SET "decidedAt" = "decidedAt" - $1::interval, "createdAt" = "createdAt" - $1::interval WHERE "invoiceId" IN (SELECT id FROM "ApInvoice" WHERE "organizationId" = $2)`,
    by,
    orgId,
  );
}

/** An organization with its people; voice is set up (its own Claude key) unless `voice: false`. */
async function setup(opts: { voice?: boolean } = {}) {
  const o = await makeOrg();
  const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
  if (opts.voice !== false) await saveAiSettings(admin, aiSettings());
  const { auth: site } = await makeUser(o.org.id, ['SITE'], o.a.id, [o.jobA.id]);
  const { auth: buyer } = await makeUser(o.org.id, ['PROCUREMENT'], o.a.id);
  const { auth: yardUser } = await makeUser(o.org.id, ['YARD'], o.a.id, [o.yard.id]);
  const { auth: otherBuyer } = await makeUser(o.org.id, ['PROCUREMENT'], o.b.id);
  return { ...o, admin, site, buyer, yardUser, otherBuyer };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** The course steps, done for real through the services, one at a time. Look-only steps are marked by `looker`. */
function flow(s: Setup, on: { siteUser: AuthContext; jobId: string; looker?: AuthContext } = { siteUser: s.site, jobId: s.jobA.id }) {
  const st: { poId?: string; bolId?: string; orderId?: string } = {};
  const looker = on.looker ?? s.admin;
  const actions: Record<CourseStepKey, () => Promise<unknown>> = {
    // The first two count only for the person themselves: the one whose course it is (`looker`).
    placeOrder: async () => {
      const { id } = await createDraft(looker, on.jobId);
      await saveDraft(looker, id, { rows: [{ ...emptyDraftRow('TT'), description: 'Tie wire', quantity: '5', uom: 'ROLL' }] });
      await submitOrder(looker, id);
    },
    voiceOrder: () => orderByVoice(looker, on.jobId),
    loadBoard: async () => {
      await postLoad(s.yardUser, { companyId: s.a.id, title: 'Crane mats to the job', priority: 'HIGH', pickupLocationId: await locOf(s.yard.id), dropLocationId: await locOf(on.jobId), pickupDate: null, deliveryDate: null, notes: null });
    },
    poShip: async () => {
      const draft = await createPo(s.buyer, { companyId: s.a.id, poNumber: `D-${uid()}`, vendorName: 'Coastal Steel', siteId: on.jobId, shipDirect: true, orderedDate: '2026-10-13', expectedDate: '2026-10-20', lines: [{ description: 'Culvert 600mm', qty: 4, uom: 'EA', unitCost: 300 }] });
      await issuePo(s.buyer, draft.id, { emailVendor: false });
    },
    poYard: async () => {
      const draft = await createPo(s.buyer, { companyId: s.a.id, poNumber: `Y-${uid()}`, vendorName: 'Coastal Steel', siteId: on.jobId, deliverToYardId: s.yard.id, lines: [{ description: '20M rebar', qty: 10, uom: 'EA', unitCost: 12.5 }] });
      // Committed without emailing; then sent from "Emails to review" (no address on file for this vendor).
      await issuePo(s.buyer, draft.id, { emailVendor: false });
      st.poId = draft.id;
    },
    yard: async () => {
      const poLine = await db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: st.poId! } });
      await createReceipt(s.yardUser, { yardId: s.yard.id, purchaseOrderId: st.poId!, lines: [{ poLineId: poLine.id, qtyReceived: 10, problem: false }] });
    },
    ship: async () => {
      const yardLoc = await locOf(s.yard.id);
      const lot = (await availableLots(s.yardUser, yardLoc)).find((l) => l.description === '20M rebar')!;
      const bol = await createBol(s.yardUser, {
        companyId: s.a.id,
        stops: [
          { key: 'p', kind: 'PICKUP', locationId: yardLoc },
          { key: 'd', kind: 'DROP', locationId: await locOf(on.jobId) },
        ],
        lines: [{ lotId: lot.lotId, qty: lot.qtyAvailable, pickupKey: 'p', dropKey: 'd' }],
      });
      await issueBol(s.yardUser, bol.id);
      st.bolId = bol.id;
    },
    site: async () => {
      const bol = await getBol(on.siteUser, st.bolId!);
      const drop = bol.stops.find((x) => x.kind === 'DROP')!;
      await receiveBol(on.siteUser, st.bolId!, { stopId: drop.id, lines: bol.lines.map((l) => ({ bolLineId: l.id, qtyReceived: l.qty, damaged: false })) });
    },
    stockCheck: async () => {
      const { id } = await createDraft(on.siteUser, on.jobId);
      await saveDraft(on.siteUser, id, { rows: [{ ...emptyDraftRow('TT'), description: 'Form ties', quantity: '50', uom: 'EA' }] });
      const order = (await submitOrder(on.siteUser, id)).order;
      st.orderId = order.id;
      await saveStockCheck(s.yardUser, order.id, { yardId: s.yard.id, lines: [{ lineId: order.lines[0]!.id, qtyAvailable: 20 }] });
    },
    approve: async () => {
      const inv = await receiveInvoice(s.admin, s.a.id, pdf());
      await apAction(s.admin, inv.id, { action: 'SEND_TO_APPROVAL', note: 'Checked by hand' });
      const step = (await getApInvoice(s.admin, inv.id)).approvals.find((a) => a.kind === 'MAIN' && a.decision === 'PENDING')!;
      await decide(s.admin, inv.id, { approvalId: step.id, decision: 'APPROVED', note: null });
    },
    reject: async () => {
      const inv = await receiveInvoice(s.admin, s.a.id, pdf());
      await apAction(s.admin, inv.id, { action: 'REJECT', note: 'Wrong price' });
    },
    repository: () => markCourseSeen(looker, 'repository'),
    pm: () => markCourseSeen(looker, 'pm'),
    orderSheet: () => markCourseSeen(looker, 'orderSheet'),
  };
  return actions;
}

describe('guided course (sandbox)', () => {
  it('lists the fourteen steps, placing an order (typed, then by voice) first, each with a link, none done in a new organization', async () => {
    const s = await setup();
    await backdate(s.org.id, 10 * 60_000);
    const c = await getCourse(s.admin);
    expect(c.steps.map((x) => x.key)).toEqual([...COURSE_STEP_KEYS]);
    expect(c.steps.slice(0, 2).map((x) => x.title)).toEqual(['Place an order', 'Place an order by voice']);
    expect(c.steps.every((x) => x.title && x.what && x.link.startsWith('/') && !x.done && !x.optional && x.note === null)).toBe(true);
    expect([c.doneCount, c.total, c.nextKey, c.sampleData]).toEqual([0, 14, 'placeOrder', null]);
    expect(c.steps.filter((x) => x.lookOnly).map((x) => x.key)).toEqual(['repository', 'pm', 'orderSheet']);
    // No sample data in this organization, so no "try it on this one" pointers.
    expect(c.steps.every((x) => x.sample === null)).toBe(true);
  });

  it('ticks off each step, in order, as the person does it', async () => {
    const s = await setup();
    await backdate(s.org.id, 10 * 60_000); // signed up 10 minutes ago; everything from now on is theirs
    await sampleDone(s.org.id);
    const act = flow(s);
    for (const [i, key] of COURSE_STEP_KEYS.entries()) {
      expect(await doneKeys(s.admin)).toEqual(firstSteps(i));
      await act[key]();
      expect(await doneKeys(s.admin), key).toEqual(firstSteps(i + 1));
      const c = await getCourse(s.admin);
      expect([c.doneCount, c.nextKey]).toEqual([i + 1, COURSE_STEP_KEYS[i + 1] ?? null]);
    }
    // Only what they can see: the other company's buyer sees none of the hands-on steps (and hasn't looked at anything).
    expect(await doneKeys(s.otherBuyer)).toEqual([]);
    // Look-only steps are per person: the buyer sees the work but hasn't opened those screens.
    expect(await doneKeys(s.buyer)).toEqual(['loadBoard', 'poShip', 'poYard', 'yard', 'ship', 'site', 'stockCheck', 'approve', 'reject']);
  });

  it('nothing counts while the sample data is being made, nor anything made before it finished; the person acting afterwards does', async () => {
    const s = await setup();
    await marker(s.org.id, { state: 'seeding', startedAt: new Date().toISOString(), attempts: 1 });
    // "Sample data": the whole flow, plus a ship-direct draft PO for the person to commit later.
    const sample = flow(s);
    for (const key of COURSE_STEP_KEYS) await sample[key]();
    const draft = await createPo(s.buyer, { companyId: s.a.id, poNumber: `S-${uid()}`, vendorName: 'Coastal Steel', siteId: s.jobA.id, shipDirect: true, orderedDate: '2026-10-13', expectedDate: '2026-10-20', lines: [{ description: 'Splice plate', qty: 4, uom: 'EA', unitCost: 25 }] });
    const c = await getCourse(s.admin);
    expect([c.doneCount, c.sampleData]).toEqual([0, 'seeding']);

    // Done: everything up to `until` is sample data, even far more than a minute after the organization was made.
    await backdate(s.org.id, 10 * 60_000);
    await marker(s.org.id, { state: 'done', until: new Date().toISOString(), attempts: 1 });
    expect(await doneKeys(s.admin)).toEqual([]);
    expect((await getCourse(s.admin)).sampleData).toBe('done');

    // Committing the sample draft is the person's own action, so it counts.
    await issuePo(s.buyer, draft.id, { emailVendor: false });
    expect(await doneKeys(s.admin)).toEqual(['poShip']);
    // So does opening a look-only screen (it was opened during seeding before, which doesn't count).
    await markCourseSeen(s.admin, 'repository');
    expect(await doneKeys(s.admin)).toEqual(['poShip', 'repository']);
    expect((await getCourse(s.admin)).nextKey).toBe('placeOrder');
  });

  it('a retry of the sample data never takes away what the person already did, and only its own window is ignored', async () => {
    const s = await setup();
    await backdate(s.org.id, 10 * 60_000);
    const tick = () => new Promise((r) => setTimeout(r, 5));
    // The first run failed: its end is the cutoff.
    await marker(s.org.id, { state: 'failed', until: new Date().toISOString(), attempts: 1 });
    await tick();
    const act = flow(s);
    await act.loadBoard();
    await act.poShip();
    await markCourseSeen(s.admin, 'repository');
    expect(await doneKeys(s.admin)).toEqual(['loadBoard', 'poShip', 'repository']);

    // A retry is running: what was already done stays done (the card says it's setting up, without blanking the ticks) …
    await tick();
    const until = (await db.organization.findUniqueOrThrow({ where: { id: s.org.id } })).settings as { sampleData: { until: string } };
    const startedAt = new Date().toISOString();
    // (heartbeatAt: a live run, so getCourse doesn't try to retry it.)
    await marker(s.org.id, { state: 'seeding', until: until.sampleData.until, startedAt, heartbeatAt: new Date().toISOString(), attempts: 2 });
    await tick();
    expect(await doneKeys(s.admin)).toEqual(['loadBoard', 'poShip', 'repository']);
    expect((await getCourse(s.admin)).sampleData).toBe('seeding');
    // … and what happens while it runs is the sample data's.
    await act.poYard();
    await markCourseSeen(s.admin, 'pm');
    expect(await doneKeys(s.admin)).toEqual(['loadBoard', 'poShip', 'repository']);

    // It finished: its window is ignored, the person's work before and after it counts.
    await tick();
    await marker(s.org.id, { state: 'done', until: until.sampleData.until, attempts: 2, windows: [{ from: startedAt, to: new Date().toISOString() }] });
    await tick();
    expect(await doneKeys(s.admin)).toEqual(['loadBoard', 'poShip', 'repository']);
    await act.yard();
    await markCourseSeen(s.admin, 'pm');
    expect(await doneKeys(s.admin)).toEqual(['loadBoard', 'poShip', 'yard', 'repository', 'pm']);
  });

  it('trials made before sample data keep the progress they earned on the old seven-step course', async () => {
    const s = await setup();
    await backdate(s.org.id, 10 * 60_000);
    // The old flow: an order list submitted, a PO made for the job (no yard, not ship direct), sent to the vendor, and an invoice logged.
    const { id } = await createDraft(s.site, s.jobA.id);
    await saveDraft(s.site, id, { rows: [{ ...emptyDraftRow('TT'), description: 'Form ties', quantity: '50', uom: 'EA' }] });
    await submitOrder(s.site, id);
    const po = await createPo(s.buyer, { companyId: s.a.id, poNumber: `O-${uid()}`, vendorName: 'Coastal Steel', siteId: s.jobA.id, emailVendor: false, lines: [{ description: 'Splice plate', qty: 4, uom: 'EA', unitCost: 25 }] });
    await issuePo(s.buyer, po.id);
    await sendPoToVendor(s.buyer, po.id);
    const held = (await listOutbox(s.buyer)).find((x) => x.relatedId === po.id)!;
    await sendOutbox(s.buyer, held.id, { to: ['sales@example.com'], cc: [], subject: held.subject, body: held.body });
    await receiveInvoice(s.admin, s.a.id, pdf());
    // order → order sheet, po → PO to the yard, send → PO shipped direct, invoice → approve.
    expect(await doneKeys(s.admin)).toEqual(['poShip', 'poYard', 'approve', 'orderSheet']);

    // A trial with sample data uses only today's rules: the same work ticks nothing there.
    const t = await setup();
    await marker(t.org.id, { state: 'done', until: new Date(Date.now() - 60_000).toISOString(), attempts: 1 });
    const d2 = await createDraft(t.site, t.jobA.id);
    await saveDraft(t.site, d2.id, { rows: [{ ...emptyDraftRow('TT'), description: 'Form ties', quantity: '50', uom: 'EA' }] });
    await submitOrder(t.site, d2.id);
    const po2 = await createPo(t.buyer, { companyId: t.a.id, poNumber: `O-${uid()}`, vendorName: 'Coastal Steel', siteId: t.jobA.id, emailVendor: false, lines: [{ description: 'Splice plate', qty: 4, uom: 'EA', unitCost: 25 }] });
    await issuePo(t.buyer, po2.id);
    await receiveInvoice(t.admin, t.a.id, pdf());
    expect(await doneKeys(t.admin)).toEqual([]);
  });

  it('trials made before the marker keep the old rule: the first minute is sample data', async () => {
    const s = await setup();
    await flow(s).loadBoard(); // made straight away: sample data
    expect(await doneKeys(s.admin)).toEqual([]);
    await backdate(s.org.id, SAMPLE_GRACE_MS + 60_000);
    expect(await doneKeys(s.admin)).toEqual([]);
    await flow(s).loadBoard(); // the person, later
    expect(await doneKeys(s.admin)).toEqual(['loadBoard']);
  });
});

describe('what counts, and for whom', () => {
  it('a BOL Bowron makes by itself for a ship-direct PO does not tick “ship” (nor the load board)', async () => {
    const s = await setup();
    await backdate(s.org.id, 10 * 60_000);
    await sampleDone(s.org.id);
    await flow(s).poShip();
    const po = await db.purchaseOrder.findFirstOrThrow({ where: { organizationId: s.org.id, shipDirect: true } });
    expect(po.directBolId).toBeTruthy();
    expect((await db.billOfLading.findUniqueOrThrow({ where: { id: po.directBolId! } })).issuedAt).toBeTruthy();
    expect(await doneKeys(s.admin)).toEqual(['poShip']);
  });

  it('sending a PO to the vendor (from Emails to review) counts as well as committing it', async () => {
    const s = await setup();
    const draft = await createPo(s.buyer, { companyId: s.a.id, poNumber: `Y-${uid()}`, vendorName: 'Coastal Steel', siteId: s.jobA.id, deliverToYardId: s.yard.id, emailVendor: false, lines: [{ description: 'Splice plate', qty: 4, uom: 'EA', unitCost: 25 }] });
    await issuePo(s.buyer, draft.id); // within the first minute: sample data
    await backdate(s.org.id, 10 * 60_000);
    await sampleDone(s.org.id);
    expect(await doneKeys(s.admin)).toEqual([]);
    await sendPoToVendor(s.buyer, draft.id);
    const held = (await listOutbox(s.buyer)).find((x) => x.relatedId === draft.id)!;
    await sendOutbox(s.buyer, held.id, { to: ['sales@example.com'], cc: [], subject: held.subject, body: held.body });
    expect(await doneKeys(s.admin)).toEqual(['poYard']);
  });

  it('a site person only sees steps for their own jobs, not another job’s PO and BOL in the same company', async () => {
    const s = await setup();
    await backdate(s.org.id, 10 * 60_000);
    await sampleDone(s.org.id);
    const jobA2 = await db.site.create({ data: { organizationId: s.org.id, companyId: s.a.id, type: 'JOB', jobNumber: '2250', name: 'Job A2' } });
    await db.$transaction((tx) => syncShippingLocation(tx, jobA2.id));
    const { auth: site2 } = await makeUser(s.org.id, ['SITE'], s.a.id, [jobA2.id]);
    const act = flow(s, { siteUser: site2, jobId: jobA2.id, looker: site2 });
    for (const key of COURSE_STEP_KEYS) await act[key]();
    // The admin sees all the work, but placing an order (typed or by voice) was site2's own.
    expect(await doneKeys(s.admin)).toEqual(HANDS_ON.filter((k) => !PERSONAL.includes(k)));
    // On Job A only: none of it. (No PO / yard / AP access, and the loads don't stop at Job A.)
    expect(await doneKeys(s.site)).toEqual([]);
    // On Job A2: their own orders, the load posted for their job, the BOL coming to it, receiving it, and the screens they opened.
    expect(await doneKeys(site2)).toEqual(['placeOrder', 'voiceOrder', 'loadBoard', 'ship', 'site', 'repository', 'pm', 'orderSheet']);
  });

  it('the invoice steps follow who may see the invoice; rejecting needs the letter on record', async () => {
    const s = await setup();
    await backdate(s.org.id, 10 * 60_000);
    await sampleDone(s.org.id);
    const { auth: apClerk } = await makeUser(s.org.id, ['AP'], s.a.id);
    // Rejected, but its letter was made during the sample data (before the marker): doesn't count.
    const inv = await receiveInvoice(apClerk, s.a.id, pdf());
    await apAction(apClerk, inv.id, { action: 'REJECT', note: 'Wrong price' });
    await db.emailOutbox.updateMany({ where: { relatedType: 'ap_invoice', relatedId: inv.id }, data: { createdAt: new Date(Date.now() - 3_600_000) } });
    expect(await doneKeys(apClerk)).toEqual([]);
    await flow(s).reject();
    expect(await doneKeys(apClerk)).toEqual(['reject']);
    expect(await doneKeys(s.yardUser)).toEqual([]);
    expect(await doneKeys(s.site)).toEqual([]);
  });

  it('look-only steps: per person, only those three keys, old keys mapped to new ones', async () => {
    const s = await setup();
    await backdate(s.org.id, 10 * 60_000);
    await markCourseSeen(s.site, 'pm');
    await markCourseSeen(s.site, 'order'); // the old "order" step is now the order sheet
    expect(await doneKeys(s.site)).toEqual(['pm', 'orderSheet']);
    expect(await doneKeys(s.admin)).toEqual([]);
    await expect(markCourseSeen(s.site, 'approve')).rejects.toMatchObject({ status: 400 });
    await expect(markCourseSeen(s.site, 'nonsense')).rejects.toMatchObject({ status: 400 });
    // Other settings are kept.
    const o = await db.organization.findUniqueOrThrow({ where: { id: s.org.id } });
    expect((o.settings as { courseSeen: Record<string, Record<string, string>> }).courseSeen[s.site.userId]).toHaveProperty('orderSheet');
  });
});

describe('placing an order, typed and by voice', () => {
  it('placing an order counts for the person who submitted it, after the marker; Bowron’s own lists from a PO don’t', async () => {
    const s = await setup();
    await backdate(s.org.id, 10 * 60_000);
    await sampleDone(s.org.id);
    // A draft isn't placed yet.
    const { id } = await createDraft(s.site, s.jobA.id);
    await saveDraft(s.site, id, { rows: [{ ...emptyDraftRow('TT'), description: 'Form ties', quantity: '50', uom: 'EA' }] });
    expect(await doneKeys(s.site)).toEqual([]);
    await submitOrder(s.site, id);
    expect(await doneKeys(s.site)).toEqual(['placeOrder']);
    // Only theirs: the admin, who sees the list, hasn't placed one.
    expect(await doneKeys(s.admin)).toEqual([]);
    expect((await getCourse(s.admin)).nextKey).toBe('placeOrder');
    expect((await getCourse(s.site)).nextKey).toBe('voiceOrder');
  });

  it('ordering by voice needs a voice fill on an order list and the list saved after it; a failed fill or a spreadsheet import doesn’t count', async () => {
    const s = await setup();
    await backdate(s.org.id, 10 * 60_000);
    await sampleDone(s.org.id);
    // What the spreadsheet import logs (no transcript) and a failed request don't count.
    const base = { organizationId: s.org.id, userId: s.site.userId, screen: 'order', kind: 'VOICE', model: 'claude-sonnet-5-5', inputTokens: 0, outputTokens: 0, costCad: 0 };
    await db.aiRequestLog.create({ data: { ...base, transcript: null, summary: 'Order list import' } });
    await db.aiRequestLog.create({ data: { ...base, transcript: 'ten 25M rebar', error: 'overloaded' } });
    const { id } = await createDraft(s.site, s.jobA.id);
    await saveDraft(s.site, id, { rows: [{ ...emptyDraftRow('TT'), description: 'Form ties', quantity: '50', uom: 'EA' }] });
    expect(await doneKeys(s.site)).toEqual([]);
    // Voice filled it in, but nothing was saved after: not yet.
    await orderByVoice(s.site, s.jobA.id, false);
    expect(await doneKeys(s.site)).toEqual([]);
    // Saved (the draft autosaves once voice has filled it in): done, for them only.
    await saveDraft(s.site, id, { rows: [{ ...emptyDraftRow('TT'), description: '25M rebar, 6 m', quantity: '10', uom: 'EA' }] });
    expect(await doneKeys(s.site)).toEqual(['voiceOrder']);
    expect(await doneKeys(s.admin)).toEqual([]);
    // A voice fill on another screen isn't ordering by voice.
    const t = await setup();
    await backdate(t.org.id, 10 * 60_000);
    await sampleDone(t.org.id);
    await voiceFill(t.site, { transcript: 'got four', schema: { ...orderSchema(), screen: 'bolReceive' }, current: { values: {}, rows: [] } });
    const d = await createDraft(t.site, t.jobA.id);
    await saveDraft(t.site, d.id, { rows: [] });
    expect(await doneKeys(t.site)).toEqual([]);
  });

  it('with no Claude key in this sandbox the voice step says so, is optional, and the course can be finished without it', async () => {
    const s = await setup({ voice: false });
    await backdate(s.org.id, 10 * 60_000);
    await sampleDone(s.org.id);
    // What a new trial has: AI on, no key of its own, the platform key allowed — but this server has none.
    await saveAiSettings(s.admin, aiSettings({ apiKey: undefined }));
    await db.organization.update({ where: { id: s.org.id }, data: { aiFallbackEnabled: true, aiFallbackMonthlyCapCad: 3 } });
    expect(env().PLATFORM_ANTHROPIC_API_KEY).toBeFalsy();
    let c = await getCourse(s.admin);
    const voice = c.steps.find((x) => x.key === 'voiceOrder')!;
    expect(voice).toMatchObject({ optional: true, note: VOICE_OFF_NOTE, done: false });
    expect(VOICE_OFF_NOTE).toBe('Voice ordering is switched off in this sandbox for now — you can still type the order.');
    expect(c.steps.filter((x) => x.optional).map((x) => x.key)).toEqual(['voiceOrder']);
    expect([c.total, c.nextKey]).toEqual([13, 'placeOrder']);

    // Everything else, done for real: finished, without the voice step.
    const act = flow(s);
    for (const key of COURSE_STEP_KEYS) if (key !== 'voiceOrder') await act[key]();
    c = await getCourse(s.admin);
    expect([c.doneCount, c.total, c.nextKey]).toEqual([13, 13, null]);
    expect(c.steps.find((x) => x.key === 'voiceOrder')!.done).toBe(false);

    // Once the sandbox has the platform key, the step is a normal one again.
    const before = env().PLATFORM_ANTHROPIC_API_KEY;
    try {
      env().PLATFORM_ANTHROPIC_API_KEY = 'sk-ant-platform-key-for-tests-0000000000';
      c = await getCourse(s.admin);
      expect(c.steps.find((x) => x.key === 'voiceOrder')).toMatchObject({ optional: false, note: null });
      expect([c.doneCount, c.total, c.nextKey]).toEqual([13, 14, 'voiceOrder']);
      await act.voiceOrder();
      c = await getCourse(s.admin);
      expect([c.doneCount, c.total, c.nextKey]).toEqual([14, 14, null]);
    } finally {
      env().PLATFORM_ANTHROPIC_API_KEY = before;
    }
  });

  it('voice switched off by an admin: optional too, saying why in plain words', async () => {
    const s = await setup({ voice: false });
    await saveAiSettings(s.admin, aiSettings({ enabled: false })); // a key, but AI off
    await backdate(s.org.id, 10 * 60_000);
    const voice = (await getCourse(s.site)).steps.find((x) => x.key === 'voiceOrder')!;
    expect(voice.optional).toBe(true);
    expect(voice.note).toMatch(/^Voice ordering isn’t available to you right now \(Voice AI is turned off\. An admin can turn it on under Admin › AI\) — you can still type the order\.$/);
  });
});

describe('course endpoint', () => {
  async function sessionFor(userId: string) {
    const token = randomToken();
    await db.session.create({ data: { userId, tokenHash: hashSecret(token), expiresAt: new Date(Date.now() + 86_400_000) } });
    return (method = 'GET') => new Request('http://localhost/api/v1/sandbox/course', { method, headers: { authorization: `Bearer ${token}` } });
  }
  const ctx = { params: Promise.resolve({}) };

  it('answers 404 when SANDBOX_MODE is off (signed in or not), and the course when it is on', async () => {
    const s = await setup();
    const { user } = await makeUser(s.org.id, ['ADMIN'], null);
    const req = await sessionFor(user.id);
    const mod = await import('../app/api/v1/sandbox/course/route');
    const meta = await import('../app/api/v1/meta/route');
    try {
      setSandbox(false);
      expect((await mod.GET(req(), ctx)).status).toBe(404);
      expect((await mod.GET(new Request('http://localhost/api/v1/sandbox/course'), ctx)).status).toBe(404);
      expect((await mod.OPTIONS(req('OPTIONS'), ctx)).status).toBe(404);
      expect((await (await meta.GET(new Request('http://localhost/api/v1/meta'), ctx)).json()).sandbox).toBe(false);
      // Every other method is a plain 404 too (not Next's 405), so the live site doesn't reveal the route.
      for (const m of ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const) {
        const r = await mod[m](new Request('http://localhost/api/v1/sandbox/course', { method: m }), ctx);
        expect(r.status, m).toBe(404);
        expect(r.headers.get('allow'), m).toBeNull();
      }

      setSandbox(true);
      const res = await mod.GET(req(), ctx);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect([body.total, body.doneCount, body.steps.length]).toEqual([14, 0, 14]);
      expect((await mod.GET(new Request('http://localhost/api/v1/sandbox/course'), ctx)).status).toBe(401);
      for (const m of ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const) expect((await mod[m](req(m), ctx)).status, m).toBe(404);
      expect((await (await meta.GET(new Request('http://localhost/api/v1/meta'), ctx)).json()).sandbox).toBe(true);
    } finally {
      setSandbox(true);
    }
  });

  it('the service refuses too when SANDBOX_MODE is off', async () => {
    const s = await setup();
    try {
      setSandbox(false);
      await expect(getCourse(s.admin)).rejects.toMatchObject({ status: 404 });
      await expect(markCourseSeen(s.admin, 'repository')).rejects.toMatchObject({ status: 404 });
    } finally {
      setSandbox(true);
    }
  });

  it('seen marks: POST only, in the sandbox; a plain 404 for every method on the live site', async () => {
    const s = await setup();
    await backdate(s.org.id, 10 * 60_000);
    const { user, auth } = await makeUser(s.org.id, ['SITE'], s.a.id, [s.jobA.id]);
    const token = randomToken();
    await db.session.create({ data: { userId: user.id, tokenHash: hashSecret(token), expiresAt: new Date(Date.now() + 86_400_000) } });
    const url = 'http://localhost/api/v1/sandbox/course/seen';
    const req = (method: string, body?: unknown) =>
      new Request(url, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const mod = await import('../app/api/v1/sandbox/course/seen/route');
    try {
      setSandbox(false);
      for (const m of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const) {
        const r = await mod[m](m === 'POST' ? req(m, { key: 'repository' }) : req(m), ctx);
        expect(r.status, m).toBe(404);
        expect(r.headers.get('allow'), m).toBeNull();
      }
      expect((await mod.POST(new Request(url, { method: 'POST', body: '{"key":"pm"}' }), ctx)).status).toBe(404);

      setSandbox(true);
      expect(await doneKeys(auth)).toEqual([]); // nothing was recorded while it was off
      expect((await mod.POST(req('POST', { key: 'repository' }), ctx)).status).toBe(200);
      expect((await mod.POST(req('POST', { key: 'ship' }), ctx)).status).toBe(400);
      expect((await mod.POST(new Request(url, { method: 'POST', body: '{"key":"pm"}' }), ctx)).status).toBe(401);
      for (const m of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE'] as const) expect((await mod[m](req(m), ctx)).status, m).toBe(404);
      expect(await doneKeys(auth)).toEqual(['repository']);
    } finally {
      setSandbox(true);
    }
  });
});
