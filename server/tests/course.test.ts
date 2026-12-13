import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { COURSE_STEP_KEYS, emptyDraftRow, type CourseStepKey } from '@supplyline/core/models';
import type { AuthContext } from '../src/lib/auth';
import { hashSecret, randomToken } from '../src/lib/crypto';
import { db } from '../src/lib/db';
import { env } from '../src/lib/env';
import { resetRateLimits } from '../src/lib/rate-limit';
import { receiveInvoice } from '../src/services/ap';
import { availableLots, createBol, getBol, issueBol, receiveBol } from '../src/services/bols';
import { getCourse } from '../src/services/course';
import { listOutbox, sendOutbox } from '../src/services/mail';
import { createDraft, saveDraft, submitOrder } from '../src/services/orders';
import { assignPo } from '../src/services/procurement';
import { createPo, issuePo, sendPoToVendor } from '../src/services/purchasing';
import { syncShippingLocation } from '../src/services/sites';
import { createReceipt } from '../src/services/yard';
import { makeOrg, makeUser, uid } from './helpers';

// env() is read once and cached: flip the sandbox switch on the cached settings (restored after).
const setSandbox = (on: boolean) => {
  env().SANDBOX_MODE = on ? 'on' : 'off';
};
beforeAll(() => setSandbox(true));
afterAll(async () => {
  setSandbox(false);
  await db.$disconnect();
});
beforeEach(() => resetRateLimits());

const pdf = () => new File([new Uint8Array([37, 80, 68, 70, 45, Math.floor(Math.random() * 255), Math.floor(Math.random() * 255)])], 'invoice.pdf', { type: 'application/pdf' });
const locOf = async (siteId: string) => (await db.shippingLocation.findFirstOrThrow({ where: { siteId } })).id;
const doneKeys = async (auth: AuthContext) => (await getCourse(auth)).steps.filter((s) => s.done).map((s) => s.key);
const firstSteps = (n: number): CourseStepKey[] => COURSE_STEP_KEYS.slice(0, n);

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

