// The order & invoice repository: one row per purchase order (drafts to complete), with the
// order lists it came from, its invoices, the BOLs and delivery paperwork that moved it, who to
// email, ship-to and ETA — company-wide or for one job. Plus the "Missing invoice" request.
//
// Built so a big company stays quick: with plain filters and a sort the database can do, only the
// page on screen is worked out. The worked-out filters and sorts (invoice state, cost code,
// category, total, ETA) take a narrow pass over the matching POs first — the BOL, receipt and
// invoice-matching facts only when that filter or sort needs them — then the full detail for just
// the page on screen.

import {
  categoriesOf,
  categoryFor,
  cents,
  displayPoNumber,
  effectiveCostCode,
  etaToSite,
  fullyInvoiced,
  invoiceStateOf,
  isMissingInvoice,
  signedAmount,
  formatCad,
  INVOICE_STATE_ORDER,
  INVOICED_STATUSES,
  UNCATEGORISED,
} from '@supplyline/core/domain';
import {
  repositoryQuery,
  type InvoiceState,
  type MissingInvoiceInput,
  type MissingInvoiceResult,
  type RepositoryBol,
  type RepositoryResult,
  type RepositoryRow,
  type UnmatchedInvoice,
} from '@supplyline/core/models';
import { can } from '@supplyline/core/permissions';
import type { z } from 'zod';
import type { Prisma } from '../generated/prisma/client';
import { audit } from '../lib/audit';
import { withNamedLock } from '../lib/claims';
import type { AuthContext } from '../lib/auth';
import { db } from '../lib/db';
import { env } from '../lib/env';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { viaName } from '../integrations/email';
import { accessibleCompanyIds } from './access';
import { jobGuard } from './accounting';
import { apInvoiceWhere } from './ap';
import { bolLabel, bolPdfFor, bolWhereFor } from './bols';
import { fileUrl } from './files';
import { sendTemplated } from './mail';
import {
  arrivedByPoLine,
  bolLinesForPoLines,
  inChunks,
  invoicedAgainstPos,
  invoiceNet,
  isoDay as day,
  num as n,
  orderListSelect,
  orderListsOf,
  poLineMoney,
  yardReceivedByPoLine,
  type PoBolLine,
} from './po-facts';
import { destinationsOf } from './po-bol';
import { apContactsOf, canSeePrices, getPoPdf, poWhere, supplierInvoiceContactFor, targetLabel, totalsOf, vendorApContact } from './purchasing';
import { todayLocal } from './project';

type Query = z.output<typeof repositoryQuery>;

const toDate = (v: string) => new Date(`${v}T00:00:00Z`);
const appLink = (path: string) => `${env().APP_URL.replace(/\/$/, '')}${path}`;
/** The most POs looked at in one go for the worked-out filters and sorts (beyond that, narrow the filters). */
const CANDIDATE_CAP = 5000;
const REQUEST_TEMPLATE = 'AP_MISSING_INVOICE';
/** Requests that went out, are going, or wait in Emails to review (a FAILED one didn't go). */
const LIVE_REQUEST = ['QUEUED', 'SENT', 'REVIEW'] as const;
/** How long after a request the same PO can't be asked about again. */
const REQUEST_GAP_HOURS = 24;

// ---------------------------------------------------------------------------
// Who sees what
// ---------------------------------------------------------------------------
/** POs in the repository: those this person may see (poWhere), plus their companies' for AP. */
export async function repositoryPoWhere(auth: AuthContext): Promise<Prisma.PurchaseOrderWhereInput> {
  const or: Prisma.PurchaseOrderWhereInput[] = [await poWhere(auth)];
  if (can(auth, 'ap:work')) or.push({ organizationId: auth.orgId, companyId: { in: await accessibleCompanyIds(auth) } });
  return { OR: or };
}

/** The companies whose PO money AP sees here (their companies, as in AP); none for everyone else. */
async function apMoneyCompanies(auth: AuthContext): Promise<ReadonlySet<string>> {
  return new Set(can(auth, 'ap:work') ? await accessibleCompanyIds(auth) : []);
}

/**
 * Who sees a PO's money in the repository: those who see its prices on the PO screens
 * (canSeePrices), plus AP for their companies' POs — they match and pay the invoices against them.
 * Only the repository: the PO screens keep canSeePrices.
 */
function seesRepositoryPrices(auth: AuthContext, apCompanies: ReadonlySet<string>, po: { companyId: string; company: { settings: unknown }; site: { projectManagerId: string | null } | null }) {
  return apCompanies.has(po.companyId) || canSeePrices(auth, po);
}

const officeUser = (auth: AuthContext) => can(auth, 'po:view') || can(auth, 'ap:work') || can(auth, 'reports:view');
const canRequest = (auth: AuthContext) => can(auth, 'ap:work') || can(auth, 'procurement:work');

