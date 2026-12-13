import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ACCOUNTING, emptyDraftRow, type InvoiceScanResult } from '@supplyline/core/models';
import { GET as signupInfoRoute, POST as signupRoute } from '../app/api/v1/sandbox/signup/route';
import { POST as trialsRoute } from '../app/api/v1/platform/trials/route';
import { GET as metaRoute } from '../app/api/v1/meta/route';
import { GET as meRoute } from '../app/api/v1/me/route';
import { db } from '../src/lib/db';
import { env } from '../src/lib/env';
import { resetRateLimits } from '../src/lib/rate-limit';
import { sendEmail } from '../src/integrations/email';
import { setClaudeForTests } from '../src/integrations/claude';
import { saveAiSettings } from '../src/services/ai';
import { receiveInvoice, saveAccountingSettings } from '../src/services/ap';
import { recordArPayment, saveArInvoice, saveCustomer, sendArInvoice } from '../src/services/accounting';
import { requestLoginCode, verifyLoginCode } from '../src/services/auth';
import { availableLots, createBol, getBol, issueBol, receiveBol } from '../src/services/bols';
import { createContact } from '../src/services/contacts';
import { createEquipment, setEquipmentPstForm } from '../src/services/equipment';
import { recordError } from '../src/services/errors';
import { saveUpload } from '../src/services/files';
import { buildMe } from '../src/services/me';
import { createMeeting } from '../src/services/meetings';
import { createDraft, saveDraft, submitOrder } from '../src/services/orders';
import { addCompliance, addRentalFile, createRental, deleteRental, todayLocal } from '../src/services/project';
import { createPo, issuePo } from '../src/services/purchasing';
import { cleanupExpiredSandboxTrials, createSandboxTrial, createTrialForSomeone, deleteOrganizationCompletely, NEW_TRIALS_PER_DAY, SIGNUPS_PER_IP_PER_HOUR } from '../src/services/sandbox';
import { createInvite } from '../src/services/users';
import { createReceipt, saveStockCheck } from '../src/services/yard';
import { client, makeOrg, makeUser, uid } from './helpers';

afterAll(() => db.$disconnect());
const setSandbox = (on: boolean) => {
  env().SANDBOX_MODE = on ? 'on' : 'off';
};
beforeEach(() => {
  resetRateLimits();
  setSandbox(true);
});
afterEach(() => {
  setSandbox(false);
  setClaudeForTests(null);
});

