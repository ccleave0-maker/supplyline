// Maintenance tasks that run inside the live server, started by a Railway variable.
//
// Why: the person running maintenance (the assistant) has read-only database access, and the
// owner doesn't want to sign in anywhere. So a fixed, named task in this file is switched on by
// setting OPS_TASK on the server and redeploying; the server runs it once in the background and
// writes the outcome to a PlatformSetting row that can be read with read-only access.
//
//   OPS_TASK=<task>:<mode>:<token>      e.g. clear-records:dry-run:k7Hq2p
//     task   one of TASKS below (only "clear-records" for now). No SQL or other input is taken.
//     mode   dry-run  count what would change, change nothing
//            run      back up, then do it (one database transaction)
//            restore  put back what the run with this same token removed (one transaction)
//     token  6–64 letters, digits, dot, dash or underscore, chosen by the operator.
//
// Each (task, mode, token) runs once only, ever: before anything else it inserts the row
// PlatformSetting "ops-task:<task>:<mode>:<token>", and that insert fails if the row is there.
// Restarts, redeploys and extra replicas therefore never run it twice; to run again, pick a
// new token. The row then holds the outcome as plain JSON (see OpsResult):
//   { state: running | done | failed, startedAt, finishedAt,
//     counts: { before, deleted, updated, after }, backup: { path, bytes, rows } | null, error, … }
// Unset or empty OPS_TASK: nothing happens. A bad value or unknown task: one "[ops]" log line,
// nothing else. Tasks that may not run in the sandbox copy (all of them, for now) refuse there.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// clear-records: remove the records made while trying Bowron out; keep everything set up.
//
// Owner-approved (one transaction, from a SQL script): delete receipts, BOLs, inventory, PO
// documents and lines, POs, custom values, order lines and lists, files other than logos and
// login backgrounds, emails, notifications, assistant chats, AI / health / error / audit logs,
// and the list / order / BOL / PO number counters. That script predates later features, so
// every table in the schema is decided below: created records go, set-up / master data stays.
// When it wasn't clear whether something is set-up or a record, it is KEPT (marked "ask").
// The test (tests/ops-tasks.test.ts) fails if a table is added to the schema without a decision
// here, and the task itself refuses to run against a database with an undecided table.
//
// Table (database name)    Decision  Why
// ───────────────────────  ────────  ─────────────────────────────────────────────────────────
// Organization             keep      set-up; settings kept as they are (PO numbering's next count, …)
// Company                  keep      set-up (3 per org); settings kept (PO prefix + next number, AR next number)
// User                     keep      people and their logins
// AuthIdentity             keep      logins
// LoginCode                keep      logins (owner's list)
// Session                  keep      logins: nobody is signed out
// Invite                   keep      logins (owner's list)
// DeviceRegistration       keep      a person's phones / PCs for push notifications: login set-up
// Site                     keep      jobs and yards
// YardCompany              keep      which companies a yard serves
// SiteMembership           keep      who works on which job: set-up
// CompanyEmailRecipient    keep      owner's list
// SiteEmailRoute           keep      job email routing: set-up
// SiteContact              keep      contacts on a job: set-up
// CostCode                 keep      owner's list
// Counter                  partial   clear list:, order:, bol:, po:, po-org: (the org's shared PO
//                                    count) and ar: (customer invoice numbers): their records are
//                                    gone, so numbering starts again from each setting (the org's
//                                    PO nextCount, the company's PO / AR next number); keep any other
// OrderForm                clear     order lists
// OrderLine                clear     order list lines
// CustomColumn             keep      a company's custom column definitions: set-up
// CustomValue              clear     values typed into custom columns on order lines
// Vendor                   keep      owner's list
// PurchaseOrder            clear     POs
// PurchaseOrderLine        clear     PO lines
// PurchaseOrderDocument    clear     which project documents go with which PO (the PO is gone)
// YardReceipt              clear     receipts at the yard
// YardReceiptLine          clear     receipt lines
// YardInventoryItem        clear     inventory lots (model InventoryLot), yard stock counts included
// BillOfLading             clear     BOLs, loads on the load board, return BOLs
// BolStop                  clear     BOL stops
// BOLLine                  clear     BOL lines
// SiteReceipt              clear     receipts on site
// SiteReceiptLine          clear     receipt lines
// SiteInventoryItem        clear     job inventory counts
// ShippingLocation         keep      owner's list (vendor pick-up locations made from POs too)
// Contact                  keep      owner's list
// Equipment                keep      equipment units (their current location stays as it is)
// EquipmentMovement        clear     history of moves (made by BOLs or typed); the unit keeps its current location
// FileAsset                partial   clear every file EXCEPT: logos and login backgrounds (kind LOGO /
//                                    BACKGROUND), and files a kept row points at: a job's or a unit's
//                                    PST exemption form, compliance certificates, subcontract and
//                                    project documents, a company's appearance background, and a
//                                    platform setting's file (the PC app installer). Kept files that
//                                    pointed at a removed record (receipt, scan, rental, meeting) are
//                                    unlinked from it. Stored objects of cleared files are removed after.
// QCDocument               clear     mill certs / QC documents tied to POs and order lines
// QCDocumentLine           clear     their links to order lines
// SubcontractDocument      keep      ask: subcontract agreements on a job (kept with their files)
// StorageConnection        keep      settings
// MailboxConnection        keep      settings
// EmailOutbox              clear     emails
// SitePost                 clear     posts in a job's feed (messages, like notifications)
// Notification             clear     notifications
// AuditLog                 clear     audit trail; one new entry then says the clear ran
// DeletedRecord            partial   recycle bin: clear entries for cleared kinds (order drafts, PO lines,
//                                    BOL drafts, rentals, QC documents); keep deleted contacts,
//                                    locations, custom columns, compliance records and subcontract documents
// PlatformSetting          partial   clear "sandbox-sample:<orgId>" (lists sample records); keep the rest
//                                    (security alert cursor, PM weekly marker, PC app release, these task rows)
// AiConfig                 keep      owner's list
// AiToggle                 keep      settings
// AiRequestLog             clear     log
// DocumentScan             clear     scans of packing slips / delivery tickets for receipts and POs
// ExportMapping            keep      settings (export layouts and schedules)
// NetworkSyncSetting       keep      settings
// Rental                   clear     rentals on jobs (on/off-rent dates, rates): records
// ComplianceRecord         keep      ask: WCB / insurance certificates of vendors and subs (master data)
// EmailTemplate            keep      owner's list
// SiteNotifyRule           keep      settings: who hears about what on a job
// SubHoldback              keep      holdback % per sub on a project: set-up
// ApInvoice                clear     vendor invoices and credits (pay runs are worked out from these)
// ApInvoiceLine            clear     their lines
// ApApproval               clear     their approval steps
// Customer                 keep      customers we bill: master data
// ArInvoice                clear     customer invoices
// ArInvoiceLine            clear     their lines
// ArPayment                clear     payments received on them
// JobBudget                keep      ask: budget per job and cost code (job set-up)
// FilingJob                partial   network-folder filing queue: clear entries whose file is cleared;
//                                    keep those for kept files (so they aren't filed twice)
// SyncDevice               keep      installed Sync apps: set-up
// Trailer                  keep      owner's list
// MeetingTemplate          keep      owner's list
// Meeting                  clear     meetings held (notes, transcripts, minutes)
// MeetingActionItem        clear     action items from meetings
// HealthCheckRun           clear     log
// ErrorEvent               clear     log
// ShipVia                  keep      carriers list: master data
// JobEquipmentNeed         keep      ask: pre-job equipment plan (job set-up)
// SavedReport              keep      report definitions: settings
// AssistantConversation    clear     assistant chats
// AssistantMessage         clear     assistant chats
// Nickname                 keep      what people call things: set-up
// SuggestionEvent          clear     log of kept / changed suggestions
// ProjectDocument          keep      ask: drawings etc. attached to a project (kept with their files)
// ─────────────────────────────────────────────────────────────────────────────────────────────
//
// How a run works (clear-records:run:<token>), all inside ONE database transaction (generous timeout):
//  1. Work out exactly which rows go (by id, locked until the end so nobody changes them between
//     the backup and the delete), and which kept rows point at them through an
//     optional link (those links are set to empty). A kept row with a required link to a
//     cleared row stops the task (nothing is changed).
//  2. Back up every row that will be deleted or changed, plus the stored bytes of cleared
//     files (up to BACKUP_FILE_BYTES in all), as gzipped JSON through the storage helper:
//     ops-backups/clear-records-<token>-<time>.json.gz. If it can't be written: failed, nothing deleted.
//  3. Clear the optional links between rows that are going (breaks loops), unlink kept rows,
//     delete children before parents, and add one audit entry (system, no user).
//  4. Commit. Any error before this rolls everything back and the state is "failed".
//  5. Remove the stored objects of the cleared files (best effort: failures are counted,
//     never fail the task), count every table again and record "done".

