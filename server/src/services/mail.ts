// Company email templates (editable wording, send now or review first) and the
// review queue where held emails are checked, edited and sent.

import { EMAIL_TEMPLATES, renderTemplate, templateDef } from '@supplyline/core/domain';
import type { EmailTemplateInput, EmailTemplateView, OutboxEditInput, OutboxItem } from '@supplyline/core/models';
import { audit } from '../lib/audit';
import { claimed, withNamedLock } from '../lib/claims';
import { requirePermission, type AuthContext } from '../lib/auth';
import { db } from '../lib/db';
import { badRequest, conflict, notFound } from '../lib/errors';
import { ORG_EMAIL_WHERE } from '../lib/signin-log';
import { deliverRecord, sendEmail, type EmailAttachment } from '../integrations/email';
import { accessibleCompanyIds, assertCompanyAccessible } from './access';
import { fileUrl, readFileAsset } from './files';

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------
export async function listTemplates(auth: AuthContext, companyId: string): Promise<EmailTemplateView[]> {
  requirePermission(auth, 'email:review');
  await assertCompanyAccessible(auth, companyId);
  const custom = await db.emailTemplate.findMany({ where: { companyId } });
  return EMAIL_TEMPLATES.map((t) => {
    const c = custom.find((x) => x.key === t.key);
    return { key: t.key, label: t.label, audience: t.audience, vars: t.vars, subject: c?.subject ?? t.subject, body: c?.body ?? t.body, mode: c?.mode ?? t.mode, customized: !!c };
  });
}

export async function saveTemplate(auth: AuthContext, companyId: string, key: string, input: EmailTemplateInput) {
  requirePermission(auth, 'email:templates');
  await assertCompanyAccessible(auth, companyId);
  if (!templateDef(key)) throw notFound('Template');
  await db.emailTemplate.upsert({
    where: { companyId_key: { companyId, key } },
    create: { companyId, key, ...input, updatedById: auth.userId },
    update: { ...input, updatedById: auth.userId },
  });
  await audit(db, auth, 'email.template_save', 'Company', companyId, null, { key, mode: input.mode });
  return listTemplates(auth, companyId);
}

export async function resetTemplate(auth: AuthContext, companyId: string, key: string) {
  requirePermission(auth, 'email:templates');
  await assertCompanyAccessible(auth, companyId);
  await db.emailTemplate.deleteMany({ where: { companyId, key } });
  return listTemplates(auth, companyId);
}

async function templateFor(companyId: string, key: string) {
  const def = templateDef(key);
  if (!def) throw new Error(`Unknown email template ${key}`);
  const c = await db.emailTemplate.findUnique({ where: { companyId_key: { companyId, key } } });
  return { subject: c?.subject ?? def.subject, body: c?.body ?? def.body, mode: c?.mode ?? def.mode };
}

/** Attach stored files (base64) to an outgoing email. */
async function loadAttachments(fileIds: string[]): Promise<EmailAttachment[]> {
  const out: EmailAttachment[] = [];
  for (const id of fileIds) {
    const f = await readFileAsset(id);
    if (f) out.push({ fileName: f.file.fileName, contentType: f.file.mimeType, content: Buffer.from(f.bytes).toString('base64') });
  }
  return out;
}

/**
 * Send (or hold for review) an email from a company template.
 * Returns whether it went out now, was held, or failed.
 */