const json = (body: unknown, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.1`, ...headers },
  body: JSON.stringify(body),
});
const signup = (body: unknown, headers: Record<string, string> = {}) => signupRoute(new Request('http://x/api/v1/sandbox/signup', json(body, headers)), { params: Promise.resolve({}) });
const email = () => `trial-${uid()}@example.com`;
const pdf = (name = 'doc.pdf') => new File([new Uint8Array([37, 80, 68, 70, 45, ...Array.from({ length: 40 }, () => Math.floor(Math.random() * 255))])], name, { type: 'application/pdf' });
const png = () => new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, Math.floor(Math.random() * 255)])], 'logo.png', { type: 'image/png' });

async function signIn(address: string) {
  const { devCode } = await requestLoginCode(address, client);
  return verifyLoginCode(address, devCode!, client);
}

describe('sandbox switch off (the live site)', () => {
  it('every new endpoint answers 404 and meta says it is not the sandbox', async () => {
    setSandbox(false);
    const e = email();
    const res = await signup({ name: 'Pat Prospect', email: e });
    expect(res.status).toBe(404);
    expect(await db.user.findUnique({ where: { email: e } })).toBeNull();
    expect((await signupInfoRoute(new Request('http://x/api/v1/sandbox/signup'), { params: Promise.resolve({}) })).status).toBe(404);
    // 404 even without signing in, so the route can't be told apart from one that doesn't exist.
    expect((await trialsRoute(new Request('http://x/api/v1/platform/trials', json({ name: 'X', email: e })), { params: Promise.resolve({}) })).status).toBe(404);
    const meta = await (await metaRoute(new Request('http://x/api/v1/meta'), { params: Promise.resolve({}) })).json();
    expect(meta.sandbox).toBe(false);
    await expect(createSandboxTrial({ name: 'X', email: e }, 'signup')).rejects.toMatchObject({ status: 404 });
    // The cleanup never deletes anything on the live site.
    const o = await makeOrg();
    await db.organization.update({ where: { id: o.org.id }, data: { trialEndsAt: new Date(Date.now() - 86_400_000), settings: { sandboxTrial: true } } });
    expect(await cleanupExpiredSandboxTrials()).toEqual({ deleted: [], failed: [] });
    expect(await db.organization.findUnique({ where: { id: o.org.id } })).not.toBeNull();
  });
});

describe('trial sign-up', () => {
  it('makes a trial organization with made-up companies, a yard, jobs and suppliers, and emails a sign-in code', async () => {
    const meta = await (await metaRoute(new Request('http://x/api/v1/meta'), { params: Promise.resolve({}) })).json();
    expect(meta.sandbox).toBe(true);
    expect(await (await signupInfoRoute(new Request('http://x/api/v1/sandbox/signup'), { params: Promise.resolve({}) })).json()).toEqual({ trialDays: 7 });
    const e = email();
    const res = await signup({ name: 'Pat Prospect', email: e.toUpperCase(), companyName: 'Prospect Paving' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);

    const user = await db.user.findUniqueOrThrow({ where: { email: e }, include: { organization: true } });
    expect(user).toMatchObject({ name: 'Pat Prospect', roles: ['ADMIN'], isPlatformOwner: false, active: true });
    const org = user.organization;
    expect(org).toMatchObject({ name: 'Prospect Paving', plan: 'TRIAL', status: 'ACTIVE' });
    expect(org.settings).toMatchObject({ sandboxTrial: true, trialSource: 'signup' });
    const days = (org.trialEndsAt!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);

    const companies = await db.company.findMany({ where: { organizationId: org.id }, orderBy: { code: 'asc' } });
    expect(companies.map((c) => c.name)).toEqual(['Cedar Ridge Piling Ltd.', 'North Shore Earthworks Inc.', 'Summit Valley Paving Co.']);
    const sites = await db.site.findMany({ where: { organizationId: org.id } });
    expect(sites.filter((s) => s.type === 'YARD')).toHaveLength(1);
    expect(sites.filter((s) => s.type === 'JOB').length).toBeGreaterThanOrEqual(3);
    expect(await db.shippingLocation.count({ where: { organizationId: org.id } })).toBe(sites.length);
    const contacts = await db.contact.findMany({ where: { organizationId: org.id } });
    expect(contacts.filter((c) => c.type === 'VENDOR').length).toBeGreaterThanOrEqual(3);
    expect(contacts.every((c) => c.email?.endsWith('@example.com'))).toBe(true);
    expect(await db.vendor.count({ where: { company: { organizationId: org.id } } })).toBeGreaterThanOrEqual(3);
    // Order and yard emails for the made-up companies go to the person trying Bowron only.
    const recipients = await db.companyEmailRecipient.findMany({ where: { company: { organizationId: org.id } } });
    expect(new Set(recipients.map((r) => r.email))).toEqual(new Set([e]));

    // The sign-in code went out, and it works.
    expect(await db.loginCode.count({ where: { email: e } })).toBe(1);
    expect(await db.emailOutbox.count({ where: { to: { has: e }, relatedType: 'login' } })).toBe(1);
    const session = await verifyLoginCode(e, body.devCode, client);
    expect(session.me.organization.id).toBe(org.id);
    expect(session.me.billingNotice).toBe('Trial: 7 days left.');
  });

  it('only sends a code when the email already has an account, and answers the same way', async () => {
    const o = await makeOrg();
    const { user } = await makeUser(o.org.id, ['SITE'], o.a.id);
    const before = await db.organization.count();
    const res = await signup({ name: 'Someone Else', email: user.email, companyName: 'Takeover Inc.' });
    expect(res.status).toBe(200);
    expect(Object.keys(await res.json()).filter((k) => k !== 'devCode')).toEqual(['ok']);
    expect(await db.organization.count()).toBe(before);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).organizationId).toBe(o.org.id);
    expect(await db.loginCode.count({ where: { email: user.email } })).toBe(1);
  });

  it('checks the form and limits sign-ups per address and per day', async () => {
    const bad = await signup({ name: '', email: 'not-an-email' });
    expect(bad.status).toBe(400);
    const ip = { 'x-forwarded-for': '203.0.113.9' };
    for (let i = 0; i < SIGNUPS_PER_IP_PER_HOUR; i++) expect((await signup({ name: 'Rate Test', email: email() }, ip)).status).toBe(200);
    const blocked = await signup({ name: 'Rate Test', email: email() }, ip);
    expect(blocked.status).toBe(429);
    // The whole sandbox: no more than NEW_TRIALS_PER_DAY new trials a day.
    resetRateLimits();
    const { rateLimit } = await import('../src/lib/rate-limit');
    for (let i = 0; i < NEW_TRIALS_PER_DAY; i++) rateLimit('sandbox-signup:all', NEW_TRIALS_PER_DAY, 86_400_000);
    const e = email();
    const capped = await signup({ name: 'Too Late', email: e });
    expect(capped.status).toBe(429);
    expect((await capped.json()).error.message).toMatch(/try again tomorrow/);
    expect(await db.user.findUnique({ where: { email: e } })).toBeNull();
  });

  it('two sign-ups for the same new email at the same moment make one trial', async () => {
    const e = email();
    const before = await db.organization.count();
    const [a, b] = await Promise.all([createSandboxTrial({ name: 'Twin', email: e }, 'signup'), createSandboxTrial({ name: 'Twin', email: e }, 'signup')]);
    expect([a.created, b.created].filter(Boolean)).toHaveLength(1);
    expect(await db.organization.count()).toBe(before + 1);
  });
});

describe('trials made by the platform owner', () => {
  it('the platform owner can start a trial for someone; nobody else can', async () => {
    const o = await makeOrg();
    const { auth: owner } = await makeUser(o.org.id, ['ADMIN'], null, [], { owner: true });
    const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
    const e = email();
    await expect(createTrialForSomeone(admin, { name: 'Jo Lead', email: e })).rejects.toMatchObject({ status: 403 });
    const { id } = await createTrialForSomeone(owner, { name: 'Jo Lead', email: e, companyName: 'Lead Construction' });
    const org = await db.organization.findUniqueOrThrow({ where: { id } });
    expect(org).toMatchObject({ name: 'Lead Construction', plan: 'TRIAL', settings: { sandboxTrial: true, trialSource: 'platform' } });
    expect(await db.user.findUniqueOrThrow({ where: { email: e } })).toMatchObject({ organizationId: id, roles: ['ADMIN'], isPlatformOwner: false });
    const mail = await db.emailOutbox.findFirstOrThrow({ where: { to: { has: e }, relatedType: 'sandbox_trial' } });
    expect(mail.bodyText).toMatch(/7-day Bowron trial/);
    await expect(createTrialForSomeone(owner, { name: 'Jo Lead', email: e })).rejects.toThrow(/already has access/);
    setSandbox(false);
    await expect(createTrialForSomeone(owner, { name: 'New', email: email() })).rejects.toMatchObject({ status: 404 });
  });
});

describe('trial expiry', () => {
  it('stops sign-in and the API with a clear message once the trial has ended', async () => {
    const e = email();
    const t = await createSandboxTrial({ name: 'Expiring Ed', email: e }, 'signup');
    if (!t.created) throw new Error('expected a new trial');
    const { token } = await signIn(e);
    const me = () => meRoute(new Request('http://x/api/v1/me', { headers: { authorization: `Bearer ${token}` } }), { params: Promise.resolve({}) });
    expect((await me()).status).toBe(200);

    await db.organization.update({ where: { id: t.organizationId }, data: { trialEndsAt: new Date(Date.now() - 60_000) } });
    const res = await me();
    expect(res.status).toBe(401);
    expect((await res.json()).error.message).toMatch(/trial has ended/);
    await expect(signIn(e)).rejects.toThrow(/trial has ended/);
    // Ordinary organizations with a past trial date are not affected (that's billing's job).
    const o = await makeOrg();
    await db.organization.update({ where: { id: o.org.id }, data: { trialEndsAt: new Date(Date.now() - 2 * 86_400_000) } });
    const { user } = await makeUser(o.org.id, ['ADMIN'], null);
    await expect(signIn(user.email)).resolves.toBeTruthy();
    expect((await buildMe(user.id)).billingNotice).toMatch(/has ended/);
  });
});

// ───────────────────────── Deleting an organization completely ─────────────────────────

/** Fill a trial with the kinds of records people make while trying Bowron. */
async function populate(orgId: string, adminEmail: string) {
  const companies = await db.company.findMany({ where: { organizationId: orgId }, orderBy: { code: 'asc' } });
  const a = companies[0]!;
  const yard = await db.site.findFirstOrThrow({ where: { organizationId: orgId, type: 'YARD' } });
  const job = await db.site.findFirstOrThrow({ where: { organizationId: orgId, type: 'JOB', companyId: a.id }, orderBy: { jobNumber: 'asc' } });
  const loc = async (siteId: string) => (await db.shippingLocation.findFirstOrThrow({ where: { siteId } })).id;
  const adminUser = await db.user.findUniqueOrThrow({ where: { email: adminEmail } });
  const admin = { sessionId: 'test', userId: adminUser.id, orgId, companyId: null, email: adminUser.email, name: adminUser.name, roles: ['ADMIN' as const], isPlatformOwner: false, clientApp: 'test', clientVersion: '0' };
  const { auth: site } = await makeUser(orgId, ['SITE'], a.id, [job.id]);
  const { auth: yardUser } = await makeUser(orgId, ['YARD'], a.id, [yard.id]);
  const { auth: buyer } = await makeUser(orgId, ['PROCUREMENT'], a.id);
  const { auth: ap } = await makeUser(orgId, ['AP'], a.id);

  // Sessions, identities and sign-in codes.
  await signIn(adminEmail);
  await signIn(site.email);

  // An order list, checked at the yard, shipped on a BOL and received on site.
  const { id: draftId } = await createDraft(site, job.id);
  await saveDraft(site, draftId, { rows: [{ ...emptyDraftRow('PP'), description: '20M rebar', quantity: '10', uom: 'EA' }, { ...emptyDraftRow('PP'), description: 'Tie wire', quantity: '5', uom: 'ROLL' }] });
  const order = (await submitOrder(site, draftId)).order;
  await saveStockCheck(yardUser, order.id, { yardId: yard.id, lines: order.lines.map((l) => ({ lineId: l.id, qtyAvailable: Number(l.quantity) })) });
  const lots = await availableLots(yardUser, await loc(yard.id));
  const bol = await createBol(yardUser, {
    companyId: a.id,
    driverName: 'Sam',
    stops: [
      { key: 'p', kind: 'PICKUP', locationId: await loc(yard.id) },
      { key: 'd', kind: 'DROP', locationId: await loc(job.id) },
    ],
    lines: lots.map((l) => ({ lotId: l.lotId, qty: l.qtyAvailable, pickupKey: 'p', dropKey: 'd' })),
  });
  await issueBol(yardUser, bol.id);
  const b = await getBol(site, bol.id);
  await receiveBol(site, bol.id, { stopId: b.stops[1]!.id, lines: b.lines.map((l) => ({ bolLineId: l.id, qtyReceived: l.qty, damaged: false })) });

  // A PO to the yard, received there; a ship-direct PO (makes its own BOL).
  const po = await issuePo(buyer, (await createPo(buyer, { companyId: a.id, poNumber: `P-${uid()}`, vendorName: 'Fraser Valley Steel Supply', siteId: job.id, deliverToYardId: yard.id, lines: [{ description: 'Pipe pile 324mm', qty: 10, uom: 'EA', unitCost: 100, costCode: '300' }] })).id);
  const poLine = await db.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po.id } });
  await createReceipt(yardUser, { yardId: yard.id, purchaseOrderId: po.id, lines: [{ poLineId: poLine.id, qtyReceived: 10, problem: false }] });
  await issuePo(buyer, (await createPo(buyer, { companyId: a.id, poNumber: `P-${uid()}`, vendorName: 'Cascade Aggregates', siteId: job.id, shipDirect: true, orderedDate: todayLocal(), expectedDate: todayLocal(), lines: [{ description: '3/4 clear gravel', qty: 40, uom: 'T', unitCost: 30 }] })).id);

  // A supplier invoice (read by "AI"), and a customer invoice with a payment.
  await saveAiSettings(admin, { enabled: true, model: 'claude-sonnet-5-5', apiKey: 'sk-ant-api03-test-key-abcdefghijklmnopqrstuvwxyz1234', monthlyCapCad: null, usdToCad: 1.37, priceInputUsdPerM: 3, priceOutputUsdPerM: 15, sttProvider: 'none' });
  await saveAccountingSettings(admin, a.id, { ...DEFAULT_ACCOUNTING });
  const said: InvoiceScanResult = { documentType: 'INVOICE', refInvoiceNumber: null, vendorName: 'Fraser Valley Steel Supply', invoiceNumber: `INV-${uid()}`, invoiceDate: todayLocal(), dueDate: null, poNumber: po.poNumber, subtotal: 1000, gst: 50, pst: 70, total: 1120, lines: [{ description: 'Pipe pile 324mm', qty: 10, uom: 'EA', unitPrice: 100, amount: 1000 }] };
  setClaudeForTests(async () => ({ input: said, inputTokens: 500, outputTokens: 200 }));
  await receiveInvoice(ap, a.id, pdf('invoice.pdf'));
  const { id: customerId } = await saveCustomer(ap, null, { companyId: a.id, name: 'City of Example', email: 'ap@example.com', termsDays: 30 });
  const ar = await saveArInvoice(ap, null, { companyId: a.id, customerId, siteId: job.id, invoiceNumber: `A-${uid()}`, invoiceDate: todayLocal(), dueDate: todayLocal(), gstRate: 0.05, pstRate: 0, lines: [{ description: 'Progress 1', qty: 1, uom: 'LS', unitPrice: 1000 }] });
  await sendArInvoice(ap, ar.id, { email: true }); // held for review: an email in the outbox with a PDF attached
  await recordArPayment(ap, ar.id, { paidOn: todayLocal(), amount: 500 });

  // Equipment with a PST form, a rental with a file (site → file → rental → site loop), a deleted rental, a meeting.
  const unit = await createEquipment(admin, { companyId: a.id, unitNumber: `EX-${uid().slice(0, 4)}`, description: '320 excavator' });
  await setEquipmentPstForm(admin, unit.id, pdf('pst.pdf'));
  const rentalCo = await createContact(admin, { type: 'RENTAL', name: 'Desk', businessName: 'Big Rentals', email: 'desk@example.com' } as never);
  const rental = await createRental(site, job.id, { contactId: rentalCo.id, description: 'Light tower', onRentDate: todayLocal(), expectedOffDate: todayLocal() });
  await addRentalFile(site, rental.id, pdf('rental.pdf'));
  const gone = await createRental(site, job.id, { contactId: rentalCo.id, description: 'Generator', onRentDate: todayLocal(), expectedOffDate: todayLocal() });
  await deleteRental(site, gone.id);
  await addCompliance(admin, rentalCo.id, { kind: 'WCB', reference: '123', expiresOn: todayLocal() }, pdf('wcb.pdf'));
  await createMeeting(admin, { companyId: a.id, siteId: job.id, title: 'Weekly site meeting', attendees: [] });

  // A logo (company → file) and the job's PST form (site → file).
  const logo = await saveUpload({ organizationId: orgId, companyId: a.id, uploadedById: adminUser.id, kind: 'LOGO', file: png(), maxBytes: 1_000_000, imagesOnly: true });
  await db.company.update({ where: { id: a.id }, data: { logoFileId: logo.id } });
  const pst = await saveUpload({ organizationId: orgId, companyId: a.id, uploadedById: adminUser.id, kind: 'PST_EXEMPTION', file: pdf('job-pst.pdf'), maxBytes: 1_000_000 });
  await db.site.update({ where: { id: job.id }, data: { pstExemptionFileId: pst.id } });

  // An invite, an email in the outbox, an error and a notification (the audit trail fills itself).
  await createInvite(admin, { email: `invitee-${uid()}@example.com`, name: 'Ivy Invitee', companyId: a.id, roles: ['SITE'], siteIds: [job.id] });
  await sendEmail({ fromName: 'Bowron', to: ['someone@example.com'], subject: 'Hello', text: 'Hi' }, { organizationId: orgId, companyId: a.id });
  await recordError({ source: 'CLIENT', message: `Trial crash ${uid()}`, organizationId: orgId, userId: adminUser.id });
  await db.notification.create({ data: { userId: site.userId, type: 'TEST', title: 'Hello', body: 'Test' } });
}

const q = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** Every table and column, from the database itself. */
async function catalog() {
  const rows = await db.$queryRawUnsafe<{ table: string; column: string; type: string }[]>(
    `SELECT table_name AS "table", column_name AS "column", data_type AS "type" FROM information_schema.columns WHERE table_schema = current_schema() AND table_name <> '_prisma_migrations'`,
  );
  const tables = new Map<string, Map<string, string>>();
  for (const r of rows) tables.set(r.table, (tables.get(r.table) ?? new Map()).set(r.column, r.type));
  return tables;
}

async function tableCounts(tables: Map<string, Map<string, string>>) {
  const out: Record<string, number> = {};
  for (const t of tables.keys()) out[t] = (await db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${q(t)}`))[0]!.n;
  return out;
}