import { gunzipSync, gzipSync } from 'node:zlib';
import { audit } from '../lib/audit';
import { db, type Tx } from '../lib/db';
import { env, isSandbox } from '../lib/env';
import { defaultStorage, storageFor, type StorageKind } from '../integrations/storage';
import { readCatalog, type ForeignKey, type TableInfo } from './sandbox';

// ───────────────────────── Tasks and the OPS_TASK value ─────────────────────────

export type OpsMode = 'dry-run' | 'run' | 'restore';
const MODES: OpsMode[] = ['dry-run', 'run', 'restore'];

interface OpsTask {
  /** May it run on the sandbox copy (SANDBOX_MODE=on)? */
  allowSandbox: boolean;
  execute(mode: OpsMode, token: string, key: string): Promise<OpsResult>;
}

/** The fixed list of tasks. Nothing else can be run this way. */
const TASKS: Record<string, OpsTask> = {
  'clear-records': { allowSandbox: false, execute: (mode, token, key) => clearRecords(mode, token, key) },
};

const TOKEN = /^[A-Za-z0-9._-]{6,64}$/;

export type ParsedOpsTask = { task: string; mode: OpsMode; token: string };

/** Reads OPS_TASK. null = unset / empty; { error } = a value that can't be used. */
export function parseOpsTask(raw: string | undefined | null): ParsedOpsTask | { error: string } | null {
  const value = (raw ?? '').trim();
  if (!value) return null;
  const parts = value.split(':');
  if (parts.length !== 3) return { error: 'OPS_TASK must look like <task>:<mode>:<token>, e.g. clear-records:dry-run:k7Hq2p' };
  const [task, mode, token] = parts as [string, string, string];
  if (!Object.hasOwn(TASKS, task)) return { error: `unknown task "${task}" (known: ${Object.keys(TASKS).join(', ')})` };
  if (!MODES.includes(mode as OpsMode)) return { error: `unknown mode "${mode}" (use ${MODES.join(', ')})` };
  if (!TOKEN.test(token)) return { error: 'the token must be 6 to 64 letters, digits, dots, dashes or underscores' };
  return { task, mode: mode as OpsMode, token };
}