async function setup() {
  const o = await makeOrg();
  const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
  const { auth: site } = await makeUser(o.org.id, ['SITE'], o.a.id, [o.jobA.id]);
  const { auth: buyer } = await makeUser(o.org.id, ['PROCUREMENT'], o.a.id);
  const { auth: yardUser } = await makeUser(o.org.id, ['YARD'], o.a.id, [o.yard.id]);
  const { auth: otherBuyer } = await makeUser(o.org.id, ['PROCUREMENT'], o.b.id);
  return { ...o, admin, site, buyer, yardUser, otherBuyer };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** The seven course steps, done for real through the services, one at a time. */
function flow(s: Setup, on: { siteUser: AuthContext; jobId: string } = { siteUser: s.site, jobId: s.jobA.id }) {
  const st: { orderId?: string; lineId?: string; poId?: string; bolId?: string } = {};
  const actions: Record<CourseStepKey, () => Promise<unknown>> = {
    order: async () => {
      const { id } = await createDraft(on.siteUser, on.jobId);
      await saveDraft(on.siteUser, id, { rows: [{ ...emptyDraftRow('TT'), description: '20M rebar', quantity: '10', uom: 'EA' }] });
      const order = (await submitOrder(on.siteUser, id)).order;
      st.orderId = order.id;
      st.lineId = order.lines[0]!.id;
    },
    po: async () => {
      const poNumber = `P-${uid()}`;
      await assignPo(s.buyer, st.orderId!, { poNumber, vendorName: 'Coastal Steel', lines: [{ lineId: st.lineId!, qty: 10, unitCost: 12.5 }] });
      st.poId = (await db.purchaseOrder.findFirstOrThrow({ where: { companyId: s.a.id, poNumber } })).id;
    },
    send: async () => {
      // No address on file for this vendor, so it waits in "Emails to review" until someone sends it.
      await sendPoToVendor(s.buyer, st.poId!);
      const held = (await listOutbox(s.buyer)).find((x) => x.relatedId === st.poId)!;
      await sendOutbox(s.buyer, held.id, { to: ['sales@example.com'], cc: [], subject: held.subject, body: held.body });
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
    invoice: async () => {
      await receiveInvoice(s.admin, s.a.id, pdf());
    },
  };
  return actions;
}

describe('guided course (sandbox)', () => {
  it('lists the seven steps, each with a link, none done in a new organization', async () => {
    const s = await setup();
    await backdate(s.org.id, 10 * 60_000);
    const c = await getCourse(s.admin);
    expect(c.steps.map((x) => x.key)).toEqual([...COURSE_STEP_KEYS]);
    expect(c.steps.every((x) => x.title && x.what && x.link.startsWith('/') && !x.done)).toBe(true);
    expect([c.doneCount, c.total, c.nextKey]).toEqual([0, 7, 'order']);
    expect(c.steps.find((x) => x.key === 'send')!.what).toMatch(/your own inbox/);
  });

  it('ticks off each step, in order, as the person does it', async () => {
    const s = await setup();
    await backdate(s.org.id, 10 * 60_000); // signed up 10 minutes ago; everything from now on is theirs
    const act = flow(s);
    for (const [i, key] of COURSE_STEP_KEYS.entries()) {
      expect(await doneKeys(s.admin)).toEqual(firstSteps(i));
      await act[key]();
      expect(await doneKeys(s.admin)).toEqual(firstSteps(i + 1));
      const c = await getCourse(s.admin);
      expect([c.doneCount, c.nextKey]).toEqual([i + 1, COURSE_STEP_KEYS[i + 1] ?? null]);
    }
    // Only what they can see: the other company's buyer sees none of it.
    expect(await doneKeys(s.otherBuyer)).toEqual([]);
    expect(await doneKeys(s.buyer)).toEqual([...COURSE_STEP_KEYS]);
  });

  it('sample data made when the organization was created never counts; the person acting on it does', async () => {
    const s = await setup();
    // Sample data, made straight away (within the first minute): the whole flow, plus an issued PO not sent yet.
    const sample = flow(s);
    for (const key of COURSE_STEP_KEYS) await sample[key]();
    const unsent = await issuePo(
      s.buyer,
      (await createPo(s.buyer, { companyId: s.a.id, poNumber: `S-${uid()}`, vendorName: 'Coastal Steel', siteId: s.jobA.id, deliverToYardId: s.yard.id, emailVendor: false, lines: [{ description: 'Splice plate', qty: 4, uom: 'EA', unitCost: 25 }] })).id,
    );
    expect((await db.purchaseOrder.findUniqueOrThrow({ where: { id: unsent.id } })).vendorSentAt).toBeNull();
    expect(await doneKeys(s.admin)).toEqual([]);

    // The person signs in 10 minutes later: still nothing done.
    await backdate(s.org.id, 10 * 60_000);
    expect(await doneKeys(s.admin)).toEqual([]);

    // Sending the sample PO is their own action, so it counts.
    await sendPoToVendor(s.buyer, unsent.id);
    const held = (await listOutbox(s.buyer)).find((x) => x.relatedId === unsent.id)!;
    await sendOutbox(s.buyer, held.id, { to: ['sales@example.com'], cc: [], subject: held.subject, body: held.body });
    expect(await doneKeys(s.admin)).toEqual(['send']);

    // So does an order they raise themselves.
    await flow(s).order();
    expect(await doneKeys(s.admin)).toEqual(['order', 'send']);
    expect((await getCourse(s.admin)).nextKey).toBe('po');
  });
});

describe('what counts, and for whom', () => {
  it('a BOL Bowron makes by itself for a ship-direct PO does not tick “ship”', async () => {
    const s = await setup();
    await backdate(s.org.id, 10 * 60_000);
    const draft = await createPo(s.buyer, { companyId: s.a.id, poNumber: `D-${uid()}`, vendorName: 'Coastal Steel', siteId: s.jobA.id, shipDirect: true, orderedDate: '2026-10-13', expectedDate: '2026-10-20', lines: [{ description: 'Culvert 600mm', qty: 4, uom: 'EA', unitCost: 300 }] });
    await issuePo(s.buyer, draft.id);
    const po = await db.purchaseOrder.findUniqueOrThrow({ where: { id: draft.id } });
    expect(po.directBolId).toBeTruthy();
    expect((await db.billOfLading.findUniqueOrThrow({ where: { id: po.directBolId! } })).issuedAt).toBeTruthy();
    expect(await doneKeys(s.admin)).toEqual(['po']);
  });

  it('a site person only sees steps for their own jobs, not another job’s PO and BOL in the same company', async () => {
    const s = await setup();
    await backdate(s.org.id, 10 * 60_000);
    const jobA2 = await db.site.create({ data: { organizationId: s.org.id, companyId: s.a.id, type: 'JOB', jobNumber: '2250', name: 'Job A2' } });
    await db.$transaction((tx) => syncShippingLocation(tx, jobA2.id));
    const { auth: site2 } = await makeUser(s.org.id, ['SITE'], s.a.id, [jobA2.id]);
    const act = flow(s, { siteUser: site2, jobId: jobA2.id });
    for (const key of COURSE_STEP_KEYS) await act[key]();
    expect(await doneKeys(s.admin)).toEqual([...COURSE_STEP_KEYS]);
    // On Job A only: none of it. (No PO / yard / AP access, and the BOL doesn't stop at Job A.)
    expect(await doneKeys(s.site)).toEqual([]);
    // On Job A2: their order, the BOL coming to their job, and receiving it.
    expect(await doneKeys(site2)).toEqual(['order', 'ship', 'site']);
  });

  it('the invoice step follows who may see the invoice', async () => {
    const s = await setup();
    await backdate(s.org.id, 10 * 60_000);
    const { auth: apClerk } = await makeUser(s.org.id, ['AP'], s.a.id);
    await receiveInvoice(apClerk, s.a.id, pdf());
    expect(await doneKeys(apClerk)).toEqual(['invoice']);
    expect(await doneKeys(s.yardUser)).toEqual([]);
    expect(await doneKeys(s.site)).toEqual([]);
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
      expect([body.total, body.doneCount, body.steps.length]).toEqual([7, 0, 7]);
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
    } finally {
      setSandbox(true);
    }
  });
});
