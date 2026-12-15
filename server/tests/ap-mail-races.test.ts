// Two people (or two scans) acting on the same invoice, email or PO at the same moment:
// each race below is run with Promise.all and passes only with the claim / lock in place.
import { mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_ACCOUNTING, apInvoiceEditInput, type AccountingSettings, type InvoiceScanResult } from '@supplyline/core/models';
import { withNamedLock } from '../src/lib/claims';
import { db } from '../src/lib/db';
import { setClaudeForTests } from '../src/integrations/claude';
import { saveAiSettings } from '../src/services/ai';
import { apAction, decide, editApInvoice, getApInvoice, receiveInvoice, saveAccountingSettings, sendRejection } from '../src/services/ap';
import { scanApFolders } from '../src/services/ap-folders';
import { createContact } from '../src/services/contacts';
import { discardOutbox, editOutbox, sendOutbox } from '../src/services/mail';
import { createPo, issuePo } from '../src/services/purchasing';
import { todayLocal } from '../src/services/project';
import { requestMissingInvoice } from '../src/services/repository';
import { updateSite } from '../src/services/sites';
import { makeOrg, makeUser, uid } from './helpers';

afterAll(() => db.$disconnect());
afterEach(() => setClaudeForTests(null));

const pdf = (name = 'inv.pdf') => new File([new Uint8Array([37, 80, 68, 70, 45, ...Array.from({ length: 8 }, () => Math.floor(Math.random() * 255))])], name, { type: 'application/pdf' });

/** Pretend the AI read this invoice (after `gate`, when given: a slow read; only the first read waits with `firstOnly`). */
function invoiceSays(r: Partial<InvoiceScanResult>, gate?: Promise<unknown>, firstOnly = false) {
  const full: InvoiceScanResult = { documentType: 'INVOICE', refInvoiceNumber: null, vendorName: 'Coastal Steel Ltd.', invoiceNumber: `INV-${uid()}`, invoiceDate: todayLocal(), dueDate: null, poNumber: null, subtotal: 1100, gst: 55, pst: 77, total: 1232, lines: [], ...r };
  let reads = 0;
  setClaudeForTests(async () => {
    if (gate && (!firstOnly || reads++ === 0)) await gate;
    return { input: full, inputTokens: 500, outputTokens: 200 };
  });
  return full;
}

/** A gate a test opens when it's ready. */
function gated() {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  return { gate, open };
}