export const opsTaskKey = (p: ParsedOpsTask) => `ops-task:${p.task}:${p.mode}:${p.token}`;

/** What the PlatformSetting row holds. */
export interface OpsResult {
  task: string;
  mode: OpsMode;
  token: string;
  state: 'running' | 'done' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  /** One plain sentence about what happened. */
  summary: string;
  counts: {
    /** Rows in every table before */
    before: Record<string, number>;
    /** Rows deleted per table (dry run: would be deleted) */
    deleted: Record<string, number>;
    /** Kept rows whose link to a removed record was emptied, per "Table.column" (dry run: would be) */
    updated: Record<string, number>;
    /** Rows in every table after (dry run: what would be left) */
    after: Record<string, number> | null;
    /** restore only: rows put back per table */
    restored?: Record<string, number>;
  } | null;
  backup: { path: string; provider: StorageKind; bytes: number; rows: number; files: { included: number; notIncluded: number } } | null;
  /** run / restore: stored files removed (run) or put back (restore) after the commit */
  storage?: { files: number; done: number; failed: number; leftInStorage: number } | null;
  error: string | null;
}

export type OpsOutcome =
  | { status: 'none' }
  | { status: 'invalid'; message: string }
  | { status: 'refused'; message: string }
  | { status: 'already-ran'; key: string }
  | { status: 'done' | 'failed'; key: string; result: OpsResult };

let failAt: string | null = null;
/** Tests only: make the task fail at a step ('backup' = the backup can't be written, 'transaction' = after the deletes, before commit). */
export function failOpsTaskAtStepForTests(step: 'backup' | 'transaction' | null) {
  failAt = step;
}
const maybeFail = (step: string) => {
  if (failAt === step) throw new Error(`Test failure injected at step "${step}"`);
};

const log = (msg: string) => console.log(`[ops] ${msg}`);

/**
 * Called once at server start (instrumentation.ts). Returns at once; the task runs in the
 * background so the server becomes healthy as usual.
 */
export function startOpsTaskFromEnv(): void {
  const raw = env().OPS_TASK;
  if (!raw?.trim()) return;
  setTimeout(() => {
    runOpsTask(raw).catch((e) => console.error('[ops] task crashed', e));
  }, 5_000);
}

/** Runs the task named by an OPS_TASK value, once per (task, mode, token). */
export async function runOpsTask(raw: string | undefined | null): Promise<OpsOutcome> {
  const parsed = parseOpsTask(raw);
  if (!parsed) return { status: 'none' };
  if ('error' in parsed) {
    log(`OPS_TASK ignored: ${parsed.error}. Nothing was done.`);
    return { status: 'invalid', message: parsed.error };
  }
  const task = TASKS[parsed.task]!;
  if (isSandbox() && !task.allowSandbox) {
    const message = `${parsed.task} only runs on the live site, not in the sandbox. Nothing was done.`;
    log(message);
    return { status: 'refused', message };
  }
  const key = opsTaskKey(parsed);
  const startedAt = new Date().toISOString();
  const first: OpsResult = { ...parsed, state: 'running', startedAt, finishedAt: null, summary: 'Running.', counts: null, backup: null, error: null };
  // The claim: fails (0 rows) if this task, mode and token has been started before, anywhere.
  const claimed = await db.$executeRaw`INSERT INTO "PlatformSetting" ("key", "value", "updatedAt") VALUES (${key}, ${JSON.stringify(first)}::jsonb, now()) ON CONFLICT ("key") DO NOTHING`;
  if (claimed === 0) {
    log(`${key} has already been started before (see that PlatformSetting row). Nothing was done; use a new token to run it again.`);
    return { status: 'already-ran', key };
  }
  log(`${key}: started`);
  let result: OpsResult;
  try {
    result = await task.execute(parsed.mode, parsed.token, key);
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    result = { ...first, state: 'failed', finishedAt: new Date().toISOString(), summary: `Failed: ${error}. Nothing was changed.`, error };
    console.error(`[ops] ${key}: failed`, e);
  }
  await saveResult(key, result);
  log(`${key}: ${result.state}. ${result.summary}`);
  return { status: result.state === 'done' ? 'done' : 'failed', key, result };
}

async function saveResult(key: string, result: OpsResult) {
  const value = JSON.stringify(result);
  try {
    await db.$executeRaw`UPDATE "PlatformSetting" SET "value" = ${value}::jsonb, "updatedAt" = now() WHERE "key" = ${key}`;
  } catch (e) {
    console.error(`[ops] ${key}: could not record the outcome`, e, value);
  }
}

