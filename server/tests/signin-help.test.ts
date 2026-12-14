import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { maskEmail } from '@supplyline/core/domain';
import { GET as signInEmailsRoute } from '../app/api/v1/platform/sign-in-emails/route';
import { POST as signupRoute } from '../app/api/v1/sandbox/signup/route';
import { hashSecret, randomToken } from '../src/lib/crypto';
import { db } from '../src/lib/db';
import { env } from '../src/lib/env';
import { resetRateLimits } from '../src/lib/rate-limit';
import { resetSignInCounts, signInCounts, SIGNIN_HELP_EMAIL } from '../src/lib/signin-log';
import { MAX_CODES_PER_15_MIN, requestLoginCode, verifyLoginCode } from '../src/services/auth';
import { pendingSignupKey, SIGNIN_HELP_EMAILS_PER_DAY, SIGNIN_HELP_PER_IP_PER_HOUR, SIGNUP_EMAILS_PER_DAY, SIGNUPS_PER_IP_PER_HOUR } from '../src/services/sandbox';
import { client, makeOrg, makeUser, uid } from './helpers';

const setSandbox = (on: boolean) => {
  env().SANDBOX_MODE = on ? 'on' : 'off';
};
let logs: string[] = [];
beforeEach(() => {
  resetRateLimits();
  resetSignInCounts();
  logs = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  setSandbox(false);
});

/** Every address these tests use; their emails (and any sign-up requests) are removed at the end, so the daily caps aren't used up. */
const used = new Set<string>();
const address = () => {
  const e = `help-${uid()}@example.com`;
  used.add(e);
  return e;
};
afterAll(async () => {
  const all = [...used];
  await db.emailOutbox.deleteMany({ where: { to: { hasSome: all } } });
  await db.loginCode.deleteMany({ where: { email: { in: all } } });
  await db.platformSetting.deleteMany({ where: { key: { in: all.map(pendingSignupKey) } } });
  await db.$disconnect();
});

/** "Try Bowron free" through its route, from a different IP unless one is given. */
const signup = (email: string, ip?: string) => {
  used.add(email);
  return signupRoute(
    new Request('http://x/api/v1/sandbox/signup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': from(ip).ip }, body: JSON.stringify({ name: 'Late Larry', email }) }),
    { params: Promise.resolve({}) },
  );
};

let ipSeq = 0;
/** A different IP each call (so only the per-address limit applies), unless one is given. */
const from = (ip?: string) => ({ ...client, ip: ip ?? `10.77.${Math.floor(++ipSeq / 250) % 250}.${ipSeq % 250}` });
const helpEmails = (to: string) => db.emailOutbox.findMany({ where: { relatedType: SIGNIN_HELP_EMAIL, to: { has: to } }, orderBy: { createdAt: 'asc' } });
const sixDigits = /\b\d{6}\b/;

