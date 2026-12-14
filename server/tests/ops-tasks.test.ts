import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_PURCHASING, type PoInput } from '@supplyline/core/models';
import { db } from '../src/lib/db';
import { env } from '../src/lib/env';
import { recordError } from '../src/services/errors';
import { defaultStorage, storageFor } from '../src/integrations/storage';
import { requestLoginCode, verifyLoginCode } from '../src/services/auth';
import { publishDesktopRelease } from '../src/services/app-updates';
import { setBrandingImage } from '../src/services/companies';
import { notifyJob } from '../src/services/notify';
import { CLEAR_RECORDS_RULES, failOpsTaskAtStepForTests, runOpsTask, type ClearBackup, type OpsResult } from '../src/services/ops-tasks';
import { createPo, getPo, issuePo, savePurchasingSettings, suggestPoNumber } from '../src/services/purchasing';
import { createSandboxTrial, deleteOrganizationCompletely, readCatalog } from '../src/services/sandbox';
import { setSampleDataMode, trialAuth } from '../src/services/sandbox-sample';
import { setSitePstForm, updateSite } from '../src/services/sites';
import { addReceiptPhoto, createReceipt, lookupForReceiving } from '../src/services/yard';
import { client, makeOrg, makeUser, uid } from './helpers';

// env() is read once and cached: flip the sandbox switch on the cached settings.
const setSandbox = (on: boolean) => {
  env().SANDBOX_MODE = on ? 'on' : 'off';
};

const LONG = 300_000;
const png = () => new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])], 'logo.png', { type: 'image/png' });
const pdf = (name = 'exemption.pdf') => new File([new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55])], name, { type: 'application/pdf' });

async function tableNames() {
  return db.$transaction(async (tx) => [...(await readCatalog(tx)).tables.keys()].sort());
}
async function counts(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of await tableNames()) out[t] = (await db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${t}"`))[0]!.n;
  return out;
}
const row = async (key: string) => (await db.platformSetting.findUnique({ where: { key } }))?.value as OpsResult | undefined;
const opsRows = () => db.platformSetting.count({ where: { key: { startsWith: 'ops-task:' } } });
const without = (c: Record<string, number>, ...tables: string[]) => Object.fromEntries(Object.entries(c).filter(([t]) => !tables.includes(t)));
const KEEP_TABLES = CLEAR_RECORDS_RULES.filter((r) => r.keep).map((r) => r.table);
const WHOLE_TABLES = CLEAR_RECORDS_RULES.filter((r) => !r.keep && !r.where).map((r) => r.table);

afterAll(async () => {
  failOpsTaskAtStepForTests(null);
  setSandbox(false);
  setSampleDataMode('background');
});

describe('maintenance tasks: OPS_TASK', () => {
  it('every table in the database has a keep / clear decision (add new tables to CLEAR_RECORDS_RULES)', async () => {
    const decided = CLEAR_RECORDS_RULES.map((r) => r.table).sort();
    expect(new Set(decided).size).toBe(decided.length);
    expect(decided).toEqual(await tableNames());
  });

  it('does nothing when OPS_TASK is unset, empty or not usable', async () => {
    const before = await opsRows();
    expect(await runOpsTask(undefined)).toEqual({ status: 'none' });
    expect(await runOpsTask('   ')).toEqual({ status: 'none' });
    for (const bad of ['garbage', 'clear-records:run', 'drop-tables:run:abcdef12', 'clear-records:go:abcdef12', 'clear-records:run:abc', 'clear-records:run:has space', 'clear-records:run:a:b:c'])
      expect((await runOpsTask(bad)).status).toBe('invalid');
    expect(await opsRows()).toBe(before);
  });

  it('refuses to clear records in the sandbox (nothing claimed, nothing changed)', async () => {
    const before = await counts();
    setSandbox(true);
    try {
      const out = await runOpsTask('clear-records:run:sandbox-check');
      expect(out.status).toBe('refused');
    } finally {
      setSandbox(false);
    }
    expect(await row('ops-task:clear-records:run:sandbox-check')).toBeUndefined();
    expect(await counts()).toEqual(before);
  });
});

