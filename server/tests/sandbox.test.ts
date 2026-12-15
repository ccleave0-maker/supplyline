import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ACCOUNTING, DEFAULT_AI_MODEL, emptyDraftRow, type InvoiceScanResult } from '@supplyline/core/models';
import * as signupRoutes from '../app/api/v1/sandbox/signup/route';
import * as trialsRoutes from '../app/api/v1/platform/trials/route';
import { GET as signupInfoRoute, OPTIONS as signupOptions, POST as signupRoute } from '../app/api/v1/sandbox/signup/route';
import { OPTIONS as trialsOptions, POST as trialsRoute } from '../app/api/v1/platform/trials/route';
import { GET as metaRoute } from '../app/api/v1/meta/route';
import { GET as meRoute } from '../app/api/v1/me/route';
import { db } from '../src/lib/db';
import { env } from '../src/lib/env';
import { resetRateLimits } from '../src/lib/rate-limit';
import { sendEmail } from '../src/integrations/email';
import { setClaudeForTests } from '../src/integrations/claude';
import { aiStatus, getAiSettings, PLATFORM_AI_PRICES, saveAiSettings, voiceFill } from '../src/services/ai';
import { getCourse, VOICE_OFF_NOTE } from '../src/services/course';
import { trialAuth } from '../src/services/sandbox-sample';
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
import { createOrganization } from '../src/services/organizations';
import { createDraft, saveDraft, submitOrder } from '../src/services/orders';
import { addCompliance, addRentalFile, createRental, deleteRental, todayLocal } from '../src/services/project';
import { createPo, issuePo } from '../src/services/purchasing';
import {
  cleanupExpiredSandboxTrials,
  cleanupStalePendingSignups,
  completeSandboxSignup,
  hasPendingSignup,
  SIGNUP_EMAILS_PER_DAY,
  SIGNUPS_PER_EMAIL_PER_15_MIN,
  signupTrialsToday,
  TOO_MANY_SIGNUPS_MESSAGE,
  createSandboxTrial,
  createTrialForSomeone,
  deleteOrganizationCompletely,
  NEW_TRIALS_PER_DAY,
  pendingSignupKey,
  SIGNUPS_PER_IP_PER_HOUR,
  TRIALS_FULL_MESSAGE,
  TRIAL_AI_FALLBACK_CAP_CAD,
} from '../src/services/sandbox';
import { setSampleDataMode } from '../src/services/sandbox-sample';
import { createInvite } from '../src/services/users';
import { createReceipt, saveStockCheck } from '../src/services/yard';
import { client, makeOrg, makeUser, uid } from './helpers';

