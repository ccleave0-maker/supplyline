// Sandbox copy of Bowron (SANDBOX_MODE=on): free trials with a made-up company setup.
//
//  - "Try Bowron free" (public sign-up) and the platform owner's "Start a trial" both
//    make a trial organization: plan TRIAL, trialEndsAt = now + SANDBOX_TRIAL_DAYS,
//    settings.sandboxTrial = true, the person as its admin, fictional companies, a yard,
//    jobs and suppliers (all @example.com).
//  - Once trialEndsAt has passed its people can't sign in or use the API (lib/trial.ts).
//  - A daily job deletes expired trials and every row that belongs to them.
//
// Off (404) unless SANDBOX_MODE=on.

import { randomBytes } from 'node:crypto';
import type { RequestCodeResult, SandboxSignupInput, TrialCreateInput } from '@supplyline/core/models';
import { initialsFromName, normalizeEmail } from '@supplyline/core/domain';
import { audit } from '../lib/audit';
import { requirePermission, type AuthContext } from '../lib/auth';
import { db, type Tx } from '../lib/db';
import { env, isSandbox } from '../lib/env';
import { ApiError, conflict } from '../lib/errors';
import { rateLimit } from '../lib/rate-limit';
import { isSandboxTrial } from '../lib/trial';
import { sendEmail } from '../integrations/email';
import { storageFor, type StorageKind } from '../integrations/storage';
import { requestLoginCode, type ClientInfo } from './auth';
import { orgSetupSchema, runOrgSetup, type OrgSetup } from './platform-setup';

/** Sign-ups per IP per hour, and new trials per day for the whole sandbox. */
export const SIGNUPS_PER_IP_PER_HOUR = 5;
export const NEW_TRIALS_PER_DAY = 50;

/** Everything here answers 404 on the live site. */
export function assertSandbox(): void {
  if (!isSandbox()) throw new ApiError(404, 'not_found', 'Not found.');
}

// ───────────────────────── Trial creation ─────────────────────────

/** The made-up companies, yard and jobs every trial starts with. */
function dummySetup(slug: string, orgName: string, owner: { name: string; email: string }): OrgSetup {
  const inbox = [owner.email]; // order and yard emails go to the person trying Bowron, nobody else
  return orgSetupSchema.parse({
    organization: { name: orgName, slug },
    owner,
    companies: [
      { code: 'CRP', name: 'Cedar Ridge Piling Ltd.', themeColor: '#E8701A', procurementEmails: inbox, yardEmails: inbox },
      { code: 'NSE', name: 'North Shore Earthworks Inc.', themeColor: '#2E7D32', procurementEmails: inbox, yardEmails: inbox },
      { code: 'SVP', name: 'Summit Valley Paving Co.', themeColor: '#1565C0', procurementEmails: inbox, yardEmails: inbox },
    ],
    yards: [
      { code: 'Y1', name: 'Main Yard', address: '1450 Gravel Pit Road', city: 'Langley', province: 'BC', lat: 49.1044, lng: -122.6604, companies: ['CRP', 'NSE', 'SVP'] },
    ],
    sampleJobs: [
      { company: 'CRP', jobNumber: '2401', name: 'Riverside Bridge Abutments', city: 'Chilliwack', province: 'BC', lat: 49.1579, lng: -121.9515 },
      { company: 'CRP', jobNumber: '2402', name: 'Harbour Seawall Piles', city: 'Nanaimo', province: 'BC', lat: 49.1659, lng: -123.9401 },
      { company: 'NSE', jobNumber: '3301', name: 'Maple Heights Subdivision', city: 'Abbotsford', province: 'BC', lat: 49.0504, lng: -122.3045 },
      { company: 'NSE', jobNumber: '3302', name: 'Hillcrest Storm Main', city: 'Kamloops', province: 'BC', lat: 50.6745, lng: -120.3273 },
      { company: 'SVP', jobNumber: '4401', name: 'Main Street Resurfacing', city: 'Vernon', province: 'BC', lat: 50.267, lng: -119.272 },
    ],
  });
}