async function guard(auth: AuthContext, siteId: string | undefined) {
  // One job: its PM, PO viewers and AP (jobGuard). Company-wide: office people, or a PM (who sees just their jobs).
  if (siteId) return jobGuard(auth, siteId, false);
  if (officeUser(auth)) return null;
  if (await db.site.count({ where: { organizationId: auth.orgId, projectManagerId: auth.userId } })) return null;
  throw forbidden('The order & invoice repository is for procurement, AP, reports and project managers.');
}

// ---------------------------------------------------------------------------
// Step 1: every matching PO, narrowly
// ---------------------------------------------------------------------------
function textFilter(q: string): Prisma.PurchaseOrderWhereInput {
  const ci = { contains: q, mode: 'insensitive' as const };
  const num = /^\D*?(\d+)\s*$/.exec(q);
  const list = /LIST\s*#?\s*(\d+)/i.exec(q) ?? (num ? [q, num[1]] : null);
  const listNo = list ? Number(list[1]) : null;
  const bolNo = num ? Number(num[1]) : null;
  const or: Prisma.PurchaseOrderWhereInput[] = [
    { poNumber: ci },
    { vendor: { name: ci } },
    { lines: { some: { description: ci } } },
    { apInvoices: { some: { invoiceNumber: ci } } },
  ];
  if (listNo != null && listNo < 2_000_000_000) {
    or.push({ lines: { some: { orderLine: { orderForm: { listNo } } } } }, { orderForm: { listNo } });
  }
  if (bolNo != null && bolNo < 2_000_000_000 && /BOL|^\s*#?\s*\d+\s*$/i.test(q)) {
    or.push({ lines: { some: { bolLines: { some: { bol: { bolNumber: bolNo } } } } } });
  }
  return { OR: or };
}

async function baseWhere(auth: AuthContext, f: Query): Promise<Prisma.PurchaseOrderWhereInput> {
  const and: Prisma.PurchaseOrderWhereInput[] = [await repositoryPoWhere(auth)];
  if (f.siteId) and.push({ siteId: f.siteId });
  if (f.companyId) and.push({ companyId: f.companyId });
  if (f.vendor) and.push({ vendor: { name: { contains: f.vendor, mode: 'insensitive' } } });
  if (f.status?.length) and.push({ status: { in: f.status } });
  if (f.from) and.push({ orderedDate: { gte: toDate(f.from) } });
  if (f.to) and.push({ orderedDate: { lte: toDate(f.to) } });
  if (f.q) and.push(textFilter(f.q));
  return { AND: and };
}

const candidateSelect = {
  id: true,
  poNumber: true,
  status: true,
  companyId: true,
  siteId: true,
  equipmentId: true,
  orderedDate: true,
  expectedDate: true,
  createdAt: true,
  directBolId: true,
  taxProvince: true,
  pstExempt: true,
  gstRate: true,
  pstRate: true,
  hstRate: true,
  vendor: { select: { name: true } },
  site: { select: { jobNumber: true, name: true, projectManagerId: true, province: true, pstExempt: true } },
  equipment: { select: { unitNumber: true, description: true, pstExempt: true } },
  deliverTo: { select: { province: true } },
  lines: { select: { id: true, lineNo: true, qty: true, unitCost: true, costCode: true, vendorEta: true, orderLine: { select: { costCode: true } } } },
  apInvoices: { select: { id: true, kind: true, status: true, subtotal: true, total: true, gst: true, pst: true } },
} satisfies Prisma.PurchaseOrderSelect;
type Candidate = Prisma.PurchaseOrderGetPayload<{ select: typeof candidateSelect }>;

/** The worked-out facts for each PO (narrow: enough to filter and sort). */
interface Facts {
  po: Candidate;
  showPrices: boolean;
  subtotal: number;
  totals: ReturnType<typeof totalsOf>;
  committed: number;
  invoiced: number;
  invoicedAgainstLines: number;
  openCommitment: number;
  costCodes: string[];
  category: string;
  received: 'NONE' | 'PART' | 'FULL';
  eta: string | null;
  etaFrom: 'BOL' | 'LINE' | 'PO' | null;
  overdue: boolean;
  fullyInvoiced: boolean;
  missing: boolean;
  invoiceState: InvoiceState;
  bolLines: PoBolLine[];
}

type CodedPo = { companyId: string; siteId: string | null; equipmentId: string | null; lines: { costCode: string | null; orderLine: { costCode: string | null } | null }[] };

