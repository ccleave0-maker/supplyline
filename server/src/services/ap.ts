// Accounts payable: vendor invoices in (upload or network folder), read by the
// AI, matched to the PO, subcontractor holdback, the company's approval chain
// (procurement first, extra steps, side reviews), rejections back to the
// vendor's accounts contact, holds, credits / revised invoices, paying, and
// the pay-run forecast. The invoice file follows along in the network folders.

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { displayPoNumber, matchInvoice, sameVendor, sameVendorExact, taxProfile } from '@supplyline/core/domain';
import {
  APPROVER_LABELS,
  DEFAULT_ACCOUNTING,
  accountingSettingsInput,
  type AccountingSettings,
  type ApActionInput,
  type ApDashboard,
  type ApDecisionInput,
  type ApInvoiceDetail,
  type ApInvoiceEditInput,
  type ApInvoiceSummary,
  type ApStatus,
  type ApproverType,
  type PayRunRow,
  type RejectionLetterState,
  type RejectionRecipient,
} from '@supplyline/core/models';
import { can } from '@supplyline/core/permissions';
import type { Prisma } from '../generated/prisma/client';
import { audit } from '../lib/audit';
import { claimOrConflict, claimed, withNamedLock } from '../lib/claims';
import { isStale, lockRow, staleEditMessage } from '../lib/locks';
import { setCompanySetting } from '../lib/settings';
import { isAdmin, requirePermission, type AuthContext } from '../lib/auth';
import { db, type Tx } from '../lib/db';
import { env } from '../lib/env';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { fileNameOf, isFullPath, joinIn } from '../lib/folder-path';
import { viaName } from '../integrations/email';
import { accessibleCompanyIds, assertCompanyAccessible } from './access';
import { completeIfConsumed, supplierContactFor } from './purchasing';
import { readInvoice } from './ai';
import { fileUrl, logoForPdf, saveUpload } from './files';
import { invoiceWithReports, reportsForPo } from './receiving-report';
import { fileDocument, jobLabel } from './filing';
import { discardWaitingEmails, lastTemplatedEmail, rejectionLockKey, sendTemplated } from './mail';
import { todayLocal } from './project';
import { renderRejectionLetterPdf } from '../pdf/rejection-letter-pdf';

const n = (d: { toString(): string } | null | undefined) => (d == null ? null : Number(d));
const n0 = (d: { toString(): string } | null | undefined) => (d == null ? 0 : Number(d));
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const toDate = (v: string | null | undefined) => (v ? new Date(`${v}T00:00:00Z`) : null);
const addDays = (v: string, k: number) => day(new Date(toDate(v)!.getTime() + k * 86_400_000))!;
const cents = (x: number) => Math.round(x * 100) / 100;
const money = (x: number | null) => (x == null ? '—' : x.toLocaleString('en-CA', { style: 'currency', currency: 'CAD' }));
const appLink = (p: string) => `${env().APP_URL.replace(/\/$/, '')}${p}`;
const apLink = (id: string) => `/ap/view/?id=${id}`;

// ---------------------------------------------------------------------------
// Settings (Company.settings.accounting)
// ---------------------------------------------------------------------------
export function accountingOf(settings: unknown): AccountingSettings {
  const raw = (settings as { accounting?: unknown } | null)?.accounting;
  const parsed = accountingSettingsInput.partial().safeParse(raw ?? {});
  const v = parsed.success ? parsed.data : {};
  return { ...DEFAULT_ACCOUNTING, ...v, folders: { ...DEFAULT_ACCOUNTING.folders, ...(v.folders ?? {}) } } as AccountingSettings;
}

export async function getAccountingSettings(auth: AuthContext, companyId: string) {
  requirePermission(auth, 'ap:work');
  const c = await assertCompanyAccessible(auth, companyId);
  return accountingOf(c.settings);
}

export async function saveAccountingSettings(auth: AuthContext, companyId: string, input: AccountingSettings) {
  requirePermission(auth, 'company:edit');
  await assertCompanyAccessible(auth, companyId);
  for (const [k, v] of Object.entries(input.folders)) {
    if (v && !isFullPath(v)) throw badRequest(`The ${k} folder must be a full path, e.g. P:\\AP\\Inbox or \\\\server\\share\\AP\\Inbox.`);
  }
  // Only the accounting key: a whole-value write would put back old copies of the other keys.
  await setCompanySetting(db, companyId, 'accounting', input);
  await audit(db, auth, 'company.accounting', 'Company', companyId, null, input);
  return input;
}

// ---------------------------------------------------------------------------
// Loading and views
// ---------------------------------------------------------------------------
const include = {
  vendor: { include: { contact: true } },
  purchaseOrder: {
    select: {
      id: true,
      poNumber: true,
      status: true,
      vendorId: true,
      supplierContactId: true,
      pstExempt: true,
      gstRate: true,
      pstRate: true,
      hstRate: true,
      siteId: true,
      equipmentId: true,
      vendor: { select: { name: true, contactId: true } },
      lines: { select: { id: true, lineNo: true, description: true, qty: true, unitCost: true, apLines: { select: { qty: true, invoice: { select: { id: true, status: true } } } } } },
    },
  },
  site: { select: { id: true, jobNumber: true, name: true, projectManagerId: true, province: true, pstExempt: true, subHoldbackPct: true } },
  lines: { orderBy: { lineNo: 'asc' as const } },
  approvals: { orderBy: [{ kind: 'asc' as const }, { step: 'asc' as const }] },
} satisfies Prisma.ApInvoiceInclude;
type Inv = Prisma.ApInvoiceGetPayload<{ include: typeof include }>;

/** Invoices this person may see. */
export async function apInvoiceWhere(auth: AuthContext): Promise<Prisma.ApInvoiceWhereInput> {
  // AP staff see their companies' invoices; approvers see invoices waiting on them.
  const or: Prisma.ApInvoiceWhereInput[] = [{ approvals: { some: { userId: auth.userId } } }, { site: { projectManagerId: auth.userId } }];
  if (can(auth, 'ap:work')) or.push({ companyId: { in: await accessibleCompanyIds(auth) } });
  // Operations managers see invoices with an operations-manager step or review.
  const companies = await db.company.findMany({ where: { organizationId: auth.orgId }, select: { id: true, settings: true } });
  const opsFor = companies.filter((c) => accountingOf(c.settings).opsManagerIds.includes(auth.userId)).map((c) => c.id);
  if (opsFor.length) or.push({ companyId: { in: opsFor }, approvals: { some: { approverType: 'OPS' } } });
  // Procurement sees invoices with a procurement step for their company.
  if (auth.roles.includes('PROCUREMENT')) or.push({ companyId: { in: await accessibleCompanyIds(auth) }, approvals: { some: { approverType: 'PROCUREMENT' } } });
  return { organizationId: auth.orgId, OR: or };
}

async function load(auth: AuthContext, id: string): Promise<Inv> {
  const inv = await db.apInvoice.findFirst({ where: { AND: [{ id }, await apInvoiceWhere(auth)] }, include });
  if (!inv) throw notFound('Invoice');
  return inv;
}
const loadRaw = (id: string) => db.apInvoice.findUniqueOrThrow({ where: { id }, include });

const target = (inv: Inv) => (inv.site ? `JOB#${inv.site.jobNumber} ${inv.site.name}` : inv.purchaseOrder ? `PO ${inv.purchaseOrder.poNumber}` : null);
const payable = (inv: Pick<Inv, 'total' | 'holdbackAmount'>) => (inv.total == null ? null : cents(n0(inv.total) - n0(inv.holdbackAmount)));

/** People who can act on an approval row. */
async function approverIds(inv: Inv, a: { approverType: string; userId: string | null }, settings: AccountingSettings): Promise<string[]> {
  const t = a.approverType as ApproverType;
  if (t === 'USER') return a.userId ? [a.userId] : [];
  if (t === 'PM') return inv.site?.projectManagerId ? [inv.site.projectManagerId] : [];
  if (t === 'OPS') return settings.opsManagerIds;
  if (t === 'PROCUREMENT') {
    const p = await db.user.findMany({ where: { organizationId: inv.organizationId, active: true, deletedAt: null, roles: { has: 'PROCUREMENT' }, OR: [{ companyId: inv.companyId }, { companyId: null }] }, select: { id: true } });
    return p.map((u) => u.id);
  }
  const admins = await db.user.findMany({ where: { organizationId: inv.organizationId, active: true, deletedAt: null, roles: { has: 'ADMIN' } }, select: { id: true } });
  return admins.map((u) => u.id);
}

function currentMain(inv: Inv) {
  return inv.approvals.filter((a) => a.kind === 'MAIN' && a.decision === 'PENDING').sort((a, b) => a.step - b.step)[0] ?? null;
}

async function settingsFor(companyId: string) {
  const c = await db.company.findUniqueOrThrow({ where: { id: companyId } });
  return { company: c, s: accountingOf(c.settings) };
}