/** A random code of letters only, so error grouping (which turns digits into 0) keeps it unique. */
const letters = () => Array.from({ length: 12 }, () => 'abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 26)]).join('');

// New trials normally get their sample data in the background; these tests are about the trial
// itself, so they get none (sandbox-sample.test.ts covers the sample data).
setSampleDataMode('off');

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

// Every organization this file makes is deleted again at the end, so runs don't pile up in the shared test database.
const created = new Set<string>();
/** Sign-in help emails made by this file are removed at the end too (they count towards the sandbox's daily caps). */
const fileStarted = new Date();
async function trial(input: { name: string; email: string; companyName?: string }, source: 'signup' | 'platform' = 'signup') {
  const t = await createSandboxTrial(input, source);
  if (!t.created) throw new Error('expected a new trial');
  created.add(t.organizationId);
  return t;
}
async function org() {
  const o = await makeOrg();
  created.add(o.org.id);
  return o;
}
async function trackEmail(address: string) {
  const u = await db.user.findUnique({ where: { email: address } });
  if (u) created.add(u.organizationId);
  return u;
}
afterAll(async () => {
  const ids = [...created];
  await db.user.updateMany({ where: { organizationId: { in: ids }, isPlatformOwner: true }, data: { isPlatformOwner: false } });
  // One test links an ordinary organization into a trial, so retry what's left after a pass.
  let left = ids;
  for (let pass = 0; pass < 3 && left.length; pass++) {
    const next: string[] = [];
    for (const id of left) await deleteOrganizationCompletely(id).catch(() => next.push(id));
    left = next;
  }
  await db.platformSetting.deleteMany({ where: { OR: [{ key: { startsWith: 'sandbox-signup:trial-' } }, { key: { in: [...signedUp].map(pendingSignupKey) } }] } });
  await db.emailOutbox.deleteMany({ where: { relatedType: 'login_help', createdAt: { gte: fileStarted } } });
  await db.$disconnect();
  if (left.length) throw new Error(`Could not clean up ${left.length} test organization(s)`);
});

const ctx = { params: Promise.resolve({}) };
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.1`;
const json = (body: unknown, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': ip(), ...headers },
  body: JSON.stringify(body),
});
/** Every address sent to the sign-up endpoint (their sign-up requests are removed at the end). */
const signedUp = new Set<string>();
const signup = (body: unknown, headers: Record<string, string> = {}) => {
  const e = (body as { email?: unknown }).email;
  if (typeof e === 'string') signedUp.add(e.trim().toLowerCase());
  return signupRoute(new Request('http://x/api/v1/sandbox/signup', json(body, headers)), ctx);
};
const email = () => `trial-${uid()}@example.com`;
const pdf = (name = 'doc.pdf') => new File([new Uint8Array([37, 80, 68, 70, 45, ...Array.from({ length: 40 }, () => Math.floor(Math.random() * 255))])], name, { type: 'application/pdf' });
const png = () => new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, Math.floor(Math.random() * 255)])], 'logo.png', { type: 'image/png' });

async function signIn(address: string) {
  const { devCode } = await requestLoginCode(address, client);
  return verifyLoginCode(address, devCode!, client);
}

describe('sandbox switch off (the live site)', () => {
  it('every new endpoint answers 404 for every method, before sign-in or any rate limit', async () => {
    setSandbox(false);
    const e = email();
    // Far more calls than the public per-address limit (30 a minute): still 404, never 429.
    const same = { 'x-forwarded-for': '198.51.100.7' };
    for (let i = 0; i < 35; i++) expect((await signup({ name: 'Pat Prospect', email: e }, same)).status).toBe(404);
    expect(await db.user.findUnique({ where: { email: e } })).toBeNull();
    expect(await db.platformSetting.findUnique({ where: { key: pendingSignupKey(e) } })).toBeNull();
    expect((await signupInfoRoute(new Request('http://x/api/v1/sandbox/signup'), ctx)).status).toBe(404);
    const options = (url: string) => new Request(url, { method: 'OPTIONS', headers: { origin: 'http://localhost', 'access-control-request-method': 'POST' } });
    const so = await signupOptions(options('http://x/api/v1/sandbox/signup'), ctx);
    expect(so.status).toBe(404);
    expect(so.headers.get('access-control-allow-methods')).toBeNull();
    expect((await trialsOptions(options('http://x/api/v1/platform/trials'), ctx)).status).toBe(404);
    expect((await trialsRoute(new Request('http://x/api/v1/platform/trials', json({ name: 'X', email: e })), ctx)).status).toBe(404);
    const meta = await (await metaRoute(new Request('http://x/api/v1/meta'), ctx)).json();
    expect(meta.sandbox).toBe(false);
    await expect(createSandboxTrial({ name: 'X', email: e }, 'signup')).rejects.toMatchObject({ status: 404 });
    // The cleanup never deletes anything on the live site.
    const o = await org();
    await db.organization.update({ where: { id: o.org.id }, data: { trialEndsAt: new Date(Date.now() - 86_400_000), settings: { sandboxTrial: true } } });
    expect(await cleanupExpiredSandboxTrials({ onlyIds: [o.org.id] })).toEqual({ deleted: [], failed: [] });
    expect(await db.organization.findUnique({ where: { id: o.org.id } })).not.toBeNull();
  });

  it('every HTTP method answers 404 on both routes when off; unsupported methods answer 404 when on', async () => {
    const methods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;
    const call = (mod: Record<string, unknown>, m: (typeof methods)[number], url: string) => {
      const h = mod[m] as ((req: Request, c: typeof ctx) => Promise<Response>) | undefined;
      if (!h) throw new Error(`${url} doesn't export ${m}`);
      return h(new Request(url, { method: m, headers: { 'x-forwarded-for': ip(), 'content-type': 'application/json' }, ...(m === 'POST' || m === 'PUT' || m === 'PATCH' ? { body: '{}' } : {}) }), ctx);
    };
    const S = 'http://x/api/v1/sandbox/signup';
    const T = 'http://x/api/v1/platform/trials';
    setSandbox(false);
    for (const m of methods) {
      expect((await call(signupRoutes, m, S)).status, `signup ${m}`).toBe(404);
      expect((await call(trialsRoutes, m, T)).status, `trials ${m}`).toBe(404);
    }
    setSandbox(true);
    const on = async (mod: Record<string, unknown>, url: string) => Object.fromEntries(await Promise.all(methods.map(async (m) => [m, (await call(mod, m, url)).status])));
    expect(await on(signupRoutes, S)).toEqual({ GET: 200, HEAD: 404, POST: 400, PUT: 404, PATCH: 404, DELETE: 404, OPTIONS: 204 });
    expect(await on(trialsRoutes, T)).toEqual({ GET: 404, HEAD: 404, POST: 401, PUT: 404, PATCH: 404, DELETE: 404, OPTIONS: 204 });
  });

  it('request-code and verify-code behave exactly as before, even with a sandbox sign-up stored', async () => {
    setSandbox(false);
    // A stranger, even one with a (sandbox) sign-up record: nothing sent, nothing made.
    const stranger = email();
    await db.platformSetting.create({ data: { key: pendingSignupKey(stranger), value: { name: 'Sly', companyName: null, createdAt: new Date().toISOString() } } });
    expect(await requestLoginCode(stranger, client)).toStrictEqual({ ok: true });
    expect(await db.loginCode.count({ where: { email: stranger } })).toBe(0);
    expect(await db.emailOutbox.count({ where: { to: { has: stranger } } })).toBe(0);
    await db.loginCode.create({ data: { email: stranger, codeHash: (await import('../src/lib/crypto')).hashSecret(`${stranger}:123456`), expiresAt: new Date(Date.now() + 60_000) } });
    const orgsBefore = await db.organization.count();
    await expect(verifyLoginCode(stranger, '123456', client)).rejects.toThrow("This email hasn't been invited to Bowron. Ask your administrator for an invite.");
    expect(await db.organization.count()).toBe(orgsBefore);
    expect(await db.platformSetting.findUnique({ where: { key: pendingSignupKey(stranger) } })).not.toBeNull();
    // Someone with an account: the same code email as always, kept with the code masked.
    const o = await org();
    const { user } = await makeUser(o.org.id, ['SITE'], o.a.id);
    const r = await requestLoginCode(user.email, client);
    expect(Object.keys(r).sort()).toEqual(['devCode', 'ok']);
    const mail = await db.emailOutbox.findFirstOrThrow({ where: { to: { has: user.email } } });
    expect(mail).toMatchObject({
      organizationId: o.org.id,
      relatedType: 'login',
      status: 'SENT',
      to: [user.email],
      subject: 'Your Bowron sign-in code: ••••••',
      bodyText: `Your Bowron sign-in code is ••••••\n\nIt expires in 10 minutes. If you didn't try to sign in, you can ignore this email.`,
    });
    expect((await verifyLoginCode(user.email, r.devCode!, client)).me.user.id).toBe(user.id);
    // A deactivated account: nothing sent, as before.
    const { user: gone } = await makeUser(o.org.id, ['SITE'], o.a.id);
    await db.user.update({ where: { id: gone.id }, data: { active: false } });
    expect(await requestLoginCode(gone.email, client)).toStrictEqual({ ok: true });
    expect(await db.loginCode.count({ where: { email: gone.email } })).toBe(0);
    await db.platformSetting.deleteMany({ where: { key: pendingSignupKey(stranger) } });
  });
});

