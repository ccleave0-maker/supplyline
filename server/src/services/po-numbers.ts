// PO numbers: the one place that decides every purchase order's number.
//
// Two styles, set for the whole organization (Organization.settings.poNumbering):
//  - PREFIX (the default): each company's own prefix + next number (Company › Purchase orders),
//    counted per company — exactly as before.
//  - JOB: the PO's job number + "-PO" + a count padded to 4 digits ("26-BC265-PO0123"). The count
//    is ONE sequence shared by every company in the organization. Equipment POs use the unit
//    number in front ("VE460-PO0123"); a PO for no job and no unit uses "EQ" ("EQ-PO0123").
// With "hold until emailed" on, drafts and POs waiting for approval carry an internal placeholder
// (never shown) and get their real number at the moment they're issued and emailed to the supplier.

import { randomBytes } from 'node:crypto';
import { counterKeys, formatJobPoNumber, HELD_PO_PREFIX, isHeldPoNumber, jobPoCount } from '@supplyline/core/domain';
import { DEFAULT_PO_NUMBERING, poNumberingInput, type PoNumbering, type PoNumberingView, type PoNumberSuggestion, type PurchasingSettings } from '@supplyline/core/models';
import { can } from '@supplyline/core/permissions';
import type { Prisma } from '../generated/prisma/client';
import { audit } from '../lib/audit';
import { requirePermission, type AuthContext } from '../lib/auth';
import { currentCounter, lockCounter, nextCounter, raiseCounter } from '../lib/counters';
import { db, type Db, type Tx } from '../lib/db';
import { badRequest, conflict, forbidden } from '../lib/errors';
import { orgSettings } from './access-admin';

// ---------------------------------------------------------------------------
// The organization setting
// ---------------------------------------------------------------------------
export function poNumberingOf(settings: unknown): PoNumbering {
  const parsed = poNumberingInput.partial().safeParse((settings as { poNumbering?: unknown } | null)?.poNumbering ?? {});
  return { ...DEFAULT_PO_NUMBERING, ...(parsed.success ? parsed.data : {}) };
}

export async function orgPoNumbering(organizationId: string): Promise<PoNumbering> {
  return poNumberingOf(await orgSettings(organizationId));
}

async function numberingView(organizationId: string, s: PoNumbering): Promise<PoNumberingView> {
  const lastUsedCount = await currentCounter(db, counterKeys.organizationPo(organizationId));
  return { ...s, lastUsedCount, upcomingCount: Math.max(s.nextCount, lastUsedCount + 1) };
}

export async function getPoNumbering(auth: AuthContext): Promise<PoNumberingView> {
  if (!can(auth, 'procurement:work') && !can(auth, 'company:edit') && !can(auth, 'org:manage')) throw forbidden();
  return numberingView(auth.orgId, await orgPoNumbering(auth.orgId));
}

/** Admins only. The next count can only move forward, past counts already used. */
export async function savePoNumbering(auth: AuthContext, input: PoNumbering): Promise<PoNumberingView> {
  requirePermission(auth, 'org:manage');
  const all = await orgSettings(auth.orgId);
  const before = poNumberingOf(all);
  const lastUsed = await currentCounter(db, counterKeys.organizationPo(auth.orgId));
  if (input.nextCount !== before.nextCount && input.nextCount <= lastUsed) {
    const msg = `The next PO count must be more than ${lastUsed} — counts up to ${lastUsed} are already used.`;
    throw badRequest(msg, { fields: { nextCount: msg } });
  }
  await db.organization.update({ where: { id: auth.orgId }, data: { settings: { ...all, poNumbering: input } as Prisma.InputJsonValue } });
  await audit(db, auth, 'org.po_numbering', 'Organization', auth.orgId, before, input);
  return numberingView(auth.orgId, input);
}