async function whoLabel(a: { approverType: string; userId: string | null }, inv: Inv, names: Map<string, string>) {
  const t = a.approverType as ApproverType;
  if (t === 'USER' && a.userId) return names.get(a.userId) ?? 'A named person';
  if (t === 'PM') return inv.site?.projectManagerId ? `${names.get(inv.site.projectManagerId) ?? 'PM'} (PM)` : 'Project manager (none set — an admin)';
  return APPROVER_LABELS[t] ?? t;
}

async function canAct(auth: AuthContext, inv: Inv, a: { approverType: string; userId: string | null }) {
  if (isAdmin(auth)) return true;
  const { s } = await settingsFor(inv.companyId);
  return (await approverIds(inv, a, s)).includes(auth.userId);
}

async function toSummary(auth: AuthContext, inv: Inv, names: Map<string, string>): Promise<ApInvoiceSummary> {
  const cur = inv.status === 'IN_APPROVAL' ? currentMain(inv) : null;
  return {
    id: inv.id,
    companyId: inv.companyId,
    kind: inv.kind,
    status: inv.status,
    vendorName: inv.vendor?.name ?? inv.vendorName,
    invoiceNumber: inv.invoiceNumber,
    invoiceDate: day(inv.invoiceDate),
    dueDate: day(inv.dueDate),
    poNumber: inv.purchaseOrder?.poNumber ?? inv.poNumberText,
    purchaseOrderId: inv.purchaseOrderId,
    target: target(inv),
    total: n(inv.total),
    holdbackAmount: n(inv.holdbackAmount),
    payable: payable(inv),
    issueCount: inv.matchIssues.length,
    waitingOn: cur ? await whoLabel(cur, inv, names) : null,
    waitingOnMe: !!cur && (await canAct(auth, inv, cur)),
    receivedVia: inv.receivedVia,
    createdAt: inv.createdAt.toISOString(),
  };
}

async function nameMap(invs: Inv[], extra: string[] = []) {
  const ids = new Set<string>(extra);
  for (const i of invs) {
    for (const a of i.approvals) {
      if (a.userId) ids.add(a.userId);
      if (a.decidedById) ids.add(a.decidedById);
    }
    if (i.site?.projectManagerId) ids.add(i.site.projectManagerId);
  }
  const users = await db.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name]));
}

/** Statuses an invoice can be rejected from (the same list the Reject button uses). */
const REJECTABLE: ApStatus[] = ['RECEIVED', 'NEEDS_REVIEW', 'ON_HOLD', 'IN_APPROVAL', 'APPROVED'];
/** Statuses an invoice can be put on hold from (never paid, rejected or replaced). */
const HOLDABLE: ApStatus[] = ['RECEIVED', 'NEEDS_REVIEW', 'IN_APPROVAL', 'APPROVED'];
/** Statuses AP can still fix the details in, or send to approval from. */
const EDITABLE: ApStatus[] = ['RECEIVED', 'NEEDS_REVIEW', 'ON_HOLD'];
/** Waiting for review: what matching (rematch) may move on. */
const IN_REVIEW: ApStatus[] = ['RECEIVED', 'NEEDS_REVIEW'];

type ApContact = { id: string; name: string; businessName: string | null; email: string | null; linked: boolean };

/**
 * The vendor's accounts contact: a contact ticked “Send invoice rejections to this person” that is the
 * vendor's own contact, else one with exactly the vendor's name (no loose “contains” match) tagged to
 * this invoice's company — both trusted (`linked`). A contact shared by all companies (no company tag)
 * with exactly the vendor's name is still found, but not trusted: someone checks it before anything is
 * sent. A contact tagged to another company is never matched by name.
 */
async function apContactFor(inv: Pick<Inv, 'organizationId' | 'companyId' | 'vendorName' | 'vendor'>): Promise<ApContact | null> {
  const ownId = inv.vendor?.contactId ?? null;
  const contacts = await db.contact.findMany({
    where: { organizationId: inv.organizationId, active: true, isApContact: true, OR: [...(ownId ? [{ id: ownId }] : []), { companyId: null }, { companyId: inv.companyId }] },
    select: { id: true, name: true, businessName: true, email: true, companyId: true },
    orderBy: { createdAt: 'asc' },
  });
  const own = ownId ? contacts.find((c) => c.id === ownId) : undefined;
  if (own) return { id: own.id, name: own.name, businessName: own.businessName, email: own.email, linked: true };
  const name = inv.vendor?.name ?? inv.vendorName;
  const byName = contacts.filter((c) => (c.companyId === null || c.companyId === inv.companyId) && sameVendorExact(c.businessName ?? c.name, name)).sort((a, b) => Number(!a.companyId) - Number(!b.companyId))[0];
  return byName ? { id: byName.id, name: byName.name, businessName: byName.businessName, email: byName.email, linked: byName.companyId === inv.companyId } : null;
}

/**
 * Who gets the rejection letter: the vendor's accounts contact, else the PO's “Ordered with” (supplier)
 * contact, else the vendor's contact — the first one with an email address. Only ever the invoice's own
 * vendor (never one the invoice doesn't name): the PO's contacts only when the PO is that vendor's (a
 * wrong PO number is a common reason to reject, so a PO from another vendor never decides where the
 * letter goes). `review` says why a person should check the address first (the letter is then held in
 * Emails to review).
 */
async function rejectionRecipientFor(inv: Inv, apContact?: ApContact | null): Promise<RejectionRecipient | null> {
  const vendor = inv.vendor;
  // The vendor record can come from the PO number alone (see rematch). If the invoice names someone
  // else, none of that vendor's contacts get the letter; if it names no one, someone checks first.
  if (vendor && inv.vendorName && !sameVendor(vendor.name, inv.vendorName)) return null;
  const unconfirmed = !vendor
    ? 'The invoice isn’t matched to one of your vendors — check it’s the right supplier.'
    : !inv.vendorName
      ? 'The invoice shows no vendor name, so the vendor came from the PO number — check it’s the right supplier.'
      : null;
  const ap = apContact !== undefined ? apContact : await apContactFor(inv);
  if (ap?.email) return { name: ap.name, email: ap.email, source: 'AP_CONTACT', review: ap.linked ? unconfirmed : 'Matched by name to a contact shared by all companies — check it’s the right person.' };
  if (!vendor) return null;
  const po = inv.purchaseOrder;
  const poIsTheirs = !!po && !!inv.vendorId && po.vendorId === inv.vendorId;
  // The PO's supplier contact on its own first (no vendor fallback), then the vendor's contact.
  const supplier = poIsTheirs && po.supplierContactId ? await supplierContactFor({ supplierContactId: po.supplierContactId, vendor: { name: vendor.name, contact: null } }) : null;
  if (supplier) return { name: supplier.name ?? vendor.name, email: supplier.email, source: 'PO_SUPPLIER', review: unconfirmed };
  const own = await supplierContactFor({ vendor });
  return own ? { name: own.name ?? vendor.name, email: own.email, source: 'VENDOR_CONTACT', review: unconfirmed } : null;
}

/** What happened to the rejection letter, for the invoice page: the latest attempt (a held or failed resend beats an earlier send). */
async function rejectionLetterState(inv: Inv): Promise<RejectionLetterState | null> {
  if (inv.status !== 'REJECTED' && !inv.rejectionSentAt) return null;
  const last = await lastTemplatedEmail('ap_invoice', inv.id, 'AP_REJECTION');
  const sentAt = inv.rejectionSentAt;
  const sentBefore = sentAt ? { to: inv.rejectionSentTo, at: sentAt.toISOString() } : null;
  const newer = !sentAt || (!!last.createdAt && last.createdAt > sentAt);
  if (newer && last.state === 'HELD') return { state: last.to ? 'HELD' : 'NO_EMAIL', to: last.to, at: null, sentBefore };
  if (newer && last.state === 'FAILED') return { state: 'FAILED', to: last.to, at: null, sentBefore };
  if (sentAt) return { state: inv.rejectionSentTo?.includes('@') ? 'SENT' : 'HANDLED', to: inv.rejectionSentTo, at: sentAt.toISOString() };
  if (last.state === 'SENT') return { state: 'SENT', to: last.to, at: last.at };
  return { state: 'NONE', to: null, at: null };
}