/** Each PO's cost codes (A–Z) and category, from its lines' codes and the company's (or job's) cost code categories. */
async function codeFactsFor(pos: CodedPo[]): Promise<{ costCodes: string[]; category: string }[]> {
  const companyIds = [...new Set(pos.map((p) => p.companyId))];
  const codesOf = (p: CodedPo) => [...new Set(p.lines.map((l) => effectiveCostCode(l.costCode, l.orderLine?.costCode)).filter((c): c is string => !!c))].sort();
  const allCodes = [...new Set(pos.flatMap(codesOf))];
  const codes = allCodes.length
    ? await inChunks(allCodes, (chunk) => db.costCode.findMany({ where: { companyId: { in: companyIds }, code: { in: chunk } }, select: { companyId: true, siteId: true, code: true, category: true } }))
    : [];
  return pos.map((po) => {
    const lineCodes = codesOf(po);
    const categoryOf = (code: string) => {
      const mine = codes.filter((c) => c.companyId === po.companyId && c.code.toLowerCase() === code.toLowerCase());
      return (mine.find((c) => c.siteId && c.siteId === po.siteId) ?? mine.find((c) => !c.siteId))?.category ?? null;
    };
    return { costCodes: lineCodes, category: categoryFor({ equipment: !!po.equipmentId, codes: lineCodes, categoryOf }) };
  });
}

/**
 * The worked-out facts for each PO, in the order given. `full: false` skips the BOL, receipt and
 * invoice-matching facts (received, ETA, overdue, missing, invoice state and open commitment are
 * then not worked out): enough for the cost code / category filters and the cheaper sorts.
 */
async function factsFor(auth: AuthContext, pos: Candidate[], full = true, apCompanies?: ReadonlySet<string>): Promise<Facts[]> {
  if (!pos.length) return [];
  const today = todayLocal();
  const lineIds = full ? pos.flatMap((p) => p.lines.map((l) => l.id)) : [];
  const companyIds = [...new Set(pos.map((p) => p.companyId))];
  const [companies, apMoney, coded, yardReceived, bolLines, invoicedLines] = await Promise.all([
    db.company.findMany({ where: { id: { in: companyIds } }, select: { id: true, settings: true } }),
    apCompanies ?? apMoneyCompanies(auth),
    codeFactsFor(pos),
    yardReceivedByPoLine(lineIds),
    full
      ? bolLinesForPoLines(
          lineIds,
          pos.map((p) => p.directBolId).filter((x): x is string => !!x),
        )
      : Promise.resolve([] as PoBolLine[]),
    full ? invoicedAgainstPos(pos) : Promise.resolve(new Map<string, number>()),
  ]);
  const arrived = arrivedByPoLine(yardReceived, bolLines);
  const linesByPo = new Map<string, PoBolLine[]>();
  const lineToPo = new Map(pos.flatMap((p) => p.lines.map((l) => [l.id, p.id] as const)));
  for (const b of bolLines) {
    const poId = lineToPo.get(b.poLineId);
    if (poId) linesByPo.set(poId, [...(linesByPo.get(poId) ?? []), b]);
  }
  const settingsOf = new Map(companies.map((c) => [c.id, c.settings]));
  return pos.map((po, idx) => {
    const showPrices = seesRepositoryPrices(auth, apMoney, { companyId: po.companyId, company: { settings: settingsOf.get(po.companyId) ?? null }, site: po.site });
    const totals = totalsOf({ ...po, lines: po.lines });
    const money = po.lines.map((l) => poLineMoney(l, po.status, invoicedLines));
    const committed = cents(money.reduce((t, m) => t + m.committed, 0));
    const invoices = po.apInvoices.map((i) => ({ kind: i.kind, status: i.status, amount: invoiceNet(i) }));
    const invoiced = cents(invoices.filter((i) => (INVOICED_STATUSES as readonly string[]).includes(i.status)).reduce((t, i) => t + signedAmount(i.kind, i.amount), 0));
    const got = po.lines.map((l) => [arrived.get(l.id) ?? 0, n(l.qty)] as const);
    const received = !po.lines.length ? 'NONE' : got.every(([r, q]) => r >= q - 1e-6) ? 'FULL' : got.some(([r]) => r > 0) ? 'PART' : 'NONE';
    const legs = linesByPo.get(po.id) ?? [];
    const { eta, from } = etaToSite({
      drops: legs.map((b) => ({ plannedDate: b.drop.plannedDate, toSite: !!po.siteId && b.drop.siteId === po.siteId, done: b.drop.done })),
      lineEtas: po.lines.map((l) => day(l.vendorEta)),
      expectedDate: day(po.expectedDate),
    });
    const somethingArrived = got.some(([r]) => r > 0) || legs.some((b) => b.received > 0);
    const inFull = fullyInvoiced({ status: po.status, subtotal: totals.subtotal, invoices });
    const missing = isMissingInvoice({ status: po.status, somethingArrived, eta, today, fullyInvoiced: inFull });
    return {
      po,
      showPrices,
      subtotal: totals.subtotal,
      totals,
      committed,
      invoiced,
      invoicedAgainstLines: cents(money.reduce((t, m) => t + m.invoiced, 0)),
      openCommitment: cents(money.reduce((t, m) => t + m.open, 0)),
      costCodes: coded[idx]!.costCodes,
      category: coded[idx]!.category,
      received,
      eta,
      etaFrom: from,
      overdue: po.status === 'ISSUED' && !!eta && eta < today && received !== 'FULL',
      fullyInvoiced: inFull,
      missing,
      invoiceState: invoiceStateOf({ fullyInvoiced: inFull, missing, invoices: po.apInvoices }),
      bolLines: legs,
    } satisfies Facts;
  });
}

