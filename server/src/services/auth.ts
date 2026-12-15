import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { AuthResult, RequestCodeResult, SignInEmailItem, SignInEmailsView } from '@supplyline/core/models';
import { initialsFromName, maskEmail, normalizeEmail } from '@supplyline/core/domain';
import { db, type Tx } from '../lib/db';
import { audit } from '../lib/audit';
import { requirePermission, SESSION_DAYS, type AuthContext } from '../lib/auth';
import { hashSecret, randomToken, safeEqual, sixDigitCode } from '../lib/crypto';
import { devShowLoginCode, env, isSandbox } from '../lib/env';
import { badRequest, conflict, tooMany, unauthorized } from '../lib/errors';
import { CODE_MASK, LOGIN_CODE_EMAIL, logCodeCheck, logCodeRequest, PRIVATE_EMAIL_KINDS, redactCodes, SIGNIN_HELP_EMAIL, signInCounts, type CodeRequestOutcome } from '../lib/signin-log';
import { sandboxTrialEnded, TRIAL_ENDED_MESSAGE } from '../lib/trial';
import { sendEmail } from '../integrations/email';
import { buildMe } from './me';

const CODE_TTL_MINUTES = 10;
/** Sign-in codes per address per 15 minutes. The sandbox's help emails have the same limit, counting codes and notes together. */
export const MAX_CODES_PER_15_MIN = 5;
const MAX_ATTEMPTS = 5;

export interface ClientInfo {
  clientApp: string | null;
  clientVersion: string | null;
  userAgent: string | null;
  ip: string | null;
}

const NOT_INVITED = "This email hasn't been invited to Bowron. Ask your administrator for an invite.";

