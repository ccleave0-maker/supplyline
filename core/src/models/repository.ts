import { z } from 'zod';
import { idSchema } from './common';
import type { ApStatus } from './accounting';
import type { PoStatus, PoTotals } from './purchasing';
import type { BolStatus } from './shipping';

// ---------------------------------------------------------------------------
// Order & invoice repository: one row per purchase order, with the order lists it
// came from, its invoices, its BOLs / delivery paperwork, and who to email.
// Company-wide, or for one job.
// ---------------------------------------------------------------------------

/** Where the PO stands with its invoices. */
export const INVOICE_STATES = ['NONE', 'MISSING', 'IN_APPROVAL', 'APPROVED', 'REJECTED', 'FULL'] as const;
export type InvoiceState = (typeof INVOICE_STATES)[number];
export const INVOICE_STATE_LABELS: Record<InvoiceState, string> = {
  NONE: 'No invoice',
  MISSING: 'Missing invoice',
  IN_APPROVAL: 'Invoice in approval',
  APPROVED: 'Approved (part invoiced)',
  REJECTED: 'Invoice rejected',
  FULL: 'Fully invoiced',
};

export const REPOSITORY_SORTS = ['poNumber', 'orderedDate', 'vendor', 'job', 'costCode', 'category', 'total', 'eta', 'invoiceState'] as const;
export type RepositorySort = (typeof REPOSITORY_SORTS)[number];
export const REPOSITORY_SORT_LABELS: Record<RepositorySort, string> = {
  poNumber: 'PO #',
  orderedDate: 'Ordered date',
  vendor: 'Vendor',
  job: 'Job / unit',
  costCode: 'Cost code',
  category: 'Category',
  total: 'Total',
  eta: 'ETA to site',
  invoiceState: 'Invoice state',
};

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional()
  .or(z.literal('').transform(() => undefined));
/** A list given as an array or "A,B" (from the URL). */
const csvList = (v: unknown) => (v == null || v === '' ? undefined : (Array.isArray(v) ? v : String(v).split(',')).map((x) => String(x).trim()).filter(Boolean));

