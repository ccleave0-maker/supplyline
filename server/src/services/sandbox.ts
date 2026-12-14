// Sandbox copy of Bowron (SANDBOX_MODE=on): free trials with a made-up company setup.
//
//  - "Try Bowron free" (public sign-up) only stores the request and emails a sign-in code;
//    the trial is made when that code is entered (verifyLoginCode → completeSandboxSignup),
//    i.e. once the person has shown the email is theirs. At most NEW_TRIALS_PER_DAY a day.
//  - The platform owner's "Start a trial for someone" makes one straight away.
//  - A trial organization: plan TRIAL, trialEndsAt = now + SANDBOX_TRIAL_DAYS,
//    settings.sandboxTrial = true, the person as its admin, fictional companies, a yard,
//    jobs and suppliers (all @example.com), PO numbers job-style from 101.
//  - Right after, in the background, a week of sample work (sandbox-sample.ts): order
//    lists, POs, receipts, BOLs and loads, vendor invoices. Quietly (no emails or
//    notifications), and a failure there never blocks the sign-up.
//  - Once trialEndsAt has passed its people can't sign in or use the API (lib/trial.ts).
//  - Asking for a sign-in code with an email that has no trial (or whose trial has ended)
//    emails that address a short note on how to start one (sendSignInHelp), within the same
//    limits as sign-in codes and sign-ups. The live site sends nothing in that case.
//  - A daily job deletes expired trials and every row that belongs to them.
//
// Off (404) unless SANDBOX_MODE=on.

import { randomBytes } from 'node:crypto';
import type { RequestCodeResult, SandboxSignupInput, TrialCreateInput } from '@supplyline/core/models';
import { initialsFromName, normalizeEmail } from '@supplyline/core/domain';
import { audit } from '../lib/audit';
import { requirePermission, type AuthContext } from '../lib/auth';
import { db, type Tx } from '../lib/db';
import { env, isSandbox } from '../lib/env';
import { ApiError, conflict, tooMany } from '../lib/errors';
import { rateLimit } from '../lib/rate-limit';
import { logCodeRequest, SIGNIN_HELP_EMAIL, type CodeRequestOutcome } from '../lib/signin-log';
import { isSandboxTrial, TRIAL_ENDED_MESSAGE } from '../lib/trial';
import { recordEmail, sendEmail, sendRecordedEmail } from '../integrations/email';
import { storageFor, type StorageKind } from '../integrations/storage';
import { deliveryOutcome, MAX_CODES_PER_15_MIN, recentSignInEmails, requestLoginCode, sendLoginCode, type ClientInfo } from './auth';
import { orgSetupSchema, runOrgSetup, type OrgSetup } from './platform-setup';
import { setTrialPoNumbering, startSampleData, stopSampleData, trialAuth } from './sandbox-sample';

/** Sign-up requests per IP per hour, and sign-up trials made per day for the whole sandbox. */
export const SIGNUPS_PER_IP_PER_HOUR = 5;
export const NEW_TRIALS_PER_DAY = 50;
/** A sign-up waits this long for its code to be entered. */
export const PENDING_SIGNUP_MINUTES = 30;
export const TRIALS_FULL_MESSAGE = 'Free trials are full for today, please try again tomorrow.';
/** Sign-up requests that would email a new address, per day for the whole sandbox, and per address. */
export const SIGNUP_EMAILS_PER_DAY = 300;
export const SIGNUPS_PER_EMAIL_PER_15_MIN = 5;
export const TOO_MANY_SIGNUPS_MESSAGE = 'Too many sign-ups right now, please try again later';
/** Of those, at most this many may be sign-in help notes (no trial yet / trial ended), so sign-ups always have room. */
export const SIGNIN_HELP_EMAILS_PER_DAY = 100;
/** Serializes the daily-cap count with trial creation (any number of servers). */
const TRIAL_CAP_LOCK = 72_416_001;
/** Sign-in help notes per IP per hour (their own count, so they never use up the sign-ups from that IP). */
export const SIGNIN_HELP_PER_IP_PER_HOUR = 5;
/** Serializes the sign-in help limits (counted in the database) with recording the note (any number of servers). */
const SIGNIN_HELP_LOCK = 72_416_002;

/** Pending sign-ups live in PlatformSetting (no table of their own). */
export const pendingSignupKey = (email: string) => `sandbox-signup:${email}`;
interface PendingSignup {
  name: string;
  companyName: string | null;
  createdAt: string;
}
function readPending(value: unknown): PendingSignup | null {
  const v = value as Partial<PendingSignup> | null;
  if (!v || typeof v.name !== 'string' || !v.name || typeof v.createdAt !== 'string') return null;
  if (Date.now() - Date.parse(v.createdAt) > PENDING_SIGNUP_MINUTES * 60_000) return null;
  return { name: v.name, companyName: typeof v.companyName === 'string' ? v.companyName : null, createdAt: v.createdAt };
}

