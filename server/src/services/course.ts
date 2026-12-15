import { COURSE_LOOK_KEYS, courseStepKey, type CourseStep, type CourseStepKey, type CourseView } from '@supplyline/core/models';
import { can } from '@supplyline/core/permissions';
import { paths } from '@supplyline/core/routes';
import type { AuthContext } from '../lib/auth';
import { db } from '../lib/db';
import { isSandbox } from '../lib/env';
import { badRequest, notFound } from '../lib/errors';
import { siteWhereFor } from './access';
import { apInvoiceWhere } from './ap';
import { bolWhereFor } from './bols';
import { poWhere } from './purchasing';
import { voiceAccess } from './ai';
import { retrySampleDataIfStuck, sampleDataOf, samplePointers } from './sandbox-sample';
import { yardReceiptWhere } from './yard';

// ---------------------------------------------------------------------------
// Guided course (sandbox copy of Bowron only)
//
// Fourteen steps. Eleven are hands-on and tick themselves off from real records in the
// person's organization, limited to what they can see: each one reuses the
// where-builder (and permission) of the screen that lists those records (the first two, placing
// an order and placing one by voice, count only what the person did themselves). Three only ask
// the person to look at a screen; those tick when the screen is opened (markCourseSeen,
// POST /sandbox/course/seen), remembered per person in Organization.settings.courseSeen.
//
// What counts: new trials are filled with sample data right after they're made
// (sandbox-sample.ts), so a step only counts when the ACTION itself happened after
// Organization.settings.sampleData.until (the end of the first run, never moved later), and
// not inside a later retry's window (sampleData.windows, plus the retry running now). Nothing
// counts while the first run is still going. Steps already done stay done while a retry runs.
// Trials made before sample data have no marker: for them the old rule applies, "more than
// SAMPLE_GRACE_MS after the organization's createdAt", and the old seven-step course's ticks
// still count for the steps that took their place (order → orderSheet, po → poYard,
// send → poShip, invoice → approve), so progress they had already earned isn't lost.
// "The action" is the timestamp of the thing the step asks for, not when the record was made:
//   placeOrder – an order list this person submitted (OrderForm.submittedAt, submittedById; not
//                the ones Bowron makes from a PO)
//   voiceOrder – this person filled an order list in by voice (an AiRequestLog for the 'order'
//                screen with what they said, no error), and an order list they can see was saved
//                afterwards (OrderForm.updatedAt: the draft autosaves once voice has filled it in).
//                Optional when voice isn't available to them (e.g. this sandbox has no Claude key):
//                it says why, and the course can be finished without it.
//   loadBoard  – a load posted on the load board: a PO posted for pickup, or a new load
//                ("New load available"); both are BOLs with a title (BillOfLading.createdAt)
//   poShip     – a ship-direct PO committed or sent to the vendor (PurchaseOrder.issuedAt /
//                vendorSentAt; sending to the vendor may wait in "Emails to review")
//   poYard     – the same for a PO the supplier delivers to a yard (deliverToYardId)
//   yard       – a vendor delivery received at a yard (YardReceipt.receivedAt; returns
//                coming back from a job don't count)
//   ship       – an outbound BOL issued, however it was made: new BOL, load board, load
//                builder or optimizer (BillOfLading.issuedAt); BOLs Bowron makes and issues by
//                itself for ship-direct POs (PurchaseOrder.directBolId) don't count
//   site       – an outbound BOL received at a job (SiteReceipt.receivedAt)
//   stockCheck – an order-list line checked against yard stock (OrderLine.yardCheckedAt)
//   approve    – a vendor invoice approved, or an approval step approved (ApInvoice.approvedAt /
//                ApApproval decision APPROVED, decidedAt)
//   reject     – a vendor invoice rejected (ApInvoice.rejectedAt) and its letter to the supplier
//                recorded (an AP_REJECTION email about it, made after the marker)
//   repository, pm, orderSheet – the screen was opened (courseSeen)
// So acting on a sample record later (sending a sample draft PO, approving a sample invoice)
// counts, because the person did it; the sample records themselves never do.
// ---------------------------------------------------------------------------

/** Trials made before the sample-data marker: records made within this long of the organization's creation are sample data. */
export const SAMPLE_GRACE_MS = 60_000;

/** Shown on the voice step when this sandbox has no Claude key: the step is optional then. */
export const VOICE_OFF_NOTE = 'Voice ordering is switched off in this sandbox for now — you can still type the order.';