/** The invoice that is being read right now (it shows in the inbox as soon as the file is in). */
async function whileReading(s: S) {
  for (let i = 0; i < 200; i++) {
    const row = await db.apInvoice.findFirst({ where: { companyId: s.a.id, createdById: s.ap.userId } });
    if (row) return row;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('The invoice never showed up');
}

/** Results of calls made at the same moment: how many went through, and the errors of the rest. */
async function together<T>(...calls: Promise<T>[]) {
  const rs = await Promise.allSettled(calls);
  const ok = rs.filter((r): r is PromiseFulfilledResult<Awaited<T>> => r.status === 'fulfilled').map((r) => r.value);
  const failed = rs.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map((r) => r.reason as { status?: number; message: string });
  return { ok, failed };
}

async function setup(acct: Partial<AccountingSettings> = {}) {
  const o = await makeOrg();
  const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
  const { auth: buyer } = await makeUser(o.org.id, ['PROCUREMENT'], o.a.id);
  const { auth: buyer2 } = await makeUser(o.org.id, ['PROCUREMENT'], o.a.id);
  const { auth: ap } = await makeUser(o.org.id, ['AP'], o.a.id);
  const { auth: ap2 } = await makeUser(o.org.id, ['AP'], o.a.id);
  const { auth: pm, user: pmUser } = await makeUser(o.org.id, ['SITE'], o.a.id, [o.jobA.id]);
  await db.site.update({ where: { id: o.jobA.id }, data: { province: 'BC' } });
  await updateSite(admin, o.jobA.id, { projectManagerId: pmUser.id });
  await saveAiSettings(admin, { enabled: true, model: 'claude-sonnet-5-5', apiKey: 'sk-ant-api03-test-key-abcdefghijklmnopqrstuvwxyz1234', monthlyCapCad: null, usdToCad: 1.37, priceInputUsdPerM: 3, priceOutputUsdPerM: 15, sttProvider: 'none' });
  await saveAccountingSettings(admin, o.a.id, { ...DEFAULT_ACCOUNTING, ...acct });
  const po = await issuePo(
    buyer,
    (
      await createPo(buyer, {
        companyId: o.a.id,
        poNumber: `P-${uid()}`,
        vendorName: 'Coastal Steel',
        siteId: o.jobA.id,
        deliverToYardId: o.yard.id,
        expectedDate: '2026-01-05',
        lines: [
          { description: 'Pipe pile 324mm', qty: 10, uom: 'EA', unitCost: 100, costCode: '300' },
          { description: 'Splice plate', qty: 4, uom: 'EA', unitCost: 25, costCode: '310' },
        ],
      })
    ).id,
    { emailVendor: false },
  );
  const goodLines = [
    { description: 'Pipe pile 324mm', qty: 10, uom: 'EA', unitPrice: 100, amount: 1000 },
    { description: 'Splice plate', qty: 4, uom: 'EA', unitPrice: 25, amount: 100 },
  ];
  return { ...o, admin, buyer, buyer2, ap, ap2, pm, po, goodLines };
}
type S = Awaited<ReturnType<typeof setup>>;

/** A clean invoice on the setup PO: it goes straight to approval (procurement step). */
async function inApproval(s: S) {
  invoiceSays({ poNumber: s.po.poNumber, lines: s.goodLines });
  const inv = await receiveInvoice(s.ap, s.a.id, pdf());
  expect(inv.status).toBe('IN_APPROVAL');
  return inv;
}
async function approved(s: S) {
  const inv = await inApproval(s);
  const after = await decide(s.buyer, inv.id, { approvalId: inv.approvals[0]!.id, decision: 'APPROVED' });
  expect(after.status).toBe('APPROVED');
  return after;
}
const statusOf = async (id: string) => (await db.apInvoice.findUniqueOrThrow({ where: { id } })).status;
const addApContact = (s: S) => createContact(s.admin, { type: 'VENDOR', name: 'Accounts', businessName: 'Coastal Steel', email: 'ar@coastal.example.com', isApContact: true, companyId: s.a.id } as never);
const lettersFor = (invoiceId: string) => db.emailOutbox.findMany({ where: { relatedType: 'ap_invoice', relatedId: invoiceId, templateKey: 'AP_REJECTION', status: { in: ['QUEUED', 'SENT'] } } });

describe('Emails to review: send, edit and discard claim the email', () => {
  /** A held PO email with someone to send it to. */
  async function heldEmail() {
    const s = await setup();
    const row = await db.emailOutbox.create({
      data: { organizationId: s.org.id, companyId: s.a.id, fromName: 'Alpha', to: ['vendor@example.com'], cc: [], subject: `PO ${uid()}`, bodyText: 'Please supply', status: 'REVIEW', templateKey: 'PO_TO_VENDOR', relatedType: 'purchase_order', relatedId: s.po.id },
    });
    return { s, row };
  }

  it('two reviewers pressing Send together: it goes out once, the second is told it has gone', async () => {
    const { s, row } = await heldEmail();
    const { ok, failed } = await together(sendOutbox(s.admin, row.id), sendOutbox(s.buyer, row.id));
    expect(ok).toHaveLength(1);
    expect(failed.map((e) => [e.status, e.message])).toEqual([[409, 'This email has already gone.']]);
    expect(await db.auditLog.count({ where: { entityId: row.id, action: 'email.send_reviewed' } })).toBe(1);
    expect((await db.emailOutbox.findUniqueOrThrow({ where: { id: row.id } })).status).toBe('SENT');
  });

  it('Send against Discard: exactly one wins, and a discarded email never goes out', async () => {
    const { s, row } = await heldEmail();
    const { ok, failed } = await together<unknown>(sendOutbox(s.admin, row.id), discardOutbox(s.buyer, row.id));
    expect([ok.length, failed.map((e) => e.status)]).toEqual([1, [409]]);
    const now = await db.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
    const sent = await db.auditLog.count({ where: { entityId: row.id, action: 'email.send_reviewed' } });
    const discarded = await db.auditLog.count({ where: { entityId: row.id, action: 'email.discard' } });
    // Whichever won is the only thing recorded, and the email is in that state.
    expect([now.status, sent, discarded]).toEqual(now.status === 'SENT' ? ['SENT', 1, 0] : ['DISCARDED', 0, 1]);
  });

  it('an edit can’t land on an email that has just been sent', async () => {
    const { s, row } = await heldEmail();
    const edit = { to: ['other@example.com'], cc: [], subject: 'Changed', body: 'Changed' };
    const { failed } = await together<unknown>(sendOutbox(s.admin, row.id), editOutbox(s.buyer, row.id, edit));
    const now = await db.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
    expect(now.status).toBe('SENT');
    // Either the edit came first and was sent as edited, or it was refused: never edited after sending.
    if (failed.length) expect(now.subject).toBe(row.subject);
    else expect(now.subject).toBe('Changed');
  });

  it('a held email that was discarded meanwhile is refused with a clear message', async () => {
    const { s, row } = await heldEmail();
    await discardOutbox(s.buyer, row.id);
    await expect(sendOutbox(s.admin, row.id)).rejects.toThrow('This email has already gone.');
  });
});

describe('AP approval steps', () => {
  it('two buyers approving the shared procurement step together: approved once, the second gets a 409', async () => {
    const s = await setup();
    const inv = await inApproval(s);
    const step = inv.approvals[0]!.id;
    const { ok, failed } = await together(decide(s.buyer, inv.id, { approvalId: step, decision: 'APPROVED' }), decide(s.buyer2, inv.id, { approvalId: step, decision: 'APPROVED' }));
    expect(ok).toHaveLength(1);
    expect(failed.map((e) => e.status)).toEqual([409]);
    expect(await statusOf(inv.id)).toBe('APPROVED');
    // AP told once (one notification each), and the approved copy filed once.
    const told = await db.notification.findMany({ where: { link: { contains: inv.id }, title: { endsWith: ' approved' } } });
    expect(told.length).toBeGreaterThan(0);
    expect(new Set(told.map((x) => x.userId)).size).toBe(told.length);
  });

  it('a middle step approved twice at once asks the next approver once', async () => {
    const s = await setup({ extraSteps: [{ type: 'PM', userId: null }] as AccountingSettings['extraSteps'] });
    const inv = await inApproval(s);
    const step = inv.approvals.find((a) => a.kind === 'MAIN' && a.step === 1)!.id;
    const { ok } = await together(decide(s.buyer, inv.id, { approvalId: step, decision: 'APPROVED' }), decide(s.buyer2, inv.id, { approvalId: step, decision: 'APPROVED' }));
    expect(ok).toHaveLength(1);
    expect(await db.emailOutbox.count({ where: { relatedType: 'ap_invoice', relatedId: inv.id, templateKey: 'AP_APPROVAL_REQUEST' } })).toBe(2); // step 1, then the PM once
  });

  it('the last approval against AP rejecting it: a rejected invoice never ends up approved', async () => {
    const s = await setup();
    const inv = await inApproval(s);
    const r = await Promise.allSettled([decide(s.buyer, inv.id, { approvalId: inv.approvals[0]!.id, decision: 'APPROVED' }), apAction(s.ap, inv.id, { action: 'REJECT', note: 'Wrong price' })]);
    if (r[1].status === 'fulfilled') expect(await statusOf(inv.id)).toBe('REJECTED');
    expect(r.some((x) => x.status === 'fulfilled')).toBe(true);
  });

  it('Send to approval pressed by two clerks together builds the chain once and asks the approver once', async () => {
    const s = await setup();
    // No PO number: it waits in review with an issue.
    invoiceSays({ lines: s.goodLines });
    const inv = await receiveInvoice(s.ap, s.a.id, pdf());
    expect(inv.status).toBe('NEEDS_REVIEW');
    const send = (auth: typeof s.ap) => apAction(auth, inv.id, { action: 'SEND_TO_APPROVAL', note: 'PO number confirmed by phone' });
    const { ok, failed } = await together(send(s.ap), send(s.ap2));
    expect(ok).toHaveLength(1);
    expect(failed.map((e) => e.status)).toEqual([409]);
    expect(await db.apApproval.count({ where: { invoiceId: inv.id } })).toBe(1);
    expect(await db.emailOutbox.count({ where: { relatedType: 'ap_invoice', relatedId: inv.id, templateKey: 'AP_APPROVAL_REQUEST' } })).toBe(1);
  });
});

describe('AP hold, pay and release', () => {
  it('Hold from a page opened before the invoice was paid is refused (it can’t be pulled back into approval)', async () => {
    const s = await setup();
    const inv = await approved(s);
    await apAction(s.ap2, inv.id, { action: 'MARK_PAID', paymentRef: 'Cheque 3341' });
    await expect(apAction(s.ap, inv.id, { action: 'HOLD', note: 'Waiting for packing slip' })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/can’t be put on hold now/) });
    expect(await statusOf(inv.id)).toBe('PAID');
  });

  it('Mark paid and Hold pressed together on an approved invoice: only one happens', async () => {
    const s = await setup();
    const inv = await approved(s);
    const { ok, failed } = await together(apAction(s.ap, inv.id, { action: 'MARK_PAID', paymentRef: 'EFT 12' }), apAction(s.ap2, inv.id, { action: 'HOLD', note: 'Question on freight' }));
    expect([ok.length, failed.map((e) => e.status)]).toEqual([1, [409]]);
    const now = await db.apInvoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(now.status === 'PAID' ? now.holdReason : now.paidAt).toBeNull();
  });

  it('Mark paid and Reject pressed together: never paid over a rejection', async () => {
    const s = await setup();
    const inv = await approved(s);
    const { ok } = await together<unknown>(apAction(s.ap, inv.id, { action: 'MARK_PAID', paymentRef: 'EFT 13' }), apAction(s.ap2, inv.id, { action: 'REJECT', note: 'Duplicate of 5511' }));
    const status = await statusOf(inv.id);
    // Paid first then rejected is refused (REJECTABLE has no PAID), so exactly one goes through.
    expect(ok).toHaveLength(1);
    expect(['PAID', 'REJECTED']).toContain(status);
  });

  it('Hold pressed twice together (or by two clerks): on hold once, the second is told it already is', async () => {
    const s = await setup();
    invoiceSays({ lines: s.goodLines }); // no PO number: waits in review
    const inv = await receiveInvoice(s.ap, s.a.id, pdf());
    expect(inv.status).toBe('NEEDS_REVIEW');
    const { ok, failed } = await together(apAction(s.ap, inv.id, { action: 'HOLD', note: 'Waiting on packing slip' }), apAction(s.ap2, inv.id, { action: 'HOLD', note: 'Waiting on packing slip' }));
    expect(ok).toHaveLength(1);
    expect(failed.map((e) => [e.status, e.message])).toEqual([[409, 'This invoice is already on hold. Reload the page to see why.']]);
    expect(await statusOf(inv.id)).toBe('ON_HOLD');
    // A press from a page that still shows it in review gets the same answer.
    await expect(apAction(s.ap, inv.id, { action: 'HOLD', note: 'Again' })).rejects.toMatchObject({ status: 409, message: 'This invoice is already on hold. Reload the page to see why.' });
  });

  it('Release hold pressed twice together re-checks it once', async () => {
    const s = await setup();
    const inv = await inApproval(s);
    await apAction(s.ap, inv.id, { action: 'HOLD', note: 'Need the packing slip' });
    const { ok, failed } = await together(apAction(s.ap, inv.id, { action: 'RELEASE_HOLD' }), apAction(s.ap2, inv.id, { action: 'RELEASE_HOLD' }));
    expect([ok.length, failed.map((e) => e.status)]).toEqual([1, [409]]);
    expect(await db.apApproval.count({ where: { invoiceId: inv.id } })).toBe(1);
  });
});