describe('sandbox: sign-in with an email that has no trial', () => {
  it('emails that address how to start a trial (no code), with the same answer as the live site', async () => {
    const e = address();
    setSandbox(false);
    const live = await requestLoginCode(e, from());
    setSandbox(true);
    const sandbox = await requestLoginCode(e, from());
    expect(sandbox).toStrictEqual({ ok: true });
    expect(sandbox).toStrictEqual(live);

    const mails = await helpEmails(e);
    expect(mails).toHaveLength(1);
    const m = mails[0]!;
    expect(m).toMatchObject({ to: [e], cc: [], organizationId: null, status: 'SENT', templateKey: 'NO_TRIAL' });
    expect(m.bodyText).toContain("You don't have a Bowron sandbox trial with this email yet");
    expect(m.bodyText).toContain(`Start your free ${env().SANDBOX_TRIAL_DAYS}-day trial: ${env().APP_URL.replace(/\/$/, '')}/try/`);
    expect(m.bodyText).toContain('bowron.net');
    // No code anywhere: none made, none in the email.
    expect(`${m.subject}\n${m.bodyText}`).not.toMatch(sixDigits);
    expect(await db.loginCode.count({ where: { email: e } })).toBe(0);
    expect(logs).toContain(`[auth] code request ${maskEmail(e)} -> no-account`);
    expect(logs).toContain(`[auth] code request ${maskEmail(e)} -> no-account-help-sent`);
  });

  it('counts against the per-address limit for sign-in codes, and still answers "ok"', async () => {
    setSandbox(true);
    const e = address();
    for (let i = 0; i < MAX_CODES_PER_15_MIN + 2; i++) expect(await requestLoginCode(e, from())).toStrictEqual({ ok: true });
    expect(await helpEmails(e)).toHaveLength(MAX_CODES_PER_15_MIN);
    expect(logs.filter((l) => l === `[auth] code request ${maskEmail(e)} -> rate-limited`)).toHaveLength(2);
    // The notes never stop that address from starting the trial they point to: its sign-up code still goes.
    const res = await signup(e);
    expect(res.status).toBe(200);
    expect(await db.loginCode.count({ where: { email: e } })).toBe(1);
  });

  it('at most the per-address limit, even when many requests come in at once from different IPs', async () => {
    setSandbox(true);
    const e = address();
    const answers = await Promise.all(Array.from({ length: 30 }, () => requestLoginCode(e, from())));
    for (const a of answers) expect(a).toStrictEqual({ ok: true });
    expect(await helpEmails(e)).toHaveLength(MAX_CODES_PER_15_MIN);
  });

  it('has its own per-IP limit, which never uses up the sign-ups from that IP', async () => {
    setSandbox(true);
    const ip = `203.0.113.${Math.floor(Math.random() * 250)}`;
    const addresses = Array.from({ length: SIGNIN_HELP_PER_IP_PER_HOUR + 2 }, address);
    for (const e of addresses) expect(await requestLoginCode(e, from(ip))).toStrictEqual({ ok: true });
    const sent = await db.emailOutbox.count({ where: { relatedType: SIGNIN_HELP_EMAIL, to: { hasSome: addresses } } });
    expect(sent).toBe(SIGNIN_HELP_PER_IP_PER_HOUR);
    // Someone (or their office) who pressed "Sign in" a few times can still start a trial from there.
    for (let i = 0; i < SIGNUPS_PER_IP_PER_HOUR; i++) expect((await signup(address(), ip)).status).toBe(200);
  });

  it('the daily cap on notes holds when requests for many addresses come in at once', async () => {
    setSandbox(true);
    const today = await db.emailOutbox.count({ where: { relatedType: SIGNIN_HELP_EMAIL, createdAt: { gt: new Date(Date.now() - 86_400_000) } } });
    const room = 1;
    const fillers = Array.from({ length: Math.max(0, SIGNIN_HELP_EMAILS_PER_DAY - today - room) }, () => ({ fromName: 'Bowron', to: [address()], cc: [], subject: 'filler', bodyText: 'filler', relatedType: SIGNIN_HELP_EMAIL, status: 'SENT' as const }));
    await db.emailOutbox.createMany({ data: fillers });
    const addresses = Array.from({ length: 10 }, address);
    try {
      await Promise.all(addresses.map((e) => requestLoginCode(e, from())));
      expect(await db.emailOutbox.count({ where: { relatedType: SIGNIN_HELP_EMAIL, to: { hasSome: addresses } } })).toBe(room);
      expect(logs.filter((l) => l.endsWith('-> rate-limited'))).toHaveLength(addresses.length - room);
    } finally {
      // Room for the notes the later tests send.
      await db.emailOutbox.deleteMany({ where: { relatedType: SIGNIN_HELP_EMAIL, to: { hasSome: [...fillers.flatMap((f) => f.to), ...addresses] } } });
    }
  });

  it('counts against the sandbox-wide daily cap on emails to people not in the sandbox', async () => {
    setSandbox(true);
    const recent = await db.platformSetting.count({ where: { key: { startsWith: 'sandbox-signup:' }, updatedAt: { gt: new Date(Date.now() - 86_400_000) } } });
    const fillers = Array.from({ length: Math.max(0, SIGNUP_EMAILS_PER_DAY - recent) }, () => ({ key: `sandbox-signup:filler-${uid()}${uid()}@example.com`, value: { name: 'Filler', companyName: null, createdAt: new Date().toISOString() } }));
    await db.platformSetting.createMany({ data: fillers });
    try {
      const e = address();
      expect(await requestLoginCode(e, from())).toStrictEqual({ ok: true });
      expect(await helpEmails(e)).toHaveLength(0);
      expect(logs).toContain(`[auth] code request ${maskEmail(e)} -> rate-limited`);
    } finally {
      await db.platformSetting.deleteMany({ where: { key: { in: fillers.map((f) => f.key) } } });
    }
  });

  it('a deactivated account still gets nothing', async () => {
    setSandbox(true);
    const o = await makeOrg();
    const { user } = await makeUser(o.org.id, ['SITE'], o.a.id);
    used.add(user.email);
    await db.user.update({ where: { id: user.id }, data: { active: false } });
    expect(await requestLoginCode(user.email, from())).toStrictEqual({ ok: true });
    expect(await db.emailOutbox.count({ where: { to: { has: user.email } } })).toBe(0);
    expect(logs).toContain(`[auth] code request ${maskEmail(user.email)} -> access-removed`);
  });
});

describe('live site: sign-in with an unknown email', () => {
  it('sends nothing at all (unchanged), and logs it', async () => {
    setSandbox(false);
    const e = address();
    expect(await requestLoginCode(e, from())).toStrictEqual({ ok: true });
    expect(await db.emailOutbox.count({ where: { to: { has: e } } })).toBe(0);
    expect(await db.loginCode.count({ where: { email: e } })).toBe(0);
    expect(logs).toEqual([`[auth] code request ${maskEmail(e)} -> no-account`]);
  });
});