const STEPS: Omit<CourseStep, 'done' | 'sample' | 'lookOnly' | 'optional' | 'note'>[] = [
  {
    key: 'placeOrder',
    title: 'Place an order',
    what: 'Order lists opens: tap + New order list and pick the job (or use “Try it on” below, which opens a new list for a sample job). Type what it needs (description, quantity, unit, date needed), then tap Finalize / Submit.',
    link: paths.orders(),
  },
  {
    key: 'voiceOrder',
    title: 'Place an order by voice',
    what: 'Order lists opens: open a draft list (or tap + New order list), tap 🎤 Talk and say the items, e.g. “ten lengths of 25M rebar, six metres, needed Friday”. Check what it filled in, fix anything it got wrong, then save or submit. Bowron learns from what you fix.',
    link: paths.orders(),
  },
  {
    key: 'loadBoard',
    title: 'Post a load on the load board',
    what: 'Open the load board. Post a committed PO for pickup (on the PO: Post to load board), or tap New load available to plan a one-off load.',
    link: paths.loadBoard(),
  },
  {
    key: 'poShip',
    title: 'Send a PO the supplier ships to the job',
    what: 'Commit a ship-direct PO (the sample draft is ready) and send it to the vendor. Bowron makes the delivery for the job by itself.',
    link: paths.pos(),
  },
  {
    key: 'poYard',
    title: 'Send a PO the supplier delivers to the yard',
    what: 'Commit a PO delivered to the Main Yard (the sample draft is ready) and send it to the vendor.',
    link: paths.pos(),
  },
  {
    key: 'yard',
    title: 'Receive it at the yard',
    what: 'In Receive a vendor delivery, look up the PO number and enter what arrived.',
    link: paths.yardReceive(),
  },
  {
    key: 'ship',
    title: 'Ship it to the job with a bill of lading',
    what: 'Make a bill of lading (BOL) from the load board, the load builder, the optimizer or New BOL, then tap Issue BOL.',
    link: paths.loadBoard(),
  },
  {
    key: 'site',
    title: 'Receive it on site',
    what: 'Open Receive a BOL, find a load that’s on its way and confirm what arrived at the job.',
    link: paths.bolReceive(),
  },
  {
    key: 'stockCheck',
    title: 'Check a new order list against yard stock',
    what: 'In Stock checks, open a list waiting for the yard and enter how much of each line the yard already has.',
    link: paths.yardStockChecks(),
  },
  {
    key: 'approve',
    title: 'Approve a good vendor invoice',
    what: 'In Vendor invoices, open one waiting for approval, check it against the PO and tap Approve.',
    link: paths.ap(),
  },
  {
    key: 'reject',
    title: 'Reject a bad vendor invoice',
    what: 'Open an invoice that needs review (wrong price, too many, no PO), tap Reject and say why. Bowron writes the letter to the supplier.',
    link: paths.ap(),
  },
  {
    key: 'repository',
    title: 'Look through the order & invoice repository',
    what: 'Every PO with its order list, deliveries and invoices in one place. Try the Missing invoice filter.',
    link: paths.repository(),
  },
  {
    key: 'pm',
    title: 'See a job the way its PM does',
    what: 'Open job costs for a job you manage: budget, committed and invoiced by cost code.',
    link: paths.sites('JOB'),
  },
  {
    key: 'orderSheet',
    title: 'Open an order sheet',
    what: 'Open an order list to see each line from the job’s request to what arrived on site.',
    link: paths.orders(),
  },
];

const LOOK = new Set<CourseStepKey>(COURSE_LOOK_KEYS);

/** Who has opened which look-only step, and when: settings.courseSeen[userId][key] = ISO time. */
function seenOf(settings: unknown, userId: string): Partial<Record<CourseStepKey, string>> {
  const all = (settings as { courseSeen?: Record<string, Record<string, unknown>> } | null)?.courseSeen;
  const mine = all && typeof all === 'object' ? all[userId] : null;
  if (!mine || typeof mine !== 'object') return {};
  return Object.fromEntries(Object.entries(mine).filter(([, v]) => typeof v === 'string')) as Partial<Record<CourseStepKey, string>>;
}

/**
 * A look-only step's screen was opened (sandbox only; 404 on the live site). Old step keys are
 * accepted and mapped to today's; anything that isn't a look-only step is refused.
 */