// ---------------------------------------------------------------------------
// Working out numbers
// ---------------------------------------------------------------------------
export interface PoNumberContext {
  organizationId: string;
  companyId: string;
  /** The company's prefix + next number (used in PREFIX style) */
  company: Pick<PurchasingSettings, 'poPrefix' | 'poNextNumber'>;
  /** What goes in front in JOB style: the job number, or the unit number for an equipment PO; null = "EQ" */
  jobNumber: string | null;
}

/** What goes in front of a job-style PO number: the job's number, else the unit's number, else null ("EQ"). */
export async function poFrontFor(tx: Tx | Db, target: { siteId?: string | null; equipmentId?: string | null }): Promise<string | null> {
  if (target.siteId) {
    const site = await tx.site.findUnique({ where: { id: target.siteId }, select: { jobNumber: true } });
    if (site?.jobNumber) return site.jobNumber;
  }
  if (target.equipmentId) {
    const unit = await tx.equipment.findUnique({ where: { id: target.equipmentId }, select: { unitNumber: true } });
    if (unit?.unitNumber) return unit.unitNumber;
  }
  return null;
}

const padCount = (count: number) => String(count).padStart(4, '0');

/** Is this shared count already on a PO anywhere in the organization ("…-PO0123" or "…-PO123")? */
async function countUsed(tx: Tx | Db, organizationId: string, count: number, exceptId?: string) {
  const endings = [...new Set([padCount(count), String(count)])].map((d) => `-PO${d}`);
  const hit = await tx.purchaseOrder.findFirst({
    where: { organizationId, OR: endings.map((e) => ({ poNumber: { endsWith: e, mode: 'insensitive' as const } })), ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  return !!hit;
}

async function numberTaken(tx: Tx | Db, companyId: string, poNumber: string, exceptId?: string) {
  const hit = await tx.purchaseOrder.findFirst({ where: { companyId, poNumber: { equals: poNumber, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
  return !!hit;
}

function build(ctx: PoNumberContext, s: PoNumbering, value: number) {
  return s.style === 'JOB' ? formatJobPoNumber(ctx.jobNumber, value) : `${ctx.company.poPrefix}${value}`;
}

async function isFree(tx: Tx | Db, ctx: PoNumberContext, s: PoNumbering, value: number) {
  if (await numberTaken(tx, ctx.companyId, build(ctx, s, value))) return false;
  return s.style !== 'JOB' || !(await countUsed(tx, ctx.organizationId, value));
}

const counterKey = (ctx: PoNumberContext, s: PoNumbering) => (s.style === 'JOB' ? counterKeys.organizationPo(ctx.organizationId) : counterKeys.companyPo(ctx.companyId));
const floorOf = (ctx: PoNumberContext, s: PoNumbering) => (s.style === 'JOB' ? s.nextCount : ctx.company.poNextNumber);

/**
 * The number a new PO would get now (nothing is used up). JOB style needs the job / unit:
 * without one (`hasTarget` false) the number is left empty with a note.
 */
export async function suggestPoNumberFor(ctx: PoNumberContext, opts: { hasTarget: boolean }): Promise<PoNumberSuggestion> {
  const s = await orgPoNumbering(ctx.organizationId);
  if (s.holdUntilEmailed) return { poNumber: '', held: true, style: s.style, note: null };
  // JOB style with no job and no unit picked: a generic equipment PO ("EQ-PO0123"), with a note saying so.
  let value = Math.max(floorOf(ctx, s), (await currentCounter(db, counterKey(ctx, s))) + 1);
  // Skip numbers already used (typed by hand).
  for (let i = 0; i < 200 && !(await isFree(db, ctx, s, value)); i++) value++;
  const note = s.style === 'JOB' && !opts.hasTarget ? 'No job / project or unit picked — this number is for a general equipment PO (EQ). Pick a job or unit to put its number in front.' : null;
  return { poNumber: build(ctx, s, value), held: false, style: s.style, note };
}

/** Takes the next number for good (inside the caller's transaction: the counter row is locked). Skips numbers already used. */
export async function takeNextPoNumber(tx: Tx, ctx: PoNumberContext): Promise<string> {
  const s = await orgPoNumbering(ctx.organizationId);
  for (let i = 0; i < 500; i++) {
    const value = await nextCounter(tx, counterKey(ctx, s), floorOf(ctx, s));
    if (await isFree(tx, ctx, s, value)) return build(ctx, s, value);
  }
  throw conflict('Could not find a free PO number. Check the PO number settings.');
}

/** A number typed (or accepted) by hand: move the counters past it so it's never suggested again. */
async function recordPoNumber(tx: Tx, ctx: PoNumberContext, s: PoNumbering, poNumber: string) {
  // Prefix + digits (or plain digits): the company's own count — as it always worked.
  const prefix = ctx.company.poPrefix;
  const rest = prefix && poNumber.toLowerCase().startsWith(prefix.toLowerCase()) ? poNumber.slice(prefix.length) : poNumber;
  if (/^\d{1,9}$/.test(rest)) await raiseCounter(tx, counterKeys.companyPo(ctx.companyId), Number(rest));
  // "…-PO0123": the organization's shared count.
  const count = s.style === 'JOB' ? jobPoCount(poNumber) : null;
  if (count != null) await raiseCounter(tx, counterKeys.organizationPo(ctx.organizationId), count);
}

/** An internal, never-shown number for a PO still waiting for its real one. */
export const heldPoNumber = () => `${HELD_PO_PREFIX}${randomBytes(5).toString('hex').toUpperCase()}`;

/** A problem with the PO number, shown on the PO # field. */
export const poNumberFieldError = (msg: string) => badRequest(msg, { fields: { poNumber: msg } });

/**
 * The number a PO is saved with — every place that creates or renumbers a PO goes through here.
 *  - Numbers held until emailed: a new PO gets a placeholder; a held PO keeps its placeholder.
 *  - Job-style numbers where the user kept the suggestion (`auto`): the next free number is taken
 *    now, so two people offered the same suggestion each get their own count.
 *  - Otherwise the typed number is checked (not empty, not reserved, not already used in the
 *    company, and in JOB style its count not used anywhere in the organization) and counted.
 * The counter row is locked before anything is checked, so every save that gives out a number
 * (typed, suggested or taken at issue) queues on it and two POs can never get the same count.
 */
export async function poNumberForSave(tx: Tx, ctx: PoNumberContext, typed: string, current?: { id: string; poNumber: string }, opts: { auto?: boolean } = {}): Promise<string> {
  const s = await orgPoNumbering(ctx.organizationId);
  const wanted = typed.trim();
  if (current && isHeldPoNumber(current.poNumber) && (s.holdUntilEmailed || !wanted)) return current.poNumber;
  if (!current && s.holdUntilEmailed) return heldPoNumber();
  if (current && wanted.toLowerCase() === current.poNumber.toLowerCase()) return current.poNumber;
  if (!current && opts.auto && s.style === 'JOB') return takeNextPoNumber(tx, ctx);
  if (!wanted) throw poNumberFieldError('Enter the PO number');
  if (isHeldPoNumber(wanted)) throw poNumberFieldError(`PO numbers can’t start with ${HELD_PO_PREFIX} — that’s kept for POs still waiting for their number.`);
  await lockCounter(tx, counterKey(ctx, s));
  if (await numberTaken(tx, ctx.companyId, wanted, current?.id)) throw conflict(`PO ${wanted} already exists. Use the next number or open that PO.`);
  const count = s.style === 'JOB' ? jobPoCount(wanted) : null;
  if (count != null && (await countUsed(tx, ctx.organizationId, count, current?.id)))
    throw conflict(`PO count ${padCount(count)} is already used on another PO in your organization (the count is shared by all companies). Use the next number.`);
  await recordPoNumber(tx, ctx, s, wanted);
  return wanted;
}