/** Made-up suppliers and a trucking company. 555-01xx numbers and example.com addresses go nowhere. */
const DUMMY_CONTACTS: { type: 'VENDOR' | 'TRUCKING'; name: string; businessName: string; phone: string; email: string; companies: string[] }[] = [
  { type: 'VENDOR', name: 'Inside Sales', businessName: 'Fraser Valley Steel Supply', phone: '604-555-0110', email: 'steel.sales@example.com', companies: ['CRP', 'NSE'] },
  { type: 'VENDOR', name: 'Dana Whitfield', businessName: 'Coastal Rebar & Mesh', phone: '604-555-0124', email: 'rebar.desk@example.com', companies: ['CRP'] },
  { type: 'VENDOR', name: 'Order Desk', businessName: 'Cascade Aggregates', phone: '250-555-0137', email: 'aggregates@example.com', companies: ['NSE', 'SVP'] },
  { type: 'VENDOR', name: 'Marco Lindqvist', businessName: 'Pacific Pipe & Fittings', phone: '604-555-0151', email: 'pipe.orders@example.com', companies: ['NSE'] },
  { type: 'TRUCKING', name: 'Dispatch', businessName: 'Northern Haul Ltd.', phone: '604-555-0168', email: 'dispatch@example.com', companies: [] },
];

async function addDummyContacts(orgId: string) {
  const companies = await db.company.findMany({ where: { organizationId: orgId }, select: { id: true, code: true } });
  const byCode = new Map(companies.map((c) => [c.code, c.id]));
  for (const c of DUMMY_CONTACTS) {
    const contact = await db.contact.create({
      data: { organizationId: orgId, type: c.type, name: c.name, businessName: c.businessName, phone: c.phone, email: c.email, companyId: byCode.get(c.companies[0] ?? '') ?? null },
    });
    for (const code of c.companies) {
      const companyId = byCode.get(code);
      if (companyId) await db.vendor.create({ data: { companyId, name: c.businessName, contactId: contact.id } });
    }
  }
}

export type TrialResult = { created: true; organizationId: string; userId: string } | { created: false; userId: string };

/**
 * Makes a trial organization for this person, unless the email already belongs to someone
 * (then nothing is made). If anything fails part-way, what was made is removed again.
 */
export async function createSandboxTrial(input: SandboxSignupInput, source: 'signup' | 'platform', by: AuthContext | null = null): Promise<TrialResult> {
  assertSandbox();
  const email = normalizeEmail(input.email);
  const name = input.name.trim();
  const existing = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) return { created: false, userId: existing.id };

  const days = env().SANDBOX_TRIAL_DAYS;
  const slug = `trial-${randomBytes(5).toString('hex')}`;
  const orgName = (input.companyName?.trim() || `${name.split(/\s+/)[0]}'s company`).slice(0, 160).padEnd(2, '.');

  let created: { orgId: string; userId: string };
  try {
    // The organization and its admin together: a second sign-up for the same email at the
    // same moment fails on the unique email and leaves nothing behind.
    created = await db.$transaction(async (tx) => {
      const org = await tx.organization.create({
        data: { name: orgName, slug, plan: 'TRIAL', trialEndsAt: new Date(Date.now() + days * 86_400_000), settings: { sandboxTrial: true, trialSource: source } },
      });
      const user = await tx.user.create({ data: { organizationId: org.id, email, name, initials: initialsFromName(name), roles: ['ADMIN'], isPlatformOwner: false } });
      return { orgId: org.id, userId: user.id };
    });
  } catch (e) {
    if ((e as { code?: string } | null)?.code === 'P2002') {
      const now = await db.user.findUnique({ where: { email }, select: { id: true } });
      if (now) return { created: false, userId: now.id };
    }
    throw e;
  }

  try {
    await runOrgSetup(dummySetup(slug, orgName, { name, email }), undefined, { ownerIsPlatformOwner: false });
    await addDummyContacts(created.orgId);
    await audit(db, by, source === 'signup' ? 'sandbox.trial_signup' : 'sandbox.trial_created', 'Organization', created.orgId, null, { email, name, companyName: input.companyName ?? null, days }, created.orgId);
  } catch (e) {
    await deleteOrganizationCompletely(created.orgId).catch((err) => console.error('[sandbox] could not undo a half-made trial', created.orgId, err));
    throw e;
  }
  return { created: true, organizationId: created.orgId, userId: created.userId };
}

/**
 * Public "Try Bowron free". Always answers the same way (so it can't be used to find out
 * who has an account) and emails a sign-in code.
 */
export async function sandboxSignup(input: SandboxSignupInput, client: ClientInfo): Promise<RequestCodeResult> {
  assertSandbox();
  const ip = client.ip ?? 'local';
  rateLimit(`sandbox-signup:${ip}`, SIGNUPS_PER_IP_PER_HOUR, 60 * 60_000, 'Too many sign-ups from here. Try again in an hour.');
  const email = normalizeEmail(input.email);
  if (!(await db.user.findUnique({ where: { email }, select: { id: true } }))) {
    rateLimit('sandbox-signup:all', NEW_TRIALS_PER_DAY, 86_400_000, 'We’ve had a lot of sign-ups today. Please try again tomorrow.');
    await createSandboxTrial(input, 'signup');
  }
  const sent = await requestLoginCode(email, client);
  return sent.devCode ? { ok: true, devCode: sent.devCode } : { ok: true };
}