function matchesComputed(f: Query, x: Facts) {
  if (f.invoiceState) {
    if (f.invoiceState === 'MISSING' && !x.missing) return false;
    if (f.invoiceState === 'REJECTED' && !x.po.apInvoices.some((i) => i.status === 'REJECTED')) return false;
    if (!['MISSING', 'REJECTED'].includes(f.invoiceState) && x.invoiceState !== f.invoiceState) return false;
  }
  if (f.costCode && !x.costCodes.some((c) => c.toLowerCase() === f.costCode!.toLowerCase())) return false;
  if (f.category && !categoriesOf(x.category).some((c) => c.toLowerCase() === f.category!.toLowerCase())) return false;
  return true;
}

const collator = new Intl.Collator('en-CA', { numeric: true, sensitivity: 'base' });
function sorter(f: Query): (a: Facts, b: Facts) => number {
  const nullsLast = <T>(a: T | null, b: T | null, cmp: (x: T, y: T) => number) => (a == null && b == null ? 0 : a == null ? 1 : b == null ? -1 : cmp(a, b));
  const str = (a: string | null, b: string | null) => nullsLast(a, b, (x, y) => collator.compare(x, y));
  const num = (a: number | null, b: number | null) => nullsLast(a, b, (x, y) => x - y);
  const key: Record<Query['sort'], (a: Facts, b: Facts) => number> = {
    poNumber: (a, b) => str(a.po.poNumber, b.po.poNumber),
    orderedDate: (a, b) => str(day(a.po.orderedDate), day(b.po.orderedDate)),
    vendor: (a, b) => str(a.po.vendor.name, b.po.vendor.name),
    job: (a, b) => str(a.po.site?.jobNumber ?? a.po.equipment?.unitNumber ?? null, b.po.site?.jobNumber ?? b.po.equipment?.unitNumber ?? null),
    costCode: (a, b) => str(a.costCodes[0] ?? null, b.costCodes[0] ?? null),
    category: (a, b) => str(a.category === UNCATEGORISED ? null : a.category, b.category === UNCATEGORISED ? null : b.category),
    // People who can't see a PO's prices can't sort by them either: those rows go last.
    total: (a, b) => num(a.showPrices ? a.totals.total : null, b.showPrices ? b.totals.total : null),
    eta: (a, b) => str(a.eta, b.eta),
    invoiceState: (a, b) => INVOICE_STATE_ORDER[a.invoiceState] - INVOICE_STATE_ORDER[b.invoiceState],
  };
  const dir = f.dir === 'asc' ? 1 : -1;
  return (a, b) => {
    // Blank values stay at the end whichever way it's sorted; ties: newest first.
    const aBlank = isBlank(f.sort, a);
    const bBlank = isBlank(f.sort, b);
    if (aBlank !== bBlank) return aBlank ? 1 : -1;
    return key[f.sort](a, b) * dir || b.po.createdAt.getTime() - a.po.createdAt.getTime();
  };
}
function isBlank(sort: Query['sort'], x: Facts) {
  switch (sort) {
    case 'orderedDate':
      return !x.po.orderedDate;
    case 'eta':
      return !x.eta;
    case 'costCode':
      return !x.costCodes.length;
    case 'category':
      return x.category === UNCATEGORISED;
    case 'total':
      return !x.showPrices;
    case 'job':
      return !x.po.site && !x.po.equipment;
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// Step 2: the full detail for the rows on screen
// ---------------------------------------------------------------------------
async function detailRows(auth: AuthContext, facts: Facts[]): Promise<RepositoryRow[]> {
  if (!facts.length) return [];
  const ids = facts.map((f) => f.po.id);
  const bolIds = [...new Set(facts.flatMap((f) => f.bolLines.map((b) => b.bol.id)))];
  const [pos, openable, bolOpenable] = await Promise.all([
    db.purchaseOrder.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        organizationId: true,
        companyId: true,
        deliverToYardId: true,
        shipToLocationId: true,
        shipToText: true,
        siteId: true,
        supplierContactId: true,
        company: { select: { name: true } },
        vendor: { select: { name: true, contactId: true, contact: { select: { name: true, email: true } } } },
        orderForm: orderListSelect,
        lines: { select: { orderLine: { select: { orderForm: orderListSelect } } } },
        apInvoices: {
          orderBy: [{ invoiceDate: 'asc' }, { createdAt: 'asc' }],
          select: { id: true, kind: true, invoiceNumber: true, invoiceDate: true, subtotal: true, total: true, gst: true, pst: true, status: true, rejectedReason: true, rejectedAt: true, rejectionSentAt: true, rejectionSentTo: true, fileId: true },
        },
        yardReceipts: { orderBy: { receivedAt: 'asc' }, select: { id: true, receivedAt: true, reportFileId: true, yard: { select: { name: true } }, photos: { where: { deletedAt: null }, select: { id: true, fileName: true } } } },
      },
    }),
    // The PO page and the BOL page keep their own rules (AP opens copies through the repository instead).
    poWhere(auth).then((w) => db.purchaseOrder.findMany({ where: { AND: [{ id: { in: ids } }, w] }, select: { id: true } })),
    can(auth, 'bol:view') && bolIds.length ? bolWhereFor(auth).then((w) => inChunks(bolIds, (chunk) => db.billOfLading.findMany({ where: { AND: [{ id: { in: chunk } }, w] }, select: { id: true } }))) : Promise.resolve([]),
  ]);
  const poById = new Map(pos.map((p) => [p.id, p]));
  const canOpenPo = new Set(openable.map((p) => p.id));
  const canOpenBol = new Set(bolOpenable.map((b) => b.id));
  const orgIds = [...new Set(pos.map((p) => p.organizationId))];
  const contactIds = [...new Set(pos.map((p) => p.supplierContactId).filter((x): x is string => !!x))];
  const bolCompanyIds = [...new Set(facts.flatMap((f) => f.bolLines.map((b) => b.bol.companyId)))];
  const [apContacts, suppliers, requests, bolCompanies, destinations] = await Promise.all([
    Promise.all(orgIds.map(async (o) => [o, await apContactsOf(o)] as const)).then((all) => new Map(all)),
    contactIds.length ? db.contact.findMany({ where: { id: { in: contactIds } }, select: { id: true, name: true, email: true } }) : [],
    db.emailOutbox.findMany({ where: { relatedType: 'purchase_order', relatedId: { in: ids }, templateKey: REQUEST_TEMPLATE, status: { in: [...LIVE_REQUEST, 'FAILED'] } }, orderBy: { createdAt: 'desc' }, select: { relatedId: true, createdAt: true, status: true } }),
    bolCompanyIds.length ? db.company.findMany({ where: { id: { in: bolCompanyIds } }, select: { id: true, name: true } }) : [],
    destinationsOf(pos),
  ]);
  const requestsOf = new Map<string, typeof requests>();
  for (const r of requests) requestsOf.set(r.relatedId!, [...(requestsOf.get(r.relatedId!) ?? []), r]);
  const bolCompanyName = new Map(bolCompanies.map((c) => [c.id, c.name]));
  const mayRequest = canRequest(auth);
  // AP sees every invoice of their companies (apInvoiceWhere), copies included, whether or not they see PO prices.
  const apWorker = can(auth, 'ap:work');
  return facts.map((f) => {
    const po = poById.get(f.po.id)!;
    const show = f.showPrices;
    // An invoice copy has every price on it: only for people who see the prices, or AP.
    const invoiceCopies = show || apWorker;
    // Every address that matters, each once.
    const emails: RepositoryRow['emails'] = [];
    const addEmail = (email: string | null | undefined, who: string) => {
      if (email && !emails.some((e) => e.email.toLowerCase() === email.toLowerCase())) emails.push({ email, who });
    };
    const supplier = suppliers.find((c) => c.id === po.supplierContactId);
    const ap = vendorApContact(apContacts.get(po.organizationId) ?? [], po.vendor, po.companyId);
    addEmail(ap?.email, `Accounts (invoices): ${ap?.name ?? ''}`.trim());
    addEmail(supplier?.email, `Ordered with: ${supplier?.name ?? ''}`.trim());
    addEmail(po.vendor.contact?.email, `Vendor contact: ${po.vendor.contact?.name ?? ''}`.trim());
    // BOLs: one per load (a load may carry several lines of the PO).
    const bols = new Map<string, RepositoryBol>();
    for (const b of f.bolLines) {
      const toSite = !!po.siteId && b.drop.siteId === po.siteId;
      const had = bols.get(b.bol.id);
      bols.set(b.bol.id, {
        id: b.bol.id,
        label: bolLabel(b.bol),
        companyName: bolCompanyName.get(b.bol.companyId) ?? '',
        status: b.bol.status as RepositoryBol['status'],
        pickupDate: had?.pickupDate ?? b.pickupDate,
        deliveryDate: [had?.deliveryDate, b.drop.plannedDate].filter((x): x is string => !!x).sort().at(-1) ?? null,
        toSite: (had?.toSite ?? false) || toSite,
        fileUrl: fileUrl(b.bol.pdfFileId),
        canOpen: canOpenBol.has(b.bol.id),
      });
    }
    const dest = destinations.get(po.id);
    // The latest request that went (or waits for review); a later failed one shows as failed.
    const reqs = requestsOf.get(po.id) ?? [];
    const req = reqs.find((r) => r.status !== 'FAILED');
    const failed = reqs[0]?.status === 'FAILED' ? reqs[0] : null;
    return {
      id: po.id,
      poNumber: f.po.poNumber,
      poLabel: displayPoNumber(f.po.poNumber),
      companyId: f.po.companyId,
      companyName: po.company.name,
      status: f.po.status,
      siteId: f.po.siteId,
      target: targetLabel(f.po),
      equipmentId: f.po.equipmentId,
      orderedDate: day(f.po.orderedDate),
      received: f.received,
      orderLists: orderListsOf(po),
      vendorName: po.vendor.name,
      vendorContact: po.vendor.contact?.name ?? supplier?.name ?? null,
      emails,
      shipTo: dest ? [dest.businessName, dest.address].filter(Boolean).join(', ') : (po.shipToText ?? null),
      eta: f.eta,
      etaFrom: f.etaFrom,
      overdue: f.overdue,
      money: show ? { totals: f.totals, committed: f.committed, invoiced: f.invoiced, invoicedAgainstLines: f.invoicedAgainstLines, openCommitment: f.openCommitment } : null,
      costCodes: f.costCodes,
      category: f.category,
      invoiceState: f.invoiceState,
      missingInvoice: f.missing,
      invoices: po.apInvoices.map((i) => ({
        id: i.id,
        kind: i.kind,
        invoiceNumber: i.invoiceNumber,
        invoiceDate: day(i.invoiceDate),
        amount: show ? cents(signedAmount(i.kind, invoiceNet(i))) : null,
        status: i.status,
        rejectedReason: i.rejectedReason,
        rejectedAt: i.rejectedAt?.toISOString() ?? null,
        rejectionSentAt: i.rejectionSentAt?.toISOString() ?? null,
        rejectionSentTo: i.rejectionSentTo,
        fileUrl: invoiceCopies ? fileUrl(i.fileId) : null,
      })),
      bols: [...bols.values()],
      paperwork: po.yardReceipts.map((r) => ({
        receiptId: r.id,
        receivedAt: r.receivedAt.toISOString(),
        yardName: r.yard.name,
        files: [
          ...(r.reportFileId ? [{ id: r.reportFileId, fileName: 'Receiving report.pdf', url: fileUrl(r.reportFileId)!, kind: 'REPORT' as const }] : []),
          ...r.photos.map((p) => ({ id: p.id, fileName: p.fileName, url: fileUrl(p.id)!, kind: 'PHOTO' as const })),
        ],
      })),
      invoiceRequestedAt: req?.createdAt.toISOString() ?? null,
      invoiceRequestHeld: req?.status === 'REVIEW',
      invoiceRequestFailedAt: failed?.createdAt.toISOString() ?? null,
      canOpenPo: canOpenPo.has(po.id),
      canRequestInvoice: mayRequest && f.missing,
      showPrices: show,
    } satisfies RepositoryRow;
  });
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------
/** Sorts the database can do itself, the same way sorter() does (blanks last either way, ties newest first); null → worked out. */
function sqlOrder(f: Query): Prisma.PurchaseOrderOrderByWithRelationInput[] | null {
  if (f.sort === 'orderedDate') return [{ orderedDate: { sort: f.dir, nulls: 'last' } }, { createdAt: 'desc' }];
  return null;
}

