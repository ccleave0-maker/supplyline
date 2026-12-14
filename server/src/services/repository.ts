// The order & invoice repository: one row per purchase order (drafts to complete), with the
// order lists it came from, its invoices, the BOLs and delivery paperwork that moved it, who to
// email, ship-to and ETA — company-wide or for one job. Plus the "Missing invoice" request.
//
// Built in two steps so a big company stays quick: a narrow pass over every matching PO (for the
// worked-out filters and sorts: invoice state, cost code, category, total, ETA), then the full
// detail for just the page on screen.

import {
  categoriesOf,
  categoryFor,
  displayPoNumber,
  effectiveCostCode,
  etaToSite,
  fullyInvoiced,
  invoiceStateOf,
  isMissingInvoice,
  signedAmount,
  formatListLabel,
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
  type RepositoryOrderList,
  type RepositoryResult,
  type RepositoryRow,
  type UnmatchedInvoice,
} from '@supplyline/core/models';
import { can } from '@supplyline/core/permissions';
import type { z } from 'zod';
import type { Prisma } from '../generated/prisma/client';
import { audit } from '../lib/audit';
import type { AuthContext } from '../lib/auth';
import { db } from '../lib/db';
import { env } from '../lib/env';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { viaName } from '../integrations/email';
import { accessibleCompanyIds } from './access';
import { jobGuard } from './accounting';
import { apInvoiceWhere } from './ap';
import { bolLabel } from './bols';
import { fileUrl } from './files';
import { sendTemplated } from './mail';
import { arrivedByPoLine, bolLinesForPoLines, invoicedAgainstPoLines, poLineMoney, yardReceivedByPoLine, type PoBolLine } from './po-facts';
import { destinationsOf } from './po-bol';
import { apContactsOf, canSeePrices, poWhere, supplierInvoiceContactFor, targetLabel, totalsOf, vendorApContact } from './purchasing';
import { todayLocal } from './project';

type Query = z.output<typeof repositoryQuery>;

const n = (d: { toString(): string } | null | undefined) => (d == null ? 0 : Number(d));
const cents = (x: number) => Math.round(x * 100) / 100;
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const toDate = (v: string) => new Date(`${v}T00:00:00Z`);
const money = (x: number) => x.toLocaleString('en-CA', { style: 'currency', currency: 'CAD' });
const appLink = (path: string) => `${env().APP_URL.replace(/\/$/, '')}${path}`;
/** The most POs looked at in one go (beyond that, narrow the filters). */
const CANDIDATE_CAP = 5000;
const REQUEST_TEMPLATE = 'AP_MISSING_INVOICE';

/** An invoice's amount before tax (the subtotal, else total less taxes, else the total). */
const invoiceAmount = (i: { subtotal: unknown; total: unknown; gst: unknown; pst: unknown }) =>
  i.subtotal != null ? n(i.subtotal as never) : i.total != null ? n(i.total as never) - n(i.gst as never) - n(i.pst as never) : 0;

