// Two people (or two servers) doing the same thing at the same moment: settings saves, sign-in
// code guesses, AR payments and sends, budgets, holdbacks, meeting notes, and the timers.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ACCESS, DEFAULT_ACCOUNTING, DEFAULT_BOARD, DEFAULT_FILING, DEFAULT_HEALTH, DEFAULT_PM_WEEKLY, DEFAULT_PURCHASING, DEFAULT_SECURITY } from '@supplyline/core/models';
import { db } from '../src/lib/db';
import { renderArInvoicePdf } from '../src/pdf/ar-invoice-pdf';
import { saveAccessSettings } from '../src/services/access-admin';
import { saveAccountingSettings } from '../src/services/ap';
import { getBudget, getSubHoldback, recordArPayment, saveArInvoice, saveBudget, saveCustomer, saveSubHoldback, sendArInvoice, voidArInvoice } from '../src/services/accounting';
import { requestLoginCode, verifyLoginCode } from '../src/services/auth';
import { saveBoardSettings } from '../src/services/board';
import { updateCompany } from '../src/services/companies';
import { createContact } from '../src/services/contacts';
import { saveFilingSettings } from '../src/services/filing';
import { runHealth, saveHealthSettings } from '../src/services/health';
import { createMeeting, getMeeting, updateMeeting } from '../src/services/meetings';
import { saveAppearance } from '../src/services/polish';
import { savePurchasingSettings } from '../src/services/purchasing';
import { todayLocal } from '../src/services/project';
import { dispatchPushes, registerPush, setPushSenderForTests } from '../src/services/push';
import { runPmWeekly, runScheduledReports, savePmWeekly, saveReport } from '../src/services/report-builder';
import { runSecurityAlerts, saveSecuritySettings } from '../src/services/security';
import { client, makeOrg, makeUser, uid } from './helpers';

// The real AR invoice PDF, with a way to make one render fail (as a storage hiccup would).
vi.mock('../src/pdf/ar-invoice-pdf', async (original) => {
  const m = await original<typeof import('../src/pdf/ar-invoice-pdf')>();
  return { ...m, renderArInvoicePdf: vi.fn(m.renderArInvoicePdf) };
});

afterAll(() => db.$disconnect());
afterEach(() => setPushSenderForTests(null, false));