/** Platform owner: start a trial for someone (sandbox only) and email them how to sign in. */
export async function createTrialForSomeone(auth: AuthContext, input: TrialCreateInput): Promise<{ id: string }> {
  requirePermission(auth, 'platform:manage');
  assertSandbox();
  const result = await createSandboxTrial(input, 'platform', auth);
  if (!result.created) throw conflict('Someone with that email already has access.');
  const days = env().SANDBOX_TRIAL_DAYS;
  await sendEmail(
    {
      fromName: env().EMAIL_FROM_NAME,
      replyTo: auth.email,
      to: [normalizeEmail(input.email)],
      subject: 'Your Bowron trial is ready',
      text:
        `${auth.name} set up a free ${days}-day Bowron trial for you, with sample companies, jobs and suppliers to try things on.\n\n` +
        `To sign in, open ${env().APP_URL.replace(/\/$/, '')}/login/ and enter this email address: ${normalizeEmail(input.email)}\n` +
        `We'll email you a 6-digit code — no password needed.\n\n` +
        `The trial and everything in it are deleted after ${days} days.`,
    },
    { organizationId: result.organizationId, relatedType: 'sandbox_trial', relatedId: result.organizationId },
  );
  return { id: result.organizationId };
}

// ───────────────────────── Expiry and cleanup ─────────────────────────

/** Deletes every sandbox trial whose end date has passed. Does nothing unless SANDBOX_MODE=on. */
export async function cleanupExpiredSandboxTrials(now = new Date()): Promise<{ deleted: string[]; failed: string[] }> {
  if (!isSandbox()) return { deleted: [], failed: [] };
  const expired = await db.organization.findMany({
    where: { trialEndsAt: { lte: now }, settings: { path: ['sandboxTrial'], equals: true } },
    select: { id: true, settings: true },
  });
  const deleted: string[] = [];
  const failed: string[] = [];
  for (const o of expired) {
    if (!isSandboxTrial(o.settings)) continue;
    try {
      await deleteOrganizationCompletely(o.id);
      deleted.push(o.id);
    } catch (e) {
      console.error('[sandbox] could not delete expired trial', o.id, e);
      failed.push(o.id);
    }
  }
  return { deleted, failed };
}

// ───────────────────────── Deleting an organization completely ─────────────────────────
//
// Relations to Organization don't cascade, and many tables hang off sites, orders, POs …
// rather than the organization itself. Instead of a hand-kept list (which goes stale the
// day a table is added), the database's own catalogue drives it:
//
//  1. Start: the organization, and every row of every table that has an organizationId
//     column equal to it.
//  2. Grow: any row that must point at a row already found (a NOT NULL foreign key) can't
//     outlive it, so it is added; repeat until nothing new turns up.
//  3. Check: if anything found carries another organization's id, or a row outside the
//     set points at a row inside it (a nullable foreign key from elsewhere), stop and
//     change nothing — that would mean touching another organization.
//  4. Delete, in one transaction: clear the optional links between the rows found (this
//     breaks reference loops such as site → file → rental → site), then delete table by
//     table, children before parents. Sign-in codes and number counters (keyed by email
//     and by company / job id, not by foreign keys) go too. Stored files are removed from
//     storage once the transaction has committed.

const q = (ident: string) => `"${ident.replace(/"/g, '""')}"`;

interface ForeignKey {
  child: string;
  column: string;
  parent: string;
  parentColumn: string;
  nullable: boolean;
}
interface TableInfo {
  /** Column name → SQL type */
  columns: Map<string, string>;
  hasId: boolean;
}