/** Rows that belong to an organization: every table with organizationId, plus child tables reached through their parents. */
async function orgFootprint(orgId: string, tables: Map<string, Map<string, string>>) {
  const out: Record<string, number> = {};
  for (const [t, cols] of tables) if (cols.has('organizationId')) out[t] = (await db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${q(t)} WHERE "organizationId" = $1`, orgId))[0]!.n;
  out['OrderLine via form'] = await db.orderLine.count({ where: { orderForm: { organizationId: orgId } } });
  out.BOLLine = await db.bOLLine.count({ where: { bol: { organizationId: orgId } } });
  out.BolStop = await db.bolStop.count({ where: { bol: { organizationId: orgId } } });
  out.PurchaseOrderLine = await db.purchaseOrderLine.count({ where: { purchaseOrder: { organizationId: orgId } } });
  out.YardReceiptLine = await db.yardReceiptLine.count({ where: { yardReceipt: { organizationId: orgId } } });
  out.SiteReceiptLine = await db.siteReceiptLine.count({ where: { siteReceipt: { organizationId: orgId } } });
  out.SiteMembership = await db.siteMembership.count({ where: { site: { organizationId: orgId } } });
  out.YardCompany = await db.yardCompany.count({ where: { yard: { organizationId: orgId } } });
  out.Session = await db.session.count({ where: { user: { organizationId: orgId } } });
  out.AuthIdentity = await db.authIdentity.count({ where: { user: { organizationId: orgId } } });
  out.Vendor = await db.vendor.count({ where: { company: { organizationId: orgId } } });
  out.CompanyEmailRecipient = await db.companyEmailRecipient.count({ where: { company: { organizationId: orgId } } });
  out.ApInvoiceLine = await db.apInvoiceLine.count({ where: { invoice: { organizationId: orgId } } });
  out.ApApproval = await db.apApproval.count({ where: { invoice: { organizationId: orgId } } });
  out.ArInvoiceLine = await db.arInvoiceLine.count({ where: { invoice: { organizationId: orgId } } });
  out.ArPayment = await db.arPayment.count({ where: { invoice: { organizationId: orgId } } });
  out.SiteInventoryItem = await db.siteInventoryItem.count({ where: { site: { organizationId: orgId } } });
  out.EquipmentMovement = await db.equipmentMovement.count({ where: { equipment: { organizationId: orgId } } });
  return out;
}

describe('deleting an organization completely', () => {
  it('removes every row of the trial (and its stored files), and nothing of anyone else', async () => {
    const keepEmail = email();
    const goEmail = email();
    const keep = await createSandboxTrial({ name: 'Kim Keep', email: keepEmail, companyName: 'Keeper Co' }, 'signup');
    const go = await createSandboxTrial({ name: 'Gus Gone', email: goEmail, companyName: 'Goner Co' }, 'signup');
    if (!keep.created || !go.created) throw new Error('expected new trials');
    await populate(keep.organizationId, keepEmail);
    await populate(go.organizationId, goEmail);
    const tables = await catalog();

    // Sanity: the trial really has the records this test is about.
    const goBefore = await orgFootprint(go.organizationId, tables);
    for (const t of ['OrderForm', 'OrderLine', 'PurchaseOrder', 'BillOfLading', 'YardReceipt', 'SiteReceipt', 'YardInventoryItem', 'ApInvoice', 'ArInvoice', 'EmailOutbox', 'AuditLog', 'FileAsset', 'Rental', 'Equipment', 'Meeting', 'Invite', 'DeletedRecord', 'ComplianceRecord', 'Contact', 'ShippingLocation'])
      expect(goBefore[t], t).toBeGreaterThan(0);
    for (const t of ['BOLLine', 'BolStop', 'PurchaseOrderLine', 'YardReceiptLine', 'SiteReceiptLine', 'SiteMembership', 'YardCompany', 'Session', 'AuthIdentity', 'Vendor', 'ApInvoiceLine', 'ArPayment', 'SiteInventoryItem'])
      expect(goBefore[t], t).toBeGreaterThan(0);

    // Every id (text) the trial owns, gathered from the catalogue: all rows of every table with organizationId.
    const goIds = new Set<string>([go.organizationId]);
    for (const [t, cols] of tables) {
      if (!cols.has('organizationId') || cols.get('id') !== 'text') continue;
      for (const r of await db.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM ${q(t)} WHERE "organizationId" = $1`, go.organizationId)) goIds.add(r.id);
    }
    const goUsers = await db.user.findMany({ where: { organizationId: go.organizationId }, select: { id: true, email: true } });
    const goCompanies = await db.company.findMany({ where: { organizationId: go.organizationId }, select: { id: true } });
    const goSites = await db.site.findMany({ where: { organizationId: go.organizationId }, select: { id: true } });
    const goFiles = await db.fileAsset.findMany({ where: { organizationId: go.organizationId, provider: 'LOCAL' }, select: { storageKey: true } });
    expect(goFiles.length).toBeGreaterThan(3);
    const stored = (key: string) => existsSync(path.resolve(process.cwd(), '.storage', key));
    expect(goFiles.every((f) => stored(f.storageKey))).toBe(true);
    expect(await db.counter.count({ where: { key: { in: goCompanies.map((c) => `order:${c.id}`) } } })).toBeGreaterThan(0);

    const keepBefore = await orgFootprint(keep.organizationId, tables);
    const countsBefore = await tableCounts(tables);

    const report = await deleteOrganizationCompletely(go.organizationId);

    // 1. Catalog check: no table with an organizationId column has a row for the deleted org.
    for (const [t, cols] of tables) {
      if (!cols.has('organizationId')) continue;
      const n = (await db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${q(t)} WHERE "organizationId" = $1`, go.organizationId))[0]!.n;
      expect(n, `${t} still has rows for the deleted organization`).toBe(0);
    }
    // 2. Catalog check: no text column (or text array) anywhere still holds any of its ids.
    const ids = [...goIds];
    for (const [t, cols] of tables) {
      for (const [c, type] of cols) {
        let n = 0;
        if (type === 'text') n = (await db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${q(t)} WHERE ${q(c)} = ANY($1::text[])`, ids))[0]!.n;
        else if (type === 'ARRAY') n = (await db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${q(t)} WHERE ${q(c)}::text[] && $1::text[]`, ids))[0]!.n;
        else continue;
        expect(n, `${t}.${c} still points at the deleted organization`).toBe(0);
      }
    }
    // 3. Spot checks on child tables and things keyed by email / id text.
    const after = await orgFootprint(go.organizationId, tables);
    expect(Object.entries(after).filter(([, n]) => n > 0)).toEqual([]);
    expect(await db.session.count({ where: { userId: { in: goUsers.map((u) => u.id) } } })).toBe(0);
    expect(await db.siteMembership.count({ where: { siteId: { in: goSites.map((s) => s.id) } } })).toBe(0);
    expect(await db.loginCode.count({ where: { email: { in: goUsers.map((u) => u.email) } } })).toBe(0);
    expect(await db.counter.count({ where: { OR: [...goCompanies, ...goSites].map((x) => ({ key: { endsWith: `:${x.id}` } })) } })).toBe(0);
    expect(goFiles.some((f) => stored(f.storageKey))).toBe(false);
    expect(await db.organization.findUnique({ where: { id: go.organizationId } })).toBeNull();

    // 4. The other organization is untouched, and nothing was deleted that the report doesn't account for.
    expect(await orgFootprint(keep.organizationId, tables)).toEqual(keepBefore);
    const countsAfter = await tableCounts(tables);
    for (const t of tables.keys()) expect(countsBefore[t]! - countsAfter[t]!, `rows removed from ${t}`).toBe(report[t] ?? 0);
    expect(await db.user.count({ where: { email: keepEmail } })).toBe(1);
    // The people of the deleted trial can sign up again.
    expect((await createSandboxTrial({ name: 'Gus Again', email: goEmail }, 'signup')).created).toBe(true);
  });

  it('refuses (and changes nothing) when another organization points into it', async () => {
    const e = email();
    const t = await createSandboxTrial({ name: 'Linked Lou', email: e }, 'signup');
    if (!t.created) throw new Error('expected a new trial');
    const other = await makeOrg();
    const trialUser = await db.user.findUniqueOrThrow({ where: { email: e } });
    // Another organization's invite names someone from the trial as the inviter.
    await db.invite.create({ data: { organizationId: other.org.id, email: `x-${uid()}@example.com`, roles: ['SITE'], siteIds: [], invitedById: trialUser.id, expiresAt: new Date(Date.now() + 86_400_000) } });
    await expect(deleteOrganizationCompletely(t.organizationId)).rejects.toThrow(/outside this organization/);
    expect(await db.organization.findUnique({ where: { id: t.organizationId } })).not.toBeNull();
    expect(await db.company.count({ where: { organizationId: t.organizationId } })).toBe(3);
    // Nor will it delete the platform owner's organization.
    const { user: owner } = await makeUser(other.org.id, ['ADMIN'], null, [], { owner: true });
    await expect(deleteOrganizationCompletely(owner.organizationId)).rejects.toThrow(/platform owner/);
  });

  it('the daily cleanup deletes expired sandbox trials only', async () => {
    const expired = await createSandboxTrial({ name: 'Old Trial', email: email() }, 'signup');
    const current = await createSandboxTrial({ name: 'New Trial', email: email() }, 'platform');
    if (!expired.created || !current.created) throw new Error('expected new trials');
    await db.organization.update({ where: { id: expired.organizationId }, data: { trialEndsAt: new Date(Date.now() - 1000) } });
    // An ordinary customer whose trial date has passed is never deleted.
    const customer = await makeOrg();
    await db.organization.update({ where: { id: customer.org.id }, data: { plan: 'TRIAL', trialEndsAt: new Date(Date.now() - 86_400_000) } });

    const r = await cleanupExpiredSandboxTrials();
    expect(r.deleted).toContain(expired.organizationId);
    expect(r.deleted).not.toContain(current.organizationId);
    expect(r.deleted).not.toContain(customer.org.id);
    expect(await db.organization.findUnique({ where: { id: expired.organizationId } })).toBeNull();
    expect(await db.organization.findUnique({ where: { id: current.organizationId } })).not.toBeNull();
    expect(await db.organization.findUnique({ where: { id: customer.org.id } })).not.toBeNull();
  });
});