async function toDetail(auth: AuthContext, inv: Inv): Promise<ApInvoiceDetail> {
  const names = await nameMap([inv]);
  const ap = can(auth, 'ap:work') && (await accessibleCompanyIds(auth)).includes(inv.companyId);
  const apContactP = apContactFor(inv);
  const [file, replaces, replacedBy, apContact, rejectionRecipient, rejectionLetter] = await Promise.all([
    inv.fileId ? db.fileAsset.findUnique({ where: { id: inv.fileId }, select: { id: true, fileName: true } }) : null,
    inv.replacesId ? db.apInvoice.findUnique({ where: { id: inv.replacesId }, select: { id: true, invoiceNumber: true } }) : null,
    db.apInvoice.findFirst({ where: { replacesId: inv.id }, select: { id: true, invoiceNumber: true } }),
    apContactP,
    apContactP.then((ap) => rejectionRecipientFor(inv, ap)),
    rejectionLetterState(inv),
  ]);
  const approvals = [];
  for (const a of inv.approvals) {
    approvals.push({
      id: a.id,
      kind: a.kind as 'MAIN' | 'SIDE',
      step: a.step,
      approverType: a.approverType as ApproverType,
      who: await whoLabel(a, inv, names),
      decision: a.decision,
      note: a.note,
      decidedByName: a.decidedById ? (names.get(a.decidedById) ?? null) : null,
      decidedAt: a.decidedAt?.toISOString() ?? null,
      mine: a.decision === 'PENDING' && (a.kind === 'SIDE' || (inv.status === 'IN_APPROVAL' && currentMain(inv)?.id === a.id)) && (await canAct(auth, inv, a)),
    });
  }
  const poLines = new Map((inv.purchaseOrder?.lines ?? []).map((l) => [l.id, `L${l.lineNo ?? ''} ${l.description ?? ''}`.trim()]));
  return {
    ...(await toSummary(auth, inv, names)),
    receivingReports: inv.purchaseOrderId ? await reportsForPo(inv.purchaseOrderId) : [],
    updatedAt: inv.updatedAt.toISOString(),
    siteId: inv.siteId,
    equipmentId: inv.equipmentId,
    costCode: inv.costCode,
    subtotal: n(inv.subtotal),
    gst: n(inv.gst),
    pst: n(inv.pst),
    holdbackPct: n(inv.holdbackPct),
    holdbackReleasedAt: inv.holdbackReleasedAt?.toISOString() ?? null,
    issues: inv.matchIssues,
    refInvoiceNumber: inv.refInvoiceNumber,
    replaces,
    replacedBy,
    file: file ? { id: file.id, fileName: file.fileName, url: fileUrl(file.id)! } : null,
    lines: inv.lines.map((l) => ({ id: l.id, lineNo: l.lineNo, description: l.description, qty: n(l.qty), uom: l.uom, unitPrice: n(l.unitPrice), amount: n(l.amount), poLineId: l.poLineId, poLineLabel: l.poLineId ? (poLines.get(l.poLineId) ?? null) : null })),
    approvals,
    rejectedReason: inv.rejectedReason,
    rejectionSentTo: inv.rejectionSentTo,
    rejectionSentAt: inv.rejectionSentAt?.toISOString() ?? null,
    vendorApContact: apContact ? { id: apContact.id, name: apContact.businessName ? `${apContact.name} (${apContact.businessName})` : apContact.name, email: apContact.email } : null,
    rejectionRecipient,
    vendorContactId: inv.vendor?.contactId ?? null,
    rejectionLetter,
    holdReason: inv.holdReason,
    paidAt: day(inv.paidAt),
    paymentRef: inv.paymentRef,
    notes: inv.notes,
    folderState: inv.folderState,
    can: {
      edit: ap && EDITABLE.includes(inv.status),
      sendToApproval: ap && EDITABLE.includes(inv.status),
      reject: ap && REJECTABLE.includes(inv.status),
      hold: ap && HOLDABLE.includes(inv.status),
      markPaid: ap && inv.status === 'APPROVED',
      sendRejection: ap && inv.status === 'REJECTED',
      releaseHoldback: ap && n0(inv.holdbackAmount) > 0 && !inv.holdbackReleasedAt && inv.status === 'PAID',
    },
  };
}

export async function getApInvoice(auth: AuthContext, id: string) {
  return toDetail(auth, await load(auth, id));
}

export async function listApInvoices(
  auth: AuthContext,
  f: { show?: 'inbox' | 'approval' | 'mine' | 'approved' | 'paid' | 'rejected' | 'hold' | 'all'; q?: string; siteId?: string; companyId?: string },
): Promise<ApInvoiceSummary[]> {
  const statuses: Record<string, ApStatus[] | undefined> = {
    inbox: ['RECEIVED', 'NEEDS_REVIEW'],
    approval: ['IN_APPROVAL'],
    mine: ['IN_APPROVAL'],
    approved: ['APPROVED'],
    paid: ['PAID'],
    rejected: ['REJECTED'],
    hold: ['ON_HOLD'],
    all: undefined,
  };
  const st = statuses[f.show ?? 'inbox'];
  const q = f.q?.trim();
  const rows = await db.apInvoice.findMany({
    where: {
      AND: [
        await apInvoiceWhere(auth),
        st ? { status: { in: st } } : {},
        f.siteId ? { siteId: f.siteId } : {},
        f.companyId ? { companyId: f.companyId } : {},
        q ? { OR: [{ invoiceNumber: { contains: q, mode: 'insensitive' } }, { vendorName: { contains: q, mode: 'insensitive' } }, { poNumberText: { contains: q, mode: 'insensitive' } }] } : {},
      ],
    },
    include,
    orderBy: { createdAt: 'desc' },
    take: 300,
  });
  const names = await nameMap(rows);
  const list = await Promise.all(rows.map((r) => toSummary(auth, r, names)));
  return f.show === 'mine' ? list.filter((x) => x.waitingOnMe) : list;
}