/** Choices for the filters, from the POs' vendors, cost codes and categories. */
function optionsOf(rows: { vendor: string; costCodes: string[]; category: string }[]): RepositoryResult['options'] {
  return {
    vendors: [...new Set(rows.map((x) => x.vendor))].sort(collator.compare),
    costCodes: [...new Set(rows.flatMap((x) => x.costCodes))].sort(collator.compare),
    categories: [...new Set(rows.flatMap((x) => categoriesOf(x.category)))].sort(collator.compare),
  };
}

/** The filter choices for every matching PO (a narrow read: vendor and cost codes only). */
async function optionsFor(where: Prisma.PurchaseOrderWhereInput): Promise<RepositoryResult['options']> {
  const pos = await db.purchaseOrder.findMany({
    where,
    select: { companyId: true, siteId: true, equipmentId: true, vendor: { select: { name: true } }, lines: { select: { costCode: true, orderLine: { select: { costCode: true } } } } },
    orderBy: { createdAt: 'desc' },
    take: CANDIDATE_CAP,
  });
  const coded = await codeFactsFor(pos);
  return optionsOf(pos.map((p, i) => ({ vendor: p.vendor.name, ...coded[i]! })));
}

export async function listRepository(auth: AuthContext, input: unknown): Promise<RepositoryResult> {
  const f = repositoryQuery.parse(input ?? {});
  await guard(auth, f.siteId);
  const where = await baseWhere(auth, f);
  const start = (f.page - 1) * f.pageSize;
  const common = { page: f.page, pageSize: f.pageSize, canRequestInvoices: canRequest(auth) };
  const order = f.invoiceState || f.costCode || f.category ? null : sqlOrder(f);
  const apCompanies = await apMoneyCompanies(auth);
  if (order) {
    // Plain filters and a sort the database can do: just the page on screen is worked out.
    const [total, page, options] = await Promise.all([
      db.purchaseOrder.count({ where }),
      db.purchaseOrder.findMany({ where, select: candidateSelect, orderBy: order, skip: start, take: f.pageSize }),
      optionsFor(where),
    ]);
    return { rows: await detailRows(auth, await factsFor(auth, page, true, apCompanies)), total, truncated: false, options, ...common };
  }
  const found = await db.purchaseOrder.findMany({ where, select: candidateSelect, orderBy: [{ createdAt: 'desc' }], take: CANDIDATE_CAP + 1 });
  const truncated = found.length > CANDIDATE_CAP;
  // The BOL, receipt and invoice-matching facts for every candidate only when the filter or sort needs them; else just for the page.
  const full = !!f.invoiceState || f.sort === 'eta' || f.sort === 'invoiceState';
  const facts = await factsFor(auth, found.slice(0, CANDIDATE_CAP), full, apCompanies);
  const options = optionsOf(facts.map((x) => ({ vendor: x.po.vendor.name, costCodes: x.costCodes, category: x.category })));
  const matched = facts.filter((x) => matchesComputed(f, x)).sort(sorter(f));
  const onPage = matched.slice(start, start + f.pageSize);
  return {
    rows: await detailRows(auth, full ? onPage : await factsFor(auth, onPage.map((x) => x.po), true, apCompanies)),
    total: matched.length,
    truncated,
    options,
    ...common,
  };
}