// ---------------------------------------------------------------------------
// Who sees what
// ---------------------------------------------------------------------------
/** POs in the repository: those this person may see (poWhere), plus their companies' for AP. */
export async function repositoryPoWhere(auth: AuthContext): Promise<Prisma.PurchaseOrderWhereInput> {
  const or: Prisma.PurchaseOrderWhereInput[] = [await poWhere(auth)];
  if (can(auth, 'ap:work')) or.push({ organizationId: auth.orgId, companyId: { in: await accessibleCompanyIds(auth) } });
  return { OR: or };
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

async function factsFor(auth: AuthContext, pos: Candidate[]): Promise<Facts[]> {
  if (!pos.length) return [];
  const today = todayLocal();
  const lineIds = pos.flatMap((p) => p.lines.map((l) => l.id));
  const companyIds = [...new Set(pos.map((p) => p.companyId))];
  const allCodes = [...new Set(pos.flatMap((p) => p.lines.map((l) => effectiveCostCode(l.costCode, l.orderLine?.costCode)).filter((c): c is string => !!c)))];
  const [companies, codes, yardReceived, bolLines, invoicedLines] = await Promise.all([
    db.company.findMany({ where: { id: { in: companyIds } }, select: { id: true, settings: true } }),
    allCodes.length ? db.costCode.findMany({ where: { companyId: { in: companyIds }, code: { in: allCodes } }, select: { companyId: true, siteId: true, code: true, category: true } }) : [],
    yardReceivedByPoLine(lineIds),
    bolLinesForPoLines(
      lineIds,
      pos.map((p) => p.directBolId).filter((x): x is string => !!x),
    ),
    invoicedAgainstPoLines(lineIds),
  ]);
  const arrived = arrivedByPoLine(yardReceived, bolLines);
  const linesByPo = new Map<string, PoBolLine[]>();
  const lineToPo = new Map(pos.flatMap((p) => p.lines.map((l) => [l.id, p.id] as const)));
  for (const b of bolLines) {
    const poId = lineToPo.get(b.poLineId);
    if (poId) linesByPo.set(poId, [...(linesByPo.get(poId) ?? []), b]);
  }
  return pos.map((po) => {
    const company = companies.find((c) => c.id === po.companyId);
    const showPrices = canSeePrices(auth, { company: { settings: company?.settings ?? null }, site: po.site });
    const totals = totalsOf({ ...po, lines: po.lines });
    const money = po.lines.map((l) => poLineMoney(l, po.status, invoicedLines));
    const committed = cents(money.reduce((t, m) => t + m.committed, 0));
    const invoices = po.apInvoices.map((i) => ({ kind: i.kind, status: i.status, amount: invoiceAmount(i) }));
    const invoiced = cents(invoices.filter((i) => (INVOICED_STATUSES as readonly string[]).includes(i.status)).reduce((t, i) => t + signedAmount(i.kind, i.amount), 0));
    const lineCodes = [...new Set(po.lines.map((l) => effectiveCostCode(l.costCode, l.orderLine?.costCode)).filter((c): c is string => !!c))].sort();
    const categoryOf = (code: string) => {
      const mine = codes.filter((c) => c.companyId === po.companyId && c.code.toLowerCase() === code.toLowerCase());
      return (mine.find((c) => c.siteId && c.siteId === po.siteId) ?? mine.find((c) => !c.siteId))?.category ?? null;
    };
    const got = po.lines.map((l) => [arrived.get(l.id) ?? 0, n(l.qty)] as const);
    const received = !po.lines.length ? 'NONE' : got.every(([r, q]) => r >= q - 1e-6) ? 'FULL' : got.some(([r]) => r > 0) ? 'PART' : 'NONE';
    const legs = linesByPo.get(po.id) ?? [];
    const { eta, from } = etaToSite({
      drops: legs.map((b) => ({ plannedDate: b.drop.plannedDate, toSite: !!po.siteId && b.drop.siteId === po.siteId, done: b.drop.done })),
      lineEtas: po.lines.map((l) => day(l.vendorEta)),
      expectedDate: day(po.expectedDate),
    });
    const somethingArrived = got.some(([r]) => r > 0) || legs.some((b) => b.received > 0);
    const full = fullyInvoiced({ status: po.status, subtotal: totals.subtotal, invoices });
    const missing = isMissingInvoice({ status: po.status, somethingArrived, eta, today, fullyInvoiced: full });
    return {
      po,
      showPrices,
      subtotal: totals.subtotal,
      totals,
      committed,
      invoiced,
      invoicedAgainstLines: cents(money.reduce((t, m) => t + m.invoiced, 0)),
      openCommitment: cents(money.reduce((t, m) => t + m.open, 0)),
      costCodes: lineCodes,
      category: categoryFor({ equipment: !!po.equipmentId, codes: lineCodes, categoryOf }),
      received,
      eta,
      etaFrom: from,
      overdue: po.status === 'ISSUED' && !!eta && eta < today && received !== 'FULL',
      fullyInvoiced: full,
      missing,
      invoiceState: invoiceStateOf({ fullyInvoiced: full, missing, invoices: po.apInvoices }),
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
  const pos = await db.purchaseOrder.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      organizationId: true,
      deliverToYardId: true,
      shipToLocationId: true,
      shipToText: true,
      siteId: true,
      supplierContactId: true,
      company: { select: { name: true } },
      vendor: { select: { name: true, contactId: true, contact: { select: { name: true, email: true } } } },
      orderForm: { select: { id: true, listNo: true, site: { select: { jobNumber: true } } } },
      lines: { select: { orderLine: { select: { orderForm: { select: { id: true, listNo: true, site: { select: { jobNumber: true } } } } } } } },
      apInvoices: {
        orderBy: [{ invoiceDate: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, kind: true, invoiceNumber: true, invoiceDate: true, subtotal: true, total: true, gst: true, pst: true, status: true, rejectedReason: true, rejectedAt: true, rejectionSentAt: true, rejectionSentTo: true, fileId: true },
      },
      yardReceipts: { orderBy: { receivedAt: 'asc' }, select: { id: true, receivedAt: true, reportFileId: true, yard: { select: { name: true } }, photos: { where: { deletedAt: null }, select: { id: true, fileName: true } } } },
    },
  });
  const orgIds = [...new Set(pos.map((p) => p.organizationId))];
  const contactIds = [...new Set(pos.map((p) => p.supplierContactId).filter((x): x is string => !!x))];
  const bolCompanyIds = [...new Set(facts.flatMap((f) => f.bolLines.map((b) => b.bol.companyId)))];
  const [apContacts, suppliers, requests, bolCompanies, destinations] = await Promise.all([
    orgIds.length === 1 ? apContactsOf(orgIds[0]!) : db.contact.findMany({ where: { organizationId: { in: orgIds }, active: true, isApContact: true }, select: { id: true, name: true, businessName: true, email: true } }),
    contactIds.length ? db.contact.findMany({ where: { id: { in: contactIds } }, select: { id: true, name: true, email: true } }) : [],
    db.emailOutbox.findMany({ where: { relatedType: 'purchase_order', relatedId: { in: ids }, templateKey: REQUEST_TEMPLATE, status: { not: 'DISCARDED' } }, orderBy: { createdAt: 'desc' }, select: { relatedId: true, createdAt: true, status: true } }),
    bolCompanyIds.length ? db.company.findMany({ where: { id: { in: bolCompanyIds } }, select: { id: true, name: true } }) : [],
    destinationsOf(pos),
  ]);
  const mayRequest = canRequest(auth);
  return facts.map((f) => {
    const po = pos.find((p) => p.id === f.po.id)!;
    const show = f.showPrices;
    // Order lists: every list its lines came from, and a list made from the PO.
    const lists = new Map<string, RepositoryOrderList>();
    for (const l of po.lines) {
      const of = l.orderLine?.orderForm;
      if (of && !lists.has(of.id)) lists.set(of.id, { id: of.id, label: formatListLabel(of.site.jobNumber, of.listNo), madeFromPo: of.id === po.orderForm?.id });
    }
    if (po.orderForm && !lists.has(po.orderForm.id)) lists.set(po.orderForm.id, { id: po.orderForm.id, label: formatListLabel(po.orderForm.site.jobNumber, po.orderForm.listNo), madeFromPo: true });
    // Every address that matters, each once.
    const emails: RepositoryRow['emails'] = [];
    const addEmail = (email: string | null | undefined, who: string) => {
      if (email && !emails.some((e) => e.email.toLowerCase() === email.toLowerCase())) emails.push({ email, who });
    };
    const supplier = suppliers.find((c) => c.id === po.supplierContactId);
    const ap = vendorApContact(apContacts, po.vendor);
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
        companyName: bolCompanies.find((c) => c.id === b.bol.companyId)?.name ?? '',
        status: b.bol.status as RepositoryBol['status'],
        pickupDate: had?.pickupDate ?? b.pickupDate,
        deliveryDate: [had?.deliveryDate, b.drop.plannedDate].filter((x): x is string => !!x).sort().at(-1) ?? null,
        toSite: (had?.toSite ?? false) || toSite,
        fileUrl: fileUrl(b.bol.pdfFileId),
      });
    }
    const dest = destinations.get(po.id);
    const req = requests.find((r) => r.relatedId === po.id);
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
      orderLists: [...lists.values()].sort((a, b) => collator.compare(a.label, b.label)),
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
        amount: show ? cents(signedAmount(i.kind, invoiceAmount(i))) : null,
        status: i.status,
        rejectedReason: i.rejectedReason,
        rejectedAt: i.rejectedAt?.toISOString() ?? null,
        rejectionSentAt: i.rejectionSentAt?.toISOString() ?? null,
        rejectionSentTo: i.rejectionSentTo,
        fileUrl: fileUrl(i.fileId),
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
      canRequestInvoice: mayRequest && f.missing,
      showPrices: show,
    } satisfies RepositoryRow;
  });
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------
export async function listRepository(auth: AuthContext, input: unknown): Promise<RepositoryResult> {
  const f = repositoryQuery.parse(input ?? {});
  await guard(auth, f.siteId);
  const found = await db.purchaseOrder.findMany({ where: await baseWhere(auth, f), select: candidateSelect, orderBy: [{ createdAt: 'desc' }], take: CANDIDATE_CAP + 1 });
  const truncated = found.length > CANDIDATE_CAP;
  const facts = await factsFor(auth, found.slice(0, CANDIDATE_CAP));
  const options = {
    vendors: [...new Set(facts.map((x) => x.po.vendor.name))].sort(collator.compare),
    costCodes: [...new Set(facts.flatMap((x) => x.costCodes))].sort(collator.compare),
    categories: [...new Set(facts.flatMap((x) => categoriesOf(x.category)))].sort(collator.compare),
  };
  const matched = facts.filter((x) => matchesComputed(f, x)).sort(sorter(f));
  const start = (f.page - 1) * f.pageSize;
  return {
    rows: await detailRows(auth, matched.slice(start, start + f.pageSize)),
    total: matched.length,
    page: f.page,
    pageSize: f.pageSize,
    truncated,
    options,
    canRequestInvoices: canRequest(auth),
  };
}