describe('trial sign-up', () => {
  it('a new code restarts the 30-minute window, keeping the name, so a late code still makes the trial', async () => {
    const e = email();
    const key = pendingSignupKey(e);
    expect((await signup({ name: 'Lou Late', email: e, companyName: 'Late Co' })).status).toBe(200);
    const age = async (minutes: number) => {
      const v = (await db.platformSetting.findUniqueOrThrow({ where: { key } })).value as Record<string, unknown>;
      await db.platformSetting.update({ where: { key }, data: { value: { ...v, createdAt: new Date(Date.now() - minutes * 60_000).toISOString() } } });
    };
    const pendingNow = async () => (await db.platformSetting.findUniqueOrThrow({ where: { key } })).value as { name: string; companyName: string | null; createdAt: string };

    // 25 minutes in, someone submits the form again with other details: the details stay, the window restarts.
    await age(25);
    expect((await signup({ name: 'Mallory', email: e, companyName: 'Other Co' })).status).toBe(200);
    let p = await pendingNow();
    expect([p.name, p.companyName]).toEqual(['Lou Late', 'Late Co']);
    expect(Date.now() - Date.parse(p.createdAt)).toBeLessThan(60_000);

    // 25 more minutes, then "Send a new code": the window restarts again.
    await age(25);
    const resent = await requestLoginCode(e, client);
    expect(resent.devCode).toBeTruthy();
    p = await pendingNow();
    expect(Date.now() - Date.parse(p.createdAt)).toBeLessThan(60_000);

    // The code is entered 6 minutes after it was sent: 56 minutes after the first request, but inside the restarted window.
    await age(6);
    await verifyLoginCode(e, resent.devCode!, client);
    const user = await trackEmail(e);
    expect(user).toMatchObject({ name: 'Lou Late', roles: ['ADMIN'] });
    expect((await db.organization.findUniqueOrThrow({ where: { id: user!.organizationId } })).name).toBe('Late Co');
  });

  it('makes nothing until the code is entered; then a trial with made-up companies, a yard, jobs and suppliers', async () => {
    const meta = await (await metaRoute(new Request('http://x/api/v1/meta'), ctx)).json();
    expect(meta.sandbox).toBe(true);
    expect(await (await signupInfoRoute(new Request('http://x/api/v1/sandbox/signup'), ctx)).json()).toEqual({ trialDays: 7 });
    const e = email();
    const orgsBefore = await db.organization.count();
    const res = await signup({ name: 'Pat Prospect', email: e.toUpperCase(), companyName: 'Prospect Paving' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);

    // Only the request and the code so far.
    expect(await db.user.findUnique({ where: { email: e } })).toBeNull();
    expect(await db.organization.count()).toBe(orgsBefore);
    expect((await db.platformSetting.findUniqueOrThrow({ where: { key: pendingSignupKey(e) } })).value).toMatchObject({ name: 'Pat Prospect', companyName: 'Prospect Paving' });
    expect(await db.loginCode.count({ where: { email: e } })).toBe(1);
    // The code email reaches them even though they have no account yet (the sandbox lets sign-up codes through).
    const mail = await db.emailOutbox.findFirstOrThrow({ where: { to: { has: e }, relatedType: 'login' } });
    expect(mail).toMatchObject({ status: 'SENT', organizationId: null, to: [e] });

    // A wrong code makes nothing.
    await expect(verifyLoginCode(e, body.devCode === '000000' ? '111111' : '000000', client)).rejects.toThrow(/isn't right/);
    expect(await db.user.findUnique({ where: { email: e } })).toBeNull();

    const session = await verifyLoginCode(e, body.devCode, client);
    const user = await trackEmail(e);
    expect(user).toMatchObject({ name: 'Pat Prospect', roles: ['ADMIN'], isPlatformOwner: false, active: true });
    expect(session.me.organization.id).toBe(user!.organizationId);
    expect(session.me.billingNotice).toBe('Trial: 7 days left.');
    expect(await db.platformSetting.findUnique({ where: { key: pendingSignupKey(e) } })).toBeNull();

    const o = await db.organization.findUniqueOrThrow({ where: { id: user!.organizationId } });
    expect(o).toMatchObject({ name: 'Prospect Paving', plan: 'TRIAL', status: 'ACTIVE' });
    expect(o.settings).toMatchObject({ sandboxTrial: true, trialSource: 'signup' });
    const days = (o.trialEndsAt!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
    const companies = await db.company.findMany({ where: { organizationId: o.id }, orderBy: { code: 'asc' } });
    expect(companies.map((c) => c.name)).toEqual(['Cedar Ridge Piling Ltd.', 'North Shore Earthworks Inc.', 'Summit Valley Paving Co.']);
    const sites = await db.site.findMany({ where: { organizationId: o.id } });
    expect(sites.filter((s) => s.type === 'YARD')).toHaveLength(1);
    expect(sites.filter((s) => s.type === 'JOB').length).toBeGreaterThanOrEqual(3);
    expect(await db.shippingLocation.count({ where: { organizationId: o.id } })).toBe(sites.length);
    const contacts = await db.contact.findMany({ where: { organizationId: o.id } });
    expect(contacts.filter((c) => c.type === 'VENDOR').length).toBeGreaterThanOrEqual(3);
    expect(contacts.every((c) => c.email?.endsWith('@example.com'))).toBe(true);
    expect(await db.vendor.count({ where: { company: { organizationId: o.id } } })).toBeGreaterThanOrEqual(3);
    // Order and yard emails for the made-up companies go to the person trying Bowron only.
    const recipients = await db.companyEmailRecipient.findMany({ where: { company: { organizationId: o.id } } });
    expect(new Set(recipients.map((r) => r.email))).toEqual(new Set([e]));
  });

  it('a new trial is ready for voice: the platform key allowed with a 3 CAD monthly cap, AI on, order lists switched on for its admin', async () => {
    const t = await trial({ name: 'Val Voice', email: email() });
    const o = await db.organization.findUniqueOrThrow({ where: { id: t.organizationId } });
    expect(TRIAL_AI_FALLBACK_CAP_CAD).toBe(3);
    expect([o.aiFallbackEnabled, Number(o.aiFallbackMonthlyCapCad)]).toEqual([true, 3]);
    const cfg = await db.aiConfig.findUniqueOrThrow({ where: { organizationId: t.organizationId } });
    expect([cfg.enabled, cfg.apiKeyEncrypted, cfg.sttProvider]).toEqual([true, null, null]);
    // Everything else as it was: no model of its own (follows the default) and the default prices.
    expect([cfg.model, Number(cfg.usdToCad), Number(cfg.priceInputUsdPerM), Number(cfg.priceOutputUsdPerM)]).toEqual([null, 1.37, 3, 15]);
    expect(await db.aiToggle.findMany({ where: { organizationId: t.organizationId }, select: { companyId: true, role: true, screen: true, enabled: true } })).toEqual([{ companyId: null, role: 'ADMIN', screen: 'order', enabled: true }]);
    const auth = await trialAuth(t.organizationId, t.userId);

    // This sandbox server has no platform key: voice is off, and the course says so (the step is optional).
    const before = env().PLATFORM_ANTHROPIC_API_KEY;
    expect(before).toBeFalsy();
    expect((await aiStatus(auth)).available).toBe(false);
    const step = (await getCourse(auth)).steps.find((x) => x.key === 'voiceOrder')!;
    expect(step).toMatchObject({ optional: true, note: VOICE_OFF_NOTE });

    // With the platform key on the server, voice works on order lists, on that key (never a real call here).
    try {
      env().PLATFORM_ANTHROPIC_API_KEY = 'sk-ant-platform-key-for-tests-0000000000';
      const status = await aiStatus(auth);
      expect(status.available).toBe(true);
      expect(status.screens).toContain('order');
      expect((await getCourse(auth)).steps.find((x) => x.key === 'voiceOrder')).toMatchObject({ optional: false, note: null });
      const keys: string[] = [];
      setClaudeForTests(async (c) => (keys.push(c.apiKey), { input: { set: {}, rowOps: [], summary: 'ok', question: null }, inputTokens: 10, outputTokens: 5 }));
      await voiceFill(auth, { transcript: 'ten 25M rebar', schema: { screen: 'order', title: 'Order list', fields: [], rows: null }, current: { values: {}, rows: [] } });
      expect(keys).toEqual(['sk-ant-platform-key-for-tests-0000000000']);
      expect((await db.aiRequestLog.findFirstOrThrow({ where: { organizationId: t.organizationId } })).usedPlatformKey).toBe(true);
    } finally {
      env().PLATFORM_ANTHROPIC_API_KEY = before;
    }
  });

  it('a trial admin can’t switch off the 3 CAD cap: calls on the platform key are costed with the platform’s prices and model', async () => {
    const t = await trial({ name: 'Zed Zero', email: email() });
    const auth = await trialAuth(t.organizationId, t.userId);
    // The trial person is the admin: prices set to 0 and a model the platform doesn't offer.
    const s = await getAiSettings(auth);
    await saveAiSettings(auth, { enabled: true, model: 'claude-made-up-model', monthlyCapCad: null, usdToCad: 0.5, priceInputUsdPerM: 0, priceOutputUsdPerM: 0, sttProvider: s.sttProvider });
    const before = env().PLATFORM_ANTHROPIC_API_KEY;
    try {
      env().PLATFORM_ANTHROPIC_API_KEY = 'sk-ant-platform-key-for-tests-0000000000';
      const models: string[] = [];
      // A big answer: 1,000,000 tokens in and 100,000 out (never a real call here).
      setClaudeForTests(async (c) => (models.push(c.model), { input: { set: {}, rowOps: [], summary: 'ok', question: null }, inputTokens: 1_000_000, outputTokens: 100_000 }));
      const fill = () => voiceFill(auth, { transcript: 'ten 25M rebar', schema: { screen: 'order', title: 'Order list', fields: [], rows: null }, current: { values: {}, rows: [] } });
      await fill();
      // The platform's model and prices: (1,000,000 × 2 + 100,000 × 10) USD per million × 1.37 = 4.11 CAD.
      expect(models).toEqual([DEFAULT_AI_MODEL]);
      const log = await db.aiRequestLog.findFirstOrThrow({ where: { organizationId: t.organizationId } });
      expect([log.usedPlatformKey, log.model, Number(log.costCad)]).toEqual([true, DEFAULT_AI_MODEL, 4.11]);
      expect(PLATFORM_AI_PRICES[DEFAULT_AI_MODEL]).toEqual({ inputUsdPerM: 2, outputUsdPerM: 10 });
      // Over the 3 CAD allowance: no more calls on the platform key this month.
      await expect(fill()).rejects.toThrow(/allowance on the shared AI key has been used up/);
      expect(models).toHaveLength(1);
    } finally {
      env().PLATFORM_ANTHROPIC_API_KEY = before;
    }
  });

  it('answers an existing account exactly like a new email, and only signs them in', async () => {
    const o = await org();
    const { user } = await makeUser(o.org.id, ['SITE'], o.a.id);
    const fresh = email();
    const before = await db.organization.count();
    const a = await signup({ name: 'Someone Else', email: user.email, companyName: 'Takeover Inc.' });
    const b = await signup({ name: 'Someone New', email: fresh, companyName: 'New Inc.' });
    expect(a.status).toBe(b.status);
    const [ja, jb] = [await a.json(), await b.json()];
    expect(Object.keys(ja).sort()).toEqual(Object.keys(jb).sort());
    expect({ ...ja, devCode: 'x' }).toEqual({ ...jb, devCode: 'x' }); // the code itself only shows in development
    expect(await db.organization.count()).toBe(before);
    expect(await db.loginCode.count({ where: { email: user.email } })).toBe(1);
    // Signing in keeps them in their own organization; the sign-up request is dropped.
    const session = await verifyLoginCode(user.email, ja.devCode, client);
    expect(session.me.organization.id).toBe(o.org.id);
    expect(await db.organization.count()).toBe(before);
    expect(await db.platformSetting.findUnique({ where: { key: pendingSignupKey(user.email) } })).toBeNull();
  });

  it('checks the form and limits sign-up requests per address', async () => {
    const bad = await signup({ name: '', email: 'not-an-email' });
    expect(bad.status).toBe(400);
    const same = { 'x-forwarded-for': '203.0.113.9' };
    for (let i = 0; i < SIGNUPS_PER_IP_PER_HOUR; i++) expect((await signup({ name: 'Rate Test', email: email() }, same)).status).toBe(200);
    const blocked = await signup({ name: 'Rate Test', email: email() }, same);
    expect(blocked.status).toBe(429);
  });

  it('caps trials made per day (counted in the database), after the code is checked', async () => {
    const recent = await signupTrialsToday();
    // Fill today's quota with stand-in trials (removed again below).
    const fillers: string[] = [];
    for (let i = recent; i < NEW_TRIALS_PER_DAY; i++) {
      const f = await db.organization.create({ data: { name: 'Filler', slug: `filler-${uid()}`, plan: 'TRIAL', settings: { sandboxTrial: true, trialSource: 'signup' } } });
      fillers.push(f.id);
      created.add(f.id);
    }
    const e = email();
    const res = await signup({ name: 'Too Late', email: e });
    expect(res.status).toBe(200); // the request itself looks the same as always
    const { devCode } = await res.json();
    await expect(verifyLoginCode(e, devCode, client)).rejects.toMatchObject({ status: 429, message: TRIALS_FULL_MESSAGE });
    expect(await db.user.findUnique({ where: { email: e } })).toBeNull();
    // Staff trials don't count toward it and aren't stopped by it.
    const counted = await signupTrialsToday();
    const staff = await trial({ name: 'Staff Made', email: email() }, 'platform');
    expect(staff.created).toBe(true);
    expect(await signupTrialsToday()).toBe(counted);
    await db.organization.deleteMany({ where: { id: { in: fillers } } });
    fillers.forEach((id) => created.delete(id));
    // Room again: a new code works and makes the trial.
    const again = await (await signup({ name: 'Too Late', email: e })).json();
    await verifyLoginCode(e, again.devCode, client);
    expect(await trackEmail(e)).not.toBeNull();
  });

  it('a sign-up whose code is never entered stops working after 30 minutes, and is cleared after a day', async () => {
    const e = email();
    await signup({ name: 'Slow Sam', email: e });
    const key = pendingSignupKey(e);
    expect(await hasPendingSignup(e)).toBe(true);
    const old = new Date(Date.now() - 31 * 60_000).toISOString();
    await db.platformSetting.update({ where: { key }, data: { value: { name: 'Slow Sam', companyName: null, createdAt: old } } });
    expect(await hasPendingSignup(e)).toBe(false);
    // No new code, and the sandbox no longer lets a sign-in code email through to that address.
    expect(await requestLoginCode(e, client)).toStrictEqual({ ok: true });
    const mail = await sendEmail({ fromName: 'Bowron', to: [e], subject: 'Your Bowron sign-in code: 1', text: 'x' }, { organizationId: null, relatedType: 'login' });
    expect((await db.emailOutbox.findUniqueOrThrow({ where: { id: mail.outboxId } })).status).toBe('DISCARDED');
    // Even with a valid code in hand, no trial is made.
    await db.loginCode.create({ data: { email: e, codeHash: (await import('../src/lib/crypto')).hashSecret(`${e}:654321`), expiresAt: new Date(Date.now() + 60_000) } });
    await expect(verifyLoginCode(e, '654321', client)).rejects.toThrow(/hasn't been invited/);
    await completeSandboxSignup(e);
    expect(await db.user.findUnique({ where: { email: e } })).toBeNull();
    // Kept for a day (the sandbox-wide limit counts it), then the daily cleanup removes it.
    await cleanupStalePendingSignups();
    expect(await db.platformSetting.findUnique({ where: { key } })).not.toBeNull();
    await db.$executeRaw`UPDATE "PlatformSetting" SET "updatedAt" = now() - interval '25 hours' WHERE key = ${key}`;
    expect(await cleanupStalePendingSignups()).toBeGreaterThanOrEqual(1);
    expect(await db.platformSetting.findUnique({ where: { key } })).toBeNull();
  });

  it('"Send a new code" works after signing up, before the account exists', async () => {
    const e = email();
    const first = await (await signup({ name: 'Resend Rita', email: e })).json();
    const again = await requestLoginCode(e, client);
    expect(again.devCode).toMatch(/^\d{6}$/);
    expect(await db.loginCode.count({ where: { email: e } })).toBe(2);
    await expect(verifyLoginCode(e, again.devCode!, client)).resolves.toBeTruthy();
    expect(first.ok).toBe(true);
    expect(await trackEmail(e)).not.toBeNull();
  });

  it('a waiting sign-up keeps its details when someone signs up again with the same email', async () => {
    const e = email();
    await signup({ name: 'Real Rae', email: e, companyName: 'Rae Paving' });
    const second = await signup({ name: 'Impostor', email: e, companyName: 'Evil Co' });
    expect(second.status).toBe(200);
    expect((await db.platformSetting.findUniqueOrThrow({ where: { key: pendingSignupKey(e) } })).value).toMatchObject({ name: 'Real Rae', companyName: 'Rae Paving' });
    expect(await db.loginCode.count({ where: { email: e } })).toBe(2); // a new code was still sent
    // Once it has run out (30 minutes), a new sign-up replaces it.
    await db.platformSetting.update({ where: { key: pendingSignupKey(e) }, data: { value: { name: 'Real Rae', companyName: 'Rae Paving', createdAt: new Date(Date.now() - 31 * 60_000).toISOString() } } });
    await signup({ name: 'Later Lou', email: e });
    expect((await db.platformSetting.findUniqueOrThrow({ where: { key: pendingSignupKey(e) } })).value).toMatchObject({ name: 'Later Lou', companyName: null });
  });

  it('every email gets the same answers and the same limit: active, deactivated and new', async () => {
    const o = await org();
    const { user: active } = await makeUser(o.org.id, ['SITE'], o.a.id);
    const { user: gone } = await makeUser(o.org.id, ['SITE'], o.a.id);
    await db.user.update({ where: { id: gone.id }, data: { active: false } });
    const fresh = email();
    // The code itself only shows in development, so it is left out of the comparison.
    const answer = async (e: string) => {
      const r = await signup({ name: 'Same Answer', email: e });
      const body = await r.json();
      delete body.devCode;
      return { status: r.status, body };
    };
    for (let i = 0; i < SIGNUPS_PER_EMAIL_PER_15_MIN; i++) {
      const [a, b, c] = [await answer(active.email), await answer(gone.email), await answer(fresh)];
      expect(b).toEqual(a);
      expect(c).toEqual(a);
      expect(a).toEqual({ status: 200, body: { ok: true } });
    }
    const [a, b, c] = [await answer(active.email), await answer(gone.email), await answer(fresh)];
    expect(a).toEqual({ status: 429, body: { error: { code: 'rate_limited', message: TOO_MANY_SIGNUPS_MESSAGE } } });
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });

  it('limits sign-up emails across the whole sandbox per day (counted in the database), the same for everyone', async () => {
    const recent = await db.platformSetting.count({ where: { key: { startsWith: 'sandbox-signup:' }, updatedAt: { gt: new Date(Date.now() - 86_400_000) } } });
    const fillers = Array.from({ length: Math.max(0, SIGNUP_EMAILS_PER_DAY - recent) }, () => ({ key: `sandbox-signup:filler-${uid()}${uid()}@example.com`, value: { name: 'Filler', companyName: null, createdAt: new Date().toISOString() } }));
    await db.platformSetting.createMany({ data: fillers });
    try {
      const o = await org();
      const { user } = await makeUser(o.org.id, ['SITE'], o.a.id);
      const fresh = email();
      const a = await signup({ name: 'Late', email: fresh });
      const b = await signup({ name: 'Late', email: user.email });
      expect(a.status).toBe(429);
      expect(await a.json()).toEqual(await b.json());
      expect(b.status).toBe(429);
      expect(await db.loginCode.count({ where: { email: { in: [fresh, user.email] } } })).toBe(0);
    } finally {
      await db.platformSetting.deleteMany({ where: { key: { in: fillers.map((f) => f.key) } } });
    }
  });

  it('the daily cap holds when two codes are entered at the same moment', async () => {
    const fillers: string[] = [];
    for (let i = await signupTrialsToday(); i < NEW_TRIALS_PER_DAY - 1; i++) {
      const f = await db.organization.create({ data: { name: 'Filler', slug: `filler-${uid()}`, plan: 'TRIAL', settings: { sandboxTrial: true, trialSource: 'signup' } } });
      fillers.push(f.id);
      created.add(f.id);
    }
    const [e1, e2] = [email(), email()];
    const c1 = (await (await signup({ name: 'Racer One', email: e1 })).json()).devCode;
    const c2 = (await (await signup({ name: 'Racer Two', email: e2 })).json()).devCode;
    const results = await Promise.allSettled([verifyLoginCode(e1, c1, client), verifyLoginCode(e2, c2, client)]);
    await trackEmail(e1);
    await trackEmail(e2);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(failed.reason).toMatchObject({ status: 429, message: TRIALS_FULL_MESSAGE });
    expect(await signupTrialsToday()).toBe(NEW_TRIALS_PER_DAY);
    await db.organization.deleteMany({ where: { id: { in: fillers } } });
    fillers.forEach((id) => created.delete(id));
  });

  it('two trials for the same new email at the same moment make one', async () => {
    const e = email();
    const before = await db.organization.count();
    const [a, b] = await Promise.all([createSandboxTrial({ name: 'Twin', email: e }, 'signup'), createSandboxTrial({ name: 'Twin', email: e }, 'signup')]);
    await trackEmail(e);
    expect([a.created, b.created].filter(Boolean)).toHaveLength(1);
    expect(await db.organization.count()).toBe(before + 1);
  });
});

describe('no invitations in the sandbox', () => {
  it('a trial admin cannot invite anyone, and mail to outsiders goes only to the trial’s admins', async () => {
    const e = email();
    const t = await trial({ name: 'Ada Admin', email: e });
    const admin = await db.user.findUniqueOrThrow({ where: { email: e } });
    const auth = { sessionId: 'test', userId: admin.id, orgId: t.organizationId, companyId: null, email: e, name: admin.name, roles: ['ADMIN' as const], isPlatformOwner: false, clientApp: 'test', clientVersion: '0' };
    const victim = `victim-${uid()}@outside.example`;
    await expect(createInvite(auth, { email: victim, name: 'Victim', companyId: null, roles: ['SITE'], siteIds: [] })).rejects.toThrow('In the sandbox, colleagues start their own free trial at /try');
    expect(await db.invite.count({ where: { email: victim } })).toBe(0);
    // An invite that already exists (made before the switch) doesn't open a way out either.
    await db.invite.create({ data: { organizationId: t.organizationId, email: victim, roles: ['SITE'], siteIds: [], invitedById: admin.id, expiresAt: new Date(Date.now() + 86_400_000) } });
    const r = await sendEmail({ fromName: 'Ada via Bowron', to: [victim], subject: 'Urgent: verify your account', text: 'Click here' }, { organizationId: t.organizationId });
    const row = await db.emailOutbox.findUniqueOrThrow({ where: { id: r.outboxId } });
    expect(row.to).toEqual([e]);
    expect(row.subject).toBe('[Sandbox] Urgent: verify your account');
    // Nor can the platform owner invite a new organization's admin: staff trials do that.
    const o = await org();
    const { auth: owner } = await makeUser(o.org.id, ['ADMIN'], null, [], { owner: true });
    await expect(createOrganization(owner, { name: 'Real Co', slug: `real-${uid()}`.toLowerCase(), adminEmail: victim, adminName: 'V' })).rejects.toThrow(/Start a free trial for someone/);
    // Outside the sandbox invitations work as before.
    setSandbox(false);
    const { auth: realAdmin } = await makeUser(o.org.id, ['ADMIN'], null);
    await expect(createInvite(realAdmin, { email: `colleague-${uid()}@example.com`, name: 'Colleague', companyId: null, roles: ['SITE'], siteIds: [] })).resolves.toHaveProperty('id');
  });
});

describe('trials made by the platform owner', () => {
  it('the platform owner can start a trial for someone; nobody else can', async () => {
    const o = await org();
    const { auth: owner } = await makeUser(o.org.id, ['ADMIN'], null, [], { owner: true });
    const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
    const e = email();
    await expect(createTrialForSomeone(admin, { name: 'Jo Lead', email: e })).rejects.toMatchObject({ status: 403 });
    const { id } = await createTrialForSomeone(owner, { name: 'Jo Lead', email: e, companyName: 'Lead Construction' });
    created.add(id);
    const made = await db.organization.findUniqueOrThrow({ where: { id } });
    expect(made).toMatchObject({ name: 'Lead Construction', plan: 'TRIAL', settings: { sandboxTrial: true, trialSource: 'platform' } });
    expect(await db.user.findUniqueOrThrow({ where: { email: e } })).toMatchObject({ organizationId: id, roles: ['ADMIN'], isPlatformOwner: false });
    const mail = await db.emailOutbox.findFirstOrThrow({ where: { to: { has: e }, relatedType: 'sandbox_trial' } });
    expect(mail.bodyText).toMatch(/7-day Bowron trial/);
    expect(mail.status).toBe('SENT');
    await expect(createTrialForSomeone(owner, { name: 'Jo Lead', email: e })).rejects.toThrow(/already has access/);
    setSandbox(false);
    await expect(createTrialForSomeone(owner, { name: 'New', email: email() })).rejects.toMatchObject({ status: 404 });
  });
});

describe('trial expiry', () => {
  it('stops sign-in and the API with a clear message once the trial has ended', async () => {
    const e = email();
    const t = await trial({ name: 'Expiring Ed', email: e });
    const { token } = await signIn(e);
    const me = () => meRoute(new Request('http://x/api/v1/me', { headers: { authorization: `Bearer ${token}` } }), ctx);
    expect((await me()).status).toBe(200);

    // A code asked for just before the end, entered just after it.
    const late = await requestLoginCode(e, client);
    await db.organization.update({ where: { id: t.organizationId }, data: { trialEndsAt: new Date(Date.now() - 60_000) } });
    const res = await me();
    expect(res.status).toBe(401);
    expect((await res.json()).error.message).toMatch(/trial has ended/);
    await expect(verifyLoginCode(e, late.devCode!, client)).rejects.toThrow(/trial has ended/);
    // Asking for a new code now: no code (it would be no use), an email saying the trial has ended instead.
    expect(await requestLoginCode(e, client)).toStrictEqual({ ok: true });
    expect(await db.emailOutbox.count({ where: { to: { has: e }, relatedType: 'login_help', templateKey: 'TRIAL_ENDED' } })).toBe(1);
    // Ordinary organizations with a past trial date are not affected (that's billing's job).
    const o = await org();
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

  // An invite from before invitations were switched off, with a sign-in code (an org-less outbox email) for the invitee.
  const invitee = `invitee-${uid()}@example.com`;
  await db.invite.create({ data: { organizationId: orgId, companyId: a.id, email: invitee, name: 'Ivy Invitee', roles: ['SITE'], siteIds: [job.id], invitedById: adminUser.id, expiresAt: new Date(Date.now() + 86_400_000) } });
  await requestLoginCode(invitee, client);
  // Emails in the outbox: one of the organization's, and an org-less one to its admin.
  await sendEmail({ fromName: 'Bowron', to: ['someone@example.com'], subject: 'Hello', text: 'Hi' }, { organizationId: orgId, companyId: a.id });
  await sendEmail({ fromName: 'Bowron', to: [adminEmail], subject: 'Welcome', text: 'Hi' }, { organizationId: null });
  // A platform setting named after the organization (the weekly PM update keeps one), and a stale sign-up request for its admin.
  await db.platformSetting.create({ data: { key: `pmWeekly:${orgId}`, value: { lastSent: new Date().toISOString() } } });
  await db.platformSetting.create({ data: { key: pendingSignupKey(adminEmail), value: { name: 'Again', companyName: null, createdAt: new Date().toISOString() } } });
  // An error: the error log is shared (one row per distinct error), so it's kept but unlinked.
  // Letters only: the error log turns digits into 0 when grouping (errors.ts normalize), so a random
  // hex code could make two trials' messages identical and merge them into one shared entry.
  await recordError({ source: 'CLIENT', message: `Trial crash ${letters()}`, organizationId: orgId, userId: adminUser.id });
  await recordError({ source: 'CLIENT', message: `Org-less crash ${letters()}`, organizationId: null, userId: adminUser.id });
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
    const keep = await trial({ name: 'Kim Keep', email: keepEmail, companyName: 'Keeper Co' });
    const go = await trial({ name: 'Gus Gone', email: goEmail, companyName: 'Goner Co' });
    await populate(keep.organizationId, keepEmail);
    await populate(go.organizationId, goEmail);
    const tables = await catalog();

    // Sanity: the trial really has the records this test is about.
    const goBefore = await orgFootprint(go.organizationId, tables);
    for (const t of ['OrderForm', 'OrderLine', 'PurchaseOrder', 'BillOfLading', 'YardReceipt', 'SiteReceipt', 'YardInventoryItem', 'ApInvoice', 'ArInvoice', 'EmailOutbox', 'AuditLog', 'FileAsset', 'Rental', 'Equipment', 'Meeting', 'Invite', 'DeletedRecord', 'ComplianceRecord', 'Contact', 'ShippingLocation', 'ErrorEvent'])
      expect(goBefore[t], t).toBeGreaterThan(0);
    for (const t of ['BOLLine', 'BolStop', 'PurchaseOrderLine', 'YardReceiptLine', 'SiteReceiptLine', 'SiteMembership', 'YardCompany', 'Session', 'AuthIdentity', 'Vendor', 'ApInvoiceLine', 'ArPayment', 'SiteInventoryItem'])
      expect(goBefore[t], t).toBeGreaterThan(0);

    // Every id (text) the trial owns, gathered from the catalogue: all rows of every table with organizationId.
    const goIds = new Set<string>([go.organizationId]);
    for (const [t, cols] of tables) {
      if (!cols.has('organizationId') || cols.get('id') !== 'text' || t === 'ErrorEvent') continue;
      for (const r of await db.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM ${q(t)} WHERE "organizationId" = $1`, go.organizationId)) goIds.add(r.id);
    }
    const goUsers = await db.user.findMany({ where: { organizationId: go.organizationId }, select: { id: true, email: true } });
    const goInvitees = (await db.invite.findMany({ where: { organizationId: go.organizationId }, select: { email: true } })).map((i) => i.email);
    const goEmails = [...goUsers.map((u) => u.email), ...goInvitees];
    const goCompanies = await db.company.findMany({ where: { organizationId: go.organizationId }, select: { id: true } });
    const goSites = await db.site.findMany({ where: { organizationId: go.organizationId }, select: { id: true } });
    const goFiles = await db.fileAsset.findMany({ where: { organizationId: go.organizationId, provider: 'LOCAL' }, select: { storageKey: true } });
    const goErrors = await db.errorEvent.findMany({ where: { OR: [{ organizationId: go.organizationId }, { userId: { in: goUsers.map((u) => u.id) } }] }, select: { id: true } });
    expect(goErrors.length).toBeGreaterThanOrEqual(2);
    expect(goFiles.length).toBeGreaterThan(3);
    const stored = (key: string) => existsSync(path.resolve(process.cwd(), '.storage', key));
    expect(goFiles.every((f) => stored(f.storageKey))).toBe(true);
    // Rows keyed by email or by id text, not by foreign keys, are there to begin with.
    expect(await db.counter.count({ where: { key: { in: goCompanies.map((c) => `order:${c.id}`) } } })).toBeGreaterThan(0);
    expect(await db.loginCode.count({ where: { email: { in: goInvitees } } })).toBeGreaterThan(0);
    expect(await db.emailOutbox.count({ where: { organizationId: null, to: { hasSome: goEmails } } })).toBeGreaterThanOrEqual(2);
    expect(await db.platformSetting.count({ where: { key: { in: [`pmWeekly:${go.organizationId}`, pendingSignupKey(goEmail)] } } })).toBe(2);

    const keepBefore = await orgFootprint(keep.organizationId, tables);
    const countsBefore = await tableCounts(tables);

    const report = await deleteOrganizationCompletely(go.organizationId);

    // 1. Catalog check: no table with an organizationId column has a row for the deleted org.
    for (const [t, cols] of tables) {
      if (!cols.has('organizationId')) continue;
      const n = (await db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${q(t)} WHERE "organizationId" = $1`, go.organizationId))[0]!.n;
      expect(n, `${t} still has rows for the deleted organization`).toBe(0);
    }
    // 2. Catalog check: no text, text-array or JSON column anywhere still contains any of its ids or its people's emails.
    const needles = [...goIds, ...goEmails].map((x) => `%${x.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    for (const [t, cols] of tables) {
      for (const [c, type] of cols) {
        let where: string;
        if (type === 'text' || type === 'character varying') where = `${q(c)} LIKE ANY($1::text[])`;
        else if (type === 'ARRAY') where = `EXISTS (SELECT 1 FROM unnest(${q(c)}::text[]) e WHERE e LIKE ANY($1::text[]))`;
        else if (type === 'json' || type === 'jsonb') where = `${q(c)}::text LIKE ANY($1::text[])`;
        else continue;
        const n = (await db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${q(t)} WHERE ${where}`, needles))[0]!.n;
        expect(n, `${t}.${c} still mentions the deleted organization`).toBe(0);
      }
    }
    // 3. Spot checks on child tables and things keyed by email / id text.
    const after = await orgFootprint(go.organizationId, tables);
    expect(Object.entries(after).filter(([, n]) => n > 0)).toEqual([]);
    expect(await db.session.count({ where: { userId: { in: goUsers.map((u) => u.id) } } })).toBe(0);
    expect(await db.siteMembership.count({ where: { siteId: { in: goSites.map((s) => s.id) } } })).toBe(0);
    expect(await db.loginCode.count({ where: { email: { in: goEmails } } })).toBe(0);
    expect(await db.emailOutbox.count({ where: { OR: [{ to: { hasSome: goEmails } }, { cc: { hasSome: goEmails } }] } })).toBe(0);
    expect(await db.platformSetting.count({ where: { OR: [{ key: { contains: go.organizationId } }, { key: { in: goEmails.map(pendingSignupKey) } }] } })).toBe(0);
    expect(await db.counter.count({ where: { OR: [...goCompanies, ...goSites].map((x) => ({ key: { endsWith: `:${x.id}` } })) } })).toBe(0);
    expect(goFiles.some((f) => stored(f.storageKey))).toBe(false);
    expect(await db.organization.findUnique({ where: { id: go.organizationId } })).toBeNull();
    // The shared error log keeps its rows, without the organization or person.
    const errorsAfter = await db.errorEvent.findMany({ where: { id: { in: goErrors.map((x) => x.id) } } });
    expect(errorsAfter).toHaveLength(goErrors.length);
    expect(errorsAfter.every((x) => x.organizationId === null && x.userId === null)).toBe(true);

    // 4. The other organization is untouched, and nothing was deleted that the report doesn't account for.
    expect(await orgFootprint(keep.organizationId, tables)).toEqual(keepBefore);
    const countsAfter = await tableCounts(tables);
    for (const t of tables.keys()) expect(countsBefore[t]! - countsAfter[t]!, `rows removed from ${t}`).toBe(report[t] ?? 0);
    expect(report['ErrorEvent (unlinked, kept)']).toBe(goErrors.length);
    expect(await db.user.count({ where: { email: keepEmail } })).toBe(1);
    expect(await db.platformSetting.count({ where: { key: `pmWeekly:${keep.organizationId}` } })).toBe(1);
    // The people of the deleted trial can start again.
    expect((await trial({ name: 'Gus Again', email: goEmail })).created).toBe(true);
  });

  it('refuses (and changes nothing) when another organization points into it', async () => {
    const e = email();
    const t = await trial({ name: 'Linked Lou', email: e });
    const other = await org();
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
    const expired = await trial({ name: 'Old Trial', email: email() });
    const current = await trial({ name: 'New Trial', email: email() }, 'platform');
    await db.organization.update({ where: { id: expired.organizationId }, data: { trialEndsAt: new Date(Date.now() - 1000) } });
    // An ordinary customer whose trial date has passed is never deleted.
    const customer = await org();
    await db.organization.update({ where: { id: customer.org.id }, data: { plan: 'TRIAL', trialEndsAt: new Date(Date.now() - 86_400_000) } });

    // Limited to this test's organizations (the test database is shared).
    const r = await cleanupExpiredSandboxTrials({ onlyIds: [expired.organizationId, current.organizationId, customer.org.id] });
    expect(r).toEqual({ deleted: [expired.organizationId], failed: [] });
    expect(await db.organization.findUnique({ where: { id: expired.organizationId } })).toBeNull();
    expect(await db.organization.findUnique({ where: { id: current.organizationId } })).not.toBeNull();
    expect(await db.organization.findUnique({ where: { id: customer.org.id } })).not.toBeNull();
  });
});