/**
 * A new code was just asked for: if a sign-up is still waiting, restart its 30-minute window (keeping
 * its name and company), so the fresh 10-minute code can't outlive the sign-up it belongs to.
 * Returns whether a sign-up is waiting.
 */
export async function refreshPendingSignup(email: string): Promise<boolean> {
  const key = pendingSignupKey(email);
  const live = readPending((await db.platformSetting.findUnique({ where: { key } }))?.value);
  if (!live) return false;
  await db.platformSetting.update({ where: { key }, data: { value: { ...live, createdAt: new Date().toISOString() } } });
  return true;
}

/** True while an email has a sign-up waiting for its code (the sandbox lets the code email through). */
export async function hasPendingSignup(email: string): Promise<boolean> {
  const row = await db.platformSetting.findUnique({ where: { key: pendingSignupKey(email) } });
  return !!readPending(row?.value);
}

/** Everything here answers 404 on the live site. */
export function assertSandbox(): void {
  if (!isSandbox()) throw new ApiError(404, 'not_found', 'Not found.');
}

// ───────────────────────── Trial creation ─────────────────────────

/** The made-up companies, yard and jobs every trial starts with. */
function dummySetup(slug: string, orgName: string, owner: { name: string; email: string }): OrgSetup {
  const inbox = [owner.email]; // order and yard emails go to the person trying Bowron, nobody else
  return orgSetupSchema.parse({
    organization: { name: orgName, slug },
    owner,
    companies: [
      { code: 'CRP', name: 'Cedar Ridge Piling Ltd.', themeColor: '#E8701A', procurementEmails: inbox, yardEmails: inbox },
      { code: 'NSE', name: 'North Shore Earthworks Inc.', themeColor: '#2E7D32', procurementEmails: inbox, yardEmails: inbox },
      { code: 'SVP', name: 'Summit Valley Paving Co.', themeColor: '#1565C0', procurementEmails: inbox, yardEmails: inbox },
    ],
    yards: [
      { code: 'Y1', name: 'Main Yard', address: '1450 Gravel Pit Road', city: 'Langley', province: 'BC', lat: 49.1044, lng: -122.6604, companies: ['CRP', 'NSE', 'SVP'] },
    ],
    sampleJobs: [
      { company: 'CRP', jobNumber: '2401', name: 'Riverside Bridge Abutments', city: 'Chilliwack', province: 'BC', lat: 49.1579, lng: -121.9515 },
      { company: 'CRP', jobNumber: '2402', name: 'Harbour Seawall Piles', city: 'Nanaimo', province: 'BC', lat: 49.1659, lng: -123.9401 },
      { company: 'NSE', jobNumber: '3301', name: 'Maple Heights Subdivision', city: 'Abbotsford', province: 'BC', lat: 49.0504, lng: -122.3045 },
      { company: 'NSE', jobNumber: '3302', name: 'Hillcrest Storm Main', city: 'Kamloops', province: 'BC', lat: 50.6745, lng: -120.3273 },
      { company: 'SVP', jobNumber: '4401', name: 'Main Street Resurfacing', city: 'Vernon', province: 'BC', lat: 50.267, lng: -119.272 },
    ],
  });
}

/**
 * Made-up suppliers and a trucking company. 555-01xx numbers and example.com addresses go nowhere.
 * The suppliers are also their own accounts (AP) contacts, so invoice letters have somewhere to go.
 */
const DUMMY_CONTACTS: { type: 'VENDOR' | 'TRUCKING'; name: string; businessName: string; phone: string; email: string; companies: string[] }[] = [
  { type: 'VENDOR', name: 'Inside Sales', businessName: 'Fraser Valley Steel Supply', phone: '604-555-0110', email: 'steel.sales@example.com', companies: ['CRP', 'NSE'] },
  { type: 'VENDOR', name: 'Dana Whitfield', businessName: 'Coastal Rebar & Mesh', phone: '604-555-0124', email: 'rebar.desk@example.com', companies: ['CRP'] },
  { type: 'VENDOR', name: 'Order Desk', businessName: 'Cascade Aggregates', phone: '250-555-0137', email: 'aggregates@example.com', companies: ['NSE', 'SVP'] },
  { type: 'VENDOR', name: 'Marco Lindqvist', businessName: 'Pacific Pipe & Fittings', phone: '604-555-0151', email: 'pipe.orders@example.com', companies: ['NSE'] },
  { type: 'VENDOR', name: 'Parts Counter', businessName: 'Valley Heavy Equipment Parts', phone: '604-555-0182', email: 'parts.counter@example.com', companies: ['CRP', 'NSE'] },
  { type: 'TRUCKING', name: 'Dispatch', businessName: 'Northern Haul Ltd.', phone: '604-555-0168', email: 'dispatch@example.com', companies: [] },
];