export async function markCourseSeen(auth: AuthContext, rawKey: string): Promise<{ ok: true }> {
  if (!isSandbox()) throw notFound('Page');
  const key = courseStepKey(rawKey);
  if (!key || !LOOK.has(key)) throw badRequest('That step ticks itself off when you do it.');
  // One statement, so it never overwrites other settings (or another person's marks) written meanwhile.
  await db.$executeRaw`UPDATE "Organization" SET "settings" = jsonb_set(COALESCE("settings", '{}'::jsonb), '{courseSeen}',
      COALESCE("settings"->'courseSeen', '{}'::jsonb) || jsonb_build_object(${auth.userId}::text, COALESCE("settings"->'courseSeen'->${auth.userId}::text, '{}'::jsonb) || jsonb_build_object(${key}::text, ${new Date().toISOString()}::text)), true)
    WHERE "id" = ${auth.orgId}`;
  return { ok: true };
}

export async function getCourse(auth: AuthContext): Promise<CourseView> {
  if (!isSandbox()) throw notFound('Page');
  const org = await db.organization.findUniqueOrThrow({ where: { id: auth.orgId }, select: { createdAt: true, settings: true } });
  const marker = sampleDataOf(org.settings);
  // A run that failed, or died with the server, is tried again (in the background).
  void retrySampleDataIfStuck(auth.orgId, org.settings);
  // The first run is still going: nothing counts yet.
  const firstRun = marker?.state === 'seeding' && !marker.until;
  const since = marker?.until ? new Date(marker.until) : new Date(org.createdAt.getTime() + SAMPLE_GRACE_MS);
  const windows = sampleWindows(marker);
  const inWindow = (t: number) => windows.some((w) => t >= w.from.getTime() && t <= w.to.getTime());
  /** "This field's time is the person's own": after the cutoff, and not while a retry was making sample data. */
  const when: When = (field) => ({ AND: [{ [field]: { gt: since } }, ...windows.map((w) => ({ NOT: { [field]: { gte: w.from, lte: w.to } } }))] });
  const pointers = marker && !firstRun ? await samplePointers(auth.orgId) : {};
  const seen = seenOf(org.settings, auth.userId);

  const done = firstRun ? null : await actionsDone(auth, when, !marker);
  // Voice needs Claude: when this person can't use it on order lists, the voice step is optional and says why.
  const voice = await voiceAccess(auth, 'order');
  const voiceNote = voice.ok ? null : voice.noKey ? VOICE_OFF_NOTE : `Voice ordering isn’t available to you right now (${(voice.reason ?? '').replace(/\.$/, '')}) — you can still type the order.`;
  const steps: CourseStep[] = STEPS.map((s) => {
    const lookOnly = LOOK.has(s.key);
    const at = seen[s.key];
    const looked = !!at && Date.parse(at) > since.getTime() && !inWindow(Date.parse(at));
    const ok = !firstRun && (lookOnly ? looked || !!done?.[s.key] : !!done?.[s.key]);
    const optional = s.key === 'voiceOrder' && !voice.ok;
    return { ...s, lookOnly, optional, note: optional ? voiceNote : null, sample: pointers[s.key] ?? null, done: ok };
  });
  const needed = steps.filter((s) => !s.optional);
  return {
    steps,
    doneCount: needed.filter((s) => s.done).length,
    total: needed.length,
    nextKey: needed.find((s) => !s.done)?.key ?? null,
    sampleData: marker?.state ?? null,
  };
}

/** Where-clause for "a field's time counts" (see `when` in getCourse). */
type When = (field: string) => Record<string, unknown>;

/** The retries' windows, and the retry running now (open-ended): what happened inside them is sample data. */
function sampleWindows(marker: ReturnType<typeof sampleDataOf>): { from: Date; to: Date }[] {
  if (!marker) return [];
  const out = (marker.windows ?? []).map((w) => ({ from: new Date(w.from), to: new Date(w.to) }));
  if (marker.state === 'seeding' && marker.until && marker.startedAt) out.push({ from: new Date(marker.startedAt), to: new Date(8.64e15) });
  return out;
}

/**
 * The hands-on steps: whether the person (anyone they can see) did each one after the marker.
 * `legacy` (trials made before sample data): the old course's steps count for the ones that replaced them.
 */