// ---------------------------------------------------------------------------
// In: upload / network folder → read → match → approval or review
// ---------------------------------------------------------------------------
export async function receiveInvoice(auth: AuthContext, companyId: string, file: File, opts: { via?: 'UPLOAD' | 'FOLDER' | 'SYNC'; sourcePath?: string } = {}) {
  requirePermission(auth, 'ap:work');
  await assertCompanyAccessible(auth, companyId);
  const asset = await saveUpload({ organizationId: auth.orgId, companyId, uploadedById: auth.userId, kind: 'AP_INVOICE', file, maxBytes: 30 * 1_048_576 });
  const inv = await db.apInvoice.create({
    data: { organizationId: auth.orgId, companyId, fileId: asset.id, receivedVia: opts.via ?? 'UPLOAD', sourcePath: opts.sourcePath ?? null, folderState: opts.sourcePath ? 'INBOX' : null, createdById: auth.userId, matchIssues: [] },
  });
  await audit(db, auth, 'ap.receive', 'ApInvoice', inv.id, null, { fileName: file.name, via: opts.via ?? 'UPLOAD' });
  // Read it with the AI if that's on; otherwise someone types the details in.
  try {
    const r = await readInvoice(auth, file, companyId);
    // The invoice is in the inbox while the AI reads it (that can take a while), so someone may have typed the
    // details in meanwhile. The reading fills them in only while they are still empty (and AP can still change
    // them), decided under the invoice's row lock: a clerk's details are never overwritten or added to. A Hold,
    // a Re-check or the Sync app moving the file in between doesn't count: the reading still goes in.
    const applied = await db.$transaction(async (tx) => {
      const now = await lockedForReading(tx, inv.id);
      if (!now.blank || !EDITABLE.includes(now.status)) {
        // Their details stand; the reading is kept (and if nobody has typed anything in, say so).
        await tx.apInvoice.update({ where: { id: inv.id }, data: { aiRaw: r as unknown as object, ...(now.blank ? { matchIssues: { push: READ_TOO_LATE } } : {}) } });
        return false;
      }
      await tx.apInvoice.update({
        where: { id: inv.id },
        data: {
          kind: r.documentType === 'CREDIT' ? 'CREDIT' : 'INVOICE',
          vendorName: r.vendorName,
          invoiceNumber: r.invoiceNumber,
          invoiceDate: toDate(r.invoiceDate),
          dueDate: toDate(r.dueDate),
          poNumberText: r.poNumber?.replace(/^P\.?O\.?\s*#?\s*/i, '') ?? null,
          subtotal: r.subtotal,
          gst: r.gst,
          pst: r.pst,
          total: r.total,
          refInvoiceNumber: r.documentType !== 'INVOICE' ? r.refInvoiceNumber : null,
          readByAi: true,
          aiRaw: r as unknown as object,
        },
      });
      for (const [i, l] of (r.lines ?? []).entries())
        await tx.apInvoiceLine.create({ data: { invoiceId: inv.id, lineNo: i + 1, description: String(l.description ?? '').slice(0, 500) || `Line ${i + 1}`, qty: l.qty, uom: l.uom, unitPrice: l.unitPrice, amount: l.amount } });
      return true;
    });
    // Not filled in: whoever typed the details in has saved (and re-checked) them, or it has moved on.
    if (!applied) return getApInvoice(auth, inv.id);
  } catch (e) {
    // A note to type the details in (and into review, unless someone has moved it on), unless someone already has.
    const note = `Not read automatically (${(e as Error).message.slice(0, 120)}). Type in the details.`;
    await db.$transaction(async (tx) => {
      const now = await lockedForReading(tx, inv.id);
      if (now.blank) await tx.apInvoice.update({ where: { id: inv.id }, data: { matchIssues: { push: note }, ...(now.status === 'RECEIVED' ? { status: 'NEEDS_REVIEW' } : {}) } });
    });
    return getApInvoice(auth, inv.id);
  }
  await linkRevision(auth, inv.id);
  await rematch(auth, inv.id);
  return getApInvoice(auth, inv.id);
}

/** The note when the AI's reading came back after the invoice had moved on with nothing typed in. */
const READ_TOO_LATE = 'The automatic reading finished after this invoice had moved on, so its details weren’t filled in. Check them against the file.';

/**
 * Locks the invoice row (until the transaction ends) and says whether its details are still empty: nobody
 * has typed any in and the AI hasn't filled them. A clerk's save takes the same row lock, so the answer
 * can't change before the caller's write.
 */
async function lockedForReading(tx: Tx, id: string): Promise<{ status: ApStatus; blank: boolean }> {
  await lockRow(tx, 'ApInvoice', id);
  const now = await tx.apInvoice.findUniqueOrThrow({
    where: { id },
    select: { status: true, readByAi: true, vendorName: true, invoiceNumber: true, invoiceDate: true, dueDate: true, poNumberText: true, subtotal: true, gst: true, pst: true, total: true, refInvoiceNumber: true, _count: { select: { lines: true } } },
  });
  const typed = [now.vendorName, now.invoiceNumber, now.invoiceDate, now.dueDate, now.poNumberText, now.subtotal, now.gst, now.pst, now.total, now.refInvoiceNumber].some((v) => v != null && v !== '');
  return { status: now.status as ApStatus, blank: !now.readByAi && !typed && now._count.lines === 0 };
}

/** A credit / revised invoice that refers to a rejected one: take it out of the Rejection Area. */
async function linkRevision(auth: AuthContext, id: string) {
  const inv = await loadRaw(id);
  if (!inv.refInvoiceNumber) return;
  const candidates = await db.apInvoice.findMany({
    where: { companyId: inv.companyId, id: { not: id }, invoiceNumber: { equals: inv.refInvoiceNumber, mode: 'insensitive' }, status: { in: ['REJECTED', 'ON_HOLD', 'NEEDS_REVIEW'] } },
    include: { vendor: true },
  });
  const original = candidates.find((c) => !inv.vendorName || sameVendor(c.vendor?.name ?? c.vendorName, inv.vendorName));
  if (!original) {
    await db.apInvoice.update({ where: { id }, data: { matchIssues: { push: `Refers to invoice ${inv.refInvoiceNumber}, which wasn't found — match it by hand.` } } });
    return;
  }
  await db.$transaction(async (tx) => {
    await tx.apInvoice.update({ where: { id: original.id }, data: { status: 'REPLACED' } });
    await tx.apInvoice.update({ where: { id }, data: { replacesId: original.id, purchaseOrderId: original.purchaseOrderId, poNumberText: inv.poNumberText ?? original.poNumberText } });
    await audit(tx, auth, 'ap.replaced', 'ApInvoice', original.id, null, { by: id });
  });
  await moveFile(original.id, 'REPLACED');
  await notifyAp(inv.organizationId, inv.companyId, `${inv.kind === 'CREDIT' ? 'Credit' : 'Revised invoice'} received for invoice ${inv.refInvoiceNumber}`, `It has been matched to the rejected invoice and sent on for approval.`, apLink(id));
}

async function notifyAp(orgId: string, companyId: string, title: string, body: string, link: string) {
  const people = await db.user.findMany({ where: { organizationId: orgId, active: true, deletedAt: null, OR: [{ roles: { has: 'AP' } }, { roles: { has: 'ADMIN' } }], AND: [{ OR: [{ companyId }, { companyId: null }] }] }, select: { id: true } });
  if (people.length) await db.notification.createMany({ data: people.map((p) => ({ userId: p.id, type: 'ap', title, body, link })) });
}

/** Work out vendor, PO, job, holdback and what doesn't match; then approval or review. */
export async function rematch(auth: AuthContext, id: string) {
  const inv = await loadRaw(id);
  const { s } = await settingsFor(inv.companyId);
  // Vendor and PO
  const poNumber = inv.poNumberText?.trim() || null;
  const po = poNumber
    ? await db.purchaseOrder.findFirst({ where: { companyId: inv.companyId, poNumber: { equals: poNumber, mode: 'insensitive' } }, select: { id: true, vendorId: true } })
    : inv.purchaseOrderId
      ? { id: inv.purchaseOrderId, vendorId: null }
      : null;
  let vendorId = inv.vendorId;
  if (!vendorId && inv.vendorName) {
    const vendors = await db.vendor.findMany({ where: { companyId: inv.companyId }, select: { id: true, name: true } });
    vendorId = vendors.find((v) => sameVendor(v.name, inv.vendorName))?.id ?? null;
  }
  if (!vendorId && po?.vendorId) vendorId = po.vendorId;
  await db.apInvoice.update({ where: { id }, data: { purchaseOrderId: po?.id ?? null, vendorId } });
  const fresh = await loadRaw(id);
  const p = fresh.purchaseOrder;
  // A complete PO is locked: credits still post, but a new invoice goes to the rejection area to be investigated.
  if (p?.status === 'CLOSED' && fresh.kind !== 'CREDIT' && IN_REVIEW.includes(fresh.status)) {
    const reason = `PO ${p.poNumber} is complete (invoiced in full). A new invoice against it needs investigating — an admin can reopen the PO if it’s genuine.`;
    // The supplier's letter says it in plain words, without our internal note (kept for every resend too).
    const letterReason = `PO ${p.poNumber} is already complete: it has been invoiced in full, so another invoice against it can’t be paid.`;
    // Still waiting for review, checked in the same write (as in reject()): two re-checks at once (or a
    // re-check and a save) can't both reject it and send the supplier two letters.
    if (!(await claimed(db.apInvoice.updateMany({ where: { id, status: { in: IN_REVIEW } }, data: { status: 'REJECTED', rejectedReason: reason, letterReason, rejectedAt: new Date() } })))) return;
    await audit(db, auth, 'ap.complete_po_invoice', 'ApInvoice', id, null, { poNumber: p.poNumber });
    await moveFile(id, 'REJECTED');
    await notifyAp(fresh.organizationId, fresh.companyId, `Invoice against complete PO ${p.poNumber}`, reason, apLink(id));
    // The supplier gets the rejection letter too (with letterReason).
    await sendRejectionLetter(auth, id);
    return;
  }
  const dup = fresh.invoiceNumber
    ? await db.apInvoice.count({ where: { companyId: fresh.companyId, id: { not: id }, invoiceNumber: { equals: fresh.invoiceNumber, mode: 'insensitive' }, status: { notIn: ['REPLACED'] }, ...(fresh.vendorId ? { vendorId: fresh.vendorId } : { vendorName: fresh.vendorName }) } })
    : 0;
  const result = matchInvoice(
    {
      vendorName: fresh.vendor?.name ?? fresh.vendorName,
      invoiceNumber: fresh.invoiceNumber,
      poNumber: fresh.poNumberText ?? p?.poNumber ?? null,
      subtotal: n(fresh.subtotal),
      gst: n(fresh.gst),
      pst: n(fresh.pst),
      total: n(fresh.total),
      lines: fresh.kind === 'CREDIT' ? [] : fresh.lines.map((l) => ({ description: l.description, qty: n(l.qty), unitPrice: n(l.unitPrice), amount: n(l.amount) })),
    },
    p
      ? {
          poNumber: p.poNumber,
          vendorName: p.vendor.name,
          status: p.status,
          pstExempt: p.pstExempt,
          gstRate: n0(p.gstRate),
          pstRate: n0(p.pstRate),
          hstRate: n0(p.hstRate),
          lines: p.lines.map((l) => ({
            id: l.id,
            description: l.description ?? '',
            qty: n0(l.qty),
            unitCost: n(l.unitCost),
            alreadyInvoiced: l.apLines.filter((x) => x.invoice.id !== id && !['REJECTED', 'REPLACED'].includes(x.invoice.status)).reduce((a, x) => a + n0(x.qty), 0),
          })),
        }
      : null,
    { tolerancePct: s.priceTolerancePct, duplicate: dup > 0 },
  );
  // Subcontractor holdback, set on the project.
  const siteId = p?.siteId ?? fresh.siteId;
  let holdbackPct: number | null = null;
  if (siteId && fresh.kind === 'INVOICE') {
    const site = await db.site.findUnique({ where: { id: siteId }, select: { subHoldbackPct: true } });
    const vendorName = fresh.vendor?.name ?? fresh.vendorName;
    const subs = await db.contact.findMany({ where: { organizationId: fresh.organizationId, type: 'SUBCONTRACTOR', active: true }, select: { id: true, name: true, businessName: true } });
    const sub = subs.find((c) => (fresh.vendor?.contactId && c.id === fresh.vendor.contactId) || sameVendor(c.businessName ?? c.name, vendorName));
    if (sub) {
      const override = await db.subHoldback.findUnique({ where: { siteId_contactId: { siteId, contactId: sub.id } } });
      holdbackPct = override ? n0(override.pct) : site?.subHoldbackPct != null ? n0(site.subHoldbackPct) : null;
    }
  }
  const sub = n(fresh.subtotal) ?? (fresh.total != null ? n0(fresh.total) - n0(fresh.gst) - n0(fresh.pst) : null);
  const holdbackAmount = holdbackPct && sub != null ? cents((sub * holdbackPct) / 100) : null;
  const terms = s.defaultTermsDays;
  await db.$transaction(async (tx) => {
    await tx.apInvoice.update({
      where: { id },
      data: {
        siteId,
        equipmentId: p?.equipmentId ?? fresh.equipmentId,
        matchIssues: result.issues,
        holdbackPct,
        holdbackAmount,
        dueDate: fresh.dueDate ?? (fresh.invoiceDate ? toDate(addDays(day(fresh.invoiceDate)!, terms)) : null),
      },
    });
    for (const [i, l] of fresh.lines.entries()) await tx.apInvoiceLine.update({ where: { id: l.id }, data: { poLineId: result.lineMatches[i] ?? l.poLineId } });
  });
  if (IN_REVIEW.includes(fresh.status)) {
    // Only while it is still waiting for review: never pulls back an invoice someone moved on meanwhile.
    if (result.issues.length) await db.apInvoice.updateMany({ where: { id, status: { in: IN_REVIEW } }, data: { status: 'NEEDS_REVIEW' } });
    else await startApproval(auth, id, null, IN_REVIEW);
  }
}

/**
 * Build the approval chain from the company settings and tell the first approver. Only from `from`
 * (checked in the same write): when two people send it at once, or it moves on meanwhile, the second
 * gets a 409 (AP pressing Send to approval) or nothing happens (`quiet`, from matching).
 */
async function startApproval(auth: AuthContext, id: string, note?: string | null, from: ApStatus[] = EDITABLE, quiet = from === IN_REVIEW) {
  const inv = await loadRaw(id);
  const { s, company } = await settingsFor(inv.companyId);
  const started = await db.$transaction(async (tx) => {
    // The claim: the row stays locked until the chain is rebuilt, so a decision can't be wiped by a second start.
    if (!(await claimed(tx.apInvoice.updateMany({ where: { id, status: { in: from } }, data: { status: 'IN_APPROVAL' } })))) {
      if (quiet) return false;
      throw conflict('This invoice has already been sent to approval (or has moved on). Reload the page to see where it is.');
    }
    await tx.apApproval.deleteMany({ where: { invoiceId: id } });
    const steps: { approverType: string; userId: string | null }[] = [];
    if (s.procurementStep) steps.push({ approverType: 'PROCUREMENT', userId: null });
    for (const e of s.extraSteps) steps.push({ approverType: e.type, userId: e.userId ?? null });
    for (const [i, st] of steps.entries()) await tx.apApproval.create({ data: { invoiceId: id, kind: 'MAIN', step: i + 1, ...st } });
    for (const [i, r] of s.sideReviews.entries()) await tx.apApproval.create({ data: { invoiceId: id, kind: 'SIDE', step: i + 1, approverType: r.type, userId: r.userId ?? null } });
    await tx.apInvoice.update({ where: { id }, data: { status: steps.length ? 'IN_APPROVAL' : 'APPROVED', approvedAt: steps.length ? null : new Date(), holdReason: null, ...(note ? { notes: [inv.notes, `Sent to approval: ${note}`].filter(Boolean).join('\n') } : {}) } });
    await audit(tx, auth, 'ap.to_approval', 'ApInvoice', id, null, { steps: steps.length, note });
    return true;
  });
  if (!started) return;
  const after = await loadRaw(id);
  if (after.status === 'APPROVED') {
    await moveFile(id, 'APPROVED');
    await fileApproved(id);
    if (after.purchaseOrderId) await completeIfConsumed(after.purchaseOrderId);
    return;
  }
  await moveFile(id, 'IN_REVIEW');
  await askNext(after, company);
  // Side reviewers: a heads-up.
  for (const a of after.approvals.filter((x) => x.kind === 'SIDE')) await tellApprovers(after, a, company, true);
}

async function tellApprovers(inv: Inv, a: { approverType: string; userId: string | null }, company: { name: string; settings: unknown }, side = false) {
  const ids = await approverIds(inv, a, accountingOf(company.settings));
  const people = ids.length
    ? await db.user.findMany({ where: { id: { in: ids }, active: true, deletedAt: null }, select: { id: true, email: true } })
    : await db.user.findMany({ where: { organizationId: inv.organizationId, active: true, deletedAt: null, roles: { has: 'ADMIN' } }, select: { id: true, email: true } });
  if (!people.length) return;
  const title = side ? `Review invoice ${inv.invoiceNumber ?? ''} (FYI)` : `Approve invoice ${inv.invoiceNumber ?? ''}`;
  await db.notification.createMany({ data: people.map((p) => ({ userId: p.id, type: 'ap_approval', title, body: `${inv.vendor?.name ?? inv.vendorName ?? 'Vendor'} · ${money(n(inv.total))}`, link: apLink(inv.id) })) });
  if (!side)
    await sendTemplated({
      organizationId: inv.organizationId,
      companyId: inv.companyId,
      key: 'AP_APPROVAL_REQUEST',
      vars: {
        invoiceNumber: inv.invoiceNumber ?? '(no number)',
        vendorName: inv.vendor?.name ?? inv.vendorName ?? 'the vendor',
        total: money(n(inv.total)),
        target: target(inv) ?? '—',
        poNumber: inv.purchaseOrder?.poNumber ?? inv.poNumberText ?? '',
        matchNote: inv.matchIssues.length ? `Note: ${inv.matchIssues.join(' ')}` : `Matches PO ${inv.purchaseOrder?.poNumber ?? ''}.`,
        link: appLink(apLink(inv.id)),
        companyName: company.name,
      },
      to: people.map((p) => p.email),
      fromName: viaName(company.name),
      relatedType: 'ap_invoice',
      relatedId: inv.id,
    });
}

async function askNext(inv: Inv, company: { name: string; settings: unknown }) {
  const cur = currentMain(inv);
  if (cur) await tellApprovers(inv, cur, company);
}

// ---------------------------------------------------------------------------
// Approve / pass / reject / hold (main steps) and review / flag (side)
// ---------------------------------------------------------------------------
export async function decide(auth: AuthContext, id: string, input: ApDecisionInput) {
  const inv = await load(auth, id);
  const a = inv.approvals.find((x) => x.id === input.approvalId);
  if (!a || a.decision !== 'PENDING') throw conflict('That step has already been done.');
  if (!(await canAct(auth, inv, a))) throw forbidden('This step is for someone else.');
  const { company } = await settingsFor(inv.companyId);
  if (a.kind === 'SIDE') {
    if (!['REVIEWED', 'FLAGGED'].includes(input.decision)) throw badRequest('Side reviews are “Looks OK” or “Flag a concern”.');
    await claimOrConflict(db.apApproval.updateMany({ where: { id: a.id, decision: 'PENDING' }, data: { decision: input.decision, note: input.note ?? null, decidedById: auth.userId, decidedAt: new Date() } }), 'That step has already been done.');
    if (input.decision === 'FLAGGED') await notifyAp(inv.organizationId, inv.companyId, `Concern flagged on invoice ${inv.invoiceNumber ?? ''}`, `${auth.name}: ${input.note ?? '(no note)'}`, apLink(id));
    await audit(db, auth, 'ap.side_review', 'ApInvoice', id, null, input);
    return getApInvoice(auth, id);
  }
  if (inv.status !== 'IN_APPROVAL' || currentMain(inv)?.id !== a.id) throw conflict('It isn’t this step’s turn yet.');
  if (!['APPROVED', 'PASSED', 'REJECTED', 'HOLD'].includes(input.decision)) throw badRequest('Choose approve, pass, reject or hold.');
  if (input.decision === 'PASSED' && a.approverType !== 'PROCUREMENT') throw badRequest('Only procurement can pass on an invoice.');
  if ((input.decision === 'REJECTED' || input.decision === 'HOLD') && !input.note) throw badRequest('Say why, so AP / the vendor know what to fix.');
  // Record the step only if it is still waiting and the invoice is still in approval, in one write: two people
  // sharing a step can't both approve it, and an approval can't land on an invoice AP has just rejected.
  await claimOrConflict(
    db.apApproval.updateMany({ where: { id: a.id, decision: 'PENDING', invoice: { status: 'IN_APPROVAL' } }, data: { decision: input.decision, note: input.note ?? null, decidedById: auth.userId, decidedAt: new Date() } }),
    'That step has already been done (or the invoice has moved on). Reload the page to see where it is.',
  );
  await audit(db, auth, 'ap.decide', 'ApInvoice', id, null, input);
  if (input.decision === 'REJECTED') return reject(auth, id, input.note!);
  if (input.decision === 'HOLD') return hold(auth, id, input.note!);
  const after = await loadRaw(id);
  if (!currentMain(after)) {
    // The last step: approved only if it is still in approval (it may have been rejected or held meanwhile).
    if (!(await claimed(db.apInvoice.updateMany({ where: { id, status: 'IN_APPROVAL' }, data: { status: 'APPROVED', approvedAt: new Date() } })))) return getApInvoice(auth, id);
    await moveFile(id, 'APPROVED');
    await fileApproved(id);
    if (inv.purchaseOrderId) await completeIfConsumed(inv.purchaseOrderId);
    await notifyAp(inv.organizationId, inv.companyId, `Invoice ${inv.invoiceNumber ?? ''} approved`, `${inv.vendor?.name ?? inv.vendorName ?? ''} · ${money(payable(inv))} to pay`, apLink(id));
  } else await askNext(after, company);
  return getApInvoice(auth, id);
}

async function reject(auth: AuthContext, id: string, reason: string) {
  const inv = await loadRaw(id);
  await db.$transaction(async (tx) => {
    // Only from a status that can be rejected, checked in the same write: a stale page or a second click
    // can't reject a paid invoice or send the supplier a second letter.
    const done = await tx.apInvoice.updateMany({ where: { id, status: { in: REJECTABLE } }, data: { status: 'REJECTED', rejectedReason: reason, letterReason: null, rejectedAt: new Date() } });
    if (!done.count) throw conflict('This invoice can’t be rejected now (it’s already rejected, paid or replaced). Reload the page to see where it is.');
    await tx.apApproval.updateMany({ where: { invoiceId: id, decision: 'PENDING', kind: 'MAIN' }, data: { decision: 'SKIPPED' } });
    await audit(tx, auth, 'ap.reject', 'ApInvoice', id, null, { reason });
  });
  await moveFile(id, 'REJECTED');
  await sendRejectionLetter(auth, inv.id);
  return getApInvoice(auth, id);
}

type LetterRecipient = { email: string; name: string | null; review?: string | null };

/**
 * Rejected: send the supplier the rejection letter (PDF) with a copy of the invoice, to
 * rejectionRecipientFor (or `to`). With no email address on file, or an address someone should check,
 * it is held in Emails to review (never silently skipped); with no address AP gets a heads-up.
 */
async function sendRejectionLetter(auth: AuthContext, id: string, opts: { to?: LetterRecipient } = {}) {
  const inv = await loadRaw(id);
  const recipient = opts.to ?? (await rejectionRecipientFor(inv));
  const state = await queueRejection(auth, inv, recipient);
  if (!recipient) {
    const vendor = inv.vendor?.name ?? inv.vendorName ?? 'this vendor';
    await notifyAp(inv.organizationId, inv.companyId, `No email address for ${vendor}`, `Invoice ${inv.invoiceNumber ?? ''} was rejected, but there’s no email address we can use for the supplier. Type it on the invoice and press “Send rejection” (or add it to the supplier’s contact).`, apLink(id));
  }
  return state;
}

/**
 * Who signs the rejection letter and gets the replies: the person rejecting it. An automatic rejection
 * (an invoice from the AP inbox folder or the Sync app) is signed by the company's AP person; with no
 * one in the AP role it is signed by the company and held for review.
 */
async function letterSender(auth: AuthContext, companyId: string, companyName: string): Promise<{ name: string; email: string | null; review: string | null }> {
  const { isSystemAuth } = await import('./ap-folders');
  if (!isSystemAuth(auth)) return { name: auth.name, email: auth.email || null, review: null };
  const people = await db.user.findMany({ where: { organizationId: auth.orgId, active: true, deletedAt: null, roles: { has: 'AP' }, OR: [{ companyId }, { companyId: null }] }, orderBy: { createdAt: 'asc' }, select: { name: true, email: true, companyId: true } });
  const ap = people.find((u) => u.companyId === companyId) ?? people[0];
  if (ap) return { name: ap.name, email: ap.email, review: null };
  return { name: `Accounts payable, ${companyName}`, email: null, review: 'Rejected automatically and nobody has the AP role to sign it.' };
}

/** The rejection letter PDF, saved so it can be attached (and opened from Emails to review). */
async function makeRejectionLetter(auth: AuthContext, inv: Inv, contactName: string | null, email: string | null, reason: string, sender: { name: string; email: string | null }) {
  const { company } = await settingsFor(inv.companyId);
  const today = new Date(`${todayLocal()}T12:00:00Z`).toLocaleDateString('en-CA', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
  const bytes = await renderRejectionLetterPdf({
    companyName: company.name,
    companyCode: company.code,
    themeColor: company.themeColor,
    logo: await logoForPdf(company.logoFileId),
    date: today,
    vendor: { name: inv.vendor?.name ?? inv.vendorName ?? 'Supplier', contactName, email },
    invoice: { number: inv.invoiceNumber, date: day(inv.invoiceDate), amount: money(n(inv.total)) },
    poNumber: inv.purchaseOrder ? displayPoNumber(inv.purchaseOrder.poNumber) : (inv.poNumberText ?? null),
    job: target(inv),
    reasons: reason.split(/\n+/).map((x) => x.trim()).filter(Boolean),
    contact: { name: sender.name, email: sender.email },
  });
  const name = `Invoice ${(inv.invoiceNumber ?? 'invoice').replace(/[^\w-]+/g, '-')} returned - ${company.name.replace(/[^\w -]+/g, '')}.pdf`;
  const asset = await saveUpload({ organizationId: inv.organizationId, companyId: inv.companyId, uploadedById: auth.userId, kind: 'OTHER', file: new File([new Uint8Array(bytes)], name, { type: 'application/pdf' }), maxBytes: 20 * 1_048_576 });
  return asset.id;
}

/**
 * Queue the letter. Earlier copies still waiting in Emails to review (or failed) are discarded first so
 * they can't go out later as a duplicate. The invoice's “sent” record only changes when this one is sent.
 */
async function queueRejection(auth: AuthContext, inv: Inv, recipient: LetterRecipient | null) {
  const id = inv.id;
  const { company } = await settingsFor(inv.companyId);
  const sender = await letterSender(auth, inv.companyId, company.name);
  const email = recipient?.email ?? null;
  // What the supplier is told: the plain-words reason when the internal one is a note to ourselves.
  const reason = inv.letterReason ?? inv.rejectedReason ?? '';
  const letterId = await makeRejectionLetter(auth, inv, recipient?.name ?? null, email, reason, sender).catch((e) => {
    console.error('[ap] rejection letter PDF failed', (e as Error).message);
    return null;
  });
  await discardWaitingEmails('ap_invoice', id, 'AP_REJECTION');
  const r = await sendTemplated({
    organizationId: inv.organizationId,
    companyId: inv.companyId,
    key: 'AP_REJECTION',
    vars: {
      invoiceNumber: inv.invoiceNumber ?? '',
      invoiceDate: day(inv.invoiceDate) ?? '',
      total: money(n(inv.total)),
      poRef: inv.purchaseOrder ? ` against PO ${inv.purchaseOrder.poNumber}` : '',
      poNumber: inv.purchaseOrder ? displayPoNumber(inv.purchaseOrder.poNumber) : (inv.poNumberText ?? ''),
      job: target(inv) ?? '',
      reason,
      vendorContact: recipient?.name ?? inv.vendor?.name ?? inv.vendorName ?? '',
      senderName: sender.name,
      companyName: company.name,
    },
    to: email ? [email] : [],
    // No address on file, or one (or a signer) someone should check: hold it in Emails to review (never skipped).
    forceReview: !email || !!recipient?.review || !!sender.review,
    fromName: viaName(sender.name),
    replyTo: sender.email,
    // The letter first, then the copy of their invoice.
    attachmentFileIds: [letterId, inv.fileId].filter((x): x is string => !!x),
    relatedType: 'ap_invoice',
    relatedId: id,
  });
  if (r.state === 'SENT') await db.apInvoice.update({ where: { id }, data: { rejectionSentTo: email, rejectionSentAt: new Date() } });
  return r.state;
}

export async function sendRejection(auth: AuthContext, id: string, input: { to?: string | null; handledManually?: boolean }) {
  requirePermission(auth, 'ap:work');
  const inv = await load(auth, id);
  if (inv.status !== 'REJECTED') throw conflict('Only rejected invoices.');
  if (input.handledManually) {
    await db.apInvoice.update({ where: { id }, data: { rejectionSentTo: 'Sent by mail / handled outside Bowron', rejectionSentAt: new Date() } });
    // Nothing waiting in Emails to review can go out later as well.
    await discardWaitingEmails('ap_invoice', id, 'AP_REJECTION');
    await audit(db, auth, 'ap.rejection_manual', 'ApInvoice', id, null, null);
    return getApInvoice(auth, id);
  }
  const recipient = await rejectionRecipientFor(inv);
  const to = input.to ?? recipient?.email;
  if (!to) throw badRequest('Add the supplier’s email address in Contacts, or type an email address.');
  // One at a time per invoice (sending its held letter from Emails to review waits here too), and not the same
  // letter to the same address twice in a few minutes: a second press, or a colleague pressing it too, is refused.
  const state = await withNamedLock(rejectionLockKey(id), async () => {
    const now = await loadRaw(id);
    if (now.status !== 'REJECTED') throw conflict('Only rejected invoices.');
    const since = new Date(Date.now() - RESEND_GAP_MINUTES * 60_000);
    const just = await db.emailOutbox.findFirst({
      where: { relatedType: 'ap_invoice', relatedId: id, templateKey: 'AP_REJECTION', status: { in: ['QUEUED', 'SENT'] }, to: { has: to.trim().toLowerCase() }, OR: [{ createdAt: { gte: since } }, { sentAt: { gte: since } }] },
      select: { id: true },
    });
    if (just) throw conflict(`The rejection letter was sent to ${to} a moment ago. To send it again, wait a few minutes (or send it to a different address).`);
    // Pressed by a person who saw where it goes (or typed the address): no further check needed.
    return sendRejectionLetter(auth, id, { to: { email: to, name: input.to && input.to !== recipient?.email ? null : (recipient?.name ?? null) } });
  });
  await audit(db, auth, 'ap.rejection_send', 'ApInvoice', id, null, { to, state });
  return getApInvoice(auth, id);
}

/** "Send rejection" to the same address again within this many minutes is taken as a second press. */
const RESEND_GAP_MINUTES = 5;

/** Why Hold was refused, from the status the invoice is in now (after a double tap or a colleague, it's usually already on hold). */
function cantHoldMessage(status: ApStatus | undefined) {
  if (status === 'ON_HOLD') return 'This invoice is already on hold. Reload the page to see why.';
  return 'This invoice can’t be put on hold now (it’s already paid, rejected or replaced). Reload the page to see where it is.';
}

async function hold(auth: AuthContext, id: string, reason: string) {
  // Only from a status that can be held, checked in the same write: a page opened before the invoice was paid
  // (or rejected, or replaced by a revision) can't pull it back into approval.
  if (!(await claimed(db.apInvoice.updateMany({ where: { id, status: { in: HOLDABLE } }, data: { status: 'ON_HOLD', holdReason: reason } })))) {
    const now = await db.apInvoice.findUnique({ where: { id }, select: { status: true } });
    throw conflict(cantHoldMessage(now?.status as ApStatus | undefined));
  }
  await audit(db, auth, 'ap.hold', 'ApInvoice', id, null, { reason });
  await moveFile(id, 'ON_HOLD');
  return getApInvoice(auth, id);
}

/** AP actions from the invoice page. */
export async function apAction(auth: AuthContext, id: string, input: ApActionInput) {
  requirePermission(auth, 'ap:work');
  const inv = await load(auth, id);
  switch (input.action) {
    case 'REMATCH':
      if (!IN_REVIEW.includes(inv.status)) throw conflict('Only invoices waiting for review can be re-checked.');
      await rematch(auth, id);
      break;
    case 'SEND_TO_APPROVAL':
      if (!EDITABLE.includes(inv.status)) throw conflict('This invoice is already past review.');
      if (inv.matchIssues.length && !input.note) throw badRequest('It doesn’t match the PO — add a note saying why it can go ahead anyway.');
      await startApproval(auth, id, input.note);
      break;
    case 'REJECT':
      if (!REJECTABLE.includes(inv.status)) throw conflict('This invoice can’t be rejected now (it’s already rejected, paid or replaced).');
      if (!input.note) throw badRequest('Say why it’s rejected (this goes to the vendor).');
      return reject(auth, id, input.note);
    case 'HOLD':
      if (!HOLDABLE.includes(inv.status)) throw conflict(cantHoldMessage(inv.status));
      if (!input.note) throw badRequest('Say what information is needed.');
      return hold(auth, id, input.note);
    case 'RELEASE_HOLD':
      if (inv.status !== 'ON_HOLD') throw conflict('This invoice isn’t on hold.');
      await claimOrConflict(db.apInvoice.updateMany({ where: { id, status: 'ON_HOLD' }, data: { status: 'NEEDS_REVIEW', holdReason: null } }), 'This invoice isn’t on hold any more. Reload the page to see where it is.');
      await rematch(auth, id);
      break;
    case 'MARK_PAID':
      if (inv.status !== 'APPROVED') throw conflict('Only approved invoices can be paid.');
      // Still approved at the moment it's marked paid (not rejected meanwhile), and only once.
      await claimOrConflict(db.apInvoice.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'PAID', paidAt: toDate(input.paidOn) ?? toDate(todayLocal()), paymentRef: input.paymentRef ?? null } }), 'This invoice is no longer approved (it may have been paid or rejected). Reload the page to see where it is.');
      break;
    case 'RELEASE_HOLDBACK':
      if (!n0(inv.holdbackAmount) || inv.holdbackReleasedAt) throw conflict('No holdback to release on this invoice.');
      await claimOrConflict(
        db.apInvoice.updateMany({ where: { id, holdbackReleasedAt: null }, data: { holdbackReleasedAt: new Date(), notes: [inv.notes, `Holdback ${money(n(inv.holdbackAmount))} released${input.paymentRef ? ` (${input.paymentRef})` : ''}`].filter(Boolean).join('\n') } }),
        'The holdback on this invoice has already been released.',
      );
      break;
  }
  await audit(db, auth, `ap.${input.action.toLowerCase()}`, 'ApInvoice', id, null, input);
  return getApInvoice(auth, id);
}