// ───────────────────────── clear-records: the decisions ─────────────────────────

export type Rule = { table: string; keep: true } | { table: string; keep: false; where?: string };

/** A file that stays: a logo / login background, or one a kept row points at. `f` = the FileAsset alias. */
const keptFile = (f: string) => `(
  ${f}."kind" IN ('LOGO', 'BACKGROUND')
  OR EXISTS (SELECT 1 FROM "Company" c WHERE c."logoFileId" = ${f}."id" OR c."loginBackgroundFileId" = ${f}."id" OR c."settings"->'appearance'->>'backgroundFileId' = ${f}."id")
  OR EXISTS (SELECT 1 FROM "Site" s WHERE s."pstExemptionFileId" = ${f}."id")
  OR EXISTS (SELECT 1 FROM "Equipment" e WHERE e."pstExemptionFileId" = ${f}."id")
  OR EXISTS (SELECT 1 FROM "ComplianceRecord" r WHERE r."fileId" = ${f}."id")
  OR EXISTS (SELECT 1 FROM "SubcontractDocument" d WHERE d."fileId" = ${f}."id")
  OR EXISTS (SELECT 1 FROM "ProjectDocument" d WHERE d."fileId" = ${f}."id")
  OR EXISTS (SELECT 1 FROM "PlatformSetting" p WHERE jsonb_typeof(p."value") = 'object' AND p."value"->>'fileId' = ${f}."id")
)`;

const KEEP = (table: string): Rule => ({ table, keep: true });
const CLEAR = (table: string, where?: string): Rule => ({ table, keep: false, where });

/** Every table in the database, decided (see the table at the top). `where` = only the rows that match go. */
export const CLEAR_RECORDS_RULES: Rule[] = [
  ...['Organization', 'Company', 'User', 'AuthIdentity', 'LoginCode', 'Session', 'Invite', 'DeviceRegistration'].map(KEEP),
  ...['Site', 'YardCompany', 'SiteMembership', 'CompanyEmailRecipient', 'SiteEmailRoute', 'SiteContact', 'CostCode', 'CustomColumn'].map(KEEP),
  ...['Vendor', 'ShippingLocation', 'Contact', 'Equipment', 'StorageConnection', 'MailboxConnection', 'AiConfig', 'AiToggle'].map(KEEP),
  ...['ExportMapping', 'NetworkSyncSetting', 'EmailTemplate', 'SiteNotifyRule', 'SubHoldback', 'Customer', 'SyncDevice', 'Trailer'].map(KEEP),
  ...['MeetingTemplate', 'ShipVia', 'SavedReport', 'Nickname'].map(KEEP),
  // Kept until the owner says otherwise (see the questions in the table above).
  ...['SubcontractDocument', 'ComplianceRecord', 'JobBudget', 'JobEquipmentNeed', 'ProjectDocument'].map(KEEP),

  ...['OrderForm', 'OrderLine', 'CustomValue', 'PurchaseOrder', 'PurchaseOrderLine', 'PurchaseOrderDocument'].map((t) => CLEAR(t)),
  ...['YardReceipt', 'YardReceiptLine', 'YardInventoryItem', 'BillOfLading', 'BolStop', 'BOLLine', 'SiteReceipt', 'SiteReceiptLine', 'SiteInventoryItem'].map((t) => CLEAR(t)),
  ...['EquipmentMovement', 'QCDocument', 'QCDocumentLine', 'DocumentScan', 'Rental', 'Meeting', 'MeetingActionItem'].map((t) => CLEAR(t)),
  ...['ApInvoice', 'ApInvoiceLine', 'ApApproval', 'ArInvoice', 'ArInvoiceLine', 'ArPayment'].map((t) => CLEAR(t)),
  ...['EmailOutbox', 'SitePost', 'Notification', 'AuditLog', 'AiRequestLog', 'HealthCheckRun', 'ErrorEvent', 'AssistantConversation', 'AssistantMessage', 'SuggestionEvent'].map((t) =>
    CLEAR(t),
  ),
  CLEAR('FileAsset', `NOT ${keptFile('"FileAsset"')}`),
  CLEAR('FilingJob', `NOT EXISTS (SELECT 1 FROM "FileAsset" kf WHERE kf."id" = "FilingJob"."fileId" AND ${keptFile('kf')})`),
  CLEAR('DeletedRecord', `"entityType" IN ('ORDER_DRAFT', 'PO_LINE', 'BOL_DRAFT', 'RENTAL', 'QC_DOC')`),
  CLEAR('PlatformSetting', `"key" LIKE 'sandbox-sample:%'`),
  CLEAR('Counter', ['list', 'order', 'bol', 'po', 'po-org', 'ar'].map((k) => `"key" LIKE '${k}:%'`).join(' OR ')),
];

// ───────────────────────── clear-records: the plan ─────────────────────────

const q = (ident: string) => `"${ident.replace(/"/g, '""')}"`;
const CHUNK = 1000;
const chunks = <T>(xs: T[], n = CHUNK) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
/** Stored file bytes included in the backup, in all (the rest stay in storage, untouched). */
export const BACKUP_FILE_BYTES = 40 * 1_048_576;