describe('clear-records', () => {
  // Org A: a sandbox trial filled with sample data through the app's services (order lists, POs
  // numbered job-style from 101, yard receipts, BOLs and loads, vendor invoices with PDFs, budgets…).
  // Org B: a normal organization numbering POs by company prefix from AAA-5001, with an issued PO
  // (emails, PDFs), a yard receipt with a photo, a PST exemption form, a logo, sign-ins,
  // notifications, an assistant chat, logs and the PC app release.
  let a: { orgId: string; userId: string; jobId: string; jobNumber: string; companyId: string };
  let b: Awaited<ReturnType<typeof setupB>>;
  let before: Record<string, number>;
  let dry: OpsResult;
  let run: OpsResult;
  const runToken = `run-${uid()}`;

  async function setupB() {
    const o = await makeOrg();
    const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
    const { auth: buyer } = await makeUser(o.org.id, ['PROCUREMENT'], o.a.id);
    const { auth: yard } = await makeUser(o.org.id, ['YARD'], o.a.id, [o.yard.id]);
    const { auth: site, user: siteUser } = await makeUser(o.org.id, ['SITE'], o.a.id, [o.jobA.id]);
    const { auth: owner } = await makeUser(o.org.id, ['ADMIN'], null, [], { owner: true });
    await db.site.update({ where: { id: o.jobA.id }, data: { province: 'BC' } });
    await updateSite(admin, o.jobA.id, { projectManagerId: siteUser.id, pstExempt: true, pstExemptNumber: 'EX-1' });
    await setSitePstForm(admin, o.jobA.id, pdf());
    await savePurchasingSettings(admin, o.a.id, { ...DEFAULT_PURCHASING, poPrefix: 'AAA-', poNextNumber: 5001 });
    await setBrandingImage(admin, o.a.id, 'logo', png());
    const vendor = await db.contact.create({ data: { organizationId: o.org.id, type: 'VENDOR', name: 'Sales', businessName: 'Coastal Steel', email: `sales-${uid()}@example.com` } });
    const input: PoInput = {
      companyId: o.a.id,
      poNumber: 'AAA-5001',
      vendorName: 'Coastal Steel',
      vendorContactId: vendor.id,
      siteId: o.jobA.id,
      expectedDate: '2026-12-20',
      deliverToYardId: o.yard.id,
      emailVendor: true,
      lines: [{ description: 'Pipe pile 324 mm', qty: 10, uom: 'EA', unitCost: 100 }],
    };
    const po = await issuePo(buyer, (await createPo(buyer, input)).id);
    await issuePo(buyer, (await createPo(buyer, { ...input, poNumber: 'AAA-5002' })).id);
    const found = await lookupForReceiving(yard, po.poNumber);
    const receipt = await createReceipt(yard, { yardId: o.yard.id, purchaseOrderId: found.purchaseOrderId, lines: [{ poLineId: found.lines[0]!.poLineId, qtyReceived: 10, problem: false }] });
    await addReceiptPhoto(yard, receipt.id, png());
    // A kept file (the PST form) that also points at a record that goes: its link is emptied, not the file.
    const pstFileId = (await db.site.findUniqueOrThrow({ where: { id: o.jobA.id } })).pstExemptionFileId!;
    await db.fileAsset.update({ where: { id: pstFileId }, data: { yardReceiptId: receipt.id } });
    const logoFileId = (await db.company.findUniqueOrThrow({ where: { id: o.a.id } })).logoFileId!;
    // Sign-in: code, session, identity.
    const { devCode } = await requestLoginCode(siteUser.email, client);
    await verifyLoginCode(siteUser.email, devCode!, client);
    await notifyJob({ organizationId: o.org.id, siteId: o.jobA.id, event: 'BOL_SHIPPED', title: 'On the way', subject: 'On the way', text: 'Truck left', link: '/bols/', fromName: 'Bowron' });
    const conv = await db.assistantConversation.create({ data: { organizationId: o.org.id, userId: siteUser.id, title: 'Where is my rebar?' } });
    await db.assistantMessage.create({ data: { conversationId: conv.id, role: 'USER', text: 'Where is my rebar?' } });
    await db.aiRequestLog.create({ data: { organizationId: o.org.id, userId: siteUser.id, screen: 'assistant', kind: 'VOICE', model: 'x', inputTokens: 1, outputTokens: 1, costCad: 0.01 } });
    await db.healthCheckRun.create({ data: { organizationId: o.org.id, ok: true, results: [] } });
    await recordError({ source: 'SERVER', message: `ops test error ${uid()}` });
    await publishDesktopRelease(owner, { version: '9.9.9', notes: 'Test' }, new File([new Uint8Array([77, 90, 1, 2])], 'Bowron-setup.exe', { type: 'application/octet-stream' }), 'x'.repeat(60));
    const installerFileId = ((await db.platformSetting.findUniqueOrThrow({ where: { key: 'desktopRelease:windows-x86_64' } })).value as { fileId: string }).fileId;
    await db.counter.create({ data: { key: `other:${uid()}`, value: 7 } });
    return { ...o, admin, buyer, poId: po.id, receiptId: receipt.id, pstFileId, logoFileId, installerFileId, sessionUserId: siteUser.id };
  }

  beforeAll(async () => {
    setSandbox(true);
    setSampleDataMode('await');
    try {
      const t = await createSandboxTrial({ name: 'Pat Clear', email: `clear-${uid()}@example.com`, companyName: 'Clear Test Co' }, 'platform');
      if (!t.created) throw new Error('expected a new trial');
      const auth = await trialAuth(t.organizationId, t.userId);
      const job = await db.site.findFirstOrThrow({ where: { organizationId: t.organizationId, type: 'JOB', companyId: { not: null } }, orderBy: { jobNumber: 'asc' } });
      a = { orgId: t.organizationId, userId: t.userId, jobId: job.id, jobNumber: job.jobNumber, companyId: job.companyId! };
      expect(await db.purchaseOrder.count({ where: { organizationId: a.orgId } })).toBeGreaterThan(5);
      expect((await suggestPoNumber(auth, a.companyId, { siteId: a.jobId })).poNumber).not.toBe(`${a.jobNumber}-PO0101`);
    } finally {
      setSandbox(false);
      setSampleDataMode('background');
    }
    b = await setupB();
    before = await counts();
  }, LONG);

  it('dry run: counts what would go and changes nothing', async () => {
    const out = await runOpsTask(`clear-records:dry-run:dry-${runToken}`);
    expect(out.status).toBe('done');
    dry = (await row(`ops-task:clear-records:dry-run:dry-${runToken}`))!;
    expect(dry.state).toBe('done');
    // Nothing changed: only this task's own row was added (it is there while it counts).
    expect(dry.counts!.before).toEqual({ ...before, PlatformSetting: before.PlatformSetting! + 1 });
    expect(await counts()).toEqual(dry.counts!.before);
    for (const t of WHOLE_TABLES) expect(dry.counts!.deleted[t] ?? 0).toBe(before[t]);
    for (const t of KEEP_TABLES) expect(dry.counts!.deleted[t]).toBeUndefined();
    expect(dry.counts!.deleted.PurchaseOrder).toBeGreaterThan(7);
    expect(dry.counts!.deleted.ApInvoice).toBeGreaterThan(5);
    expect(dry.counts!.deleted.FileAsset).toBeLessThan(before.FileAsset!);
    expect(dry.counts!.updated['FileAsset.yardReceiptId']).toBeGreaterThanOrEqual(1);
    expect(dry.counts!.after!.OrderForm).toBe(0);
    expect(dry.backup).toBeNull();
  });

  it('a failure inside the transaction rolls everything back and is recorded', async () => {
    failOpsTaskAtStepForTests('transaction');
    try {
      expect((await runOpsTask(`clear-records:run:fail-${runToken}`)).status).toBe('failed');
    } finally {
      failOpsTaskAtStepForTests(null);
    }
    const r = (await row(`ops-task:clear-records:run:fail-${runToken}`))!;
    expect([r.state, r.error]).toEqual(['failed', 'Test failure injected at step "transaction"']);
    expect(r.summary).toMatch(/rolled back; nothing was deleted/);
    expect(await counts()).toEqual({ ...before, PlatformSetting: before.PlatformSetting! + 2 });
    // A backup that can't be written stops it before anything is deleted.
    failOpsTaskAtStepForTests('backup');
    try {
      expect((await runOpsTask(`clear-records:run:nobackup-${runToken}`)).status).toBe('failed');
    } finally {
      failOpsTaskAtStepForTests(null);
    }
    expect((await row(`ops-task:clear-records:run:nobackup-${runToken}`))!.error).toMatch(/backup could not be written.*nothing was deleted/);
    expect(await counts()).toEqual({ ...before, PlatformSetting: before.PlatformSetting! + 3 });
  });

  it('run: records go, set-up stays, numbering continues from the settings, backup and one audit entry', async () => {
    const poPdf = await db.fileAsset.findFirstOrThrow({ where: { organizationId: b.org.id, kind: { notIn: ['LOGO', 'BACKGROUND'] }, id: { notIn: [b.pstFileId, b.installerFileId] } } });
    const out = await runOpsTask(`clear-records:run:${runToken}`);
    expect(out.status).toBe('done');
    run = (await row(`ops-task:clear-records:run:${runToken}`))!;
    expect(run.state).toBe('done');
    expect(run.error).toBeNull();
    expect(run.counts!.deleted).toEqual(dry.counts!.deleted);
    expect(run.counts!.updated).toEqual(dry.counts!.updated);

    const now = await counts();
    expect(run.counts!.after).toEqual(now);
    // Records: gone (the audit trail has just the one entry saying so).
    for (const t of WHOLE_TABLES) expect([t, now[t]]).toEqual([t, t === 'AuditLog' ? 1 : 0]);
    const entry = await db.auditLog.findFirstOrThrow();
    expect([entry.action, entry.userId, entry.organizationId, entry.entityId]).toEqual(['ops.clear_records', null, null, `ops-task:clear-records:run:${runToken}`]);
    expect(await db.counter.count({ where: { OR: ['list:', 'order:', 'bol:', 'po:', 'po-org:', 'ar:'].map((k) => ({ key: { startsWith: k } })) } })).toBe(0);
    expect(await db.counter.count({ where: { key: { startsWith: 'other:' } } })).toBeGreaterThan(0);
    expect(await db.platformSetting.count({ where: { key: { startsWith: 'sandbox-sample:' } } })).toBe(0);
    expect(await db.deletedRecord.count({ where: { entityType: { in: ['ORDER_DRAFT', 'PO_LINE', 'BOL_DRAFT', 'RENTAL', 'QC_DOC'] } } })).toBe(0);
    // Set-up: every kept table is exactly as it was.
    for (const t of KEEP_TABLES) expect([t, now[t]]).toEqual([t, before[t]]);
    expect(await db.session.count({ where: { userId: b.sessionUserId } })).toBe(1);
    expect(await db.company.count({ where: { organizationId: { in: [a.orgId, b.org.id] } } })).toBeGreaterThanOrEqual(3);
    // Kept files: logo, PST form (now unlinked from the receipt), PC app installer, and their stored bytes.
    for (const id of [b.logoFileId, b.pstFileId, b.installerFileId]) {
      const f = await db.fileAsset.findUniqueOrThrow({ where: { id } });
      expect((await storageFor(f.provider).get(f.storageKey)).length).toBeGreaterThan(0);
    }
    expect((await db.fileAsset.findUniqueOrThrow({ where: { id: b.pstFileId } })).yardReceiptId).toBeNull();
    expect(await db.fileAsset.findUnique({ where: { id: poPdf.id } })).toBeNull();
    await expect(storageFor(poPdf.provider).get(poPdf.storageKey)).rejects.toThrow();
    expect(run.storage!.failed).toBe(0);
    expect(run.storage!.done + run.storage!.leftInStorage).toBe(run.counts!.deleted.FileAsset);

    // PO numbers: back to what each organization set, not 1.
    const authA = await trialAuth(a.orgId, a.userId);
    expect((await suggestPoNumber(authA, a.companyId, { siteId: a.jobId })).poNumber).toBe(`${a.jobNumber}-PO0101`);
    expect((await suggestPoNumber(b.buyer, b.a.id)).poNumber).toBe('AAA-5001');

    // The backup holds every deleted row and the cleared files' bytes.
    expect(run.backup!.path).toMatch(new RegExp(`^ops-backups/clear-records-${runToken}-.*\\.json\\.gz$`));
    const backup = JSON.parse(gunzipSync(Buffer.from(await defaultStorage().get(run.backup!.path))).toString('utf8')) as ClearBackup;
    for (const [t, n] of Object.entries(run.counts!.deleted)) expect([t, backup.tables[t]?.length]).toEqual([t, n]);
    expect(backup.tables.PurchaseOrder!.some((p) => p.id === b.poId)).toBe(true);
    expect(backup.updates.find((u) => u.table === 'FileAsset' && u.column === 'yardReceiptId')!.rows.some((r) => r.id === b.pstFileId)).toBe(true);
    expect(backup.files[poPdf.id]).toBeTruthy();
    expect(run.backup!.rows).toBe(Object.values(run.counts!.deleted).reduce((x, n) => x + n, 0) + Object.values(run.counts!.updated).reduce((x, n) => x + n, 0));
  });

  it('the same token again does nothing', async () => {
    const c = await counts();
    expect(await runOpsTask(`clear-records:run:${runToken}`)).toEqual({ status: 'already-ran', key: `ops-task:clear-records:run:${runToken}` });
    expect(await runOpsTask(`clear-records:dry-run:dry-${runToken}`)).toMatchObject({ status: 'already-ran' });
    expect(await counts()).toEqual(c);
    expect((await row(`ops-task:clear-records:run:${runToken}`))!.finishedAt).toBe(run.finishedAt);
  });

  it('restore: puts back what the run removed, links and stored files included', async () => {
    const out = await runOpsTask(`clear-records:restore:${runToken}`);
    if (out.status !== 'done') throw new Error(JSON.stringify(out));
    const r = (await row(`ops-task:clear-records:restore:${runToken}`))!;
    expect(r.counts!.restored).toEqual(run.counts!.deleted);
    const now = await counts();
    // Everything as before, plus the two audit entries (clear, restore) and this test's task rows.
    expect(without(now, 'AuditLog', 'PlatformSetting')).toEqual(without(before, 'AuditLog', 'PlatformSetting'));
    expect(now.AuditLog).toBe(before.AuditLog! + 2);
    expect(now.PlatformSetting).toBe(before.PlatformSetting! + 5);
    expect((await db.fileAsset.findUniqueOrThrow({ where: { id: b.pstFileId } })).yardReceiptId).toBe(b.receiptId);
    expect((await getPo(b.buyer, b.poId)).poNumber).toBe('AAA-5001');
    const pdfFile = await db.fileAsset.findFirstOrThrow({ where: { organizationId: b.org.id, kind: 'PHOTO' } });
    expect((await storageFor(pdfFile.provider).get(pdfFile.storageKey)).length).toBeGreaterThan(0);
    expect(r.storage!.failed).toBe(0);
    // Numbering carries on after the restored POs.
    expect((await suggestPoNumber(b.buyer, b.a.id)).poNumber).toBe('AAA-5003');
    expect(await runOpsTask(`clear-records:restore:${runToken}`)).toMatchObject({ status: 'already-ran' });
  });

  afterAll(async () => {
    if (a?.orgId) await deleteOrganizationCompletely(a.orgId).catch(() => undefined);
  });
});