async function addDummyContacts(orgId: string) {
  const companies = await db.company.findMany({ where: { organizationId: orgId }, select: { id: true, code: true } });
  const byCode = new Map(companies.map((c) => [c.code, c.id]));
  for (const c of DUMMY_CONTACTS) {
    const contact = await db.contact.create({
      data: { organizationId: orgId, type: c.type, name: c.name, businessName: c.businessName, phone: c.phone, email: c.email, companyId: byCode.get(c.companies[0] ?? '') ?? null, isApContact: c.type === 'VENDOR' },
    });
    for (const code of c.companies) {
      const companyId = byCode.get(code);
      if (companyId) await db.vendor.create({ data: { companyId, name: c.businessName, contactId: contact.id } });
    }
  }
}

export type TrialResult = { created: true; organizationId: string; userId: string } | { created: false; userId: string };

/**
 * Makes a trial organization for this person, unless the email already belongs to someone
 * (then nothing is made). If anything fails part-way, what was made is removed again.
 */
export async function createSandboxTrial(
  input: SandboxSignupInput,
  source: 'signup' | 'platform',
  by: AuthContext | null = null,
  opts: { dailyCap?: number } = {},
): Promise<TrialResult> {
  assertSandbox();
  const email = normalizeEmail(input.email);
  const name = input.name.trim();
  const existing = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) return { created: false, userId: existing.id };

  const days = env().SANDBOX_TRIAL_DAYS;
  const slug = `trial-${randomBytes(5).toString('hex')}`;
  const orgName = (input.companyName?.trim() || `${name.split(/\s+/)[0]}'s company`).slice(0, 160).padEnd(2, '.');

  let created: { orgId: string; userId: string };
  try {
    // The organization and its admin together: a second sign-up for the same email at the
    // same moment fails on the unique email and leaves nothing behind.
    created = await db.$transaction(async (tx) => {
      // Daily cap (sign-ups): the count and the new organization share this transaction, and a
      // Postgres advisory lock held until it commits makes a second sign-up wait, then count it.
      if (opts.dailyCap != null) {
        await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${TRIAL_CAP_LOCK})`);
        if ((await signupTrialsToday(tx)) >= opts.dailyCap) throw new ApiError(429, 'trials_full', TRIALS_FULL_MESSAGE);
      }
      const org = await tx.organization.create({
        data: { name: orgName, slug, plan: 'TRIAL', trialEndsAt: new Date(Date.now() + days * 86_400_000), settings: { sandboxTrial: true, trialSource: source } },
      });
      const user = await tx.user.create({ data: { organizationId: org.id, email, name, initials: initialsFromName(name), roles: ['ADMIN'], isPlatformOwner: false } });
      return { orgId: org.id, userId: user.id };
    });
  } catch (e) {
    if ((e as { code?: string } | null)?.code === 'P2002') {
      const now = await db.user.findUnique({ where: { email }, select: { id: true } });
      if (now) return { created: false, userId: now.id };
    }
    throw e;
  }

  try {
    await runOrgSetup(dummySetup(slug, orgName, { name, email }), undefined, { ownerIsPlatformOwner: false });
    await addDummyContacts(created.orgId);
    await setTrialPoNumbering(await trialAuth(created.orgId, created.userId));
    await audit(db, by, source === 'signup' ? 'sandbox.trial_signup' : 'sandbox.trial_created', 'Organization', created.orgId, null, { email, name, companyName: input.companyName ?? null, days }, created.orgId);
  } catch (e) {
    await deleteOrganizationCompletely(created.orgId).catch((err) => console.error('[sandbox] could not undo a half-made trial', created.orgId, err));
    throw e;
  }
  // The sample work goes in after, in the background: the sign-in isn't kept waiting, and a
  // failure there is logged and recorded but never undoes the trial (startSampleData never throws).
  await startSampleData(created.orgId, created.userId);
  return { created: true, organizationId: created.orgId, userId: created.userId };
}

/**
 * Public "Try Bowron free": stores the request and emails a sign-in code. Nothing is made
 * until the code is entered. Every email goes through the same limits, in the same order,
 * and gets the same answer whether or not it already has an account (or a deactivated
 * one), so this can't be used to find out who does.
 */
export async function sandboxSignup(input: SandboxSignupInput, client: ClientInfo): Promise<RequestCodeResult> {
  assertSandbox();
  // Note: keyed by the first X-Forwarded-For entry, like the other limits, which a client can
  // set. The per-address and sandbox-wide limits below (and the daily trial cap, counted when
  // trials are actually made) are what really bound sign-ups.
  const email = normalizeEmail(input.email);
  try {
    rateLimit(`sandbox-signup:${client.ip ?? 'local'}`, SIGNUPS_PER_IP_PER_HOUR, 60 * 60_000, 'Too many sign-ups from here. Try again in an hour.');
    rateLimit(`sandbox-signup-email:${email}`, SIGNUPS_PER_EMAIL_PER_15_MIN, 15 * 60_000, TOO_MANY_SIGNUPS_MESSAGE);
    // Sandbox-wide: sign-up requests (each one emails a code) and sign-in help notes in the last 24 hours, from the database.
    if ((await sandboxEmailsToday()).total >= SIGNUP_EMAILS_PER_DAY) throw tooMany(TOO_MANY_SIGNUPS_MESSAGE);
  } catch (e) {
    // No code goes out: one line in the sign-in log, like the other code requests.
    if ((e as { status?: number }).status === 429) logCodeRequest(email, 'rate-limited');
    throw e;
  }

  // A request still waiting for its code keeps its details (someone else can't overwrite them); a new code
  // is still sent, and its 30-minute window restarts so the new code can't outlive it.
  const key = pendingSignupKey(email);
  if (!(await refreshPendingSignup(email))) {
    const pending: PendingSignup = { name: input.name.trim(), companyName: input.companyName?.trim() || null, createdAt: new Date().toISOString() };
    await db.platformSetting.upsert({ where: { key }, create: { key, value: { ...pending } }, update: { value: { ...pending } } });
  }
  const user = await db.user.findUnique({ where: { email }, select: { id: true } });
  try {
    // Existing account: the ordinary sign-in code (and the request above is dropped at sign-in), or,
    // if its trial has ended, the note saying so (the sign-up limits above have already been applied).
    const sent = user ? await requestLoginCode(email, client, { fromSignup: true }) : await sendLoginCode(email, null, client);
    return sent.devCode ? { ok: true, devCode: sent.devCode } : { ok: true };
  } catch (e) {
    if ((e as { status?: number }).status === 429) throw tooMany(TOO_MANY_SIGNUPS_MESSAGE);
    throw e;
  }
}

/**
 * Emails the sandbox sent in the last 24 hours to people who aren't (yet) in it: sign-up requests
 * (each one emails a code) and sign-in help notes. From the database, so every server counts the same.
 */
export async function sandboxEmailsToday(client: Pick<Tx, 'platformSetting' | 'emailOutbox'> = db): Promise<{ total: number; help: number }> {
  const since = new Date(Date.now() - 86_400_000);
  const [signups, help] = await Promise.all([
    client.platformSetting.count({ where: { key: { startsWith: 'sandbox-signup:' }, updatedAt: { gt: since } } }),
    client.emailOutbox.count({ where: { relatedType: SIGNIN_HELP_EMAIL, createdAt: { gt: since } } }),
  ]);
  return { total: signups + help, help };
}

/**
 * Sandbox copy only: someone asked for a sign-in code with an email that has no trial
 * (`no-trial`), or whose trial has ended (`trial-ended`). Instead of nothing, email that address
 * a short note on what to do. No code is made. Notes have their own limits: per address (codes
 * and notes together), per IP, and sandbox-wide per day (they count toward the sign-up emails'
 * daily total, but never use up the sign-ups from an IP, and never stop an address getting a
 * code). Past a limit the note is quietly skipped, because the answer on the page must not
 * change (requestLoginCode always says "ok"). `fromSignup`: asked from "Try Bowron free", whose
 * own per-IP and per-address limits have already counted this request.
 * Returns the outcome for the sign-in log.
 */
export async function sendSignInHelp(email: string, kind: 'no-trial' | 'trial-ended', client: ClientInfo, opts: { fromSignup?: boolean } = {}): Promise<CodeRequestOutcome> {
  if (!isSandbox()) return kind === 'no-trial' ? 'no-account' : 'trial-ended';
  // In memory and before anything is awaited, so requests at the same moment can't all get past
  // the database counts below before any note has been recorded.
  if (!opts.fromSignup) {
    try {
      rateLimit(`signin-help-email:${email}`, MAX_CODES_PER_15_MIN, 15 * 60_000);
      rateLimit(`signin-help-ip:${client.ip ?? 'local'}`, SIGNIN_HELP_PER_IP_PER_HOUR, 60 * 60_000);
    } catch {
      return 'rate-limited';
    }
  }

  const days = env().SANDBOX_TRIAL_DAYS;
  const tryUrl = `${env().APP_URL.replace(/\/$/, '')}/try/`;
  const ignore = "If you didn't try to sign in, you can ignore this email.";
  const msg =
    kind === 'no-trial'
      ? {
          subject: 'No Bowron sandbox trial with this email yet',
          text:
            `You don't have a Bowron sandbox trial with this email yet, so there's no sign-in code to send.\n\n` +
            `Start your free ${days}-day trial: ${tryUrl}\n\n` +
            `If you meant the real Bowron, sign in at bowron.net.\n\n${ignore}`,
        }
      : {
          subject: 'Your Bowron trial has ended',
          text:
            `${TRIAL_ENDED_MESSAGE}\n\n` +
            `That's why there's no sign-in code. The trial is removed within a day of its end date; after that you can start a new free ${days}-day trial with this email: ${tryUrl}\n\n` +
            `To keep using Bowron for real, sign in or get in touch at bowron.net.\n\n${ignore}`,
        };
  const note = { fromName: env().EMAIL_FROM_NAME, to: [email], subject: msg.subject, text: msg.text };

  // The database limits (every server counts the same) are checked and the note recorded under one
  // lock, so two servers can't both see room for the last note. It is sent after, outside the lock.
  const record = await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${SIGNIN_HELP_LOCK})`);
    if ((await recentSignInEmails(email, { withHelp: true }, tx)) >= MAX_CODES_PER_15_MIN) return null;
    const today = await sandboxEmailsToday(tx);
    if (today.total >= SIGNUP_EMAILS_PER_DAY || today.help >= SIGNIN_HELP_EMAILS_PER_DAY) return null;
    return recordEmail(note, { organizationId: null, relatedType: SIGNIN_HELP_EMAIL, templateKey: kind === 'no-trial' ? 'NO_TRIAL' : 'TRIAL_ENDED' }, tx);
  });
  if (!record) return 'rate-limited';
  const sent = await sendRecordedEmail(record, note);
  return deliveryOutcome(sent, kind === 'no-trial' ? 'no-account-help-sent' : 'trial-ended');
}