describe('sandbox: sign-in after the trial has ended', () => {
  it('emails that the trial has ended and how to start again, instead of a code', async () => {
    setSandbox(true);
    const o = await makeOrg();
    await db.organization.update({ where: { id: o.org.id }, data: { plan: 'TRIAL', settings: { sandboxTrial: true, trialSource: 'signup' }, trialEndsAt: new Date(Date.now() - 60_000) } });
    const { user } = await makeUser(o.org.id, ['ADMIN'], null);
    used.add(user.email);
    expect(await requestLoginCode(user.email, from())).toStrictEqual({ ok: true });
    expect(await db.loginCode.count({ where: { email: user.email } })).toBe(0);
    const [m, ...more] = await helpEmails(user.email);
    expect(more).toHaveLength(0);
    expect(m).toMatchObject({ to: [user.email], status: 'SENT', templateKey: 'TRIAL_ENDED' });
    expect(m!.bodyText).toMatch(/trial has ended/);
    expect(m!.bodyText).toContain(`${env().APP_URL.replace(/\/$/, '')}/try/`);
    expect(`${m!.subject}\n${m!.bodyText}`).not.toMatch(sixDigits);
    expect(logs).toContain(`[auth] code request ${maskEmail(user.email)} -> trial-ended`);

    // A code asked for before the end and entered after it: refused, and logged as refused, not "ok".
    expect(logs.filter((l) => l.includes('code check'))).toEqual([]);
    setSandbox(false);
    await db.organization.update({ where: { id: o.org.id }, data: { trialEndsAt: new Date(Date.now() + 60_000) } });
    const before = await requestLoginCode(user.email, from());
    setSandbox(true);
    await db.organization.update({ where: { id: o.org.id }, data: { trialEndsAt: new Date(Date.now() - 60_000) } });
    await expect(verifyLoginCode(user.email, before.devCode!, from())).rejects.toThrow(/trial has ended/);
    expect(logs).toContain(`[auth] code check ${maskEmail(user.email)} -> refused-trial-ended`);
    expect(logs).not.toContain(`[auth] code check ${maskEmail(user.email)} -> ok`);

    // The live site has no sandbox trials; its sign-in code path is unchanged.
    setSandbox(false);
    const r = await requestLoginCode(user.email, from());
    expect(r.devCode).toMatch(/^\d{6}$/);
    expect(logs).toContain(`[auth] code request ${maskEmail(user.email)} -> sent`);
  });
});

describe('sandbox: "Try Bowron free"', () => {
  it('with an email whose trial has ended: the note, counted once against the sign-ups from that IP', async () => {
    setSandbox(true);
    const o = await makeOrg();
    await db.organization.update({ where: { id: o.org.id }, data: { plan: 'TRIAL', settings: { sandboxTrial: true, trialSource: 'signup' }, trialEndsAt: new Date(Date.now() - 60_000) } });
    const { user } = await makeUser(o.org.id, ['ADMIN'], null);
    const ip = `198.51.100.${Math.floor(Math.random() * 250)}`;
    expect((await signup(user.email, ip)).status).toBe(200);
    expect(await helpEmails(user.email)).toHaveLength(1);
    expect(await db.loginCode.count({ where: { email: user.email } })).toBe(0);
    // That used one of the sign-ups from this IP, not two.
    for (let i = 1; i < SIGNUPS_PER_IP_PER_HOUR; i++) expect((await signup(address(), ip)).status).toBe(200);
    expect((await signup(address(), ip)).status).toBe(429);
  });

  it('a sign-up refused by its own limits is in the sign-in log', async () => {
    setSandbox(true);
    const ip = `198.51.100.${Math.floor(Math.random() * 250)}`;
    for (let i = 0; i < SIGNUPS_PER_IP_PER_HOUR; i++) expect((await signup(address(), ip)).status).toBe(200);
    const e = address();
    const res = await signup(e, ip);
    expect(res.status).toBe(429);
    expect(logs).toContain(`[auth] code request ${maskEmail(e)} -> rate-limited`);
    expect(signInCounts().requests['rate-limited']).toBe(1);
  });
});