interface Target {
  table: string;
  /** How rows are picked: by id, by key (Counter, PlatformSetting), or the whole table (link tables with no id) */
  by: 'id' | 'key' | 'all';
  ids: string[];
  count: number;
}
interface KeptUpdate {
  table: string;
  column: string;
  parent: string;
  ids: string[];
}
interface Plan {
  tables: Map<string, TableInfo>;
  fks: ForeignKey[];
  targets: Map<string, Target>;
  updates: KeptUpdate[];
  before: Record<string, number>;
}

async function countAll(tx: Tx | typeof db, tables: Iterable<string>) {
  const out: Record<string, number> = {};
  for (const t of [...tables].sort()) out[t] = (await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${q(t)}`))[0]!.n;
  return out;
}

/** `lock`: lock the rows found until the transaction ends, so nobody changes them between the backup and the delete. */
async function makePlan(tx: Tx, lock: boolean): Promise<Plan> {
  const { tables, fks } = await readCatalog(tx);
  const ruled = new Map(CLEAR_RECORDS_RULES.map((r) => [r.table, r]));
  const undecided = [...tables.keys()].filter((t) => !ruled.has(t));
  if (undecided.length) throw new Error(`No keep / clear decision for table(s) ${undecided.join(', ')}: add them to CLEAR_RECORDS_RULES in ops-tasks.ts`);
  const missing = [...ruled.keys()].filter((t) => !tables.has(t));
  if (missing.length) throw new Error(`Table(s) ${missing.join(', ')} are in CLEAR_RECORDS_RULES but not in this database`);
  const idType = (t: string) => tables.get(t)!.columns.get('id')!;

  const targets = new Map<string, Target>();
  for (const r of CLEAR_RECORDS_RULES) {
    if (r.keep) continue;
    const info = tables.get(r.table)!;
    const where = r.where ? `WHERE ${r.where}` : '';
    if (info.hasId || info.columns.has('key')) {
      const col = info.hasId ? 'id' : 'key';
      const rows = await tx.$queryRawUnsafe<{ id: string }[]>(`SELECT ${q(col)}::text AS id FROM ${q(r.table)} ${where} ORDER BY 1${lock ? ' FOR UPDATE' : ''}`);
      targets.set(r.table, { table: r.table, by: info.hasId ? 'id' : 'key', ids: rows.map((x) => x.id), count: rows.length });
    } else {
      if (r.where) throw new Error(`${r.table} has no id: it can only be cleared whole`);
      const n = (await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${q(r.table)}`))[0]!.n;
      targets.set(r.table, { table: r.table, by: 'all', ids: [], count: n });
    }
  }

  // Kept rows pointing at rows that go: optional links are emptied; a required one stops the task.
  const updates: KeptUpdate[] = [];
  for (const f of fks) {
    const parent = targets.get(f.parent);
    if (!parent?.ids.length) continue;
    const child = targets.get(f.child);
    if (child?.by === 'all') continue; // every row of it goes
    const info = tables.get(f.child)!;
    const goingIds = child?.ids ?? [];
    if (!info.hasId) {
      const n = (await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${q(f.child)} WHERE ${q(f.column)} = ANY($1::${idType(f.parent)}[])`, parent.ids))[0]!.n;
      if (n) throw new Error(`Can't clear: ${n} kept ${f.child} row(s) point at ${f.parent} rows that would be deleted (${f.child}.${f.column})`);
      continue;
    }
    const rows = await tx.$queryRawUnsafe<{ id: string }[]>(
      `SELECT id::text AS id FROM ${q(f.child)} WHERE ${q(f.column)} = ANY($1::${idType(f.parent)}[]) AND NOT (id = ANY($2::${idType(f.child)}[])) ORDER BY 1${lock ? ' FOR UPDATE' : ''}`,
      parent.ids,
      goingIds,
    );
    if (!rows.length) continue;
    if (!f.nullable) throw new Error(`Can't clear: ${rows.length} kept ${f.child} row(s) must point at ${f.parent} rows that would be deleted (${f.child}.${f.column})`);
    updates.push({ table: f.child, column: f.column, parent: f.parent, ids: rows.map((x) => x.id) });
  }
  return { tables, fks, targets, updates, before: await countAll(tx, tables.keys()) };
}

const deletedCounts = (p: Plan) => Object.fromEntries([...p.targets.values()].filter((t) => t.count).map((t) => [t.table, t.count]));
const updatedCounts = (p: Plan) => Object.fromEntries(p.updates.map((u) => [`${u.table}.${u.column}`, u.ids.length]));

// ───────────────────────── clear-records: the backup ─────────────────────────

/** The backup file (gzipped JSON). Rows are exactly as the database had them (row_to_json). */
export interface ClearBackup {
  format: 'bowron-ops-backup-1';
  task: 'clear-records';
  token: string;
  createdAt: string;
  /** Every deleted row, per table */
  tables: Record<string, Record<string, unknown>[]>;
  /** Kept rows whose link was emptied: the row before, and which column */
  updates: { table: string; column: string; rows: Record<string, unknown>[] }[];
  /** Stored bytes of cleared files (base64), by FileAsset id; null = not included (missing, or over the size limit) */
  files: Record<string, string | null>;
}