/** Sign-up trials made in the last 24 hours (from the database, so every server counts the same). */
export async function signupTrialsToday(client: Pick<Tx, 'organization'> = db): Promise<number> {
  return client.organization.count({
    where: {
      createdAt: { gt: new Date(Date.now() - 86_400_000) },
      AND: [{ settings: { path: ['sandboxTrial'], equals: true } }, { settings: { path: ['trialSource'], equals: 'signup' } }],
    },
  });
}

/**
 * Called by verifyLoginCode (sandbox only) once the code is right: if this email has no
 * account yet but a sign-up waiting, make the trial now. Throws when today's trials are full.
 */
export async function completeSandboxSignup(email: string): Promise<void> {
  if (!isSandbox()) return;
  const key = pendingSignupKey(email);
  const row = await db.platformSetting.findUnique({ where: { key } });
  if (!row) return;
  if (await db.user.findUnique({ where: { email }, select: { id: true } })) {
    await db.platformSetting.deleteMany({ where: { key } });
    return;
  }
  const pending = readPending(row.value);
  if (!pending) return; // older than 30 minutes: the ordinary sign-in rules apply ("hasn't been invited")
  await createSandboxTrial({ name: pending.name, email, companyName: pending.companyName ?? undefined }, 'signup', null, { dailyCap: NEW_TRIALS_PER_DAY });
  await db.platformSetting.deleteMany({ where: { key } });
}