export async function sendTemplated(opts: {
  organizationId: string;
  companyId: string;
  key: string;
  vars: Record<string, string | number | null | undefined>;
  to: string[];
  cc?: string[];
  fromName: string;
  replyTo?: string | null;
  attachmentFileIds?: string[];
  relatedType?: string;
  relatedId?: string;
  /** Force review (e.g. the address might be wrong) */
  forceReview?: boolean;
  /** Send now even if the template is set to "review first" (e.g. a PO numbered at the moment it's emailed). Ignored when there's no recipient. */
  sendNow?: boolean;
}): Promise<{ state: 'SENT' | 'HELD' | 'FAILED' | 'SKIPPED'; outboxId?: string }> {
  const to = [...new Set(opts.to.map((x) => x.trim().toLowerCase()).filter(Boolean))];
  if (!to.length && !opts.forceReview) return { state: 'SKIPPED' };
  const t = await templateFor(opts.companyId, opts.key);
  const review = !(opts.sendNow && to.length) && (!!opts.forceReview || t.mode === 'REVIEW');
  const fileIds = opts.attachmentFileIds ?? [];
  const r = await sendEmail(
    {
      fromName: opts.fromName,
      replyTo: opts.replyTo ?? null,
      to,
      cc: opts.cc,
      subject: renderTemplate(t.subject, opts.vars).replace(/\s+/g, ' '),
      text: renderTemplate(t.body, opts.vars),
      attachments: review ? undefined : await loadAttachments(fileIds),
    },
    { organizationId: opts.organizationId, companyId: opts.companyId, templateKey: opts.key, relatedType: opts.relatedType, relatedId: opts.relatedId, attachmentFileIds: fileIds, review },
  );
  if (r.held) await notifyReviewers(opts.organizationId, opts.companyId, renderTemplate(t.subject, opts.vars));
  return { state: r.held ? 'HELD' : r.ok ? 'SENT' : 'FAILED', outboxId: r.outboxId };
}

/** What happened to the latest email from a template about a record, in plain states for the screens. */
export interface TemplatedEmailState {
  /** SENT; HELD in Emails to review (or queued); FAILED; NONE (never sent, or the last one was discarded) */
  state: 'SENT' | 'HELD' | 'FAILED' | 'NONE';
  /** Who it went (or goes) to; null when no address is on file yet */
  to: string | null;
  /** When it went (SENT only) */
  at: string | null;
  /** When the latest attempt was made (null when there has never been one) */
  createdAt: Date | null;
}

/** The latest email from template `templateKey` about one record (e.g. a PO or an invoice). One helper for every screen. */
export async function lastTemplatedEmail(relatedType: string, relatedId: string, templateKey: string): Promise<TemplatedEmailState> {
  const last = await db.emailOutbox.findFirst({ where: { relatedType, relatedId, templateKey }, orderBy: { createdAt: 'desc' }, select: { status: true, to: true, sentAt: true, createdAt: true } });
  if (!last) return { state: 'NONE', to: null, at: null, createdAt: null };
  if (last.status === 'DISCARDED') return { state: 'NONE', to: null, at: null, createdAt: last.createdAt };
  const to = last.to.join(', ') || null;
  if (last.status === 'SENT') return { state: 'SENT', to, at: last.sentAt?.toISOString() ?? null, createdAt: last.createdAt };
  if (last.status === 'FAILED') return { state: 'FAILED', to, at: null, createdAt: last.createdAt };
  return { state: 'HELD', to, at: null, createdAt: last.createdAt }; // REVIEW, or QUEUED (on its way)
}

/** Discard earlier copies of a templated email about a record that are still waiting (REVIEW) or failed, so a newer send can't be followed by a duplicate. */
export async function discardWaitingEmails(relatedType: string, relatedId: string, templateKey: string) {
  await db.emailOutbox.updateMany({ where: { relatedType, relatedId, templateKey, status: { in: ['REVIEW', 'FAILED'] } }, data: { status: 'DISCARDED' } });
}

/** Tell the people who review emails that one is waiting. */
async function notifyReviewers(organizationId: string, companyId: string, subject: string) {
  const people = await db.user.findMany({
    where: { organizationId, active: true, deletedAt: null, OR: [{ roles: { has: 'ADMIN' } }, { roles: { has: 'PROCUREMENT' }, companyId }] },
    select: { id: true },
  });
  if (people.length)
    await db.notification.createMany({
      data: people.map((p) => ({ userId: p.id, type: 'email_review', title: 'Email waiting for review', body: subject, link: '/emails/' })),
    });
}

// ---------------------------------------------------------------------------
// Review queue
// ---------------------------------------------------------------------------
const RELATED_LINKS: Record<string, (id: string) => string> = {
  purchase_order: (id) => `/purchase-orders/view/?id=${encodeURIComponent(id)}`,
  order: (id) => `/orders/view/?id=${encodeURIComponent(id)}`,
  bol: (id) => `/bols/view/?id=${encodeURIComponent(id)}`,
  ap_invoice: (id) => `/ap/view/?id=${encodeURIComponent(id)}`,
};