/** Invoices with no PO (company-wide view only). */
export async function listUnmatchedInvoices(auth: AuthContext, f: { companyId?: string; q?: string }): Promise<UnmatchedInvoice[]> {
  await guard(auth, undefined);
  const or: Prisma.ApInvoiceWhereInput[] = [await apInvoiceWhere(auth)];
  if (can(auth, 'po:view')) or.push({ organizationId: auth.orgId, companyId: { in: await accessibleCompanyIds(auth) } });
  const q = f.q?.trim();
  const rows = await db.apInvoice.findMany({
    where: {
      AND: [
        { OR: or },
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
  const companies = await db.company.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.companyId))] } }, select: { id: true, name: true, settings: true } });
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
      amount: canSeePrices(auth, { company, site: r.site }) ? cents(signedAmount(r.kind, invoiceAmount(r))) : null,
      fileUrl: fileUrl(r.fileId),
    };
  });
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
  const contact = await supplierInvoiceContactFor(po);
  const r = await sendTemplated({
    organizationId: po.organizationId,
    companyId: po.companyId,
    key: REQUEST_TEMPLATE,
    vars: {
      poNumber: displayPoNumber(po.poNumber),
      target: targetLabel(po),
      amount: `${money(facts!.totals.total)} (including tax)`,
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