async function readCatalog(tx: Tx) {
  const cols = await tx.$queryRawUnsafe<{ table: string; column: string; type: string }[]>(
    `SELECT c.relname AS "table", a.attname AS "column", format_type(a.atttypid, a.atttypmod) AS "type"
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped`,
  );
  const tables = new Map<string, TableInfo>();
  for (const r of cols) {
    if (r.table === '_prisma_migrations') continue;
    const t = tables.get(r.table) ?? { columns: new Map(), hasId: false };
    t.columns.set(r.column, r.type);
    if (r.column === 'id') t.hasId = true;
    tables.set(r.table, t);
  }
  const fkRows = await tx.$queryRawUnsafe<{ child: string; parent: string; columns: string[]; parentColumns: string[]; nullable: boolean[] }[]>(
    `SELECT c.relname AS child, p.relname AS parent,
            array(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY u(n, i) JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.n ORDER BY u.i) AS columns,
            array(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY u(n, i) JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = u.n ORDER BY u.i) AS "parentColumns",
            array(SELECT NOT a.attnotnull FROM unnest(k.conkey) WITH ORDINALITY u(n, i) JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.n ORDER BY u.i) AS nullable
       FROM pg_constraint k
       JOIN pg_class c ON c.oid = k.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_class p ON p.oid = k.confrelid
      WHERE k.contype = 'f' AND n.nspname = current_schema()`,
  );
  const fks: ForeignKey[] = fkRows.map((f) => {
    // Every relation in this schema is a single column pointing at an "id". Anything else
    // would need more care than this routine takes, so it refuses instead of guessing.
    if (f.columns.length !== 1 || f.parentColumns[0] !== 'id') throw new Error(`Can't delete safely: foreign key ${f.child}(${f.columns.join(',')}) → ${f.parent}(${f.parentColumns.join(',')}) isn't a plain id link`);
    return { child: f.child, column: f.columns[0]!, parent: f.parent, parentColumn: 'id', nullable: f.nullable[0]! };
  });
  for (const f of fks) if (!tables.get(f.parent)?.hasId) throw new Error(`Can't delete safely: ${f.parent} is referenced but has no id column`);
  return { tables, fks };
}

/** What deleteOrganizationCompletely removed, per table. */
export type DeleteReport = Record<string, number>;

