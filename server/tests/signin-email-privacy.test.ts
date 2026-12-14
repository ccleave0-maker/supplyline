import JSZip from 'jszip';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as outboxRoute } from '../app/api/v1/outbox/route';
import { sendEmail } from '../src/integrations/email';
import { hashSecret, randomToken } from '../src/lib/crypto';
import { db } from '../src/lib/db';
import { env } from '../src/lib/env';
import { resetRateLimits } from '../src/lib/rate-limit';
import { CODE_MASK, LOGIN_CODE_EMAIL, PRIVATE_EMAIL_KINDS, SIGNIN_HELP_EMAIL } from '../src/lib/signin-log';
import { listSignInEmails, redactStoredSignInCodes, requestLoginCode } from '../src/services/auth';
import { exportAllData } from '../src/services/data-export';
import { runChecks } from '../src/services/health';
import { countReview, discardOutbox, editOutbox, listOutbox, sendOutbox } from '../src/services/mail';
import { client, makeOrg, makeUser } from './helpers';

// Sign-in emails (a code, or the sandbox's help note) belong to one person. An admin of their
// organization must never be able to read them: the code would let the admin sign in as them.

const sixDigits = /\b\d{6}\b/;
let logs: string[] = [];
const saved = { ...env() };
beforeEach(() => {
  resetRateLimits();
  logs = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(env(), { SANDBOX_MODE: saved.SANDBOX_MODE, EMAIL_PROVIDER: saved.EMAIL_PROVIDER, RESEND_API_KEY: saved.RESEND_API_KEY });
});
afterAll(async () => {
  await db.$disconnect();
});

/** The console provider's print-out of an email sent to `to`. */
const printed = (to: string) => logs.filter((l) => l.includes('EMAIL (development') && l.includes(`To: ${to}`));

/** An organization with an admin, a colleague who signs in, and one ordinary email the admin should see. */
async function setup() {
  const o = await makeOrg();
  const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
  const { user: colleague } = await makeUser(o.org.id, ['PROCUREMENT'], o.a.id);
  const ordinary = await sendEmail({ fromName: 'Bowron', to: [colleague.email], subject: 'PO 4400 for review', text: 'Order 123456 is ready.' }, { organizationId: o.org.id });
  return { o, admin, colleague, ordinary };
}

/** Everything an org admin can reach about the organization's emails, as one string, plus the ids listed. */
async function adminSees(admin: Awaited<ReturnType<typeof setup>>['admin']) {
  const lists = [...(await listOutbox(admin, 'review')), ...(await listOutbox(admin, 'failed')), ...(await listOutbox(admin, 'sent'))];
  const zip = await JSZip.loadAsync((await exportAllData(admin, { includeFiles: false })).bytes);
  const exported = JSON.parse(await zip.file('data/emailOutbox.json')!.async('string')) as { id: string; relatedType: string | null }[];
  return { ids: lists.map((e) => e.id), text: JSON.stringify(lists), exported };
}

