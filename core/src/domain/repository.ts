// Rules for the order & invoice repository and the PM view (pure, shared by the
// server and the apps so both say the same thing).

import type { InvoiceState } from '../models/repository';

export const UNCATEGORISED = 'Uncategorised';
export const EQUIPMENT_CATEGORY = 'Equipment';
export const UNCODED = 'Uncoded';

/** The PO line's cost code: its own, else the order-list line's. */
export const effectiveCostCode = (poLineCode: string | null | undefined, orderLineCode: string | null | undefined): string | null => poLineCode || orderLineCode || null;

/**
 * A PO's category, from its cost codes' categories: equipment POs are "Equipment"; codes with no
 * category (or no codes) are "Uncategorised". Several categories are listed A–Z ("Concrete, Rebar").
 */
export function categoryFor(opts: { equipment: boolean; codes: string[]; categoryOf: (code: string) => string | null | undefined }): string {
  if (opts.equipment) return EQUIPMENT_CATEGORY;
  const cats = [...new Set(opts.codes.map((c) => opts.categoryOf(c)?.trim()).filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b));
  return cats.length ? cats.join(', ') : UNCATEGORISED;
}

/** A row's categories one by one (for the category filter). */
export const categoriesOf = (category: string) => category.split(', ').filter(Boolean);

/** Invoice money with the right sign: credits count against what was invoiced. */
export const signedAmount = (kind: string, amount: number) => (kind === 'CREDIT' ? -Math.abs(amount) : amount);

/** Statuses that count as invoiced (money owed / paid). */
export const INVOICED_STATUSES = ['APPROVED', 'PAID'] as const;
/** Still being worked on by AP (received, needs review, in approval, on hold). */
export const IN_PROGRESS_INVOICE_STATUSES = ['RECEIVED', 'NEEDS_REVIEW', 'IN_APPROVAL', 'ON_HOLD'] as const;
/** Not counted at all: sent back, or replaced by a revised invoice / credit. */
export const DEAD_INVOICE_STATUSES = ['REJECTED', 'REPLACED'] as const;

const cents = (x: number) => Math.round(x * 100) / 100;

/**
 * Is the PO invoiced in full by invoices that weren't rejected? By amount when it's priced
 * (before tax, credits negative); an unpriced PO counts once it has any live invoice.
 * A Complete PO (closed when invoiced in full) always counts.
 */
export function fullyInvoiced(opts: { status: string; subtotal: number; invoices: { kind: string; status: string; amount: number }[] }): boolean {
  if (opts.status === 'CLOSED') return true;
  const live = opts.invoices.filter((i) => !(DEAD_INVOICE_STATUSES as readonly string[]).includes(i.status));
  if (opts.subtotal <= 0) return live.some((i) => i.kind !== 'CREDIT');
  return cents(live.reduce((t, i) => t + signedAmount(i.kind, i.amount), 0)) >= cents(opts.subtotal) - 0.01;
}

/**
 * A PO is missing an invoice when it's committed or complete, something has arrived (yard receipt,
 * site receipt or BOL delivery) or its ETA has passed, and it isn't invoiced in full by invoices
 * that weren't rejected.
 */
export function isMissingInvoice(opts: { status: string; somethingArrived: boolean; eta: string | null; today: string; fullyInvoiced: boolean }): boolean {
  if (opts.status !== 'ISSUED' && opts.status !== 'CLOSED') return false;
  if (opts.fullyInvoiced) return false;
  return opts.somethingArrived || (!!opts.eta && opts.eta < opts.today);
}

/** Where the PO stands with its invoices (one state per row; "missing" is worked out by isMissingInvoice). */
export function invoiceStateOf(opts: { fullyInvoiced: boolean; missing: boolean; invoices: { status: string }[] }): InvoiceState {
  const live = opts.invoices.filter((i) => !(DEAD_INVOICE_STATUSES as readonly string[]).includes(i.status));
  const inProgress = live.some((i) => (IN_PROGRESS_INVOICE_STATUSES as readonly string[]).includes(i.status));
  // "Fully invoiced" once nothing is still waiting on AP.
  if (opts.fullyInvoiced && !inProgress) return 'FULL';
  if (inProgress) return 'IN_APPROVAL';
  if (live.length) return opts.missing ? 'MISSING' : 'APPROVED';
  if (opts.invoices.some((i) => i.status === 'REJECTED')) return 'REJECTED';
  return opts.missing ? 'MISSING' : 'NONE';
}

/** Order for sorting by invoice state: what needs chasing first. */
export const INVOICE_STATE_ORDER: Record<InvoiceState, number> = { MISSING: 0, REJECTED: 1, IN_APPROVAL: 2, NONE: 3, APPROVED: 4, FULL: 5 };

/**
 * ETA to site: the planned delivery date of the BOLs bringing it to the job (the last one still
 * to come, else the last one), else the earliest line ETA from the vendor, else the PO's expected date.
 */
export function etaToSite(opts: {
  drops: { plannedDate: string | null; toSite: boolean; done: boolean }[];
  lineEtas: (string | null)[];
  expectedDate: string | null;
}): { eta: string | null; from: 'BOL' | 'LINE' | 'PO' | null } {
  const dated = opts.drops.filter((d) => d.plannedDate);
  const pool = dated.some((d) => d.toSite) ? dated.filter((d) => d.toSite) : dated;
  const open = pool.filter((d) => !d.done);
  const pick = (open.length ? open : pool).map((d) => d.plannedDate!).sort().at(-1);
  if (pick) return { eta: pick, from: 'BOL' };
  const line = opts.lineEtas.filter((x): x is string => !!x).sort()[0];
  if (line) return { eta: line, from: 'LINE' };
  return opts.expectedDate ? { eta: opts.expectedDate, from: 'PO' } : { eta: null, from: null };
}

/** Open commitment on one PO line: what's committed less what's been invoiced against it (never below zero). */
export const openCommitment = (committed: number, invoiced: number) => cents(Math.max(0, committed - invoiced));
