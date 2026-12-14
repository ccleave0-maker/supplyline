// Sign-in logging, live and sandbox: one server log line per sign-in code request and per
// code check, so we can tell whether a code went out. Addresses are always masked
// (maskEmail), and codes or tokens are never logged.
//
// The outcomes are also counted in this process's memory, per hour for the last 24 hours,
// for the platform owner's "Sign-in emails" list. They restart when the server restarts.

import { maskEmail } from '@supplyline/core/domain';
import type { Prisma } from '../generated/prisma/client';

export type CodeRequestOutcome =
  | 'sent'
  | 'no-account'
  | 'access-removed'
  | 'no-account-help-sent'
  | 'trial-ended'
  | 'rate-limited'
  | 'email-failed'
  | 'held'
  | 'not-sent';
/** `refused-…`: the code was right, but the sign-in was refused after it (and why). */
export type CodeCheckOutcome = 'ok' | 'wrong-code' | 'locked' | 'expired' | 'too-many-tries' | 'refused-trial-ended' | 'refused-trials-full' | 'refused';

const HOURS = 24;
const startedAt = new Date();
/** Hour number (since 1970) → "request:sent" → count. At most 24 hours are kept. */
const buckets = new Map<number, Map<string, number>>();

function count(key: string, now = Date.now()) {
  const hour = Math.floor(now / 3_600_000);
  for (const h of buckets.keys()) if (h <= hour - HOURS) buckets.delete(h);
  const b = buckets.get(hour) ?? new Map<string, number>();
  b.set(key, (b.get(key) ?? 0) + 1);
  buckets.set(hour, b);
}

/** '[auth] code request c***@gmail.com -> sent' */
export function logCodeRequest(email: string, outcome: CodeRequestOutcome): void {
  console.log(`[auth] code request ${maskEmail(email)} -> ${outcome}`);
  count(`request:${outcome}`);
}

/** '[auth] code check c***@gmail.com -> ok' */
export function logCodeCheck(email: string, outcome: CodeCheckOutcome): void {
  console.log(`[auth] code check ${maskEmail(email)} -> ${outcome}`);
  count(`check:${outcome}`);
}

/** Outcome counts for the last 24 hours on this server (since it started, if that was more recent). */
export function signInCounts(now = Date.now()): { since: string; hours: number; requests: Record<string, number>; checks: Record<string, number> } {
  const hour = Math.floor(now / 3_600_000);
  const requests: Record<string, number> = {};
  const checks: Record<string, number> = {};
  for (const [h, b] of buckets) {
    if (h <= hour - HOURS) continue;
    for (const [key, n] of b) {
      const [kind, outcome] = key.split(':') as [string, string];
      const into = kind === 'request' ? requests : checks;
      into[outcome] = (into[outcome] ?? 0) + n;
    }
  }
  return { since: startedAt.toISOString(), hours: HOURS, requests, checks };
}

/** For tests. */
export const resetSignInCounts = () => buckets.clear();

/** EmailOutbox.relatedType of sign-in code emails, and of the sandbox's sign-in help emails (no code in them). */
export const LOGIN_CODE_EMAIL = 'login';
export const SIGNIN_HELP_EMAIL = 'login_help';

/**
 * Emails that belong to one person, not to their organization: sign-in codes and sign-in help.
 * They never appear on an organization's email screens, counts or data export (an admin could
 * otherwise read a colleague's sign-in code and sign in as them). Only the platform owner's
 * "Sign-in emails" list reads them, and never their subject or body.
 */
export const PRIVATE_EMAIL_KINDS: string[] = [LOGIN_CODE_EMAIL, SIGNIN_HELP_EMAIL];

/** EmailOutbox filter for an organization's emails: everything but PRIVATE_EMAIL_KINDS. (`notIn` alone would also drop emails with no relatedType.) */
export const ORG_EMAIL_WHERE: Prisma.EmailOutboxWhereInput = { OR: [{ relatedType: null }, { relatedType: { notIn: PRIVATE_EMAIL_KINDS } }] };

/** What stands in for a sign-in code in what we keep. */
export const CODE_MASK = '••••••';

/** Replaces anything that looks like a sign-in code (six digits on their own) with CODE_MASK. */
export const redactCodes = (text: string) => text.replace(/\b\d{6}\b/g, CODE_MASK);