async function rowsOf(tx: Tx, table: string, col: string | null, ids: string[], type: string): Promise<Record<string, unknown>[]> {
  if (!col) return JSON.parse((await tx.$queryRawUnsafe<{ j: string }[]>(`SELECT coalesce(json_agg(t), '[]')::text AS j FROM ${q(table)} t`))[0]!.j);
  const out: Record<string, unknown>[] = [];
  for (const part of chunks(ids)) {
    const j = (await tx.$queryRawUnsafe<{ j: string }[]>(`SELECT coalesce(json_agg(t), '[]')::text AS j FROM ${q(table)} t WHERE t.${q(col)} = ANY($1::${type}[])`, part))[0]!.j;
    out.push(...(JSON.parse(j) as Record<string, unknown>[]));
  }
  return out;
}

async function makeBackup(tx: Tx, p: Plan, token: string): Promise<{ backup: ClearBackup; rows: number; included: number; notIncluded: number }> {
  const backup: ClearBackup = { format: 'bowron-ops-backup-1', task: 'clear-records', token, createdAt: new Date().toISOString(), tables: {}, updates: [], files: {} };
  let rows = 0;
  for (const t of p.targets.values()) {
    if (!t.count) continue;
    const col = t.by === 'all' ? null : t.by;
    backup.tables[t.table] = await rowsOf(tx, t.table, col, t.ids, col === 'id' ? p.tables.get(t.table)!.columns.get('id')! : 'text');
    rows += backup.tables[t.table]!.length;
  }
  for (const u of p.updates) {
    backup.updates.push({ table: u.table, column: u.column, rows: await rowsOf(tx, u.table, 'id', u.ids, p.tables.get(u.table)!.columns.get('id')!) });
    rows += u.ids.length;
  }
  // The stored bytes of the files being cleared, so a restore can put them back.
  let total = 0;
  let included = 0;
  let notIncluded = 0;
  for (const f of (backup.tables.FileAsset ?? []) as { id: string; provider: StorageKind; storageKey: string; sizeBytes: number }[]) {
    if (total + f.sizeBytes > BACKUP_FILE_BYTES) {
      backup.files[f.id] = null;
      notIncluded++;
      continue;
    }
    try {
      const bytes = await storageFor(f.provider).get(f.storageKey);
      backup.files[f.id] = Buffer.from(bytes).toString('base64');
      total += bytes.length;
      included++;
    } catch (e) {
      backup.files[f.id] = null;
      notIncluded++;
      log(`file ${f.id} (${f.storageKey}) could not be read for the backup: ${e instanceof Error ? e.message : e}`);
    }
  }
  return { backup, rows, included, notIncluded };
}

// ───────────────────────── clear-records: dry run, run, restore ─────────────────────────

/** Runs and restores: read committed, with the rows to change locked (makePlan). Dry runs: one read-only snapshot. */
const TX = { timeout: 10 * 60_000, maxWait: 30_000 };
const DRY_TX = { ...TX, isolationLevel: 'RepeatableRead' as const };

async function clearRecords(mode: OpsMode, token: string, key: string): Promise<OpsResult> {
  const base = { task: 'clear-records', mode, token, startedAt: new Date().toISOString() };
  if (mode === 'dry-run') {
    const plan = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
      return makePlan(tx, false);
    }, DRY_TX);
    const deleted = deletedCounts(plan);
    const after = Object.fromEntries(Object.entries(plan.before).map(([t, n]) => [t, n - (deleted[t] ?? 0)]));
    const total = Object.values(deleted).reduce((a, n) => a + n, 0);
    return {
      ...base,
      state: 'done',
      finishedAt: new Date().toISOString(),
      summary: `Dry run: nothing was changed. A run would delete ${total} row(s) in ${Object.keys(deleted).length} table(s) and empty ${plan.updates.reduce((a, u) => a + u.ids.length, 0)} link(s) on kept rows ("after" = what would be left).`,
      counts: { before: plan.before, deleted, updated: updatedCounts(plan), after },
      backup: null,
      error: null,
    };
  }
  if (mode === 'restore') return restoreRecords(base, token);

  // run
  const storage = defaultStorage();
  const path = `ops-backups/clear-records-${token}-${base.startedAt.replace(/[:.]/g, '-')}.json.gz`;
  let backupInfo: OpsResult['backup'] = null;
  let filesToRemove: { id: string; provider: StorageKind; storageKey: string }[] = [];
  let leftInStorage = 0;
  let plan: Plan;
  try {
    plan = await db.$transaction(async (tx) => {
      const p = await makePlan(tx, true);
      // 1. Backup first: if it can't be written, nothing is deleted.
      const b = await makeBackup(tx, p, token);
      const gz = gzipSync(Buffer.from(JSON.stringify(b.backup)));
      try {
        maybeFail('backup');
        await storage.put(path, new Uint8Array(gz), 'application/gzip');
      } catch (e) {
        throw new Error(`The backup could not be written (${e instanceof Error ? e.message : e}), so nothing was deleted`);
      }
      backupInfo = { path, provider: storage.kind, bytes: gz.length, rows: b.rows, files: { included: b.included, notIncluded: b.notIncluded } };
      log(`backup written: ${path} (${gz.length} bytes, ${b.rows} rows, ${b.included} stored file(s))`);
      const files = (b.backup.tables.FileAsset ?? []) as { id: string; provider: StorageKind; storageKey: string }[];
      // Only objects whose bytes are in the backup are removed; any other (over the size limit, or
      // unreadable just now) stays in storage, with nothing pointing at it.
      filesToRemove = files.filter((f) => typeof b.backup.files[f.id] === 'string').map(({ id, provider, storageKey }) => ({ id, provider, storageKey }));
      leftInStorage = files.length - filesToRemove.length;

      await deleteAll(tx, p);
      await audit(tx, null, 'ops.clear_records', 'OpsTask', key, null, { summary: 'Created records were cleared (OPS_TASK clear-records)', backup: path, deleted: deletedCounts(p), updated: updatedCounts(p) });
      maybeFail('transaction');
      return p;
    }, TX);
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return { ...base, state: 'failed', finishedAt: new Date().toISOString(), summary: `Failed: ${error}. Everything was rolled back; nothing was deleted.`, counts: null, backup: backupInfo, error };
  }

  // 5. Stored objects of the cleared files, best effort.
  let removed = 0;
  let failed = 0;
  for (const f of filesToRemove) {
    try {
      await storageFor(f.provider).remove(f.storageKey);
      removed++;
    } catch (e) {
      failed++;
      log(`could not remove stored file ${f.storageKey}: ${e instanceof Error ? e.message : e}`);
    }
  }
  const after = await countAll(db, plan.tables.keys());
  const deleted = deletedCounts(plan);
  const total = Object.values(deleted).reduce((a, n) => a + n, 0);
  return {
    ...base,
    state: 'done',
    finishedAt: new Date().toISOString(),
    summary: `Cleared ${total} row(s) in ${Object.keys(deleted).length} table(s); backup at ${path}. Stored files removed: ${removed}, could not remove: ${failed}, left in storage (not in the backup): ${leftInStorage}.`,
    counts: { before: plan.before, deleted, updated: updatedCounts(plan), after },
    backup: backupInfo,
    storage: { files: filesToRemove.length + leftInStorage, done: removed, failed, leftInStorage },
    error: null,
  };
}