/** Invoices with no PO (company-wide view only): those this person may see in AP (apInvoiceWhere). */
export async function listUnmatchedInvoices(auth: AuthContext, f: { companyId?: string; q?: string }): Promise<UnmatchedInvoice[]> {
  await guard(auth, undefined);
  const q = f.q?.trim();
  const rows = await db.apInvoice.findMany({
    where: {
      AND: [
        await apInvoiceWhere(auth),
        { purchaseOrderId: null, status: { not: 'REPLACED' } },
        f.companyId ? { companyId: f.companyId } : {},
        q ? { OR: [{ invoiceNumber: { contains: q, mode: 'insensitive' } }, { vendorName: { contains: q, mode: 'insensitive' } }, { vendor: { name: { contains: q, mode: 'insensitive' } } }, { poNumberText: { contains: q, mode: 'insensitive' } }] } : {},
      ],
    },
    select: {
      id: true,
      kind: true,
      status: true,
      vendorName: true,
      invoiceNumber: true,
      invoiceDate: true,
      poNumberText: true,
      subtotal: true,
      total: true,
      gst: true,
      pst: true,
      fileId: true,
      vendor: { select: { name: true } },
      site: { select: { projectManagerId: true } },
      companyId: true,
    },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  const [companies, apCompanies] = await Promise.all([
    db.company.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.companyId))] } }, select: { id: true, name: true, settings: true } }),
    apMoneyCompanies(auth),
  ]);
  return rows.map((r) => {
    const company = companies.find((c) => c.id === r.companyId)!;
    return {
      id: r.id,
      companyName: company.name,
      vendorName: r.vendor?.name ?? r.vendorName,
      invoiceNumber: r.invoiceNumber,
      invoiceDate: day(r.invoiceDate),
      poNumberText: r.poNumberText,
      status: r.status,
      amount: seesRepositoryPrices(auth, apCompanies, { companyId: r.companyId, company, site: r.site }) ? cents(signedAmount(r.kind, invoiceNet(r))) : null,
      // They can open this invoice in AP already (apInvoiceWhere), copy included.
      fileUrl: fileUrl(r.fileId),
    };
  });
}