describe('Rejection letters go out once', () => {
  it('two re-checks of an invoice against a complete PO send the supplier one letter', async () => {
    const s = await setup();
    await addApContact(s);
    invoiceSays({ lines: s.goodLines }); // no PO number: waits in review
    const inv = await receiveInvoice(s.ap, s.a.id, pdf());
    await db.apInvoice.update({ where: { id: inv.id }, data: { poNumberText: s.po.poNumber } });
    await db.purchaseOrder.update({ where: { id: s.po.id }, data: { status: 'CLOSED' } });
    await Promise.allSettled([apAction(s.ap, inv.id, { action: 'REMATCH' }), apAction(s.ap2, inv.id, { action: 'REMATCH' })]);
    expect(await statusOf(inv.id)).toBe('REJECTED');
    expect(await lettersFor(inv.id)).toHaveLength(1);
  });

  it('“Send rejection” pressed twice (or by two clerks) sends one letter; a different address still can', async () => {
    const s = await setup();
    const inv = await inApproval(s);
    await apAction(s.ap, inv.id, { action: 'REJECT', note: 'Freight not on the PO' }); // no address: held for review
    const to = 'ar@coastal.example.com';
    const { ok, failed } = await together(sendRejection(s.ap, inv.id, { to }), sendRejection(s.ap2, inv.id, { to }));
    expect(ok).toHaveLength(1);
    expect(failed.map((e) => [e.status, e.message])).toEqual([[409, expect.stringMatching(/was sent to ar@coastal\.example\.com a moment ago/)]]);
    expect(await lettersFor(inv.id)).toHaveLength(1);
    // A press after the reply came back is a second press too…
    await expect(sendRejection(s.ap, inv.id, { to })).rejects.toThrow(/a moment ago/);
    // …but sending it on to another address is deliberate.
    await sendRejection(s.ap, inv.id, { to: 'office@coastal.example.com' });
    expect(await lettersFor(inv.id)).toHaveLength(2);
  });

  it('“Send rejection” against Send on the held copy in Emails to review: one letter', async () => {
    const s = await setup();
    const inv = await inApproval(s);
    await apAction(s.ap, inv.id, { action: 'REJECT', note: 'Freight not on the PO' });
    const held = await db.emailOutbox.findFirstOrThrow({ where: { relatedType: 'ap_invoice', relatedId: inv.id, templateKey: 'AP_REJECTION', status: 'REVIEW' } });
    const to = 'ar@coastal.example.com';
    await Promise.allSettled([sendRejection(s.ap, inv.id, { to }), sendOutbox(s.admin, held.id, { to: [to], cc: [], subject: held.subject, body: held.bodyText ?? 'x' })]);
    expect(await lettersFor(inv.id)).toHaveLength(1);
    expect((await getApInvoice(s.ap, inv.id)).rejectionSentTo).toBe(to);
  });
});