/** AP fixes the details (after a bad read, or before re-checking). */
export async function editApInvoice(auth: AuthContext, id: string, input: ApInvoiceEditInput) {
  requirePermission(auth, 'ap:work');
  const inv = await load(auth, id);
  if (!EDITABLE.includes(inv.status)) throw conflict('This invoice is already in approval or done.');
  const { lines, invoiceDate, dueDate, baseUpdatedAt, ...rest } = input;
  const status = await db.$transaction(async (tx) => {
    // Still editable, checked in the same write (it locks the row until the lines are replaced), so a save
    // can't land on an invoice someone has just sent to approval, or mix with the AI's reading of it.
    const now = await tx.apInvoice.findUniqueOrThrow({ where: { id }, select: { status: true, updatedAt: true } });
    // A screen that sends the version it loaded is told when someone else saved in between.
    if (isStale(now.updatedAt, baseUpdatedAt)) throw conflict(staleEditMessage('invoice'));
    const editable = await tx.apInvoice.updateMany({
      where: { id, status: { in: EDITABLE }, updatedAt: now.updatedAt },
      data: {
        ...rest,
        ...(invoiceDate !== undefined ? { invoiceDate: toDate(invoiceDate) } : {}),
        ...(dueDate !== undefined ? { dueDate: toDate(dueDate) } : {}),
        ...(rest.vendorName !== undefined ? { vendorId: null } : {}),
      },
    });
    if (!editable.count) throw conflict(EDITABLE.includes(now.status) ? staleEditMessage('invoice') : 'This invoice is already in approval or done.');
    if (lines) {
      await tx.apInvoiceLine.deleteMany({ where: { invoiceId: id } });
      for (const [i, l] of lines.entries()) await tx.apInvoiceLine.create({ data: { invoiceId: id, lineNo: i + 1, description: l.description, qty: l.qty ?? null, uom: l.uom ?? null, unitPrice: l.unitPrice ?? null, amount: l.amount ?? null, poLineId: l.poLineId ?? null } });
    }
    await audit(tx, auth, 'ap.edit', 'ApInvoice', id, null, { ...rest, invoiceDate, dueDate, lines });
    return now.status;
  });
  if (input.refInvoiceNumber) await linkRevision(auth, id);
  if (status !== 'ON_HOLD') await rematch(auth, id);
  return getApInvoice(auth, id);
}