/** Waits until some query in this test database is queued behind a row lock. */
async function waitingOnLock() {
  for (let i = 0; i < 400; i++) {
    const [r] = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (r!.n > 0) return;
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error('Nothing ever waited for the lock.');
}

const settingsOf = async (orgId: string) => ((await db.organization.findUniqueOrThrow({ where: { id: orgId } })).settings ?? {}) as Record<string, unknown>;

describe('settings saves write only their own key', () => {
  it('organization settings saved at the same moment are all kept, and so is the sample-data marker', async () => {
    const o = await makeOrg();
    const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
    const marker = { state: 'done', attempts: 1 };
    await Promise.all([
      saveHealthSettings(admin, { ...DEFAULT_HEALTH, intervalMinutes: 30 }),
      saveSecuritySettings(admin, { ...DEFAULT_SECURITY, mfaEveryone: true }),
      savePmWeekly(admin, { ...DEFAULT_PM_WEEKLY, hour: 9 }),
      saveAccessSettings(admin, { ...DEFAULT_ACCESS, isolateUnits: false }),
      saveBoardSettings(admin, DEFAULT_BOARD),
      // The sandbox's own marker, written the way sandbox-sample.ts does it.
      db.$executeRaw`UPDATE "Organization" SET "settings" = jsonb_set(COALESCE("settings", '{}'::jsonb), '{sampleData}', ${JSON.stringify(marker)}::jsonb, true) WHERE "id" = ${o.org.id}`,
    ]);
    const s = await settingsOf(o.org.id);
    expect(s.health).toMatchObject({ intervalMinutes: 30 });
    expect(s.security).toMatchObject({ mfaEveryone: true });
    expect(s.pmWeekly).toMatchObject({ hour: 9 });
    expect(s.access).toMatchObject({ isolateUnits: false });
    expect(s.loadBoard).toMatchObject({ mapProvider: 'osm' });
    expect(s.sampleData).toEqual(marker);
  });

  it('company settings saved at the same moment are all kept', async () => {
    const o = await makeOrg();
    const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
    const root = mkdtempSync(path.join(tmpdir(), 'sl-set-'));
    await Promise.all([
      saveFilingSettings(admin, o.a.id, { ...DEFAULT_FILING, enabled: true, root }),
      updateCompany(admin, o.a.id, { priceRoles: ['PROCUREMENT'] }),
      saveAppearance(admin, o.a.id, { fade: 40, decal: true }, null),
      saveAccountingSettings(admin, o.a.id, { ...DEFAULT_ACCOUNTING, priceTolerancePct: 3 }),
      savePurchasingSettings(admin, o.a.id, { ...DEFAULT_PURCHASING, poPrefix: 'AAA-' }),
    ]);
    const s = (await db.company.findUniqueOrThrow({ where: { id: o.a.id } })).settings as Record<string, unknown>;
    expect(s.filing).toMatchObject({ enabled: true, root });
    expect(s.priceRoles).toEqual(['PROCUREMENT']);
    expect(s.appearance).toMatchObject({ fade: 40, decal: true });
    expect(s.accounting).toMatchObject({ priceTolerancePct: 3 });
    expect(s.purchasing).toMatchObject({ poPrefix: 'AAA-' });
  });
});

describe('sign-in codes', () => {
  it('only five guesses are ever compared, however many arrive at once', async () => {
    const o = await makeOrg();
    const { user } = await makeUser(o.org.id, ['SITE'], o.a.id);
    const { devCode } = await requestLoginCode(user.email, client);
    const wrong = devCode === '000000' ? '111111' : '000000';
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => verifyLoginCode(user.email, wrong, client)));
    const messages = results.map((r) => (r.status === 'rejected' ? (r.reason as Error).message : 'ok'));
    expect(messages.filter((m) => /isn't right/.test(m))).toHaveLength(5);
    expect(messages.filter((m) => /Too many wrong tries/.test(m))).toHaveLength(7);
    // Locked now, even with the right code.
    await expect(verifyLoginCode(user.email, devCode!, client)).rejects.toThrow(/Too many wrong tries/);
  });

  it('a code signs in once, even when two requests bring it at the same moment', async () => {
    const o = await makeOrg();
    const { user } = await makeUser(o.org.id, ['SITE'], o.a.id);
    const { devCode } = await requestLoginCode(user.email, client);
    const results = await Promise.allSettled([verifyLoginCode(user.email, devCode!, client), verifyLoginCode(user.email, devCode!, client)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await db.session.count({ where: { userId: user.id } })).toBe(1);
  });

  it('a single person still gets in on the fifth try', async () => {
    const o = await makeOrg();
    const { user } = await makeUser(o.org.id, ['SITE'], o.a.id);
    const { devCode } = await requestLoginCode(user.email, client);
    const wrong = devCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) await expect(verifyLoginCode(user.email, wrong, client)).rejects.toThrow(/isn't right/);
    expect((await verifyLoginCode(user.email, devCode!, client)).me.user.id).toBe(user.id);
  });
});

async function arSetup() {
  const o = await makeOrg();
  const { auth: ap } = await makeUser(o.org.id, ['AP'], o.a.id);
  const { id: customerId } = await saveCustomer(ap, null, { companyId: o.a.id, name: 'City of Example', email: 'ap@city.example.com', termsDays: 30 });
  const input = { companyId: o.a.id, customerId, siteId: o.jobA.id, invoiceNumber: `A-${uid()}`, invoiceDate: todayLocal(), dueDate: '2099-01-01', gstRate: 0.05, pstRate: 0, lines: [{ description: 'Progress 1', qty: 1, uom: 'LS', unitPrice: 10000 }] };
  const inv = await saveArInvoice(ap, null, input);
  return { ...o, ap, inv, input };
}

describe('AR invoices', () => {
  it('two payments recorded at the same moment both count', async () => {
    const s = await arSetup();
    await sendArInvoice(s.ap, s.inv.id, { email: false });
    await Promise.all([recordArPayment(s.ap, s.inv.id, { paidOn: todayLocal(), amount: 5000 }), recordArPayment(s.ap, s.inv.id, { paidOn: todayLocal(), amount: 5500 })]);
    const after = await db.arInvoice.findUniqueOrThrow({ where: { id: s.inv.id } });
    expect(Number(after.amountPaid)).toBe(10500);
    expect(after.status).toBe('PAID');
  });

  it('two payments that together are more than owing: one is refused', async () => {
    const s = await arSetup();
    await sendArInvoice(s.ap, s.inv.id, { email: false });
    const r = await Promise.allSettled([recordArPayment(s.ap, s.inv.id, { paidOn: todayLocal(), amount: 6000 }), recordArPayment(s.ap, s.inv.id, { paidOn: todayLocal(), amount: 6000 })]);
    expect(r.filter((x) => x.status === 'rejected')).toHaveLength(1);
    expect(String((r.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason.message)).toMatch(/more than the/);
    expect(await db.arPayment.count({ where: { invoiceId: s.inv.id } })).toBe(1);
    expect(Number((await db.arInvoice.findUniqueOrThrow({ where: { id: s.inv.id } })).amountPaid)).toBe(6000);
  });

  it('a void and a payment at the same moment: not both', async () => {
    const s = await arSetup();
    await sendArInvoice(s.ap, s.inv.id, { email: false });
    const r = await Promise.allSettled([voidArInvoice(s.ap, s.inv.id), recordArPayment(s.ap, s.inv.id, { paidOn: todayLocal(), amount: 100 })]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const after = await db.arInvoice.findUniqueOrThrow({ where: { id: s.inv.id } });
    expect(after.status === 'VOID').toBe(Number(after.amountPaid) === 0);
  });

  it('pressing send twice emails the customer once', async () => {
    const s = await arSetup();
    const r = await Promise.allSettled([sendArInvoice(s.ap, s.inv.id, { email: true }), sendArInvoice(s.ap, s.inv.id, { email: true })]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(await db.emailOutbox.count({ where: { relatedType: 'ar_invoice', relatedId: s.inv.id } })).toBe(1);
    expect(await db.fileAsset.count({ where: { kind: 'AR_INVOICE', companyId: s.a.id, organizationId: s.org.id } })).toBe(1);
    // A retry a moment later is refused too.
    await expect(sendArInvoice(s.ap, s.inv.id, { email: true })).rejects.toThrow(/less than a minute ago/);
  });

  it('one person can still mark it sent and then email it', async () => {
    const s = await arSetup();
    await sendArInvoice(s.ap, s.inv.id, { email: false });
    const sent = await sendArInvoice(s.ap, s.inv.id, { email: true });
    expect(sent.state).toBe('HELD');
    expect(await db.emailOutbox.count({ where: { relatedType: 'ar_invoice', relatedId: s.inv.id } })).toBe(1);
  });

  it('an email that was discarded can be sent again straight away', async () => {
    const s = await arSetup();
    expect((await sendArInvoice(s.ap, s.inv.id, { email: true })).state).toBe('HELD');
    // The reviewer sees the address is wrong and discards it; nothing went out.
    await db.emailOutbox.updateMany({ where: { relatedType: 'ar_invoice', relatedId: s.inv.id }, data: { status: 'DISCARDED' } });
    expect((await sendArInvoice(s.ap, s.inv.id, { email: true })).state).toBe('HELD');
    expect(await db.emailOutbox.count({ where: { relatedType: 'ar_invoice', relatedId: s.inv.id } })).toBe(2);
  });

  it('a send that fails part way puts a draft back as a draft', async () => {
    const s = await arSetup();
    vi.mocked(renderArInvoicePdf).mockRejectedValueOnce(new Error('storage hiccup'));
    await expect(sendArInvoice(s.ap, s.inv.id, { email: false })).rejects.toThrow(/storage hiccup/);
    const after = await db.arInvoice.findUniqueOrThrow({ where: { id: s.inv.id } });
    expect(after.status).toBe('DRAFT');
    expect(after.sentAt).toBeNull();
  });

  it('a re-send that fails part way does not undo a payment recorded meanwhile', async () => {
    const s = await arSetup();
    await sendArInvoice(s.ap, s.inv.id, { email: false });
    const firstSent = (await db.arInvoice.findUniqueOrThrow({ where: { id: s.inv.id } })).sentAt;
    vi.mocked(renderArInvoicePdf).mockImplementationOnce(async () => {
      // Another clerk records the final payment while the PDF renders; then the render fails.
      await recordArPayment(s.ap, s.inv.id, { paidOn: todayLocal(), amount: 10500 });
      throw new Error('storage hiccup');
    });
    await expect(sendArInvoice(s.ap, s.inv.id, { email: false })).rejects.toThrow(/storage hiccup/);
    const after = await db.arInvoice.findUniqueOrThrow({ where: { id: s.inv.id } });
    expect(after.status).toBe('PAID');
    expect(after.sentAt).toEqual(firstSent);
  });

  it('an edit saved at the moment it is sent never changes what was emailed', async () => {
    const s = await arSetup();
    const edit = { ...s.input, lines: [{ description: 'Progress 1', qty: 1, uom: 'LS', unitPrice: 12000 }] };
    const [saved, sent] = await Promise.allSettled([saveArInvoice(s.ap, s.inv.id, edit), sendArInvoice(s.ap, s.inv.id, { email: false })]);
    expect(sent.status).toBe('fulfilled');
    const after = await db.arInvoice.findUniqueOrThrow({ where: { id: s.inv.id } });
    expect(after.status).not.toBe('DRAFT');
    if (saved.status === 'rejected') expect(String(saved.reason.message)).toMatch(/Sent invoices can’t be changed/);
    // Whatever won, the saved total is the one the PDF was made from (the send reads after its claim).
    expect(Number(after.total)).toBe(saved.status === 'fulfilled' ? 12600 : 10500);
  });
});

async function jobSetup() {
  const o = await makeOrg();
  const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
  const { auth: buyer } = await makeUser(o.org.id, ['PROCUREMENT'], o.a.id);
  return { ...o, admin, buyer };
}
const baseOf = (rows: { costCode: string; budget: number }[]) => rows.filter((r) => r.costCode !== 'Uncoded').map((r) => ({ costCode: r.costCode, amount: r.budget }));

describe('job budget (whole-list editor)', () => {
  it('a row someone else added while the editor was open is kept', async () => {
    const s = await jobSetup();
    await saveBudget(s.admin, s.jobA.id, { rows: [{ costCode: '02-100', amount: 1000 }] });
    const pmOpened = baseOf((await getBudget(s.admin, s.jobA.id)).rows);
    const buyerOpened = baseOf((await getBudget(s.buyer, s.jobA.id)).rows);
    await saveBudget(s.buyer, s.jobA.id, { rows: [...buyerOpened, { costCode: '03-300', amount: 40000 }], base: buyerOpened });
    await saveBudget(s.admin, s.jobA.id, { rows: [{ costCode: '02-100', amount: 1500 }], base: pmOpened });
    const rows = (await getBudget(s.admin, s.jobA.id)).rows;
    expect(rows.map((r) => [r.costCode, r.budget])).toEqual([
      ['02-100', 1500],
      ['03-300', 40000],
    ]);
  });

  it('two saves at the same moment that change different rows both land', async () => {
    const s = await jobSetup();
    await saveBudget(s.admin, s.jobA.id, { rows: [{ costCode: '02-100', amount: 1000 }, { costCode: '02-200', amount: 2000 }] });
    const base = baseOf((await getBudget(s.admin, s.jobA.id)).rows);
    await Promise.all([
      saveBudget(s.admin, s.jobA.id, { rows: [{ costCode: '02-100', amount: 1100 }, { costCode: '02-200', amount: 2000 }], base }),
      saveBudget(s.buyer, s.jobA.id, { rows: [{ costCode: '02-100', amount: 1000 }, { costCode: '02-200', amount: 2200 }, { costCode: '05-500', amount: 50 }], base }),
    ]);
    expect((await getBudget(s.admin, s.jobA.id)).rows.map((r) => [r.costCode, r.budget])).toEqual([
      ['02-100', 1100],
      ['02-200', 2200],
      ['05-500', 50],
    ]);
  });

  it('the same row changed by both: the second is told to reload, nothing is lost', async () => {
    const s = await jobSetup();
    await saveBudget(s.admin, s.jobA.id, { rows: [{ costCode: '02-100', amount: 1000 }] });
    const base = baseOf((await getBudget(s.admin, s.jobA.id)).rows);
    await saveBudget(s.buyer, s.jobA.id, { rows: [{ costCode: '02-100', amount: 1200 }], base });
    await expect(saveBudget(s.admin, s.jobA.id, { rows: [{ costCode: '02-100', amount: 900 }], base })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Someone else changed this budget while you were editing\. Reload to see their changes\./) });
    // Removing a row someone else changed is a clash too, never a silent delete.
    await expect(saveBudget(s.admin, s.jobA.id, { rows: [], base })).rejects.toMatchObject({ status: 409 });
    expect((await getBudget(s.admin, s.jobA.id)).rows.map((r) => r.budget)).toEqual([1200]);
  });

  it('older apps (no base) still replace the list, and notes are kept for rows sent without them', async () => {
    const s = await jobSetup();
    await saveBudget(s.admin, s.jobA.id, { rows: [{ costCode: '02-100', amount: 1000, notes: 'Per estimate rev 3' }, { costCode: '02-200', amount: 5 }] });
    await saveBudget(s.admin, s.jobA.id, { rows: [{ costCode: '02-100', amount: 1100 }] });
    const rows = await db.jobBudget.findMany({ where: { siteId: s.jobA.id } });
    expect(rows.map((r) => [r.costCode, Number(r.amount), r.notes])).toEqual([['02-100', 1100, 'Per estimate rev 3']]);
  });
});

describe('subcontractor holdback (whole-list editor)', () => {
  it('an override set while someone else had the card open is kept when they save the default %', async () => {
    const s = await jobSetup();
    const sub = await createContact(s.admin, { type: 'SUBCONTRACTOR', name: `Sub ${uid()}`, companyId: s.a.id } as never);
    const opened = await getSubHoldback(s.admin, s.jobA.id);
    const base = { defaultPct: opened.defaultPct, overrides: opened.overrides.map((x) => ({ contactId: x.contactId, pct: x.pct })) };
    await saveSubHoldback(s.buyer, s.jobA.id, { defaultPct: null, overrides: [{ contactId: sub.id, pct: 10 }], base });
    await saveSubHoldback(s.admin, s.jobA.id, { defaultPct: 5, overrides: [], base });
    const after = await getSubHoldback(s.admin, s.jobA.id);
    expect(after.defaultPct).toBe(5);
    expect(after.overrides.map((x) => [x.contactId, x.pct])).toEqual([[sub.id, 10]]);
    // Both changing the default differently: the second is told to reload.
    await expect(saveSubHoldback(s.buyer, s.jobA.id, { defaultPct: 7, overrides: [{ contactId: sub.id, pct: 10 }], base: { defaultPct: null, overrides: [{ contactId: sub.id, pct: 10 }] } })).rejects.toMatchObject({ status: 409 });
  });
});

describe('meeting notes from two devices', () => {
  async function meetingSetup() {
    const o = await makeOrg();
    const { auth: pm } = await makeUser(o.org.id, ['SITE'], o.a.id, [o.jobA.id]);
    const { auth: foreman } = await makeUser(o.org.id, ['SITE'], o.a.id, [o.jobA.id]);
    const m = await createMeeting(pm, { companyId: o.a.id, siteId: o.jobA.id, title: 'Weekly', attendees: [] });
    return { ...o, pm, foreman, m };
  }
  const stepBase = (m: Awaited<ReturnType<typeof getMeeting>>, key: string) => {
    const st = m.steps.find((x) => x.key === key)!;
    return { key, notes: st.notes, checked: st.checked };
  };

  it('a device that never saw the transcript does not wipe it, and each device keeps its own step notes', async () => {
    const s = await meetingSetup();
    const opened = await getMeeting(s.pm, s.m.id); // the PC opens the page
    // The phone adds transcript (as a recording piece does) and notes on one step.
    await db.meeting.update({ where: { id: s.m.id }, data: { transcript: 'Pat: crane booked for Friday.' } });
    await updateMeeting(s.foreman, s.m.id, { steps: [{ key: 'readiness', notes: 'Fencing short 20 panels.', checked: [] }], base: { steps: [stepBase(opened, 'readiness')] } });
    // The PC moves to the next step, sending only its own change, with what it loaded.
    const after = await updateMeeting(s.pm, s.m.id, { currentStep: 1, steps: [{ key: 'lookahead', notes: 'Piles Monday.', checked: [] }], transcript: null, base: { steps: [stepBase(opened, 'lookahead')], transcript: opened.transcript } });
    expect(after.transcript).toBe('Pat: crane booked for Friday.');
    expect(after.steps.find((x) => x.key === 'readiness')!.notes).toBe('Fencing short 20 panels.');
    expect(after.steps.find((x) => x.key === 'lookahead')!.notes).toBe('Piles Monday.');
  });

  it('two devices saving different steps at the same moment both land; the same step clashes', async () => {
    const s = await meetingSetup();
    const opened = await getMeeting(s.pm, s.m.id);
    await Promise.all([
      updateMeeting(s.pm, s.m.id, { steps: [{ key: 'lookahead', notes: 'A', checked: [] }], base: { steps: [stepBase(opened, 'lookahead')] } }),
      updateMeeting(s.foreman, s.m.id, { steps: [{ key: 'readiness', notes: 'B', checked: [] }], base: { steps: [stepBase(opened, 'readiness')] } }),
    ]);
    const m = await getMeeting(s.pm, s.m.id);
    expect([m.steps.find((x) => x.key === 'lookahead')!.notes, m.steps.find((x) => x.key === 'readiness')!.notes]).toEqual(['A', 'B']);
    await expect(updateMeeting(s.foreman, s.m.id, { steps: [{ key: 'lookahead', notes: 'C', checked: [] }], base: { steps: [stepBase(opened, 'lookahead')] } })).rejects.toMatchObject({
      status: 409,
      message: 'Someone else changed this meeting while you were editing. Reload to see their changes.',
    });
  });

  it('notes saved while the meeting is being finished are refused, not added to finished minutes', async () => {
    const s = await meetingSetup();
    let saving!: Promise<unknown>;
    await db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Meeting" WHERE "id" = ${s.m.id} FOR UPDATE`;
        // The attendee's autosave passes the first check, then waits its turn; meanwhile the meeting is finished.
        saving = updateMeeting(s.foreman, s.m.id, { steps: [{ key: 'readiness', notes: 'Late note', checked: [] }] }).catch((e: Error) => e);
        await waitingOnLock();
        await tx.meeting.update({ where: { id: s.m.id }, data: { status: 'DONE', endedAt: new Date() } });
      },
      { timeout: 20_000 },
    );
    expect(await saving).toMatchObject({ status: 409, message: 'These minutes are finished. Ask the person who ran it or an admin.' });
    expect((await getMeeting(s.pm, s.m.id)).steps.find((x) => x.key === 'readiness')!.notes ?? '').toBe('');
    // The person who ran it can still correct the finished minutes.
    const fixed = await updateMeeting(s.pm, s.m.id, { steps: [{ key: 'readiness', notes: 'Corrected', checked: [] }] });
    expect(fixed.steps.find((x) => x.key === 'readiness')!.notes).toBe('Corrected');
  });
});

describe('timers that run on two servers at once', () => {
  it('each push goes out once', async () => {
    const o = await makeOrg();
    const { auth: a, user } = await makeUser(o.org.id, ['SITE'], o.a.id);
    await db.notification.updateMany({ where: { pushedAt: null }, data: { pushedAt: new Date() } });
    const sent: string[] = [];
    setPushSenderForTests(async (_sub, payload) => {
      sent.push(payload);
    }, true);
    await registerPush(a, { endpoint: `https://push.example.com/live/${uid()}`, keys: { p256dh: 'p', auth: 'a' } });
    for (let i = 0; i < 5; i++) await db.notification.create({ data: { userId: user.id, type: 'bol_shipped', title: `Load ${i}`, body: 'x' } });
    const [r1, r2] = await Promise.all([dispatchPushes(), dispatchPushes()]);
    expect(r1.sent + r2.sent).toBe(5);
    expect(sent).toHaveLength(5);
  });

  it('a security alert goes to admins once', async () => {
    const o = await makeOrg();
    const { auth: admin, user } = await makeUser(o.org.id, ['ADMIN'], null);
    const later = () => new Date(Date.now() + 60_000);
    await runSecurityAlerts(later());
    await db.auditLog.create({ data: { organizationId: o.org.id, userId: admin.userId, action: 'security.settings', entityType: 'Organization', entityId: o.org.id } });
    await Promise.all([runSecurityAlerts(later()), runSecurityAlerts(later())]);
    expect(await db.notification.count({ where: { userId: user.id, type: 'SECURITY' } })).toBe(1);
  });

  it('a security alert waits for rows to settle, so a slow transaction is not skipped', async () => {
    const o = await makeOrg();
    const { auth: admin, user } = await makeUser(o.org.id, ['ADMIN'], null);
    await runSecurityAlerts(new Date(Date.now() + 60_000));
    await db.auditLog.create({ data: { organizationId: o.org.id, userId: admin.userId, action: 'security.settings', entityType: 'Organization', entityId: o.org.id } });
    expect(await runSecurityAlerts(new Date())).toBe(0); // too new: left for the next run
    await runSecurityAlerts(new Date(Date.now() + 60_000));
    expect(await db.notification.count({ where: { userId: user.id, type: 'SECURITY' } })).toBe(1);
  });

  it('"Run now" during the timer run sends the health alert once', async () => {
    const o = await makeOrg();
    const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
    await saveHealthSettings(admin, { enabled: true, intervalMinutes: 30, alertEmails: ['owner@example.com'] });
    await saveFilingSettings(admin, o.a.id, { ...DEFAULT_FILING, enabled: true, root: path.join(mkdtempSync(path.join(tmpdir(), 'sl-h-')), 'missing', 'deeper') });
    const runs = await Promise.all([runHealth(o.org.id), runHealth(o.org.id)]);
    expect(runs.filter((r) => r.alerted)).toHaveLength(1);
    expect(await db.emailOutbox.count({ where: { relatedType: 'health', relatedId: o.org.id } })).toBe(1);
  });

  it('a scheduled report goes out once', async () => {
    const o = await makeOrg();
    const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
    const { id } = await saveReport(admin, null, { name: `Jobs ${uid()}`, sections: [{ dataset: 'JOBS', columns: ['jobNumber', 'name'] }], filters: { period: 'ALL', siteIds: [] }, format: 'xlsx', schedule: { frequency: 'DAILY', weekday: 1, monthDay: 1, hour: 0 }, recipients: ['office@example.com'] });
    await Promise.all([runScheduledReports(), runScheduledReports()]);
    expect(await db.emailOutbox.count({ where: { relatedId: id } })).toBe(1);
  });

  it('the Sunday PM update goes out once', async () => {
    const o = await makeOrg();
    const { user } = await makeUser(o.org.id, ['SITE'], o.a.id, [o.jobA.id]);
    await db.site.update({ where: { id: o.jobA.id }, data: { projectManagerId: user.id } });
    const sunday = new Date('2026-10-11T23:30:00Z');
    await Promise.all([runPmWeekly(sunday), runPmWeekly(sunday)]);
    expect(await db.emailOutbox.count({ where: { relatedType: 'pm_weekly', relatedId: o.jobA.id } })).toBe(1);
  });
});