describe('The AI read and a clerk typing the details in', () => {
  it('a slow AI read doesn’t overwrite the clerk’s details or add its lines to theirs', async () => {
    const s = await setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    invoiceSays({ poNumber: s.po.poNumber, vendorName: 'AI Vendor', invoiceNumber: 'AI-1', lines: s.goodLines }, gate);
    const receiving = receiveInvoice(s.ap, s.a.id, pdf());
    // The invoice shows in the inbox while it is being read; the clerk opens it and saves their details.
    let row = null;
    for (let i = 0; i < 200 && !row; i++) {
      row = await db.apInvoice.findFirst({ where: { companyId: s.a.id, createdById: s.ap.userId } });
      if (!row) await new Promise((r) => setTimeout(r, 25));
    }
    expect(row?.status).toBe('RECEIVED');
    await editApInvoice(s.ap2, row!.id, { vendorName: 'Coastal Steel', invoiceNumber: 'CLERK-7', poNumberText: s.po.poNumber, subtotal: 1100, gst: 55, pst: 77, total: 1232, lines: s.goodLines.map((l) => ({ ...l, poLineId: null })) });
    release();
    const done = await receiving;
    const lines = await db.apInvoiceLine.count({ where: { invoiceId: done.id } });
    expect(lines).toBe(2);
    const now = await db.apInvoice.findUniqueOrThrow({ where: { id: done.id } });
    expect([now.invoiceNumber, now.vendorName, now.readByAi]).toEqual(['CLERK-7', 'Coastal Steel', false]);
    expect(now.aiRaw).toMatchObject({ invoiceNumber: 'AI-1' }); // the reading is kept
  });

  it('a Hold while the AI is reading doesn’t throw the reading away: it fills in the details and stays on hold', async () => {
    const s = await setup();
    const { gate, open } = gated();
    invoiceSays({ poNumber: s.po.poNumber, vendorName: 'Coastal Steel', invoiceNumber: 'AI-HOLD', lines: s.goodLines }, gate);
    const receiving = receiveInvoice(s.ap, s.a.id, pdf());
    const row = await whileReading(s);
    await apAction(s.ap2, row.id, { action: 'HOLD', note: 'Waiting on packing slip' });
    // The Sync app reporting the file moved also writes to it meanwhile.
    await db.apInvoice.update({ where: { id: row.id }, data: { folderState: 'ON_HOLD', sourcePath: '/inbox/On hold/x.pdf' } });
    open();
    const done = await receiving;
    const now = await db.apInvoice.findUniqueOrThrow({ where: { id: done.id }, include: { lines: true } });
    expect([now.status, now.holdReason, now.invoiceNumber, now.readByAi, now.lines.length]).toEqual(['ON_HOLD', 'Waiting on packing slip', 'AI-HOLD', true, 2]);
    expect(Number(now.total)).toBe(1232);
  });

  it('a Re-check while the AI is reading doesn’t throw the reading away either', async () => {
    const s = await setup();
    const { gate, open } = gated();
    invoiceSays({ poNumber: s.po.poNumber, invoiceNumber: 'AI-RECHECK', lines: s.goodLines }, gate);
    const receiving = receiveInvoice(s.ap, s.a.id, pdf());
    const row = await whileReading(s);
    await apAction(s.ap2, row.id, { action: 'REMATCH' });
    expect(await statusOf(row.id)).toBe('NEEDS_REVIEW');
    open();
    const done = await receiving;
    // Filled in and matched: it goes on to approval as a clean invoice would.
    expect([done.invoiceNumber, done.status, done.lines.length]).toEqual(['AI-RECHECK', 'IN_APPROVAL', 2]);
  });

  it('a failed read after a Hold still leaves the note to type the details in (and it stays on hold)', async () => {
    const s = await setup();
    const { gate, open } = gated();
    setClaudeForTests(async () => {
      await gate;
      throw new Error('overloaded');
    });
    const receiving = receiveInvoice(s.ap, s.a.id, pdf());
    const row = await whileReading(s);
    await apAction(s.ap2, row.id, { action: 'HOLD', note: 'Waiting on packing slip' });
    open();
    await receiving;
    const now = await db.apInvoice.findUniqueOrThrow({ where: { id: row.id } });
    expect(now.status).toBe('ON_HOLD');
    expect(now.matchIssues.some((m) => m.startsWith('Not read automatically') && m.endsWith('Type in the details.'))).toBe(true);
  });

  it('a reading that comes back after a blank invoice was sent to approval isn’t filled in, and says so', async () => {
    const s = await setup();
    const { gate, open } = gated();
    invoiceSays({ poNumber: s.po.poNumber, invoiceNumber: 'AI-LATE', lines: s.goodLines }, gate);
    const receiving = receiveInvoice(s.ap, s.a.id, pdf());
    const row = await whileReading(s);
    await apAction(s.ap2, row.id, { action: 'SEND_TO_APPROVAL' });
    open();
    await receiving;
    const now = await db.apInvoice.findUniqueOrThrow({ where: { id: row.id }, include: { lines: true } });
    expect([now.status, now.invoiceNumber, now.readByAi, now.lines.length]).toEqual(['IN_APPROVAL', null, false, 0]);
    expect(now.aiRaw).toMatchObject({ invoiceNumber: 'AI-LATE' });
    expect(now.matchIssues).toContain('The automatic reading finished after this invoice had moved on, so its details weren’t filled in. Check them against the file.');
  });

  it('two clerks saving from the same copy through the screen’s request: the second is refused, the first’s lines stand', async () => {
    const s = await setup();
    invoiceSays({ lines: s.goodLines });
    const inv = await receiveInvoice(s.ap, s.a.id, pdf());
    // Both open it (the detail carries the version), then each saves what EditDetails sends, parsed as the PATCH route does.
    const [a, b] = [await getApInvoice(s.ap, inv.id), await getApInvoice(s.ap2, inv.id)];
    expect(a.updatedAt).toBe(b.updatedAt);
    const fixed = s.goodLines.map((l, i) => (i === 1 ? { ...l, qty: 5, amount: 125 } : l));
    await editApInvoice(s.ap, inv.id, apInvoiceEditInput.parse({ invoiceNumber: 'INV-8812', lines: fixed, baseUpdatedAt: a.updatedAt }));
    await expect(editApInvoice(s.ap2, inv.id, apInvoiceEditInput.parse({ invoiceNumber: 'INV-8812', dueDate: '2027-01-15', lines: s.goodLines, baseUpdatedAt: b.updatedAt }))).rejects.toMatchObject({
      status: 409,
      message: 'Someone else changed this invoice while you were editing. Reload to see their changes.',
    });
    const lines = await db.apInvoiceLine.findMany({ where: { invoiceId: inv.id }, orderBy: { lineNo: 'asc' } });
    expect(lines.map((l) => Number(l.qty))).toEqual([10, 5]);
    // After a reload (the saved copy's version), B's save goes through.
    const reloaded = await getApInvoice(s.ap2, inv.id);
    await editApInvoice(s.ap2, inv.id, apInvoiceEditInput.parse({ dueDate: '2027-01-15', baseUpdatedAt: reloaded.updatedAt }));
  });

  it('a save from a screen opened on an older copy is refused with a plain message', async () => {
    const s = await setup();
    invoiceSays({ lines: s.goodLines });
    const inv = await receiveInvoice(s.ap, s.a.id, pdf());
    const loaded = (await db.apInvoice.findUniqueOrThrow({ where: { id: inv.id } })).updatedAt.toISOString();
    await editApInvoice(s.ap2, inv.id, { invoiceNumber: 'FIRST', baseUpdatedAt: loaded });
    await expect(editApInvoice(s.ap, inv.id, { invoiceNumber: 'SECOND', baseUpdatedAt: loaded })).rejects.toMatchObject({
      status: 409,
      message: 'Someone else changed this invoice while you were editing. Reload to see their changes.',
    });
    expect((await db.apInvoice.findUniqueOrThrow({ where: { id: inv.id } })).invoiceNumber).toBe('FIRST');
    // Older screens (no version sent) still save.
    await editApInvoice(s.ap, inv.id, { invoiceNumber: 'THIRD' });
  });

  it('an edit can’t land on an invoice that has just been sent to approval', async () => {
    const s = await setup();
    invoiceSays({ lines: s.goodLines });
    const inv = await receiveInvoice(s.ap, s.a.id, pdf());
    const [, edit] = await Promise.allSettled([apAction(s.ap, inv.id, { action: 'SEND_TO_APPROVAL', note: 'OK by phone' }), editApInvoice(s.ap2, inv.id, { invoiceNumber: 'LATE-EDIT', lines: [] })]);
    const when = async (action: string) => (await db.auditLog.findFirstOrThrow({ where: { entityId: inv.id, action } })).id;
    // Either the edit saved before it went to approval, or it was refused: never saved onto an invoice in approval.
    if (edit.status === 'fulfilled') expect(await when('ap.edit')).toBeLessThan(await when('ap.to_approval'));
    else expect(edit.reason).toMatchObject({ status: 409 });
  });
});