// ---------------------------------------------------------------------------
// Copies of a PO and its BOLs (for everyone who sees the PO here, AP included)
// ---------------------------------------------------------------------------
/** The PO's PDF (packing: the copy without prices; the priced copy for those who see its money here: canSeePrices, or AP for their companies). */
export async function getRepositoryPoPdf(auth: AuthContext, poId: string, packing: boolean) {
  const [scope, apCompanies] = await Promise.all([repositoryPoWhere(auth), apMoneyCompanies(auth)]);
  return getPoPdf(auth, poId, packing, scope, (po) => seesRepositoryPrices(auth, apCompanies, po));
}

/** The PDF of a BOL that moved a PO this person sees in the repository. */
export async function getRepositoryBolPdf(auth: AuthContext, poId: string, bolId: string) {
  const po = await db.purchaseOrder.findFirst({ where: { AND: [{ id: poId }, await repositoryPoWhere(auth)] }, select: { directBolId: true, lines: { select: { id: true } } } });
  if (!po) throw notFound('PO');
  const legs = await bolLinesForPoLines(
    po.lines.map((l) => l.id),
    po.directBolId ? [po.directBolId] : [],
  );
  if (!legs.some((b) => b.bol.id === bolId)) throw notFound('BOL');
  return bolPdfFor(bolId);
}