// ---------------------------------------------------------------------------
// Dashboard and pay runs
// ---------------------------------------------------------------------------
export async function apDashboard(auth: AuthContext): Promise<ApDashboard> {
  const w = await apInvoiceWhere(auth);
  const today = todayLocal();
  const [needsReview, inApproval, approved, rejected, onHold, overdue] = await Promise.all([
    db.apInvoice.count({ where: { AND: [w, { status: { in: ['RECEIVED', 'NEEDS_REVIEW'] } }] } }),
    db.apInvoice.count({ where: { AND: [w, { status: 'IN_APPROVAL' }] } }),
    db.apInvoice.findMany({ where: { AND: [w, { status: 'APPROVED' }] }, select: { total: true, holdbackAmount: true } }),
    db.apInvoice.count({ where: { AND: [w, { status: 'REJECTED' }] } }),
    db.apInvoice.count({ where: { AND: [w, { status: 'ON_HOLD' }] } }),
    db.apInvoice.count({ where: { AND: [w, { status: { in: ['APPROVED', 'IN_APPROVAL', 'NEEDS_REVIEW'] } }, { dueDate: { lt: toDate(today)! } }] } }),
  ]);
  const mine = (await listApInvoices(auth, { show: 'mine' })).length;
  const { folderStatus } = await import('./ap-folders');
  return {
    needsReview,
    inApproval,
    waitingOnMe: mine,
    approvedUnpaid: approved.length,
    approvedUnpaidTotal: cents(approved.reduce((a, x) => a + n0(x.total) - n0(x.holdbackAmount), 0)),
    rejected,
    onHold,
    overdue,
    folderProblem: can(auth, 'ap:work') ? folderStatus(auth.orgId) : null,
  };
}

