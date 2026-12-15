import nodemailer, { type Transporter } from 'nodemailer';
import { db, type Tx } from '../../lib/db';
import { env, isSandbox } from '../../lib/env';
import { isSampleData, SAMPLE_EMAIL_NOTE } from '../../lib/quiet';
import { LOGIN_CODE_EMAIL, PRIVATE_EMAIL_KINDS, redactCodes, SIGNIN_HELP_EMAIL } from '../../lib/signin-log';

export interface EmailAttachment {
  fileName: string;
  contentType: string;
  /** base64-encoded bytes */
  content: string;
}

export interface OutgoingEmail {
  /** Display name, e.g. "Jane Smith via Bowron" */
  fromName: string;
  replyTo?: string | null;
  to: string[];
  cc?: string[];
  subject: string;
  text: string;
  html?: string;
  attachments?: EmailAttachment[];
}

export interface EmailProvider {
  name: string;
  /** Sender address this provider must use (e.g. Gmail only sends as the signed-in account). */
  fromAddress?: () => string;
  send(msg: OutgoingEmail & { fromAddress: string }): Promise<{ messageId: string | null }>;
}

let smtpTransport: Transporter | null = null;

/** Any SMTP mailbox. With Gmail: smtp.gmail.com, port 465, your Gmail + an App Password. */
const smtpProvider: EmailProvider = {
  name: 'smtp',
  fromAddress: () => env().SMTP_FROM_ADDRESS || env().SMTP_USER,
  async send(msg) {
    const e = env();
    smtpTransport ??= nodemailer.createTransport({
      host: e.SMTP_HOST,
      port: e.SMTP_PORT,
      secure: e.SMTP_PORT === 465,
      auth: { user: e.SMTP_USER, pass: e.SMTP_PASSWORD },
      // Fail fast where outgoing mail ports are blocked (e.g. some hosts' cheaper plans)
      // instead of keeping someone waiting on the sign-in screen.
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    const info = await smtpTransport.sendMail({
      from: { name: msg.fromName, address: msg.fromAddress },
      replyTo: msg.replyTo ?? undefined,
      to: msg.to,
      cc: msg.cc?.length ? msg.cc : undefined,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
      attachments: msg.attachments?.map((a) => ({ filename: a.fileName, content: Buffer.from(a.content, 'base64'), contentType: a.contentType })),
    });
    return { messageId: info.messageId ?? null };
  },
};

const consoleProvider: EmailProvider = {
  name: 'console',
  async send(msg) {
    console.log(
      `\n──── EMAIL (development — not actually sent) ────\nFrom: ${msg.fromName} <${msg.fromAddress}>` +
        (msg.replyTo ? `\nReply-To: ${msg.replyTo}` : '') +
        `\nTo: ${msg.to.join(', ')}` +
        (msg.cc?.length ? `\nCc: ${msg.cc.join(', ')}` : '') +
        `\nSubject: ${msg.subject}\n\n${msg.text}\n` +
        (msg.attachments?.length ? `\n[${msg.attachments.length} attachment(s)]\n` : '') +
        '────────────────────────────────────────────────\n',
    );
    return { messageId: null };
  },
};

const resendProvider: EmailProvider = {
  name: 'resend',
  async send(msg) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env().RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: `${msg.fromName} <${msg.fromAddress}>`,
        to: msg.to,
        cc: msg.cc?.length ? msg.cc : undefined,
        reply_to: msg.replyTo ?? undefined,
        subject: msg.subject,
        text: msg.text,
        html: msg.html,
        attachments: msg.attachments?.map((a) => ({ filename: a.fileName, content: a.content, content_type: a.contentType })),
      }),
    });
    if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
    const body = (await res.json()) as { id?: string };
    return { messageId: body.id ?? null };
  },
};

const sendgridProvider: EmailProvider = {
  name: 'sendgrid',
  async send(msg) {
    const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env().SENDGRID_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        personalizations: [
          { to: msg.to.map((email) => ({ email })), cc: msg.cc?.length ? msg.cc.map((email) => ({ email })) : undefined },
        ],
        from: { email: msg.fromAddress, name: msg.fromName },
        reply_to: msg.replyTo ? { email: msg.replyTo } : undefined,
        subject: msg.subject,
        content: [{ type: 'text/plain', value: msg.text }, ...(msg.html ? [{ type: 'text/html', value: msg.html }] : [])],
        attachments: msg.attachments?.map((a) => ({ filename: a.fileName, content: a.content, type: a.contentType })),
      }),
    });
    if (!res.ok) throw new Error(`SendGrid ${res.status}: ${await res.text()}`);
    return { messageId: res.headers.get('x-message-id') };
  },
};