/** Filters, sort and page (also read from the URL query string). */
export const repositoryQuery = z.object({
  siteId: idSchema.optional(),
  companyId: idSchema.optional(),
  vendor: z.string().trim().max(200).optional(),
  status: z.preprocess(csvList, z.array(z.enum(['DRAFT', 'PENDING_APPROVAL', 'ISSUED', 'CLOSED', 'CANCELLED'])).optional()),
  invoiceState: z.enum(INVOICE_STATES).optional(),
  costCode: z.string().trim().max(40).optional(),
  category: z.string().trim().max(80).optional(),
  from: day,
  to: day,
  q: z.string().trim().max(200).optional(),
  sort: z.enum(REPOSITORY_SORTS).default('orderedDate'),
  dir: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(5000).default(25),
});
/** What the apps send (all optional). */
export interface RepositoryQuery {
  siteId?: string;
  companyId?: string;
  vendor?: string;
  status?: PoStatus[];
  invoiceState?: InvoiceState;
  costCode?: string;
  category?: string;
  from?: string;
  to?: string;
  q?: string;
  sort?: RepositorySort;
  dir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface RepositoryOrderList {
  id: string;
  /** "JOB#2249 LIST#3" */
  label: string;
  /** Made from this PO (lines typed straight onto it) */
  madeFromPo: boolean;
}

export interface RepositoryInvoice {
  id: string;
  kind: 'INVOICE' | 'CREDIT';
  invoiceNumber: string | null;
  invoiceDate: string | null;
  /** Before tax; credits negative. null when you can't see prices. */
  amount: number | null;
  status: ApStatus;
  rejectedReason: string | null;
  rejectedAt: string | null;
  /** When the rejection letter went to the vendor (null: not sent yet) */
  rejectionSentAt: string | null;
  rejectionSentTo: string | null;
  /** Signed link to the invoice copy (null when you may not see the invoice's prices) */
  fileUrl: string | null;
}

export interface RepositoryBol {
  id: string;
  /** "BOL #12" / "Draft BOL" */
  label: string;
  companyName: string;
  status: BolStatus;
  pickupDate: string | null;
  deliveryDate: string | null;
  /** Delivers to this PO's job (the last leg) */
  toSite: boolean;
  /** Signed link to the issued BOL copy; null → open it through the repository (api.repository.bolPdf) */
  fileUrl: string | null;
  /** You may open the BOL's own page */
  canOpen: boolean;
}

export interface RepositoryPaperwork {
  /** Yard receipt (supplier delivery) */
  receiptId: string;
  receivedAt: string;
  yardName: string;
  files: { id: string; fileName: string; url: string; kind: 'PHOTO' | 'REPORT' }[];
}

export interface RepositoryRow {
  id: string;
  poNumber: string;
  /** displayPoNumber (the "no number yet" note while it waits) */
  poLabel: string;
  companyId: string;
  companyName: string;
  status: PoStatus;
  siteId: string | null;
  /** "JOB#2249 Job A" or "Unit EX-101 · 320 excavator" */
  target: string;
  equipmentId: string | null;
  orderedDate: string | null;
  /** Arrived at a yard or delivered to site (yard receipts, and site receipts of loads picked up at the vendor) */
  received: 'NONE' | 'PART' | 'FULL';
  orderLists: RepositoryOrderList[];
  vendorName: string;
  vendorContact: string | null;
  /** Every address that matters: PO supplier contact, vendor contact, the vendor's accounts contact */
  emails: { email: string; who: string }[];
  shipTo: string | null;
  eta: string | null;
  etaFrom: 'BOL' | 'LINE' | 'PO' | null;
  overdue: boolean;
  /**
   * null when you can't see prices. invoiced: approved / paid invoices on the PO (before tax);
   * invoicedAgainstLines and openCommitment use the PM view's rule (invoices on the PO not matched
   * line by line are taken off what's still open on its lines), so a PO invoiced in full has nothing open.
   */
  money: { totals: PoTotals; committed: number; invoiced: number; invoicedAgainstLines: number; openCommitment: number } | null;
  costCodes: string[];
  category: string;
  invoiceState: InvoiceState;
  missingInvoice: boolean;
  invoices: RepositoryInvoice[];
  bols: RepositoryBol[];
  paperwork: RepositoryPaperwork[];
  /** Last "invoice requested" email (Missing invoice button) that was sent, is going or waits in Emails to review */
  invoiceRequestedAt: string | null;
  invoiceRequestHeld: boolean;
  /** The latest request didn't go out (the send failed): ask again */
  invoiceRequestFailedAt: string | null;
  /** You may open the PO's own page (otherwise only its copy, through the repository) */
  canOpenPo: boolean;
  canRequestInvoice: boolean;
  showPrices: boolean;
}

export interface UnmatchedInvoice {
  id: string;
  companyName: string;
  vendorName: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  poNumberText: string | null;
  status: ApStatus;
  amount: number | null;
  fileUrl: string | null;
}

export interface RepositoryResult {
  rows: RepositoryRow[];
  total: number;
  page: number;
  pageSize: number;
  /** More POs matched than the repository looks at in one go (narrow the filters) */
  truncated: boolean;
  /** Choices for the filters */
  options: { vendors: string[]; costCodes: string[]; categories: string[] };
  /** This person may press "Missing invoice" */
  canRequestInvoices: boolean;
}

/** Columns people can choose (the money ones only show for people allowed to see prices). */
export const REPOSITORY_COLUMNS = [
  { key: 'poNumber', label: 'PO #', always: true },
  { key: 'company', label: 'Company' },
  { key: 'target', label: 'Job / unit' },
  { key: 'status', label: 'Status' },
  { key: 'orderedDate', label: 'Ordered' },
  { key: 'received', label: 'Arrived (yard or site)' },
  { key: 'orderLists', label: 'Order list(s)' },
  { key: 'vendor', label: 'Vendor' },
  { key: 'vendorContact', label: 'Vendor contact' },
  { key: 'emails', label: 'Email addresses' },
  { key: 'shipTo', label: 'Ship to' },
  { key: 'eta', label: 'ETA to site' },
  { key: 'total', label: 'PO total', money: true },
  { key: 'invoiced', label: 'Invoiced (approved)', money: true },
  { key: 'openCommitment', label: 'Open commitment', money: true },
  { key: 'costCodes', label: 'Cost code(s)' },
  { key: 'category', label: 'Category' },
  { key: 'invoiceState', label: 'Invoice state' },
  { key: 'invoices', label: 'Invoices' },
  { key: 'bols', label: 'BOLs & paperwork' },
] as const satisfies readonly { key: string; label: string; money?: boolean; always?: boolean }[];
export type RepositoryColumnKey = (typeof REPOSITORY_COLUMNS)[number]['key'];
export const DEFAULT_REPOSITORY_COLUMNS: RepositoryColumnKey[] = ['poNumber', 'target', 'status', 'orderedDate', 'orderLists', 'vendor', 'eta', 'total', 'invoiced', 'costCodes', 'invoiceState', 'invoices', 'bols'];

export const missingInvoiceInput = z.object({ note: z.string().trim().max(1000).nullable().optional() });
export type MissingInvoiceInput = z.infer<typeof missingInvoiceInput>;
export interface MissingInvoiceResult {
  state: 'SENT' | 'HELD' | 'FAILED' | 'SKIPPED';
  to: string | null;
  message: string;
}

// ---------------------------------------------------------------------------
// PM view: "Job costs & materials"
// ---------------------------------------------------------------------------
export interface JobMaterialLine {
  poId: string;
  poNumber: string;
  poLabel: string;
  vendorName: string;
  poLineId: string;
  lineNo: number;
  description: string;
  uom: string;
  ordered: number;
  received: number;
  /** On BOLs that have left and aren't received yet */
  onTheWay: number;
  outstanding: number;
  eta: string | null;
  overdue: boolean;
  costCode: string | null;
  orderId: string | null;
  orderLabel: string | null;
}

export interface JobCostRow {
  costCode: string;
  description: string | null;
  category: string | null;
  budget: number;
  /** Issued / complete PO lines (before tax) */
  committed: number;
  /** Approved / paid invoices drawn against those PO lines: matched to the line, or on the PO but not matched line by line (taken off what's still open on its lines first). Credits negative. */
  invoicedAgainstCommitments: number;
  /** Committed − invoiced against it (per line, never below zero) */
  openCommitment: number;
  /** Approved / paid invoices on the job not drawn against one of its committed POs */
  otherCosts: number;
  /** Budget − (invoiced against commitments + open commitment + other costs) */
  remaining: number;
  over: boolean;
}

export interface JobPoMoneyRow {
  poId: string;
  poNumber: string;
  poLabel: string;
  vendorName: string;
  status: PoStatus;
  committed: number;
  invoicedAgainstCommitments: number;
  openCommitment: number;
  orderLists: RepositoryOrderList[];
}

export interface JobCostsView {
  site: { id: string; label: string; companyId: string | null; companyName: string | null; projectManagerName: string | null };
  showPrices: boolean;
  onOrder: JobMaterialLine[];
  onTheWay: { id: string; label: string; status: BolStatus; deliveryDate: string | null; lines: number; fileUrl: string | null }[];
  received: JobMaterialLine[];
  overdue: JobMaterialLine[];
  /** null when you can't see prices */
  byCostCode: JobCostRow[] | null;
  byPo: JobPoMoneyRow[] | null;
  totals: Omit<JobCostRow, 'costCode' | 'description' | 'category' | 'over'> | null;
}

export interface MyJob {
  id: string;
  label: string;
  companyName: string | null;
  /** Issued POs with material still to arrive */
  openPos: number;
  /** PO lines still to arrive whose ETA to site has passed (as on the job's "Job costs & materials") */
  overdue: number;
}

export const costCodeUpdateInput = z.object({
  description: z.string().trim().max(200).nullable().optional(),
  category: z.string().trim().max(80).nullable().optional(),
});
export type CostCodeUpdateInput = z.infer<typeof costCodeUpdateInput>;