async function actionsDone(auth: AuthContext, when: When, legacy: boolean): Promise<Partial<Record<CourseStepKey, boolean>>> {
  // Same visibility as the screens themselves (their own where-builders and permissions).
  const sites = await siteWhereFor(auth);
  const siteIds = { in: (await db.site.findMany({ where: sites, select: { id: true } })).map((s) => s.id) };
  const pos = await poWhere(auth);
  const bols = can(auth, 'bol:view') ? await bolWhereFor(auth) : null;
  const invoices = await apInvoiceWhere(auth);
  // BOLs Bowron makes and issues by itself for ship-direct POs aren't the person's own.
  const directBolIds = (await db.purchaseOrder.findMany({ where: { organizationId: auth.orgId, directBolId: { not: null } }, select: { directBolId: true } })).map((p) => p.directBolId!);
  const found = (p: Promise<unknown>) => p.then((r) => r !== null);
  const no = Promise.resolve(false);
  const select = { id: true } as const;
  const sent = { OR: [when('issuedAt'), when('vendorSentAt')] };
  // The old seven-step course's rules (order, po, send, invoice), for trials made before sample data.
  const old = legacy
    ? {
        order: can(auth, 'order:view') ? found(db.orderForm.findFirst({ where: { AND: [{ organizationId: auth.orgId, site: sites, sourcePurchaseOrderId: null }, when('submittedAt')] }, select })) : no,
        po: found(db.purchaseOrder.findFirst({ where: { AND: [pos, when('createdAt')] }, select })),
        send: found(db.purchaseOrder.findFirst({ where: { AND: [pos, when('vendorSentAt')] }, select })),
        invoice: found(db.apInvoice.findFirst({ where: { AND: [invoices, { OR: [when('createdAt'), when('approvedAt'), when('rejectedAt'), { approvals: { some: when('decidedAt') } }] }] }, select })),
      }
    : { order: no, po: no, send: no, invoice: no };

  const [placeOrder, voiceOrder, loadBoard, poShip, poYard, yard, ship, site, stockCheck, approve, reject, order, po, send, invoice] = await Promise.all([
    can(auth, 'order:view') ? found(db.orderForm.findFirst({ where: { AND: [{ organizationId: auth.orgId, submittedById: auth.userId, sourcePurchaseOrderId: null }, when('submittedAt')] }, select })) : no,
    (async () => {
      // The person's own voice fill on an order list (with what they said; the spreadsheet import has none) …
      const fill = await db.aiRequestLog.findFirst({
        where: { AND: [{ organizationId: auth.orgId, userId: auth.userId, screen: 'order', kind: 'VOICE', transcript: { not: null }, error: null }, when('createdAt')] },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      });
      if (!fill) return false;
      // … then an order list saved after it (the draft autosaves once voice has filled it in).
      return found(db.orderForm.findFirst({ where: { organizationId: auth.orgId, site: sites, updatedAt: { gte: fill.createdAt } }, select }));
    })(),
    bols ? found(db.billOfLading.findFirst({ where: { AND: [bols, { direction: 'OUTBOUND', title: { not: null } }, when('createdAt')] }, select })) : no,
    found(db.purchaseOrder.findFirst({ where: { AND: [pos, { shipDirect: true }, sent] }, select })),
    found(db.purchaseOrder.findFirst({ where: { AND: [pos, { deliverToYardId: { not: null } }, sent] }, select })),
    can(auth, 'yard:view') ? found(db.yardReceipt.findFirst({ where: { AND: [await yardReceiptWhere(auth), { returnBolId: null }, when('receivedAt')] }, select })) : no,
    bols ? found(db.billOfLading.findFirst({ where: { AND: [bols, { direction: 'OUTBOUND', id: { notIn: directBolIds } }, when('issuedAt')] }, select })) : no,
    bols
      ? found(db.siteReceipt.findFirst({ where: { AND: [{ organizationId: auth.orgId, siteId: siteIds, site: { type: 'JOB' }, bol: { AND: [bols, { direction: 'OUTBOUND' }] } }, when('receivedAt')] }, select }))
      : no,
    can(auth, 'yard:view') ? found(db.orderLine.findFirst({ where: { AND: [{ organizationId: auth.orgId, siteId: siteIds }, when('yardCheckedAt')] }, select })) : no,
    found(db.apInvoice.findFirst({ where: { AND: [invoices, { OR: [when('approvedAt'), { approvals: { some: { AND: [{ decision: 'APPROVED' }, when('decidedAt')] } } }] }] }, select })),
    (async () => {
      const rejected = await db.apInvoice.findMany({ where: { AND: [invoices, when('rejectedAt')] }, select, take: 50 });
      if (!rejected.length) return false;
      const letter = await db.emailOutbox.findFirst({ where: { AND: [{ organizationId: auth.orgId, templateKey: 'AP_REJECTION', relatedType: 'ap_invoice', relatedId: { in: rejected.map((r) => r.id) } }, when('createdAt')] }, select });
      return letter !== null;
    })(),
    old.order,
    old.po,
    old.send,
    old.invoice,
  ]);
  return { placeOrder, voiceOrder, loadBoard, poShip: poShip || send, poYard: poYard || po, yard, ship, site, stockCheck, approve: approve || invoice, reject, orderSheet: order };
}