/** Primary provider first, then the fallback (if it has a key). */
function providerChain(): EmailProvider[] {
  const e = env();
  if (e.EMAIL_PROVIDER === 'console') return [consoleProvider];
  const chain: EmailProvider[] = [];
  const smtpReady = !!(e.SMTP_HOST && e.SMTP_USER && e.SMTP_PASSWORD);
  if (e.EMAIL_PROVIDER === 'smtp' && smtpReady) chain.push(smtpProvider);
  if (e.EMAIL_PROVIDER === 'resend' && e.RESEND_API_KEY) chain.push(resendProvider);
  if (e.EMAIL_PROVIDER === 'sendgrid' && e.SENDGRID_API_KEY) chain.push(sendgridProvider);
  // Fallbacks, in order, for whichever other services have keys.
  if (smtpReady && !chain.includes(smtpProvider)) chain.push(smtpProvider);
  if (e.RESEND_API_KEY && !chain.includes(resendProvider)) chain.push(resendProvider);
  if (e.SENDGRID_API_KEY && !chain.includes(sendgridProvider)) chain.push(sendgridProvider);
  if (chain.length === 0) throw new Error('No email service is configured (set up Gmail/SMTP, Resend or SendGrid in server/.env).');
  return chain;
}

export type EmailMeta = {
  organizationId?: string | null;
  relatedType?: string;
  relatedId?: string;
  companyId?: string | null;
  templateKey?: string;
  /** Stored files attached (kept with the record so a reviewed email still has them) */
  attachmentFileIds?: string[];
  /** Hold it for someone to review instead of sending now */
  review?: boolean;
  /**
   * What to keep in EmailOutbox instead of the real subject and text, e.g. a sign-in code email kept
   * without its code. The real message is only handed to the email service. Not for emails that may
   * be held for review or sent again later: those are sent from what was kept.
   */
  stored?: { subject: string; text: string; html?: string };
};

/**
 * Sends an email and records it in EmailOutbox. Never throws: a failed send is
 * stored with status FAILED so it can be retried and shown to admins.
 */
export async function sendEmail(msg: OutgoingEmail, meta: EmailMeta = {}): Promise<{ ok: boolean; outboxId: string; held?: boolean }> {
  return sendRecordedEmail(await recordEmail(msg, meta), msg);
}

/**
 * The first half of sendEmail: stores the email in EmailOutbox (inside a transaction when given
 * one, e.g. to count and record under a lock) without sending it. Pass the result to sendRecordedEmail.
 */
export async function recordEmail(msg: OutgoingEmail, meta: EmailMeta = {}, client: Pick<Tx, 'emailOutbox'> = db) {
  // Sample data for a new trial sends nothing: the email is kept, marked as not sent.
  const quiet = isSampleData();
  return client.emailOutbox.create({
    data: {
      organizationId: meta.organizationId ?? null,
      fromName: msg.fromName,
      replyTo: msg.replyTo ?? null,
      to: msg.to,
      cc: msg.cc ?? [],
      subject: meta.stored?.subject ?? msg.subject,
      bodyText: meta.stored?.text ?? msg.text,
      bodyHtml: (meta.stored ? meta.stored.html : msg.html) ?? null,
      attachments: msg.attachments?.map((a) => ({ fileName: a.fileName, contentType: a.contentType })) ?? undefined,
      relatedType: meta.relatedType ?? null,
      relatedId: meta.relatedId ?? null,
      companyId: meta.companyId ?? null,
      templateKey: meta.templateKey ?? null,
      attachmentFileIds: meta.attachmentFileIds ?? [],
      status: quiet ? 'DISCARDED' : meta.review ? 'REVIEW' : 'QUEUED',
      error: quiet ? SAMPLE_EMAIL_NOTE : null,
    },
    select: { id: true, status: true },
  });
}

/** The second half of sendEmail: sends a recorded email now, unless it was kept unsent or held for review. */
export async function sendRecordedEmail(record: { id: string; status: string }, msg: OutgoingEmail): Promise<{ ok: boolean; outboxId: string; held?: boolean }> {
  if (record.status === 'DISCARDED') return { ok: true, outboxId: record.id };
  if (record.status === 'REVIEW') return { ok: true, outboxId: record.id, held: true };
  return { ok: await deliverRecord(record.id, msg), outboxId: record.id };
}

/**
 * The sandbox copy of Bowron may only email people who use the sandbox: its users (there are
 * no invitations in the sandbox; colleagues start their own trial). Anything else (a vendor,
 * a customer, a site contact) goes to the organization's admins instead, with a note saying
 * who it would have gone to in the live system. The exceptions: a sign-in code may go to
 * someone who has just asked for a free trial ("Try Bowron free"), so they can prove the
 * email is theirs; and the sign-in help note (no trial yet, or the trial has ended) goes to
 * the address that asked for a code (sendSignInHelp applies the limits). Returns null when
 * nobody in the sandbox can receive it.
 */