describe('Folder scans and invoice requests', () => {
  it('two folder scans at once bring a file in once', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sl-ap-race-'));
    const folders = { inbox: path.join(root, 'Inbox'), inReview: path.join(root, 'In review'), approved: path.join(root, 'Approved'), rejected: path.join(root, 'Rejected'), held: path.join(root, 'On hold') };
    const s = await setup({ folders });
    mkdirSync(folders.inbox, { recursive: true });
    const file = path.join(folders.inbox, 'coastal-invoice.pdf');
    writeFileSync(file, Buffer.from([37, 80, 68, 70, 45, 9, 8, 7, Math.floor(Math.random() * 255)]));
    utimesSync(file, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    invoiceSays({ poNumber: s.po.poNumber, lines: s.goodLines }, new Promise((r) => setTimeout(r, 200)));
    const [a, b] = await Promise.all([scanApFolders(s.org.id), scanApFolders(s.org.id)]);
    expect(a.imported + b.imported).toBe(1);
    expect([...a.problems, ...b.problems]).toEqual([]); // the scan that found it gone says nothing
    expect(await db.apInvoice.count({ where: { companyId: s.a.id, receivedVia: 'FOLDER' } })).toBe(1);
    expect(readdirSync(folders.inbox)).toEqual([]);
  });

  it('“Check the folder now” doesn’t wait behind another company’s scan that is stuck', async () => {
    const inboxFor = async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'sl-ap-stuck-'));
      const folders = { inbox: path.join(root, 'Inbox'), inReview: path.join(root, 'In review'), approved: path.join(root, 'Approved'), rejected: path.join(root, 'Rejected'), held: path.join(root, 'On hold') };
      const s = await setup({ folders });
      mkdirSync(folders.inbox, { recursive: true });
      const file = path.join(folders.inbox, `invoice-${uid()}.pdf`);
      writeFileSync(file, Buffer.from([37, 80, 68, 70, 45, ...Array.from({ length: 8 }, () => Math.floor(Math.random() * 255))]));
      utimesSync(file, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
      return { s, folders };
    };
    const stuck = await inboxFor();
    const other = await inboxFor();
    // Company A's read never comes back (until the end of the test); company B's comes back at once.
    const { gate, open } = gated();
    invoiceSays({ poNumber: stuck.s.po.poNumber, lines: stuck.s.goodLines }, gate, true);
    const a = scanApFolders(stuck.s.org.id);
    for (let i = 0; i < 200 && !(await db.apInvoice.count({ where: { companyId: stuck.s.a.id } })); i++) await new Promise((r) => setTimeout(r, 25));
    const b = await Promise.race([scanApFolders(other.s.org.id), new Promise<'waited'>((r) => setTimeout(() => r('waited'), 10_000))]);
    expect(b).toMatchObject({ imported: 1, problems: [] });
    open();
    expect((await a).imported).toBe(1);
    expect(readdirSync(other.folders.inbox)).toEqual([]);
  }, 30_000);

  it('“Ask for invoice” pressed by two people together sends one request', async () => {
    const s = await setup();
    const { ok, failed } = await together(requestMissingInvoice(s.ap, s.po.id), requestMissingInvoice(s.buyer, s.po.id));
    expect(ok).toHaveLength(1);
    expect(failed.map((e) => e.status)).toEqual([409]);
    expect(await db.emailOutbox.count({ where: { relatedType: 'purchase_order', relatedId: s.po.id, templateKey: 'AP_MISSING_INVOICE' } })).toBe(1);
  });

  it('a request held on Monday and sent from Emails to review today counts as asked today', async () => {
    const s = await setup();
    await addApContact(s);
    await db.emailOutbox.create({
      data: { organizationId: s.org.id, companyId: s.a.id, fromName: 'Alpha', to: ['ar@coastal.example.com'], cc: [], subject: 'Invoice please', status: 'SENT', templateKey: 'AP_MISSING_INVOICE', relatedType: 'purchase_order', relatedId: s.po.id, createdAt: new Date(Date.now() - 3 * 86_400_000), sentAt: new Date() },
    });
    await expect(requestMissingInvoice(s.ap, s.po.id)).rejects.toThrow(/less than a day ago/);
  });
});

