import { z } from 'zod';
import { emailSchema } from './common';

export const orgCreateInput = z.object({
  name: z.string().trim().min(2).max(160),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]{2,40}$/, 'Use lower-case letters, numbers and dashes'),
  adminEmail: emailSchema,
  adminName: z.string().trim().min(1).max(120),
});
export type OrgCreateInput = z.infer<typeof orgCreateInput>;

export const orgUpdateInput = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  /** Platform owner only. Off by default. */
  aiFallbackEnabled: z.boolean().optional(),
  aiFallbackMonthlyCapCad: z.number().min(0).max(100000).nullable().optional(),
  /** Subscription (platform owner) */
  plan: z.enum(['TRIAL', 'STANDARD', 'PRO', 'CUSTOM', 'FREE']).optional(),
  seats: z.number().int().min(1).max(10000).optional(),
  trialEndsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-01-31').nullable().optional(),
  billingNotes: z.string().trim().max(2000).nullable().optional(),
});
export type OrgUpdateInput = z.infer<typeof orgUpdateInput>;

export interface OrgListItem {
  id: string;
  name: string;
  slug: string;
  status: 'ACTIVE' | 'SUSPENDED';
  companyCount: number;
  userCount: number;
  aiFallbackEnabled: boolean;
  aiFallbackMonthlyCapCad: number | null;
  createdAt: string;
  plan: string;
  seats: number;
  trialEndsAt: string | null;
  billingStatus: string;
  billingNotes: string | null;
}

// ── Sandbox trials (only on the sandbox copy of Bowron) ──

/** "Try Bowron free": anyone can start a trial with made-up companies and jobs. */
export const sandboxSignupInput = z.object({
  name: z.string().trim().min(1, 'Enter your name').max(120),
  email: emailSchema,
  /** Their own company's name (optional; the trial's companies and jobs are made up) */
  companyName: z.string().trim().max(160).optional(),
});
export type SandboxSignupInput = z.infer<typeof sandboxSignupInput>;

/** The platform owner starts a trial for someone. */
export const trialCreateInput = sandboxSignupInput;
export type TrialCreateInput = SandboxSignupInput;

// ── Sign-in emails (platform owner) ──

/** One sign-in email from EmailOutbox. Addresses are masked; codes, subjects and bodies are never included. */
export interface SignInEmailItem {
  id: string;
  createdAt: string;
  /** Masked, e.g. "c***@gmail.com" */
  to: string;
  /** code: a sign-in code; no-trial / trial-ended: the sandbox's help emails (no code in them) */
  kind: 'code' | 'no-trial' | 'trial-ended';
  status: 'sent' | 'failed' | 'held' | 'not sent';
  /** Why it failed (the provider's error) or why it was not sent; addresses in it are masked too */
  error: string | null;
}

export interface SignInEmailsView {
  /** The latest 100, newest first */
  emails: SignInEmailItem[];
  /** Outcomes of sign-in code requests and code checks, kept in this server process's memory. */
  counts: {
    /** When this server process started (counts restart with it) */
    since: string;
    hours: number;
    requests: Record<string, number>;
    checks: Record<string, number>;
  };
}