async function toItem(r: Awaited<ReturnType<typeof db.emailOutbox.findFirstOrThrow>>): Promise<OutboxItem> {
  const files = r.attachmentFileIds.length ? await db.fileAsset.findMany({ where: { id: { in: r.attachmentFileIds } }, select: { id: true, fileName: true } }) : [];
  const company = r.companyId ? await db.company.findUnique({ where: { id: r.companyId }, select: { name: true } }) : null;
  return {
    id: r.id,
    status: r.status,
    companyName: company?.name ?? null,
    templateLabel: r.templateKey ? (templateDef(r.templateKey)?.label ?? null) : null,
    to: r.to,
    cc: r.cc,
    replyTo: r.replyTo,
    subject: r.subject,
    body: r.bodyText ?? '',
    attachments: files.map((f) => ({ id: f.id, fileName: f.fileName, url: fileUrl(f.id)! })),
    relatedType: r.relatedType,
    relatedId: r.relatedId,
    relatedLink: r.relatedType && r.relatedId && RELATED_LINKS[r.relatedType] ? RELATED_LINKS[r.relatedType]!(r.relatedId) : null,
    error: r.error,
    createdAt: r.createdAt.toISOString(),
    sentAt: r.sentAt?.toISOString() ?? null,
  };
}

/** The organization's emails this person may see: their companies' and those with no company, never anyone's sign-in emails. */
async function outboxWhere(auth: AuthContext) {
  const companies = await accessibleCompanyIds(auth);
  return { organizationId: auth.orgId, AND: [{ OR: [{ companyId: { in: companies } }, { companyId: null }] }, ORG_EMAIL_WHERE] };
}

export async function listOutbox(auth: AuthContext, show: 'review' | 'failed' | 'sent' = 'review'): Promise<OutboxItem[]> {
  requirePermission(auth, 'email:review');
  const status = show === 'review' ? 'REVIEW' : show === 'failed' ? 'FAILED' : 'SENT';
  const rows = await db.emailOutbox.findMany({ where: { AND: [await outboxWhere(auth), { status }] }, orderBy: { createdAt: 'desc' }, take: 100 });
  return Promise.all(rows.map(toItem));
}

export async function countReview(auth: AuthContext): Promise<number> {
  if (!auth.roles.some((r) => r === 'ADMIN' || r === 'PROCUREMENT')) return 0;
  return db.emailOutbox.count({ where: { AND: [await outboxWhere(auth), { status: 'REVIEW' }] } });
}

async function loadOutbox(auth: AuthContext, id: string) {
  requirePermission(auth, 'email:review');
  const r = await db.emailOutbox.findFirst({ where: { AND: [{ id }, await outboxWhere(auth)] } });
  if (!r) throw notFound('Email');
  return r;
}

/** Held or failed: the only states a reviewer can still edit, send or discard. */
const WAITING = ['REVIEW', 'FAILED'] as const;

/** Why a reviewer can't act on this email any more (read after a claim was lost). */
async function goneMessage(id: string) {
  const now = await db.emailOutbox.findUnique({ where: { id }, select: { status: true } });
  return now?.status === 'DISCARDED' ? 'This email was discarded, so it won’t be sent. Reload to see the list as it is now.' : 'This email has already gone.';
}

export async function editOutbox(auth: AuthContext, id: string, input: OutboxEditInput) {
  const r = await loadOutbox(auth, id);
  if (r.status !== 'REVIEW' && r.status !== 'FAILED') throw conflict('This email has already gone.');
  // Only while it is still waiting, checked in the same write: an edit can't land on an email that has just been sent.
  const data = { to: input.to, cc: input.cc, subject: input.subject, bodyText: input.body };
  if (!(await claimed(db.emailOutbox.updateMany({ where: { id, status: { in: [...WAITING] } }, data })))) throw conflict(await goneMessage(id));
  return toItem(await db.emailOutbox.findUniqueOrThrow({ where: { id } }));
}