export async function sandboxReroute(organizationId: string | null, msg: OutgoingEmail, opts: { relatedType?: string | null } = {}): Promise<OutgoingEmail | null> {
  const norm = (e: string) => e.trim().toLowerCase();
  const all = [...new Set([...msg.to, ...(msg.cc ?? [])].map(norm))];
  const scope = organizationId ? { organizationId } : {};
  const users = await db.user.findMany({ where: { ...scope, email: { in: all }, active: true, deletedAt: null }, select: { email: true } });
  const allowed = new Set(users.map((u) => norm(u.email)));
  if (!organizationId && opts.relatedType === LOGIN_CODE_EMAIL) {
    const { hasPendingSignup } = await import('../../services/sandbox');
    for (const e of all) if (!allowed.has(e) && (await hasPendingSignup(e))) allowed.add(e);
  }
  if (!organizationId && opts.relatedType === SIGNIN_HELP_EMAIL) for (const e of all) allowed.add(e);
  const keep = (list: string[]) => [...new Set(list.map(norm).filter((e) => allowed.has(e)))];
  const blocked = all.filter((e) => !allowed.has(e));
  let to = keep(msg.to);
  const cc = keep(msg.cc ?? []).filter((e) => !to.includes(e));
  if (blocked.length && organizationId) {
    const admins = await db.user.findMany({
      where: { organizationId, active: true, deletedAt: null, roles: { has: 'ADMIN' } },
      select: { email: true },
    });
    to = [...new Set([...to, ...admins.map((a) => norm(a.email))])];
  }
  if (!to.length && !cc.length) return null;
  const note = blocked.length ? `Sandbox: in the live system this email would have gone to ${blocked.join(', ')}.` : '';
  const subject = msg.subject.startsWith('[Sandbox]') ? msg.subject : `[Sandbox] ${msg.subject}`;
  const escape = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return {
    ...msg,
    to,
    cc,
    subject,
    text: note ? `${note}\n\n${msg.text}` : msg.text,
    html: msg.html && note ? `<p><strong>${escape(note)}</strong></p>${msg.html}` : msg.html,
  };
}

/** Send an outbox record through the provider chain; records SENT or FAILED. */
export async function deliverRecord(recordId: string, msg: OutgoingEmail): Promise<boolean> {
  const record = { id: recordId };

  // Every email passes through here (new ones and reviewed ones), so the sandbox rule lives here.
  if (isSandbox()) {
    const row = await db.emailOutbox.findUnique({ where: { id: recordId }, select: { organizationId: true, relatedType: true, subject: true } });
    const rerouted = await sandboxReroute(row?.organizationId ?? null, msg, { relatedType: row?.relatedType });
    if (!rerouted) {
      await db.emailOutbox.update({
        where: { id: recordId },
        data: { status: 'DISCARDED', error: 'Sandbox: nobody in the sandbox can receive this email, so it was not sent.' },
      });
      return true;
    }
    // The label goes on the subject that was kept, which may differ from the one sent (a sign-in code is never kept).
    const kept = row?.subject ?? '';
    await db.emailOutbox.update({ where: { id: recordId }, data: { to: rerouted.to, cc: rerouted.cc ?? [], subject: kept.startsWith('[Sandbox]') ? kept : `[Sandbox] ${kept}` } });
    msg = rerouted;
  }

  const errors: string[] = [];
  let chain: EmailProvider[];
  try {
    chain = providerChain();
  } catch (e) {
    chain = [];
    errors.push((e as Error).message);
  }
  for (const provider of chain) {
    try {
      const fromAddress = provider.fromAddress?.() ?? env().EMAIL_FROM_ADDRESS;
      const { messageId } = await provider.send({ ...msg, fromAddress });
      await db.emailOutbox.update({
        where: { id: record.id },
        data: { status: 'SENT', provider: provider.name, providerMessageId: messageId, sentAt: new Date(), attempts: { increment: 1 } },
      });
      return true;
    } catch (e) {
      errors.push(`${provider.name}: ${(e as Error).message}`);
    }
  }
  // A service's error can quote the message; for sign-in emails, keep (and log) it without the code.
  const kind = (await db.emailOutbox.findUnique({ where: { id: record.id }, select: { relatedType: true } }))?.relatedType;
  const error = kind && PRIVATE_EMAIL_KINDS.includes(kind) ? redactCodes(errors.join('\n')) : errors.join('\n');
  console.error('[email] send failed', error.split('\n'));
  await db.emailOutbox.update({
    where: { id: record.id },
    data: { status: 'FAILED', error: error.slice(0, 4000), attempts: { increment: 1 } },
  });
  return false;
}

/** "Jane Smith via Bowron" */
export function viaName(personName: string | null | undefined): string {
  const product = env().EMAIL_FROM_NAME;
  return personName ? `${personName} via ${product}` : product;
}
