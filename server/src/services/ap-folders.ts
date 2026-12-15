// Network folder intake for AP: invoices dropped into each company's inbox
// folder are brought in (read, matched, sent to approval) and the file moves to
// "In review", then "Approved" / "Rejected" / "On hold" as the invoice does.
// Works for any folder the server can reach (a mapped drive or \\server\share).
// When Bowron is hosted online, the Sync app does the same job on your network.

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AuthContext } from '../lib/auth';
import { db } from '../lib/db';
import { joinIn } from '../lib/folder-path';
import { accountingOf, receiveInvoice } from './ap';
import { filingOf } from './filing';

const TYPES: Record<string, string> = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const problems = new Map<string, string>(); // organizationId → last problem
const lastScan = new Map<string, Date>();

export function folderStatus(orgId: string): string | null {
  return problems.get(orgId) ?? null;
}

/** The "network folder" acts as the first admin of the organization. */
export async function systemAuth(organizationId: string): Promise<AuthContext | null> {
  const admin = await db.user.findFirst({ where: { organizationId, active: true, deletedAt: null, roles: { has: 'ADMIN' } }, orderBy: { createdAt: 'asc' } });
  if (!admin) return null;
  return { sessionId: 'ap-folder', userId: admin.id, orgId: organizationId, companyId: admin.companyId, email: admin.email, name: 'Network folder', roles: ['ADMIN'], isPlatformOwner: false, clientApp: 'server', clientVersion: '0' };
}

/** True for systemAuth (the AP inbox folder, and the Sync app, which uses it too): no person is acting. */
export function isSystemAuth(auth: Pick<AuthContext, 'sessionId'>): boolean {
  return auth.sessionId === 'ap-folder';
}

type ScanResult = { imported: number; problems: string[] };
/** Files being brought in right now, by company and checksum: another scan that finds the same file leaves it alone. */
const importing = new Set<string>();
/** Companies whose inbox a timed scan is in right now: a later timed scan skips them (the earlier one may be stuck there). */
const timedScanning = new Set<string>();
/** The timed (every organization) scan still running, if there is one, and when it started. */
let fullScan: { run: Promise<ScanResult>; startedAt: number } | null = null;
/** A timed scan running longer than this is taken as stuck (e.g. on a network share that stopped answering): the next one starts anyway. */
const STUCK_MS = 10 * 60_000;

/**
 * Look in every company's AP inbox folder once (or one organization's, for "Check the folder now").
 * Returns how many invoices came in. Scans can overlap (a scan can take longer than the 2 minutes between
 * timed scans, since each invoice is read by the AI, and "Check the folder now" can be pressed any time),
 * so each file is brought in by one scan only: a scan skips a file another scan is bringing in. A timed scan
 * while the last one is still running joins it, unless that one looks stuck. Nothing waits for another scan.
 */
export function scanApFolders(onlyOrgId?: string): Promise<ScanResult> {
  if (onlyOrgId) return scanOnce(onlyOrgId);
  if (fullScan && Date.now() - fullScan.startedAt < STUCK_MS) return fullScan.run;
  const mine = { run: scanOnce(), startedAt: Date.now() };
  fullScan = mine;
  const done = () => {
    if (fullScan === mine) fullScan = null;
  };
  mine.run.then(done, done);
  return mine.run;
}

async function scanOnce(onlyOrgId?: string): Promise<ScanResult> {
  const companies = await db.company.findMany({ where: onlyOrgId ? { organizationId: onlyOrgId } : {}, select: { id: true, name: true, organizationId: true, settings: true } });
  let imported = 0;
  const found: string[] = [];
  const seenOrgs = new Set<string>();
  for (const c of companies) {
    const s = accountingOf(c.settings);
    const inbox = s.folders.inbox;
    if (!inbox) continue;
    if (filingOf(c.settings).mode === 'SYNC') continue; // the Sync app watches this one
    seenOrgs.add(c.organizationId);
    // A timed scan leaves a company alone while an earlier timed scan is still in its folder (it may be stuck
    // there), so one unreachable share doesn't hold up every other company's invoices.
    const timed = !onlyOrgId;
    if (timed && timedScanning.has(c.id)) continue;
    if (timed) timedScanning.add(c.id);
    try {
      imported += await scanInbox(c, inbox, found);
    } finally {
      if (timed) timedScanning.delete(c.id);
    }
    if (!found.some((f) => f.startsWith(`${c.name}:`))) problems.delete(c.organizationId);
    else problems.set(c.organizationId, found.filter((f) => f.startsWith(`${c.name}:`)).join(' '));
    lastScan.set(c.organizationId, new Date());
  }
  for (const org of [...problems.keys()]) if (!onlyOrgId && !seenOrgs.has(org)) problems.delete(org);
  return { imported, problems: found };
}

/** Brings in what's in one company's inbox folder; problems go in `found`. Returns how many came in. */
async function scanInbox(c: { id: string; name: string; organizationId: string }, inbox: string, found: string[]): Promise<number> {
  let names: string[];
  try {
    names = await fs.readdir(inbox);
  } catch (e) {
    const msg = `${c.name}: can't open the AP inbox folder ${inbox} (${(e as NodeJS.ErrnoException).code ?? 'error'}).`;
    found.push(msg);
    problems.set(c.organizationId, msg);
    return 0;
  }
  const auth = await systemAuth(c.organizationId);
  if (!auth) return 0;
  let imported = 0;
  for (const name of names) {
    const ext = path.extname(name).toLowerCase();
    if (!TYPES[ext] || name.startsWith('~$') || name.startsWith('.')) continue;
    const full = joinIn(inbox, name);
    let claim: string | null = null;
    try {
      const bytes = await readSettled(full);
      if (!bytes) continue;
      const sum = createHash('sha256').update(bytes).digest('hex');
      // Another scan is bringing this one in right now (checked and marked with no wait in between).
      const key = `${c.id}:${sum}`;
      if (importing.has(key)) continue;
      importing.add(key);
      claim = key;
      const dup = await db.fileAsset.findFirst({ where: { organizationId: c.organizationId, companyId: c.id, kind: 'AP_INVOICE', checksum: sum, deletedAt: null } });
      if (dup) continue; // already brought in (it stays put until someone moves it)
      const inv = await receiveInvoice(auth, c.id, new File([new Uint8Array(bytes)], name, { type: TYPES[ext] }), { via: 'FOLDER', sourcePath: full });
      imported++;
      // Out of the inbox into "In review" (unless approval already moved it on).
      const { moveFile } = await import('./ap');
      const after = await db.apInvoice.findUnique({ where: { id: inv.id }, select: { status: true } });
      await moveFile(inv.id, after?.status === 'APPROVED' ? 'APPROVED' : after?.status === 'REJECTED' ? 'REJECTED' : 'IN_REVIEW');
    } catch (e) {
      found.push(`${c.name}: ${name} – ${(e as Error).message.slice(0, 160)}`);
    } finally {
      if (claim) importing.delete(claim);
    }
  }
  return imported;
}

/**
 * The file's bytes, or null when it isn't ready (still being copied in) or is gone since the folder was listed
 * (another scan brought it in and moved it on, or someone took it out).
 */
async function readSettled(full: string): Promise<Buffer | null> {
  try {
    const stat = await fs.stat(full);
    if (!stat.isFile() || Date.now() - stat.mtimeMs < 5_000) return null; // still being copied in
    return await fs.readFile(full);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}