/** Platform owner: start a trial for someone (sandbox only) and email them how to sign in. */
export async function createTrialForSomeone(auth: AuthContext, input: TrialCreateInput): Promise<{ id: string }> {
  requirePermission(auth, 'platform:manage');
  assertSandbox();
  const result = await createSandboxTrial(input, 'platform', auth);
  if (!result.created) throw conflict('Someone with that email already has access.');
  const days = env().SANDBOX_TRIAL_DAYS;
  await sendEmail(
    {
      fromName: env().EMAIL_FROM_NAME,
      replyTo: auth.email,
      to: [normalizeEmail(input.email)],
      subject: 'Your Bowron trial is ready',
      text:
        `${auth.name} set up a free ${days}-day Bowron trial for you, with sample companies, jobs and suppliers to try things on.\n\n` +
        `To sign in, open ${env().APP_URL.replace(/\/$/, '')}/login/ and enter this email address: ${normalizeEmail(input.email)}\n` +
        `We'll email you a 6-digit code — no password needed.\n\n` +
        `The trial and everything in it are deleted after ${days} days.`,
    },
    { organizationId: result.organizationId, relatedType: 'sandbox_trial', relatedId: result.organizationId },
  );
  return { id: result.organizationId };
}

// ───────────────────────── Expiry and cleanup ─────────────────────────

/**
 * Sign-up requests whose code was never entered. They stop working after PENDING_SIGNUP_MINUTES
 * but are kept for a day, because the sandbox-wide limit on sign-up emails counts them.
 */
export async function cleanupStalePendingSignups(now = new Date()): Promise<number> {
  const r = await db.platformSetting.deleteMany({ where: { key: { startsWith: 'sandbox-signup:' }, updatedAt: { lt: new Date(now.getTime() - 86_400_000) } } });
  return r.count;
}

/**
 * Deletes every sandbox trial whose end date has passed, and sign-ups whose code was never
 * entered. Does nothing unless SANDBOX_MODE=on. `onlyIds` limits it to those organizations (tests).
 */