describe('sign-in log lines', () => {
  it('one masked line per code request and per code check; never the code or the full address', async () => {
    setSandbox(false);
    const o = await makeOrg();
    const { user } = await makeUser(o.org.id, ['SITE'], o.a.id);
    used.add(user.email);
    const masked = maskEmail(user.email);
    const { devCode } = await requestLoginCode(user.email, from());
    const wrong = devCode === '000000' ? '111111' : '000000';
    await expect(verifyLoginCode(user.email, wrong, from())).rejects.toThrow(/isn't right/);
    await verifyLoginCode(user.email, devCode!, from());
    await expect(verifyLoginCode(user.email, devCode!, from())).rejects.toThrow(/expired/);
    const auth = logs.filter((l) => l.startsWith('[auth]'));
    expect(auth).toEqual([
      `[auth] code request ${masked} -> sent`,
      `[auth] code check ${masked} -> wrong-code`,
      `[auth] code check ${masked} -> ok`,
      `[auth] code check ${masked} -> expired`,
    ]);
    expect(masked).toMatch(/^.\*\*\*@example\.com$/);
    for (const l of logs.filter((l) => l.includes('[auth]'))) {
      expect(l).not.toContain(user.email);
      expect(l).not.toContain(devCode!);
    }
    // Wrong guesses until the code is locked, then too many tries.
    const again = await requestLoginCode(user.email, from());
    const bad = again.devCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) await expect(verifyLoginCode(user.email, bad, from())).rejects.toThrow();
    await expect(verifyLoginCode(user.email, bad, from())).rejects.toThrow();
    await expect(verifyLoginCode(user.email, again.devCode!, from())).rejects.toThrow(/Too many wrong tries/);
    expect(logs.slice(-3)).toEqual([`[auth] code check ${masked} -> wrong-code`, `[auth] code check ${masked} -> locked`, `[auth] code check ${masked} -> too-many-tries`]);
    expect(signInCounts().requests).toEqual({ sent: 2 });
    expect(signInCounts().checks).toEqual({ 'wrong-code': 5, locked: 1, ok: 1, expired: 1, 'too-many-tries': 1 });
  });
});

describe('platform: sign-in emails', () => {
  async function session(userId: string) {
    const token = randomToken();
    await db.session.create({ data: { userId, tokenHash: hashSecret(token), expiresAt: new Date(Date.now() + 86_400_000) } });
    return (headers: Record<string, string> = { authorization: `Bearer ${token}` }) => signInEmailsRoute(new Request('http://localhost/api/v1/platform/sign-in-emails', { headers }), { params: Promise.resolve({}) });
  }

  it('the platform owner sees masked addresses and statuses, never codes or bodies; everyone else gets 403', async () => {
    const o = await makeOrg();
    const { user: owner } = await makeUser(o.org.id, ['ADMIN'], null, [], { owner: true });
    const { user: admin } = await makeUser(o.org.id, ['ADMIN'], null);
    const { user: someone } = await makeUser(o.org.id, ['SITE'], o.a.id);
    for (const u of [owner, admin, someone]) used.add(u.email);
    try {
      setSandbox(false);
      const { devCode } = await requestLoginCode(someone.email, from());
      setSandbox(true);
      const stranger = address();
      await requestLoginCode(stranger, from());
      // A failed send shows the provider's error, with any address in it masked.
      const failed = await db.emailOutbox.create({
        data: { fromName: 'Bowron', to: [someone.email], cc: [], subject: 'Your Bowron sign-in code: 123456', bodyText: 'Your Bowron sign-in code is 123456', relatedType: 'login', status: 'FAILED', error: `resend: Resend 422: ${someone.email} is not valid (code 123456)` },
      });

      const res = await (await session(owner.id))();
      expect(res.status).toBe(200);
      const body = await res.json();
      const text = JSON.stringify(body);
      expect(text).not.toContain(someone.email);
      expect(text).not.toContain(stranger);
      expect(text).not.toContain(devCode!);
      expect(text).not.toContain('123456');
      expect(text).not.toMatch(/subject|bodyText|bodyHtml|sign-in code is/i);
      const byId = new Map((body.emails as { id: string }[]).map((e) => [e.id, e]));
      expect(byId.get(failed.id)).toEqual({ id: failed.id, createdAt: failed.createdAt.toISOString(), to: maskEmail(someone.email), kind: 'code', status: 'failed', error: `resend: Resend 422: ${maskEmail(someone.email)} is not valid (code ••••••)` });
      const mine = (body.emails as { to: string; kind: string; status: string }[]).filter((e) => e.to === maskEmail(stranger));
      expect(mine).toContainEqual(expect.objectContaining({ kind: 'no-trial', status: 'sent', error: null }));
      expect(body.emails.length).toBeLessThanOrEqual(100);
      expect(body.counts).toMatchObject({ hours: 24, requests: { sent: 1, 'no-account-help-sent': 1 } });
      expect(typeof body.counts.since).toBe('string');

      expect((await (await session(admin.id))()).status).toBe(403);
      expect((await (await session(someone.id))()).status).toBe(403);
      expect((await (await session(someone.id))({})).status).toBe(401);
    } finally {
      await db.user.update({ where: { id: owner.id }, data: { isPlatformOwner: false } });
    }
  });
});