/** Send a held (or failed) email now, as it stands. */
export async function sendOutbox(auth: AuthContext, id: string, edits?: OutboxEditInput) {
  const r = await loadOutbox(auth, id);
  if (r.status !== 'REVIEW' && r.status !== 'FAILED') throw conflict('This email has already gone.');
  if (!(edits ? edits.to : r.to).length) throw badRequest('Add a recipient first.');
  // A rejection letter waits for "Send rejection" on the invoice (and the other way round), so the two can't both go out.
  if (r.templateKey === 'AP_REJECTION' && r.relatedType === 'ap_invoice' && r.relatedId) return withNamedLock(rejectionLockKey(r.relatedId), () => sendClaimed(auth, id, edits));
  return sendClaimed(auth, id, edits);
}

/** The lock "Send rejection" on an invoice and sending its held letter both take. */
export const rejectionLockKey = (invoiceId: string) => `ap-rejection:${invoiceId}`;

async function sendClaimed(auth: AuthContext, id: string, edits?: OutboxEditInput) {
  // Claim it: still waiting (and with someone to send to) → on its way, in one write. Two reviewers pressing
  // Send together, or Send against Discard, can't both win, so it goes out once (or not at all).
  const won = await claimed(
    db.emailOutbox.updateMany({
      where: { id, status: { in: [...WAITING] }, ...(edits ? {} : { NOT: { to: { isEmpty: true } } }) },
      data: { status: 'QUEUED', reviewedById: auth.userId, error: null, ...(edits ? { to: edits.to, cc: edits.cc, subject: edits.subject, bodyText: edits.body } : {}) },
    }),
  );
  if (!won) {
    const now = await db.emailOutbox.findUnique({ where: { id }, select: { status: true, to: true } });
    if (now && WAITING.includes(now.status as (typeof WAITING)[number]) && !now.to.length) throw badRequest('Add a recipient first.');
    throw conflict(await goneMessage(id));
  }
  // What it says now (with any edits, as claimed).
  const r = await db.emailOutbox.findUniqueOrThrow({ where: { id } });
  const ok = await deliverRecord(id, {
    fromName: r.fromName,
    replyTo: r.replyTo,
    to: r.to,
    cc: r.cc,
    subject: r.subject,
    text: r.bodyText ?? '',
    attachments: await loadAttachments(r.attachmentFileIds),
  });
  await audit(db, auth, 'email.send_reviewed', 'EmailOutbox', id, null, { ok, subject: r.subject });
  // Sending a PO to the vendor marks it as sent.
  if (ok && r.templateKey === 'PO_TO_VENDOR' && r.relatedId) await db.purchaseOrder.updateMany({ where: { id: r.relatedId }, data: { vendorSentAt: new Date() } });
  // Sending a held rejection letter marks the invoice's rejection as sent (to whoever it finally went to).
  if (ok && r.templateKey === 'AP_REJECTION' && r.relatedType === 'ap_invoice' && r.relatedId) {
    const sent = await db.emailOutbox.findUniqueOrThrow({ where: { id }, select: { status: true, to: true } });
    if (sent.status === 'SENT') await db.apInvoice.updateMany({ where: { id: r.relatedId, organizationId: r.organizationId ?? undefined }, data: { rejectionSentAt: new Date(), rejectionSentTo: sent.to.join(', ') } });
  }
  return toItem(await db.emailOutbox.findUniqueOrThrow({ where: { id } }));
}

export async function discardOutbox(auth: AuthContext, id: string) {
  const r = await loadOutbox(auth, id);
  if (r.status !== 'REVIEW' && r.status !== 'FAILED') throw conflict('This email has already gone.');
  // Only while it is still waiting: a discard that loses to a Send is refused rather than reported as done.
  if (!(await claimed(db.emailOutbox.updateMany({ where: { id, status: { in: [...WAITING] } }, data: { status: 'DISCARDED', reviewedById: auth.userId } })))) throw conflict(await goneMessage(id));
  await audit(db, auth, 'email.discard', 'EmailOutbox', id, null, { subject: r.subject });
  return { ok: true };
}