/** Deletes everything in the plan (inside the caller's transaction). */
async function deleteAll(tx: Tx, p: Plan) {
  const idType = (t: string) => p.tables.get(t)!.columns.get('id')!;
  const going = (t: string) => p.targets.get(t)?.ids ?? [];
  // Optional links between rows that are going anyway: emptied first (breaks loops such as BOL → file → receipt → BOL).
  for (const f of p.fks) {
    if (!f.nullable || p.targets.get(f.child)?.by !== 'id' || !going(f.child).length || !going(f.parent).length) continue;
    for (const part of chunks(going(f.child)))
      await tx.$executeRawUnsafe(`UPDATE ${q(f.child)} SET ${q(f.column)} = NULL WHERE id = ANY($1::${idType(f.child)}[]) AND ${q(f.column)} = ANY($2::${idType(f.parent)}[])`, part, going(f.parent));
  }
  // Kept rows: their link to a removed record is emptied.
  for (const u of p.updates) {
    const n = await tx.$executeRawUnsafe(`UPDATE ${q(u.table)} SET ${q(u.column)} = NULL WHERE id = ANY($1::${idType(u.table)}[])`, u.ids);
    if (n !== u.ids.length) throw new Error(`Unlinking ${u.table}.${u.column}: expected ${u.ids.length} row(s), changed ${n}`);
  }
  // Link tables with no id, whole.
  for (const t of p.targets.values()) {
    if (t.by !== 'all' || !t.count) continue;
    const n = await tx.$executeRawUnsafe(`DELETE FROM ${q(t.table)}`);
    if (n !== t.count) throw new Error(`Deleting ${t.table}: expected ${t.count} row(s), deleted ${n}`);
  }
  // Children before parents (only required links are left).
  const pending = new Set([...p.targets.values()].filter((t) => t.by === 'id' && t.count).map((t) => t.table));
  while (pending.size) {
    const ready = [...pending].filter((t) => !p.fks.some((f) => !f.nullable && f.parent === t && f.child !== t && pending.has(f.child)));
    if (!ready.length) throw new Error(`Can't clear safely: required links loop between ${[...pending].join(', ')}`);
    for (const t of ready) {
      let n = 0;
      for (const part of chunks(going(t))) n += await tx.$executeRawUnsafe(`DELETE FROM ${q(t)} WHERE id = ANY($1::${idType(t)}[])`, part);
      if (n !== p.targets.get(t)!.count) throw new Error(`Deleting ${t}: expected ${p.targets.get(t)!.count} row(s), deleted ${n}`);
      pending.delete(t);
    }
  }
  for (const t of p.targets.values()) {
    if (t.by !== 'key' || !t.count) continue;
    const n = await tx.$executeRawUnsafe(`DELETE FROM ${q(t.table)} WHERE "key" = ANY($1::text[])`, t.ids);
    if (n !== t.count) throw new Error(`Deleting ${t.table}: expected ${t.count} row(s), deleted ${n}`);
  }
}