/** Next pay runs (company pay days): approved and due, still in approval, and expected from open POs. */
export async function payRuns(auth: AuthContext, companyId: string, count = 6): Promise<PayRunRow[]> {
  requirePermission(auth, 'ap:work');
  const c = await assertCompanyAccessible(auth, companyId);
  const s = accountingOf(c.settings);
  const today = todayLocal();
  // Pay dates from the start of last month onward.
  const dates: string[] = [];
  const [y, m] = today.split('-').map(Number) as [number, number];
  for (let k = -1; dates.filter((d) => d >= today).length < count && k < 24; k++) {
    const yy = y + Math.floor((m - 1 + k) / 12);
    const mm = ((m - 1 + k) % 12 + 12) % 12;
    const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
    for (const d of [...new Set(s.payDays.map((x) => Math.min(x, last)))].sort((a, b) => a - b)) dates.push(`${yy}-${String(mm + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  }
  const runs = dates.filter((d, i) => d >= today || (dates[i + 1] ?? '9999') >= today);
  const invs = await db.apInvoice.findMany({ where: { companyId, status: { in: ['NEEDS_REVIEW', 'IN_APPROVAL', 'APPROVED', 'PAID', 'ON_HOLD'] } }, select: { status: true, total: true, holdbackAmount: true, dueDate: true, invoiceDate: true, paidAt: true, purchaseOrderId: true } });
  // Open POs not fully invoiced yet: expected date + terms.
  const pos = await db.purchaseOrder.findMany({
    where: { companyId, status: 'ISSUED' },
    select: { id: true, expectedDate: true, gstRate: true, pstRate: true, hstRate: true, lines: { select: { qty: true, unitCost: true } }, apInvoices: { where: { status: { notIn: ['REJECTED', 'REPLACED'] } }, select: { subtotal: true } } },
  });
  const forecasts = pos
    .map((p) => {
      const value = p.lines.reduce((a, l) => a + n0(l.qty) * n0(l.unitCost), 0);
      const invoiced = p.apInvoices.reduce((a, i) => a + n0(i.subtotal), 0);
      const left = Math.max(0, value - invoiced) * (1 + n0(p.gstRate) + n0(p.pstRate) + n0(p.hstRate));
      const due = addDays(day(p.expectedDate) ?? today, s.defaultTermsDays);
      return { due, amount: cents(left) };
    })
    .filter((x) => x.amount > 0.009);
  const rows: PayRunRow[] = [];
  let prev = '0000-00-00';
  for (const d of runs) {
    const inWindow = (x: string | null) => !!x && x > prev && x <= d;
    const due = (i: (typeof invs)[number]) => day(i.dueDate) ?? addDays(day(i.invoiceDate) ?? today, s.defaultTermsDays);
    const approved = invs.filter((i) => i.status === 'APPROVED' && (inWindow(due(i)) || (rows.length === 0 && due(i) <= d)));
    const pending = invs.filter((i) => ['NEEDS_REVIEW', 'IN_APPROVAL', 'ON_HOLD'].includes(i.status) && (inWindow(due(i)) || (rows.length === 0 && due(i) <= d)));
    const fc = forecasts.filter((f) => inWindow(f.due) || (rows.length === 0 && f.due <= d));
    const pay = (i: (typeof invs)[number]) => n0(i.total) - n0(i.holdbackAmount);
    const paid = invs.filter((i) => i.status === 'PAID' && inWindow(day(i.paidAt))).reduce((a, i) => a + pay(i), 0);
    const row = {
      date: d,
      approvedDue: cents(approved.reduce((a, i) => a + pay(i), 0)),
      approvedCount: approved.length,
      pending: cents(pending.reduce((a, i) => a + pay(i), 0)),
      pendingCount: pending.length,
      forecast: cents(fc.reduce((a, f) => a + f.amount, 0)),
      forecastCount: fc.length,
      total: 0,
      paid: cents(paid),
    };
    row.total = cents(row.approvedDue + row.pending + row.forecast);
    rows.push(row);
    prev = d;
  }
  return rows;
}

// ---------------------------------------------------------------------------
// The invoice file follows the invoice through the network folders
// ---------------------------------------------------------------------------
export const FOLDER_FOR: Record<string, keyof AccountingSettings['folders'] | null> = {
  IN_REVIEW: 'inReview',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  ON_HOLD: 'held',
  REPLACED: 'rejected',
};

export async function moveFile(id: string, state: 'IN_REVIEW' | 'APPROVED' | 'REJECTED' | 'ON_HOLD' | 'REPLACED') {
  const inv = await db.apInvoice.findUnique({ where: { id }, select: { sourcePath: true, companyId: true, folderState: true, receivedVia: true } });
  if (!inv?.sourcePath || inv.folderState === state) return;
  if (inv.receivedVia === 'SYNC') return; // the Sync app on your network moves these (it asks for /sync/ap/moves)
  const { s } = await settingsFor(inv.companyId);
  const key = FOLDER_FOR[state];
  const dir = key ? s.folders[key] : '';
  if (!dir) return;
  try {
    await fs.mkdir(dir, { recursive: true });
    let dest = joinIn(dir, fileNameOf(inv.sourcePath));
    for (let i = 1; i < 50; i++) {
      try {
        await fs.access(dest);
        const ext = path.extname(inv.sourcePath);
        dest = joinIn(dir, `${fileNameOf(inv.sourcePath, ext)} (${i})${ext}`);
      } catch {
        break;
      }
    }
    try {
      await fs.rename(inv.sourcePath, dest);
    } catch {
      await fs.copyFile(inv.sourcePath, dest); // different drive / share
      await fs.unlink(inv.sourcePath);
    }
    await db.apInvoice.update({ where: { id }, data: { sourcePath: dest, folderState: state } });
  } catch (e) {
    console.error('[ap] could not move invoice file', inv.sourcePath, (e as Error).message);
  }
}

export const taxNote = (province: string | null, exempt: boolean) => taxProfile(province, exempt).label;

/** Approved invoices go into the network folder too (if the company files them). */
async function fileApproved(id: string) {
  const inv = await db.apInvoice.findUnique({ where: { id }, include: { vendor: { select: { name: true } } } });
  if (!inv?.fileId) return;
  const vendor = inv.vendor?.name ?? inv.vendorName ?? 'Vendor';
  // With its receiving reports added at the back, when there are any.
  const reports = inv.purchaseOrderId ? (await reportsForPo(inv.purchaseOrderId)).map((r) => r.id) : [];
  const pack = await invoiceWithReports(inv.fileId, reports).catch(() => null);
  if (pack) {
    const asset = await saveUpload({ organizationId: inv.organizationId, companyId: inv.companyId, uploadedById: inv.createdById ?? (await db.user.findFirstOrThrow({ where: { organizationId: inv.organizationId }, select: { id: true } })).id, kind: 'AP_INVOICE', file: new File([Buffer.from(pack)], `${vendor} - ${inv.invoiceNumber ?? 'invoice'} (with receiving reports).pdf`, { type: 'application/pdf' }), maxBytes: 60 * 1_048_576 });
    await fileDocument({ companyId: inv.companyId, docType: 'AP_INVOICE', fileId: asset.id, vars: { job: await jobLabel(inv.siteId), vendor } });
    return;
  }
  await fileDocument({ companyId: inv.companyId, docType: 'AP_INVOICE', fileId: inv.fileId, vars: { job: await jobLabel(inv.siteId), vendor }, fileName: `${vendor} - ${inv.invoiceNumber ?? 'invoice'}${(await db.fileAsset.findUnique({ where: { id: inv.fileId }, select: { fileName: true } }))?.fileName.match(/\.[^.]+$/)?.[0] ?? '.pdf'}` });
}

/** Which network folder an invoice's file belongs in for its status. */
export function folderStateFor(status: string): 'IN_REVIEW' | 'APPROVED' | 'REJECTED' | 'ON_HOLD' | 'REPLACED' {
  if (status === 'APPROVED' || status === 'PAID') return 'APPROVED';
  if (status === 'REJECTED') return 'REJECTED';
  if (status === 'ON_HOLD') return 'ON_HOLD';
  if (status === 'REPLACED') return 'REPLACED';
  return 'IN_REVIEW';
}

/** The invoice with its receiving reports at the back, for download. */
export async function invoicePack(auth: AuthContext, id: string): Promise<{ bytes: Uint8Array; fileName: string }> {
  const inv = await load(auth, id);
  if (!inv.fileId) throw notFound('Invoice file');
  const reports = inv.purchaseOrderId ? (await reportsForPo(inv.purchaseOrderId)).map((r) => r.id) : [];
  const pack = await invoiceWithReports(inv.fileId, reports);
  if (!pack) throw badRequest('There are no receiving reports for this invoice’s PO yet.');
  return { bytes: pack, fileName: `Invoice-${(inv.invoiceNumber ?? 'invoice').replace(/[^\w-]+/g, '-')}-with-receiving-reports.pdf` };
}