export async function deleteOrganizationCompletely(orgId: string): Promise<DeleteReport> {
  const files: { provider: StorageKind; storageKey: string }[] = [];
  const report = await db.$transaction(
    async (tx) => {
      const org = await tx.organization.findUnique({ where: { id: orgId }, select: { id: true } });
      if (!org) return {};
      if (await tx.user.count({ where: { organizationId: orgId, isPlatformOwner: true } })) throw new Error('Refusing to delete the platform owner’s organization');

      const { tables, fks } = await readCatalog(tx);
      const idType = (t: string) => tables.get(t)!.columns.get('id')!;
      /** Ids found so far, per table (tables with an id column). */
      const found = new Map<string, Set<string>>();
      const add = (t: string, ids: string[]) => {
        const s = found.get(t) ?? new Set<string>();
        let grew = 0;
        for (const id of ids) if (!s.has(id)) s.add(id), grew++;
        found.set(t, s);
        return grew;
      };
      const idsOf = (t: string) => [...(found.get(t) ?? [])];

      // 1. Start.
      add('Organization', [orgId]);
      for (const [t, info] of tables) {
        if (!info.columns.has('organizationId') || !info.hasId) continue;
        const rows = await tx.$queryRawUnsafe<{ id: string }[]>(`SELECT id::text AS id FROM ${q(t)} WHERE ${q('organizationId')} = $1`, orgId);
        add(t, rows.map((r) => r.id));
      }

      // 2. Grow along NOT NULL links until nothing new turns up.
      for (let grew = true; grew; ) {
        grew = false;
        for (const f of fks) {
          if (f.nullable || !tables.get(f.child)!.hasId) continue;
          const parents = idsOf(f.parent);
          if (!parents.length) continue;
          const rows = await tx.$queryRawUnsafe<{ id: string }[]>(
            `SELECT id::text AS id FROM ${q(f.child)} WHERE ${q(f.column)} = ANY($1::${idType(f.parent)}[])`,
            parents,
          );
          if (add(f.child, rows.map((r) => r.id)) > 0) grew = true;
        }
      }

      // 3. Check nothing found belongs to another organization …
      for (const [t, ids] of found) {
        if (t === 'Organization' || !tables.get(t)!.columns.has('organizationId') || !ids.size) continue;
        const other = await tx.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM ${q(t)} WHERE id = ANY($1::${idType(t)}[]) AND ${q('organizationId')} IS DISTINCT FROM $2`,
          [...ids],
          orgId,
        );
        if (other[0]!.n > 0) throw new Error(`Refusing to delete: ${other[0]!.n} ${t} row(s) linked to this organization belong to another one`);
      }
      // … and that nothing outside points in through an optional link.
      for (const f of fks) {
        if (!f.nullable) continue;
        const parents = idsOf(f.parent);
        if (!parents.length) continue;
        const inside = tables.get(f.child)!.hasId ? idsOf(f.child) : [];
        const outside = await tx.$queryRawUnsafe<{ n: number }[]>(
          tables.get(f.child)!.hasId
            ? `SELECT count(*)::int AS n FROM ${q(f.child)} WHERE ${q(f.column)} = ANY($1::${idType(f.parent)}[]) AND NOT (id = ANY($2::${idType(f.child)}[]))`
            : `SELECT count(*)::int AS n FROM ${q(f.child)} WHERE ${q(f.column)} = ANY($1::${idType(f.parent)}[])`,
          ...(tables.get(f.child)!.hasId ? [parents, inside] : [parents]),
        );
        if (outside[0]!.n > 0) throw new Error(`Refusing to delete: ${outside[0]!.n} ${f.child} row(s) outside this organization point at it (${f.child}.${f.column})`);
      }

      // Things keyed by email / id text rather than a foreign key.
      const emails = (await tx.user.findMany({ where: { organizationId: orgId }, select: { email: true } })).map((u) => u.email);
      const keyIds = [...idsOf('Company'), ...idsOf('Site')];
      files.push(...(await tx.fileAsset.findMany({ where: { organizationId: orgId }, select: { provider: true, storageKey: true } })).map((f) => ({ provider: f.provider as StorageKind, storageKey: f.storageKey })));

      // 4. Clear optional links between rows that are going anyway (breaks loops).
      for (const f of fks) {
        if (!f.nullable || !tables.get(f.child)!.hasId) continue;
        const ids = idsOf(f.child);
        if (!ids.length) continue;
        await tx.$executeRawUnsafe(`UPDATE ${q(f.child)} SET ${q(f.column)} = NULL WHERE id = ANY($1::${idType(f.child)}[]) AND ${q(f.column)} IS NOT NULL`, ids);
      }

      const out: DeleteReport = {};
      // Join tables without an id column (nothing points at them): every row that hangs off a row we're deleting.
      for (const [t, info] of tables) {
        if (info.hasId) continue;
        const links = fks.filter((f) => f.child === t && idsOf(f.parent).length);
        if (!links.length) continue;
        const n = await tx.$executeRawUnsafe(
          `DELETE FROM ${q(t)} WHERE ${links.map((f, i) => `${q(f.column)} = ANY($${i + 1}::${idType(f.parent)}[])`).join(' OR ')}`,
          ...links.map((f) => idsOf(f.parent)),
        );
        if (n) out[t] = n;
      }

      // Children before parents (only NOT NULL links are left; a loop among them is refused).
      const pending = new Set([...found.keys()].filter((t) => found.get(t)!.size));
      while (pending.size) {
        const ready = [...pending].filter((t) => !fks.some((f) => !f.nullable && f.parent === t && f.child !== t && pending.has(f.child)));
        if (!ready.length) throw new Error(`Can't delete safely: required links loop between ${[...pending].join(', ')}`);
        for (const t of ready) {
          const n = await tx.$executeRawUnsafe(`DELETE FROM ${q(t)} WHERE id = ANY($1::${idType(t)}[])`, idsOf(t));
          if (n !== found.get(t)!.size) throw new Error(`Deleting ${t}: expected ${found.get(t)!.size} row(s), deleted ${n}`);
          out[t] = (out[t] ?? 0) + n;
          pending.delete(t);
        }
      }

      if (emails.length) {
        const n = await tx.loginCode.deleteMany({ where: { email: { in: emails } } });
        if (n.count) out.LoginCode = n.count;
      }
      if (keyIds.length) {
        const n = await tx.$executeRawUnsafe(`DELETE FROM "Counter" WHERE split_part("key", ':', 2) = ANY($1::text[])`, keyIds);
        if (n) out.Counter = n;
      }
      // Log rows with no organization that name one of its people (e.g. a failed sign-in).
      const userIds = idsOf('User');
      if (userIds.length) {
        for (const t of ['AuditLog', 'ErrorEvent']) {
          if (!tables.get(t)?.columns.has('userId')) continue;
          const n = await tx.$executeRawUnsafe(`DELETE FROM ${q(t)} WHERE ${q('organizationId')} IS NULL AND ${q('userId')} = ANY($1::text[])`, userIds);
          if (n) out[t] = (out[t] ?? 0) + n;
        }
      }
      return out;
    },
    { timeout: 300_000, maxWait: 30_000 },
  );

  // Stored files: only after the rows are gone for good. A file that can't be removed is
  // left behind in storage (no row points at it any more), never the other way round.
  for (const f of files) {
    try {
      await storageFor(f.provider).remove(f.storageKey);
    } catch (e) {
      console.error('[sandbox] could not remove a stored file', f.storageKey, e);
    }
  }
  if (Object.keys(report).length) console.log(`[sandbox] deleted organization ${orgId}:`, report);
  return report;
}