export async function cleanupExpiredSandboxTrials(opts: { now?: Date; onlyIds?: string[] } = {}): Promise<{ deleted: string[]; failed: string[] }> {
  if (!isSandbox()) return { deleted: [], failed: [] };
  const now = opts.now ?? new Date();
  if (!opts.onlyIds) await cleanupStalePendingSignups(now);
  const expired = await db.organization.findMany({
    where: { trialEndsAt: { lte: now }, settings: { path: ['sandboxTrial'], equals: true }, ...(opts.onlyIds ? { id: { in: opts.onlyIds } } : {}) },
    select: { id: true, settings: true },
  });
  const deleted: string[] = [];
  const failed: string[] = [];
  for (const o of expired) {
    if (!isSandboxTrial(o.settings)) continue;
    try {
      await deleteOrganizationCompletely(o.id);
      deleted.push(o.id);
    } catch (e) {
      console.error('[sandbox] could not delete expired trial', o.id, e);
      failed.push(o.id);
    }
  }
  return { deleted, failed };
}

// ───────────────────────── Deleting an organization completely ─────────────────────────
//
// Relations to Organization don't cascade, and many tables hang off sites, orders, POs …
// rather than the organization itself. Instead of a hand-kept list (which goes stale the
// day a table is added), the database's own catalogue drives it:
//
//  1. Start: the organization, and every row of every table that has an organizationId
//     column equal to it.
//  2. Grow: any row that must point at a row already found (a NOT NULL foreign key) can't
//     outlive it, so it is added; repeat until nothing new turns up.
//  3. Check: if anything found carries another organization's id, or a row outside the
//     set points at a row inside it (a nullable foreign key from elsewhere), stop and
//     change nothing — that would mean touching another organization.
//  4. Delete, in one transaction: clear the optional links between the rows found (this
//     breaks reference loops such as site → file → rental → site), then delete table by
//     table, children before parents. Things keyed by text rather than foreign keys go
//     too: sign-in codes, org-less outbox emails and pending sign-ups for its people's
//     (and invitees') emails, number counters (company / job / organization id), platform
//     settings whose key names the organization (e.g. pmWeekly:<orgId>, sandbox-sample:<orgId>). Stored files are removed from
//     storage once the transaction has committed.
//
// Shared tables (SHARED_TABLES) are never deleted from: the error log keeps one row per
// distinct error for everyone, with the organization / person of its first occurrence, so
// those links are cleared instead.

const q = (ident: string) => `"${ident.replace(/"/g, '""')}"`;
/** Rows shared across organizations: unlinked (organizationId / userId set to NULL), never deleted. */
const SHARED_TABLES = new Set(['ErrorEvent']);

interface ForeignKey {
  child: string;
  column: string;
  parent: string;
  parentColumn: string;
  nullable: boolean;
}
interface TableInfo {
  /** Column name → SQL type */
  columns: Map<string, string>;
  hasId: boolean;
}

async function readCatalog(tx: Tx) {
  const cols = await tx.$queryRawUnsafe<{ table: string; column: string; type: string }[]>(
    `SELECT c.relname AS "table", a.attname AS "column", format_type(a.atttypid, a.atttypmod) AS "type"
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped`,
  );
  const tables = new Map<string, TableInfo>();
  for (const r of cols) {
    if (r.table === '_prisma_migrations') continue;
    const t = tables.get(r.table) ?? { columns: new Map(), hasId: false };
    t.columns.set(r.column, r.type);
    if (r.column === 'id') t.hasId = true;
    tables.set(r.table, t);
  }
  const fkRows = await tx.$queryRawUnsafe<{ child: string; parent: string; columns: string[]; parentColumns: string[]; nullable: boolean[] }[]>(
    `SELECT c.relname AS child, p.relname AS parent,
            array(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY u(n, i) JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.n ORDER BY u.i) AS columns,
            array(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY u(n, i) JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = u.n ORDER BY u.i) AS "parentColumns",
            array(SELECT NOT a.attnotnull FROM unnest(k.conkey) WITH ORDINALITY u(n, i) JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.n ORDER BY u.i) AS nullable
       FROM pg_constraint k
       JOIN pg_class c ON c.oid = k.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_class p ON p.oid = k.confrelid
      WHERE k.contype = 'f' AND n.nspname = current_schema()`,
  );
  const fks: ForeignKey[] = fkRows.map((f) => {
    // Every relation in this schema is a single column pointing at an "id". Anything else
    // would need more care than this routine takes, so it refuses instead of guessing.
    if (f.columns.length !== 1 || f.parentColumns[0] !== 'id') throw new Error(`Can't delete safely: foreign key ${f.child}(${f.columns.join(',')}) → ${f.parent}(${f.parentColumns.join(',')}) isn't a plain id link`);
    return { child: f.child, column: f.columns[0]!, parent: f.parent, parentColumn: 'id', nullable: f.nullable[0]! };
  });
  for (const f of fks) if (!tables.get(f.parent)?.hasId) throw new Error(`Can't delete safely: ${f.parent} is referenced but has no id column`);
  return { tables, fks };
}

/** What deleteOrganizationCompletely removed, per table (shared rows it only unlinked: "<table> (unlinked, kept)"). */
export type DeleteReport = Record<string, number>;