/** restore: put back what clear-records:run:<token> removed, from its backup, in one transaction. */
async function restoreRecords(base: Pick<OpsResult, 'task' | 'mode' | 'token' | 'startedAt'>, token: string): Promise<OpsResult> {
  const runKey = opsTaskKey({ task: 'clear-records', mode: 'run', token });
  const run = (await db.platformSetting.findUnique({ where: { key: runKey } }))?.value as OpsResult | null;
  if (!run?.backup?.path || run.state !== 'done') throw new Error(`There is no finished run with this token (${runKey}) to restore from`);
  const raw = await storageFor(run.backup.provider).get(run.backup.path);
  const backup = JSON.parse(gunzipSync(Buffer.from(raw)).toString('utf8')) as ClearBackup;
  if (backup.format !== 'bowron-ops-backup-1' || backup.token !== token) throw new Error(`${run.backup.path} is not the backup of this run`);

  const restored: Record<string, number> = {};
  const relinked: Record<string, number> = {};
  let before: Record<string, number> = {};
  let tableNames: string[] = [];
  await db.$transaction(async (tx) => {
    const { tables, fks } = await readCatalog(tx);
    tableNames = [...tables.keys()];
    before = await countAll(tx, tableNames);
    const names = Object.keys(backup.tables);
    for (const t of names) if (!tables.has(t)) throw new Error(`The backup has table ${t}, which this database doesn't have`);
    // Parents before children (required links); optional links are filled in afterwards.
    const order: string[] = [];
    const pending = new Set(names);
    while (pending.size) {
      const ready = [...pending].filter((t) => !fks.some((f) => !f.nullable && f.child === t && f.parent !== t && pending.has(f.parent)));
      if (!ready.length) throw new Error(`Can't restore: required links loop between ${[...pending].join(', ')}`);
      for (const t of ready) order.push(t), pending.delete(t);
    }
    const optional = (t: string) => fks.filter((f) => f.child === t && f.nullable).map((f) => f.column);
    for (const t of order) {
      const cols = [...tables.get(t)!.columns.keys()];
      const nulls = new Set(optional(t));
      const list = cols.map(q).join(', ');
      const select = cols.map((c) => (nulls.has(c) ? 'NULL' : `s.${q(c)}`)).join(', ');
      // Number counters may have moved on since the clear: keep the higher value.
      const conflict = t === 'Counter' ? ` ON CONFLICT ("key") DO UPDATE SET "value" = GREATEST("Counter"."value", EXCLUDED."value")` : '';
      let n = 0;
      for (const part of chunks(backup.tables[t]!, 500))
        n += await tx.$executeRawUnsafe(`INSERT INTO ${q(t)} (${list}) SELECT ${select} FROM json_populate_recordset(NULL::${q(t)}, $1::json) s${conflict}`, JSON.stringify(part));
      restored[t] = n;
    }
    for (const t of order) {
      for (const c of optional(t)) {
        for (const part of chunks(backup.tables[t]!, 500))
          await tx.$executeRawUnsafe(`UPDATE ${q(t)} x SET ${q(c)} = s.${q(c)} FROM json_populate_recordset(NULL::${q(t)}, $1::json) s WHERE x.id = s.id AND s.${q(c)} IS NOT NULL`, JSON.stringify(part));
      }
    }
    // Kept rows: their emptied links back.
    for (const u of backup.updates) {
      let n = 0;
      for (const part of chunks(u.rows, 500))
        n += await tx.$executeRawUnsafe(
          `UPDATE ${q(u.table)} x SET ${q(u.column)} = s.${q(u.column)} FROM json_populate_recordset(NULL::${q(u.table)}, $1::json) s WHERE x.id = s.id AND x.${q(u.column)} IS NULL`,
          JSON.stringify(part),
        );
      relinked[`${u.table}.${u.column}`] = n;
    }
    await audit(tx, null, 'ops.restore_records', 'OpsTask', opsTaskKey({ task: 'clear-records', mode: 'restore', token }), null, { summary: 'Records cleared by clear-records were put back', backup: run.backup!.path, restored, relinked });
    maybeFail('transaction');
  }, TX);

  // Stored files back where they were, best effort.
  let done = 0;
  let failed = 0;
  let missing = 0;
  for (const f of (backup.tables.FileAsset ?? []) as { id: string; provider: StorageKind; storageKey: string; mimeType: string }[]) {
    const b64 = backup.files[f.id];
    if (!b64) {
      missing++;
      continue;
    }
    try {
      await storageFor(f.provider).put(f.storageKey, new Uint8Array(Buffer.from(b64, 'base64')), f.mimeType);
      done++;
    } catch (e) {
      failed++;
      log(`could not put back stored file ${f.storageKey}: ${e instanceof Error ? e.message : e}`);
    }
  }
  const total = Object.values(restored).reduce((a, n) => a + n, 0);
  return {
    ...base,
    state: 'done',
    finishedAt: new Date().toISOString(),
    summary: `Restored ${total} row(s) from ${run.backup.path}. Stored files put back: ${done}, failed: ${failed}, not in the backup: ${missing}.`,
    counts: { before, deleted: {}, updated: relinked, restored, after: await countAll(db, tableNames) },
    backup: run.backup,
    storage: { files: done + failed + missing, done, failed, leftInStorage: 0 },
    error: null,
  };
}