describe('Named locks (one at a time, without holding a database connection)', () => {
  it('more callers on one key than there are pool connections all get their turn', async () => {
    const key = `test-lock:${uid()}`;
    let inside = 0;
    let most = 0;
    const call = () =>
      withNamedLock(key, async () => {
        most = Math.max(most, ++inside);
        await db.$queryRaw`SELECT 1`; // the holder's own work needs a connection while the others wait
        await new Promise((r) => setTimeout(r, 5));
        inside--;
        return 1;
      }, { waitMs: 20_000 });
    const rs = await Promise.allSettled(Array.from({ length: 16 }, call));
    expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(16);
    expect(most).toBe(1);
    expect(await db.namedLease.count({ where: { key } })).toBe(0);
  }, 30_000);

  it('is let go when the work fails, and a lease left by a holder that died runs out', async () => {
    const key = `test-lock:${uid()}`;
    await expect(withNamedLock(key, async () => Promise.reject(new Error('SMTP down')))).rejects.toThrow('SMTP down');
    await expect(withNamedLock(key, async () => 'next', { waitMs: 100 })).resolves.toBe('next');
    // Someone else holds it: a caller that can't wait is told plainly.
    await db.namedLease.create({ data: { key, holder: 'other-server', expiresAt: new Date(Date.now() + 60_000) } });
    await expect(withNamedLock(key, async () => 'x', { waitMs: 100 })).rejects.toMatchObject({ status: 409, message: 'Someone else is doing this right now. Try again in a minute.' });
    // Its lease runs out: the next caller takes over.
    await db.namedLease.update({ where: { key }, data: { expiresAt: new Date(Date.now() - 1_000) } });
    await expect(withNamedLock(key, async () => 'taken over', { waitMs: 100 })).resolves.toBe('taken over');
  });
});