export async function deleteOrganizationCompletely(orgId: string): Promise<DeleteReport> {
  // A trial still being filled with sample data: stop that first (it stops at its next step), so
  // it writes nothing more for an organization that's gone.
  await stopSampleData(orgId);
  const files: { provider: StorageKind; storageKey: string }[] = [];
  const report = await db.$transaction(
    async (tx) => {
      const org = await tx.organization.findUnique({ where: { id: orgId }, select: { id: true } });
      if (!org) return {};
      if (await tx.user.count({ where: { organizationId: orgId, isPlatformOwner: true } })) throw new Error('Refusing to delete the platform owner’s organization');

      const { tables, fks } = await readCatalog(tx);
      const idType = (t: string) => tables.get(t)!.columns.get('id')!;
      /** Ids found so far, per table (tables with an id column). */
      const found = new Map<string, Set<string>>();
      const add = (t: string, ids: string[]) => {
        const s = found.get(t) ?? new Set<string>();
        let grew = 0;
        for (const id of ids) if (!s.has(id)) s.add(id), grew++;
        found.set(t, s);
        return grew;
      };
      const idsOf = (t: string) => [...(found.get(t) ?? [])];

      // 1. Start.
      add('Organization', [orgId]);
      for (const [t, info] of tables) {
        if (!info.columns.has('organizationId') || !info.hasId || SHARED_TABLES.has(t)) continue;
        const rows = await tx.$queryRawUnsafe<{ id: string }[]>(`SELECT id::text AS id FROM ${q(t)} WHERE ${q('organizationId')} = $1`, orgId);
        add(t, rows.map((r) => r.id));
      }

      // 2. Grow along NOT NULL links until nothing new turns up.
      for (let grew = true; grew; ) {
        grew = false;
        for (const f of fks) {
          if (f.nullable || !tables.get(f.child)!.hasId) continue;
          const parents = idsOf(f.parent);
          if (!parents.length) continue;
          const rows = await tx.$queryRawUnsafe<{ id: string }[]>(
            `SELECT id::text AS id FROM ${q(f.child)} WHERE ${q(f.column)} = ANY($1::${idType(f.parent)}[])`,
            parents,
          );
          if (add(f.child, rows.map((r) => r.id)) > 0) grew = true;
        }
      }

      // 3. Check nothing found belongs to another organization …
      for (const [t, ids] of found) {
        if (t === 'Organization' || !tables.get(t)!.columns.has('organizationId') || !ids.size) continue;
        const other = await tx.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM ${q(t)} WHERE id = ANY($1::${idType(t)}[]) AND ${q('organizationId')} IS DISTINCT FROM $2`,
          [...ids],
          orgId,
        );
        if (other[0]!.n > 0) throw new Error(`Refusing to delete: ${other[0]!.n} ${t} row(s) linked to this organization belong to another one`);
      }
      // … and that nothing outside points in through an optional link.
      for (const f of fks) {
        if (!f.nullable) continue;
        const parents = idsOf(f.parent);
        if (!parents.length) continue;
        const inside = tables.get(f.child)!.hasId ? idsOf(f.child) : [];
        const outside = await tx.$queryRawUnsafe<{ n: number }[]>(
          tables.get(f.child)!.hasId
            ? `SELECT count(*)::int AS n FROM ${q(f.child)} WHERE ${q(f.column)} = ANY($1::${idType(f.parent)}[]) AND NOT (id = ANY($2::${idType(f.child)}[]))`
            : `SELECT count(*)::int AS n FROM ${q(f.child)} WHERE ${q(f.column)} = ANY($1::${idType(f.parent)}[])`,
          ...(tables.get(f.child)!.hasId ? [parents, inside] : [parents]),
        );
        if (outside[0]!.n > 0) throw new Error(`Refusing to delete: ${outside[0]!.n} ${f.child} row(s) outside this organization point at it (${f.child}.${f.column})`);
      }

      // Things keyed by email / id text rather than a foreign key. Invitees' emails count too,
      // unless that address is someone's account in another organization.
      const userEmails = (await tx.user.findMany({ where: { organizationId: orgId }, select: { email: true } })).map((u) => u.email);
      const inviteEmails = [...new Set((await tx.invite.findMany({ where: { organizationId: orgId }, select: { email: true } })).map((i) => i.email))];
      const elsewhere = new Set((await tx.user.findMany({ where: { email: { in: inviteEmails }, organizationId: { not: orgId } }, select: { email: true } })).map((u) => u.email));
      const emails = [...new Set([...userEmails, ...inviteEmails.filter((e) => !elsewhere.has(e))])];
      // Counters are keyed "<kind>:<id>": per company, per job, and the organization's shared PO count (po-org:<orgId>).
      const keyIds = [orgId, ...idsOf('Company'), ...idsOf('Site')];
      files.push(...(await tx.fileAsset.findMany({ where: { organizationId: orgId }, select: { provider: true, storageKey: true } })).map((f) => ({ provider: f.provider as StorageKind, storageKey: f.storageKey })));

      // 4. Clear optional links between rows that are going anyway (breaks loops).
      for (const f of fks) {
        if (!f.nullable || !tables.get(f.child)!.hasId) continue;
        const ids = idsOf(f.child);
        if (!ids.length) continue;
        await tx.$executeRawUnsafe(`UPDATE ${q(f.child)} SET ${q(f.column)} = NULL WHERE id = ANY($1::${idType(f.child)}[]) AND ${q(f.column)} IS NOT NULL`, ids);
      }

      const out: DeleteReport = {};
      // Join tables without an id column (nothing points at them): every row that hangs off a row we're deleting.
      for (const [t, info] of tables) {
        if (info.hasId) continue;
        const links = fks.filter((f) => f.child === t && idsOf(f.parent).length);
        if (!links.length) continue;
        const n = await tx.$executeRawUnsafe(
          `DELETE FROM ${q(t)} WHERE ${links.map((f, i) => `${q(f.column)} = ANY($${i + 1}::${idType(f.parent)}[])`).join(' OR ')}`,
          ...links.map((f) => idsOf(f.parent)),
        );
        if (n) out[t] = n;
      }

      // Children before parents (only NOT NULL links are left; a loop among them is refused).
      const pending = new Set([...found.keys()].filter((t) => found.get(t)!.size));
      while (pending.size) {
        const ready = [...pending].filter((t) => !fks.some((f) => !f.nullable && f.parent === t && f.child !== t && pending.has(f.child)));
        if (!ready.length) throw new Error(`Can't delete safely: required links loop between ${[...pending].join(', ')}`);
        for (const t of ready) {
          const n = await tx.$executeRawUnsafe(`DELETE FROM ${q(t)} WHERE id = ANY($1::${idType(t)}[])`, idsOf(t));
          if (n !== found.get(t)!.size) throw new Error(`Deleting ${t}: expected ${found.get(t)!.size} row(s), deleted ${n}`);
          out[t] = (out[t] ?? 0) + n;
          pending.delete(t);
        }
      }

      if (emails.length) {
        const codes = await tx.loginCode.deleteMany({ where: { email: { in: emails } } });
        if (codes.count) out.LoginCode = codes.count;
        // Org-less emails to them (e.g. a sign-in code sent before they had an account).
        const mail = await tx.emailOutbox.deleteMany({ where: { organizationId: null, OR: [{ to: { hasSome: emails } }, { cc: { hasSome: emails } }] } });
        if (mail.count) out.EmailOutbox = (out.EmailOutbox ?? 0) + mail.count;
      }
      // Platform settings that name the organization (pmWeekly:<orgId> …) or hold a pending sign-up for its people.
      const settings = await tx.platformSetting.deleteMany({
        where: { OR: [{ key: { contains: orgId } }, ...(emails.length ? [{ key: { in: emails.map(pendingSignupKey) } }] : [])] },
      });
      if (settings.count) out.PlatformSetting = settings.count;
      if (keyIds.length) {
        const n = await tx.$executeRawUnsafe(`DELETE FROM "Counter" WHERE split_part("key", ':', 2) = ANY($1::text[])`, keyIds);
        if (n) out.Counter = n;
      }
      // Audit rows with no organization that name one of its people (e.g. a failed sign-in).
      const userIds = idsOf('User');
      if (userIds.length) {
        const n = await tx.auditLog.deleteMany({ where: { organizationId: null, userId: { in: userIds } } });
        if (n.count) out.AuditLog = (out.AuditLog ?? 0) + n.count;
      }
      // Shared rows: keep them, but forget the organization and its people.
      for (const t of SHARED_TABLES) {
        const cols = tables.get(t)?.columns;
        if (!cols?.has('organizationId')) continue;
        let n = await tx.$executeRawUnsafe(`UPDATE ${q(t)} SET "organizationId" = NULL${cols.has('userId') ? ', "userId" = NULL' : ''} WHERE "organizationId" = $1`, orgId);
        if (cols.has('userId') && userIds.length) n += await tx.$executeRawUnsafe(`UPDATE ${q(t)} SET "userId" = NULL WHERE "userId" = ANY($1::text[])`, userIds);
        if (n) out[`${t} (unlinked, kept)`] = n;
      }
      return out;
    },
    { timeout: 300_000, maxWait: 30_000 },
  );

  // Stored files: only after the rows are gone for good. A file that can't be removed is
  // left behind in storage (no row points at it any more), never the other way round.
  for (const f of files) {
    try {
      await storageFor(f.provider).remove(f.storageKey);
    } catch (e) {
      console.error('[sandbox] could not remove a stored file', f.storageKey, e);
    }
  }
  if (Object.keys(report).length) console.log(`[sandbox] deleted organization ${orgId}:`, report);
  return report;
}