async function findActiveInvite(email: string) {
  return db.invite.findFirst({
    where: { email, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
}

/**
 * Sends a 6-digit code. Always answers "ok" so it can't be used to discover who has access.
 * The live site sends nothing to an address without access. The sandbox copy emails that
 * address a short note instead (how to start a trial, or that theirs has ended), within
 * its own limits (sendSignInHelp); the answer on the page is the same either way.
 */
export async function requestLoginCode(rawEmail: string, client: ClientInfo, opts: { fromSignup?: boolean } = {}): Promise<RequestCodeResult> {
  const email = normalizeEmail(rawEmail);
  const user = await db.user.findUnique({ where: { email }, include: { organization: { select: { settings: true, trialEndsAt: true } } } });
  const allowed = (user && user.active && !user.deletedAt) || (!user && (await findActiveInvite(email)));
  if (!allowed) {
    if (isSandbox() && !user) {
      const sandbox = await import('./sandbox');
      // "Send a new code" right after "Try Bowron free" (no account yet, a sign-up waiting).
      if (await sandbox.refreshPendingSignup(email)) return sendLoginCode(email, null, client);
      logCodeRequest(email, await sandbox.sendSignInHelp(email, 'no-trial', client, opts));
      return { ok: true };
    }
    logCodeRequest(email, user ? 'access-removed' : 'no-account');
    return { ok: true };
  }
  // Sandbox copy only: a code is no use once the trial has ended, so say that instead.
  if (isSandbox() && user && sandboxTrialEnded(user.organization)) {
    logCodeRequest(email, await (await import('./sandbox')).sendSignInHelp(email, 'trial-ended', client, opts));
    return { ok: true };
  }
  return sendLoginCode(email, user?.organizationId ?? null, client);
}

/**
 * Sign-in emails to this (normalized) address in the last 15 minutes. Codes only by default, so the
 * sandbox's help notes never stop that address from getting a code (e.g. from "Try Bowron free",
 * which the note points to); `withHelp` adds the notes, for the limit on notes.
 */
export async function recentSignInEmails(email: string, opts: { withHelp?: boolean } = {}, client: Pick<Tx, 'loginCode' | 'emailOutbox'> = db): Promise<number> {
  const since = new Date(Date.now() - 15 * 60_000);
  const [codes, help] = await Promise.all([
    client.loginCode.count({ where: { email, createdAt: { gt: since } } }),
    opts.withHelp ? client.emailOutbox.count({ where: { relatedType: SIGNIN_HELP_EMAIL, to: { has: email }, createdAt: { gt: since } } }) : 0,
  ]);
  return codes + help;
}

/** What became of a sign-in email, for the log: `delivered` when it went, else why not. */
export async function deliveryOutcome(sent: { ok: boolean; outboxId: string; held?: boolean }, delivered: CodeRequestOutcome): Promise<CodeRequestOutcome> {
  if (sent.held) return 'held';
  const row = await db.emailOutbox.findUnique({ where: { id: sent.outboxId }, select: { status: true } });
  if (row?.status === 'SENT') return delivered;
  if (row?.status === 'DISCARDED') return 'not-sent';
  if (row?.status === 'FAILED' || !sent.ok) return 'email-failed';
  return 'held';
}

/**
 * Makes a code for this (already normalized) email and emails it, within the per-email limit.
 * The caller decides who may get one: requestLoginCode, and the sandbox's "Try Bowron free".
 */
export async function sendLoginCode(email: string, organizationId: string | null, client: ClientInfo): Promise<RequestCodeResult> {
  if ((await recentSignInEmails(email)) >= MAX_CODES_PER_15_MIN) {
    logCodeRequest(email, 'rate-limited');
    throw tooMany('Too many codes requested. Wait a few minutes and try again.');
  }

  const code = sixDigitCode();
  await db.loginCode.create({
    data: {
      email,
      codeHash: hashSecret(`${email}:${code}`),
      expiresAt: new Date(Date.now() + CODE_TTL_MINUTES * 60_000),
      ip: client.ip,
    },
  });

  // The person gets the code; EmailOutbox keeps the same email with the code masked, so nobody
  // (an admin, a data export, a database copy) can read it there. Nothing resends from the copy.
  const sent = await sendEmail(
    { fromName: env().EMAIL_FROM_NAME, to: [email], ...loginCodeEmail(code) },
    { organizationId, relatedType: LOGIN_CODE_EMAIL, stored: loginCodeEmail(CODE_MASK) },
  );
  logCodeRequest(email, await deliveryOutcome(sent, 'sent'));

  return devShowLoginCode() ? { ok: true, devCode: code } : { ok: true };
}

/** The sign-in code email's subject and text. */
function loginCodeEmail(code: string) {
  return {
    subject: `Your Bowron sign-in code: ${code}`,
    text: `Your Bowron sign-in code is ${code}\n\nIt expires in ${CODE_TTL_MINUTES} minutes. If you didn't try to sign in, you can ignore this email.`,
  };
}

/** Masks every email address in a provider's error, and anything that looks like a sign-in code. */
function safeError(error: string | null): string | null {
  if (!error) return null;
  return redactCodes(error.replace(/[^\s<>"'(),;:]+@[^\s<>"'(),;:]+/g, (m) => maskEmail(m))).slice(0, 500);
}

/**
 * Masks the code in sign-in code emails kept before codes stopped being kept (and in any an older
 * copy of the server still writes during an update). Runs when the server starts and daily; safe to
 * run any number of times, and touches only those emails' text. Returns how many emails it changed.
 */
export async function redactStoredSignInCodes(): Promise<number> {
  // Postgres's word boundaries (\m \M), the same as redactCodes' \b\d{6}\b.
  const code = '\\m[0-9]{6}\\M';
  return db.$executeRaw`
    UPDATE "EmailOutbox" SET
      subject = regexp_replace(subject, ${code}, ${CODE_MASK}, 'g'),
      "bodyText" = regexp_replace("bodyText", ${code}, ${CODE_MASK}, 'g'),
      "bodyHtml" = regexp_replace("bodyHtml", ${code}, ${CODE_MASK}, 'g'),
      error = regexp_replace(error, ${code}, ${CODE_MASK}, 'g')
    WHERE "relatedType" = ${LOGIN_CODE_EMAIL}
      AND (subject ~ ${code} OR "bodyText" ~ ${code} OR "bodyHtml" ~ ${code} OR error ~ ${code})`;
}

const EMAIL_STATUS: Record<string, SignInEmailItem['status']> = { SENT: 'sent', FAILED: 'failed', REVIEW: 'held', QUEUED: 'held', DISCARDED: 'not sent' };

/**
 * Platform owner: the latest 100 sign-in emails across all organizations (codes, and the sandbox's
 * help notes), to tell whether a code went out. Addresses are masked; subjects and bodies (which
 * hold the code) are never read here. Plus this server's sign-in outcome counts for the last 24 hours.
 */
export async function listSignInEmails(auth: AuthContext): Promise<SignInEmailsView> {
  requirePermission(auth, 'platform:manage');
  const rows = await db.emailOutbox.findMany({
    where: { relatedType: { in: PRIVATE_EMAIL_KINDS } },
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: { id: true, createdAt: true, to: true, status: true, error: true, relatedType: true, templateKey: true },
  });
  return {
    emails: rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      to: r.to.map(maskEmail).join(', '),
      kind: r.relatedType === LOGIN_CODE_EMAIL ? 'code' : r.templateKey === 'TRIAL_ENDED' ? 'trial-ended' : 'no-trial',
      status: EMAIL_STATUS[r.status] ?? 'held',
      error: r.status === 'FAILED' || r.status === 'DISCARDED' ? safeError(r.error) : null,
    })),
    counts: signInCounts(),
  };
}

export async function verifyLoginCode(rawEmail: string, code: string, client: ClientInfo): Promise<AuthResult> {
  const email = normalizeEmail(rawEmail);
  const record = await db.loginCode.findFirst({
    where: { email, consumedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
  if (!record) {
    logCodeCheck(email, 'expired');
    throw badRequest('That code has expired. Request a new one.');
  }

  // The try is counted before the code is compared, in one statement, so guesses sent at the same
  // moment can't all slip in under the limit: only MAX_ATTEMPTS of them ever get compared.
  const counted = await db.$queryRaw<{ attempts: number }[]>`UPDATE "LoginCode" SET "attempts" = "attempts" + 1
    WHERE "id" = ${record.id} AND "attempts" < ${MAX_ATTEMPTS} AND "consumedAt" IS NULL RETURNING "attempts"`;
  if (!counted.length) {
    const now = await db.loginCode.findUnique({ where: { id: record.id }, select: { consumedAt: true } });
    if (now?.consumedAt) {
      logCodeCheck(email, 'expired');
      throw badRequest('That code has expired. Request a new one.');
    }
    logCodeCheck(email, 'too-many-tries');
    throw tooMany('Too many wrong tries. Request a new code.');
  }
  const attempts = counted[0]!.attempts;

  if (!safeEqual(record.codeHash, hashSecret(`${email}:${code}`))) {
    logCodeCheck(email, attempts >= MAX_ATTEMPTS ? 'locked' : 'wrong-code');
    const who = await db.user.findUnique({ where: { email }, select: { id: true, organizationId: true } });
    if (who && attempts >= MAX_ATTEMPTS) await audit(db, null, 'auth.code_locked', 'User', who.id, null, { ip: client.ip }, who.organizationId);
    throw badRequest("That code isn't right. Check the email and try again.");
  }
  // A code signs in once: if two requests bring the right code at the same moment, one wins.
  const used = await db.loginCode.updateMany({ where: { id: record.id, consumedAt: null }, data: { consumedAt: new Date() } });
  if (!used.count) {
    logCodeCheck(email, 'expired');
    throw badRequest('That code has expired. Request a new one.');
  }

  // The code is right, but the sign-in can still be refused (trial ended, access removed, not
  // invited, free trials full today), so "ok" is logged only once the session has started.
  try {
    // Sandbox copy only: someone who signed up for a free trial gets it now that they've shown the email is theirs.
    if (isSandbox()) await (await import('./sandbox')).completeSandboxSignup(email);
    const userId = await resolveUserForLogin(email, 'EMAIL', email);
    const result = await startSession(userId, client);
    logCodeCheck(email, 'ok');
    return result;
  } catch (e) {
    const status = (e as { status?: number } | null)?.status;
    const message = (e as Error | null)?.message;
    logCodeCheck(email, message === TRIAL_ENDED_MESSAGE ? 'refused-trial-ended' : status === 429 ? 'refused-trials-full' : 'refused');
    throw e;
  }
}

let googleJwks: ReturnType<typeof createRemoteJWKSet> | null = null;

export async function signInWithGoogle(idToken: string, client: ClientInfo): Promise<AuthResult> {
  const clientId = env().GOOGLE_CLIENT_ID;
  if (!clientId) throw badRequest('Google sign-in is not turned on.');
  googleJwks ??= createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
  let payload;
  try {
    ({ payload } = await jwtVerify(idToken, googleJwks, {
      issuer: ['https://accounts.google.com', 'accounts.google.com'],
      audience: clientId,
    }));
  } catch {
    throw unauthorized('Google sign-in failed. Try again or use an email code.');
  }
  const email = typeof payload.email === 'string' ? normalizeEmail(payload.email) : null;
  if (!email || payload.email_verified !== true || !payload.sub) throw unauthorized('Your Google email is not verified.');

  const userId = await resolveUserForLogin(email, 'GOOGLE', payload.sub);
  return startSession(userId, client);
}

/** Finds the user for an email, or turns a pending invite into a user. */
async function resolveUserForLogin(email: string, provider: 'EMAIL' | 'GOOGLE', subject: string): Promise<string> {
  const existing = await db.user.findUnique({ where: { email }, include: { organization: { select: { settings: true, trialEndsAt: true } } } });
  if (existing) {
    if (!existing.active || existing.deletedAt) throw unauthorized('Your access has been removed. Contact your administrator.');
    if (sandboxTrialEnded(existing.organization)) throw unauthorized(TRIAL_ENDED_MESSAGE);
    await db.authIdentity.upsert({
      where: { provider_providerSubject: { provider, providerSubject: subject } },
      create: { userId: existing.id, provider, providerSubject: subject },
      update: {},
    });
    await db.user.update({ where: { id: existing.id }, data: { lastLoginAt: new Date() } });
    return existing.id;
  }

  const invite = await findActiveInvite(email);
  if (!invite) throw unauthorized(NOT_INVITED);
  const invitedTo = await db.organization.findUnique({ where: { id: invite.organizationId }, select: { settings: true, trialEndsAt: true } });
  if (invitedTo && sandboxTrialEnded(invitedTo)) throw unauthorized(TRIAL_ENDED_MESSAGE);

  return db.$transaction(async (tx) => {
    const name = invite.name?.trim() || email.split('@')[0]!;
    const validSites = await tx.site.findMany({
      where: { id: { in: invite.siteIds }, organizationId: invite.organizationId },
      select: { id: true },
    });
    const user = await tx.user.create({
      data: {
        organizationId: invite.organizationId,
        companyId: invite.companyId,
        email,
        name,
        initials: initialsFromName(name),
        roles: invite.roles,
        lastLoginAt: new Date(),
        identities: { create: { provider, providerSubject: subject } },
        memberships: { create: validSites.map((s) => ({ siteId: s.id })) },
      },
    });
    await tx.invite.update({ where: { id: invite.id }, data: { acceptedAt: new Date() } });
    await audit(tx, null, 'user.invite_accepted', 'User', user.id, null, { email, roles: invite.roles }, invite.organizationId);
    return user.id;
  });
}

async function startSession(userId: string, client: ClientInfo): Promise<AuthResult> {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  const session = await db.session.create({
    data: {
      userId,
      tokenHash: hashSecret(token),
      clientApp: client.clientApp,
      clientVersion: client.clientVersion,
      userAgent: client.userAgent?.slice(0, 300) ?? null,
      ip: client.ip?.slice(0, 60) ?? null,
      expiresAt,
    },
  });
  return { token, expiresAt: expiresAt.toISOString(), me: await buildMe(userId, session.id) };
}

export async function logout(auth: AuthContext): Promise<void> {
  await db.session.update({ where: { id: auth.sessionId }, data: { revokedAt: new Date() } });
}

/**
 * In-app account deletion (App Store requirement). Personal data is removed and
 * the account can't sign in; business records it created stay for the company's
 * audit trail, attributed to "Deleted user".
 */
export async function deleteOwnAccount(auth: AuthContext): Promise<void> {
  if (auth.isPlatformOwner) throw conflict('The platform owner account cannot be deleted from the app.');
  if (auth.roles.includes('ADMIN')) {
    const otherAdmins = await db.user.count({
      where: { organizationId: auth.orgId, id: { not: auth.userId }, active: true, deletedAt: null, roles: { has: 'ADMIN' } },
    });
    if (otherAdmins === 0) throw conflict('You are the only admin. Make someone else an admin before deleting your account.');
  }
  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: auth.userId },
      data: {
        email: `deleted+${auth.userId}@invalid.supplyline`,
        name: 'Deleted user',
        initials: 'XX',
        phone: null,
        active: false,
        deletedAt: new Date(),
      },
    });
    await tx.authIdentity.deleteMany({ where: { userId: auth.userId } });
    await tx.session.updateMany({ where: { userId: auth.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.siteMembership.deleteMany({ where: { userId: auth.userId } });
    await tx.deviceRegistration.deleteMany({ where: { userId: auth.userId } });
    await tx.mailboxConnection.deleteMany({ where: { userId: auth.userId } });
    // Their own words for voice are personal: they go with the account.
    await tx.voiceMemory.deleteMany({ where: { userId: auth.userId } });
    await tx.loginCode.deleteMany({ where: { email: auth.email } });
    await audit(tx, auth, 'user.deleted_self', 'User', auth.userId);
  });
}