// ---------------------------------------------------------------------------
// "Missing invoice": ask the vendor for it
// ---------------------------------------------------------------------------
export async function requestMissingInvoice(auth: AuthContext, poId: string, input: MissingInvoiceInput = {}): Promise<MissingInvoiceResult> {
  if (!canRequest(auth)) throw forbidden('Asking a vendor for an invoice is for procurement and AP.');
  const po = await db.purchaseOrder.findFirst({ where: { AND: [{ id: poId }, await repositoryPoWhere(auth)] }, select: { ...candidateSelect, organizationId: true, supplierContactId: true, company: { select: { name: true } }, vendor: { select: { name: true, contactId: true } } } });
  if (!po) throw notFound('PO');
  if (po.status !== 'ISSUED' && po.status !== 'CLOSED') throw conflict('Only committed POs can be invoiced — this one hasn’t been issued (or was cancelled).');
  const [facts] = await factsFor(auth, [po]);
  if (facts!.fullyInvoiced) throw conflict('This PO is already invoiced in full (counting invoices still in approval).');
  if (!facts!.missing) throw conflict('Nothing has arrived on this PO yet and its ETA hasn’t passed, so there’s no invoice to ask for yet.');
  // One request at a time: one waiting for review, or one sent in the last day, is enough. Checked and sent while
  // holding this PO's "invoice request" lock, so two people pressing it together (or one pressing twice) queue
  // here and the second sees the first one's email.
  const { r, contact } = await withNamedLock(`invoice-request:${po.id}`, async () => {
    const since = new Date(Date.now() - REQUEST_GAP_HOURS * 3_600_000);
    const earlier = await db.emailOutbox.findFirst({
      where: {
        relatedType: 'purchase_order',
        relatedId: po.id,
        templateKey: REQUEST_TEMPLATE,
        // A request held for review and sent later counts from when it went (sentAt), not when it was held.
        OR: [{ status: 'REVIEW' }, { status: { in: ['QUEUED', 'SENT'] }, OR: [{ createdAt: { gte: since } }, { sentAt: { gte: since } }] }],
      },
      orderBy: { createdAt: 'desc' },
      select: { status: true, createdAt: true, to: true },
    });
    if (earlier?.status === 'REVIEW') throw conflict('A request for this invoice is already waiting in Emails to review. Send it from there.');
    if (earlier) throw conflict(`The vendor was asked for this invoice ${earlier.to.length ? `(${earlier.to.join(', ')}) ` : ''}less than a day ago. Give them a day before asking again.`);
    const contact = await supplierInvoiceContactFor(po);
    const r = await sendTemplated({
      organizationId: po.organizationId,
      companyId: po.companyId,
      key: REQUEST_TEMPLATE,
      vars: {
        poNumber: displayPoNumber(po.poNumber),
        target: targetLabel(po),
        // An unpriced PO has no amount to quote.
        amount: facts!.subtotal > 0 ? `${formatCad(facts!.totals.total)} (including tax)` : 'the material on this order',
        vendorName: po.vendor.name,
        vendorContact: contact?.name ?? po.vendor.name,
        note: input.note ?? '',
        senderName: auth.name,
        companyName: po.company.name,
        link: appLink(`/purchase-orders/view/?id=${po.id}`),
      },
      to: contact ? [contact.email] : [],
      // No address anywhere: hold it so someone can add one and send it.
      forceReview: !contact,
      fromName: viaName(auth.name),
      replyTo: auth.email,
      relatedType: 'purchase_order',
      relatedId: po.id,
    });
    return { r, contact };
  });
  await audit(db, auth, 'po.invoice_request', 'PurchaseOrder', po.id, null, { to: contact?.email ?? null, via: contact?.via ?? null, state: r.state, note: input.note ?? null });
  const message =
    r.state === 'SENT'
      ? `Invoice requested from ${contact!.email}.`
      : r.state === 'HELD' && !contact
        ? `No email address on file for ${po.vendor.name} (no accounts contact, PO supplier contact or vendor contact with an email). The request is waiting in Emails to review — add the address there and send it, or add it in Contacts.`
        : r.state === 'HELD'
          ? `The request to ${contact!.email} is waiting in Emails to review (the template is set to review first).`
          : r.state === 'FAILED'
            ? `The email to ${contact?.email ?? 'the vendor'} didn’t go out. Try again, or check Emails to review.`
            : 'Nothing was sent.';
  if (r.state === 'SKIPPED') throw badRequest(message);
  return { state: r.state, to: contact?.email ?? null, message };
}