describe('sign-in emails are private to the person', () => {
  it('live: the code reaches the person, the kept copy has no code, and an org admin never sees it', async () => {
    const { o, admin, colleague, ordinary } = await setup();
    const { devCode } = await requestLoginCode(colleague.email, client);
    expect(devCode).toMatch(/^\d{6}$/);

    // The person gets the real code (the console provider stands in for the email service).
    const out = printed(colleague.email);
    expect(out.some((l) => l.includes(`Subject: Your Bowron sign-in code: ${devCode}`) && l.includes(`Your Bowron sign-in code is ${devCode}`))).toBe(true);

    // What is kept has no code.
    const row = await db.emailOutbox.findFirstOrThrow({ where: { relatedType: LOGIN_CODE_EMAIL, to: { has: colleague.email } } });
    expect(row).toMatchObject({ organizationId: o.org.id, status: 'SENT', subject: `Your Bowron sign-in code: ${CODE_MASK}` });
    expect(`${row.subject}\n${row.bodyText}\n${row.bodyHtml ?? ''}`).not.toMatch(sixDigits);
    expect(row.bodyText).toContain('It expires in 10 minutes.');

    // A failed one and a held one with a code in them (e.g. kept by an older version) are hidden as well.
    const old = { organizationId: o.org.id, fromName: 'Bowron', to: [colleague.email], cc: [], subject: 'Your Bowron sign-in code: 654321', bodyText: 'Your Bowron sign-in code is 654321', relatedType: LOGIN_CODE_EMAIL };
    const failed = await db.emailOutbox.create({ data: { ...old, status: 'FAILED', error: 'smtp: timed out' } });
    const held = await db.emailOutbox.create({ data: { ...old, status: 'REVIEW', createdAt: new Date(Date.now() - 3 * 86_400_000) } });
    const help = await db.emailOutbox.create({ data: { ...old, subject: 'Your Bowron trial has ended', bodyText: 'x', relatedType: SIGNIN_HELP_EMAIL, status: 'FAILED' } });
    const hidden = [row.id, failed.id, held.id, help.id];

    const sees = await adminSees(admin);
    expect(sees.ids).toContain(ordinary.outboxId);
    for (const id of hidden) expect(sees.ids).not.toContain(id);
    expect(sees.text).not.toContain(devCode!);
    expect(sees.text).not.toContain('654321');
    expect(sees.text).not.toMatch(/sign-in code/i);
    // The full data export: the ordinary email, none of the sign-in ones.
    expect(sees.exported.map((e) => e.id)).toContain(ordinary.outboxId);
    expect(sees.exported.filter((e) => e.relatedType && PRIVATE_EMAIL_KINDS.includes(e.relatedType))).toEqual([]);

    // Over HTTP too.
    const token = randomToken();
    await db.session.create({ data: { userId: admin.userId, tokenHash: hashSecret(token), expiresAt: new Date(Date.now() + 86_400_000) } });
    for (const show of ['review', 'failed', 'sent']) {
      const res = await outboxRoute(new Request(`http://localhost/api/v1/outbox?show=${show}`, { headers: { authorization: `Bearer ${token}` } }), { params: Promise.resolve({}) });
      expect(res.status).toBe(200);
      const ids = ((await res.json()) as { id: string }[]).map((e) => e.id);
      for (const id of hidden) expect(ids).not.toContain(id);
    }

    // Not counted on the home screen or as emails to review; the health check gives only how many failed.
    expect(await countReview(admin)).toBe(0);
    env().EMAIL_PROVIDER = 'resend';
    env().RESEND_API_KEY = 'test-key';
    const checks = await runChecks(o.org.id);
    expect(checks.find((c) => c.key === 'email')?.detail).toBe('2 sign-in email(s) failed to send in the last 24 hours, so people may not be able to sign in.');
    expect(checks.find((c) => c.key === 'work')?.detail).not.toMatch(/email/);
    env().EMAIL_PROVIDER = saved.EMAIL_PROVIDER;

    // Can't be opened, edited, sent again or discarded by id.
    for (const id of hidden) {
      await expect(editOutbox(admin, id, { to: [admin.email], cc: [], subject: 'mine now', body: 'x' })).rejects.toThrow(/not found/i);
      await expect(sendOutbox(admin, id)).rejects.toThrow(/not found/i);
      await expect(discardOutbox(admin, id)).rejects.toThrow(/not found/i);
    }
    expect((await db.emailOutbox.findUniqueOrThrow({ where: { id: held.id } })).status).toBe('REVIEW');
  });

  it('health: failed sign-in emails are counted on their own, without subjects or bodies', async () => {
    const { o, colleague } = await setup();
    env().EMAIL_PROVIDER = 'resend';
    env().RESEND_API_KEY = 'test-key';
    const emailCheck = async () => (await runChecks(o.org.id)).find((c) => c.key === 'email')!;
    expect(await emailCheck()).toMatchObject({ ok: true, detail: 'Sending with resend. No failures in 24 hours.' });

    // A revoked key on a quiet day: the only emails sent are sign-in codes, and they all fail.
    const base = { organizationId: o.org.id, fromName: 'Bowron', to: [colleague.email], cc: [], status: 'FAILED' as const, error: 'resend: 401 invalid key 778899' };
    await db.emailOutbox.create({ data: { ...base, subject: 'Your Bowron sign-in code: 778899', bodyText: 'Your Bowron sign-in code is 778899', relatedType: LOGIN_CODE_EMAIL } });
    await db.emailOutbox.create({ data: { ...base, subject: 'Your Bowron trial has ended', bodyText: 'x', relatedType: SIGNIN_HELP_EMAIL } });
    // Older than a day: not counted.
    await db.emailOutbox.create({ data: { ...base, subject: 'old', bodyText: 'x', relatedType: LOGIN_CODE_EMAIL, createdAt: new Date(Date.now() - 2 * 86_400_000) } });
    let check = await emailCheck();
    expect(check).toMatchObject({ ok: false, detail: '2 sign-in email(s) failed to send in the last 24 hours, so people may not be able to sign in.' });
    expect(check.detail).not.toMatch(sixDigits);
    expect(check.detail).not.toMatch(/sign-in code|trial/i);

    // An ordinary failed email is reported as before, pointing to Emails to review, beside the sign-in count.
    await db.emailOutbox.create({ data: { ...base, subject: 'PO 4401', bodyText: 'x', relatedType: null } });
    check = await emailCheck();
    expect(check).toMatchObject({
      ok: false,
      detail: '1 email(s) failed to send in the last 24 hours (Emails to review shows them). 2 sign-in email(s) failed to send in the last 24 hours, so people may not be able to sign in.',
    });
  });

  it('sandbox: the same, with the [Sandbox] label kept on the masked copy', async () => {
    env().SANDBOX_MODE = 'on';
    const { admin, colleague, ordinary } = await setup();
    const { devCode } = await requestLoginCode(colleague.email, client);
    expect(devCode).toMatch(/^\d{6}$/);
    expect(printed(colleague.email).some((l) => l.includes(`Subject: [Sandbox] Your Bowron sign-in code: ${devCode}`))).toBe(true);

    const row = await db.emailOutbox.findFirstOrThrow({ where: { relatedType: LOGIN_CODE_EMAIL, to: { has: colleague.email } } });
    expect(row).toMatchObject({ status: 'SENT', subject: `[Sandbox] Your Bowron sign-in code: ${CODE_MASK}` });
    expect(`${row.subject}\n${row.bodyText}`).not.toMatch(sixDigits);

    const sees = await adminSees(admin);
    expect(sees.ids).toContain(ordinary.outboxId);
    expect(sees.ids).not.toContain(row.id);
    expect(sees.text).not.toContain(devCode!);
    expect(sees.exported.map((e) => e.id)).not.toContain(row.id);
  });

  it("hands the email service the real code, and keeps no code when the service fails (even if its error quotes the email)", async () => {
    const { colleague } = await setup();
    env().EMAIL_PROVIDER = 'resend';
    env().RESEND_API_KEY = 'test-key';
    const bodies: { subject: string; text: string }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { subject: string; text: string };
      bodies.push(body);
      return new Response(`rejected "${body.subject}"`, { status: 422 });
    });
    const { devCode } = await requestLoginCode(colleague.email, client);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.subject).toBe(`Your Bowron sign-in code: ${devCode}`);
    expect(bodies[0]!.text).toContain(`Your Bowron sign-in code is ${devCode}`);

    const row = await db.emailOutbox.findFirstOrThrow({ where: { relatedType: LOGIN_CODE_EMAIL, to: { has: colleague.email } } });
    expect(row.status).toBe('FAILED');
    expect(row.error).toContain(`rejected "Your Bowron sign-in code: ${CODE_MASK}"`);
    expect(`${row.subject}\n${row.bodyText}\n${row.error}`).not.toMatch(sixDigits);
  });

  it('masks the code in sign-in emails kept by older versions, once, touching nothing else; the platform list still shows them', async () => {
    const { o, colleague, ordinary } = await setup();
    const base = { organizationId: o.org.id, fromName: 'Bowron', to: [colleague.email], cc: [] };
    const sent = await db.emailOutbox.create({
      data: { ...base, subject: 'Your Bowron sign-in code: 112233', bodyText: 'Your Bowron sign-in code is 112233\n\nIt expires in 10 minutes.', bodyHtml: '<p>112233</p>', relatedType: LOGIN_CODE_EMAIL, status: 'SENT' },
    });
    const sandbox = await db.emailOutbox.create({
      data: { ...base, organizationId: null, subject: '[Sandbox] Your Bowron sign-in code: 445566', bodyText: 'Your Bowron sign-in code is 445566', relatedType: LOGIN_CODE_EMAIL, status: 'FAILED', error: 'resend: rejected 445566' },
    });
    const before = await db.emailOutbox.findUniqueOrThrow({ where: { id: ordinary.outboxId } });

    expect(await redactStoredSignInCodes()).toBeGreaterThanOrEqual(2);
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: sent.id } })).toMatchObject({
      subject: `Your Bowron sign-in code: ${CODE_MASK}`,
      bodyText: `Your Bowron sign-in code is ${CODE_MASK}\n\nIt expires in 10 minutes.`,
      bodyHtml: `<p>${CODE_MASK}</p>`,
      status: 'SENT',
    });
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: sandbox.id } })).toMatchObject({
      subject: `[Sandbox] Your Bowron sign-in code: ${CODE_MASK}`,
      error: `resend: rejected ${CODE_MASK}`,
      status: 'FAILED',
    });
    // Other emails keep their numbers.
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: ordinary.outboxId } })).toEqual(before);
    // Running it again changes nothing.
    expect(await redactStoredSignInCodes()).toBe(0);

    // The platform owner's sign-in emails list still lists them (without subjects or bodies).
    const { auth: owner, user } = await makeUser(o.org.id, ['ADMIN'], null, [], { owner: true });
    try {
      const view = await listSignInEmails(owner);
      const ids = view.emails.map((e) => e.id);
      expect(ids).toContain(sent.id);
      expect(view.emails.find((e) => e.id === sandbox.id)).toMatchObject({ kind: 'code', status: 'failed', error: `resend: rejected ${CODE_MASK}` });
      expect(JSON.stringify(view)).not.toMatch(sixDigits);
      expect(JSON.stringify(view)).not.toMatch(/subject|bodyText|bodyHtml/);
    } finally {
      await db.user.update({ where: { id: user.id }, data: { isPlatformOwner: false } });
    }
  });
});
