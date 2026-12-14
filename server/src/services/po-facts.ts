// Facts about purchase-order lines that the order & invoice repository and the PM view
// ("Job costs & materials") share, so both always give the same numbers:
//  - what's been invoiced against each PO line (the one rule for it),
//  - what's arrived (yard receipts, deliveries from the vendor),
//  - the BOLs that carried it, following material through yards (multi-leg moves),
//  - the order lists a PO came from.
// Narrow selects only: these run for many POs at once. Long id lists are queried in chunks so a
// big company never goes past Postgres's limit on values in one statement.

import { cents, formatListLabel, openCommitment, signedAmount, INVOICED_STATUSES } from '@supplyline/core/domain';
import type { RepositoryOrderList } from '@supplyline/core/models';
import { db } from '../lib/db';

type Dec = { toString(): string } | null | undefined;

/** A Prisma decimal (or null) as a number (null → 0). */
export const num = (d: Dec) => (d == null ? 0 : Number(d));
/** A date as YYYY-MM-DD (null stays null). */
export const isoDay = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

/** An invoice's amount before tax: the subtotal, else the total less taxes (0 with neither). */
export const invoiceNet = (i: { subtotal: Dec; total: Dec; gst: Dec; pst: Dec }) => (i.subtotal != null ? num(i.subtotal) : i.total != null ? num(i.total) - num(i.gst) - num(i.pst) : 0);
/** An invoice line's amount: its amount, else qty × unit price. */
export const invoiceLineAmount = (l: { amount: Dec; qty: Dec; unitPrice: Dec }) => (l.amount != null ? num(l.amount) : num(l.qty) * num(l.unitPrice));

/** Ids per query (several lists of this size in one statement stay well under the limit on values). */
const CHUNK = 4000;
/** Runs `fn` over `ids` a chunk at a time and joins the results. */
export async function inChunks<T>(ids: string[], fn: (chunk: string[]) => Promise<T[]>, size = CHUNK): Promise<T[]> {
  if (!ids.length) return [];
  if (ids.length <= size) return fn(ids);
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += size) out.push(...(await fn(ids.slice(i, i + size))));
  return out;
}

/** Approved / paid vendor invoice lines matched to each PO line, before tax, credits negative. */
async function lineMatched(poLineIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const lines = await inChunks(poLineIds, (ids) =>
    db.apInvoiceLine.findMany({
      where: { poLineId: { in: ids }, invoice: { status: { in: [...INVOICED_STATUSES] } } },
      select: { poLineId: true, amount: true, qty: true, unitPrice: true, invoice: { select: { kind: true } } },
    }),
  );
  for (const l of lines) out.set(l.poLineId!, cents((out.get(l.poLineId!) ?? 0) + signedAmount(l.invoice.kind, Math.abs(invoiceLineAmount(l)))));
  return out;
}

/**
 * The part of an approved invoice on a PO that isn't matched line by line (keyed header-only, or
 * lines left unmatched): its before-tax amount less its lines matched to PO lines. Credits negative.
 */
export function unmatchedPart(inv: { kind: string; subtotal: Dec; total: Dec; gst: Dec; pst: Dec; lines: { amount: Dec; qty: Dec; unitPrice: Dec }[] }): number {
  const net = signedAmount(inv.kind, Math.abs(invoiceNet(inv)));
  const matched = inv.lines.reduce((t, l) => t + signedAmount(inv.kind, Math.abs(invoiceLineAmount(l))), 0);
  const rest = net - matched;
  return cents(inv.kind === 'CREDIT' ? Math.min(0, rest) : Math.max(0, rest));
}

const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0);
/** `amount` shared out by `weights`, to the cent (the last share takes the rounding). */
function spread(amount: number, weights: number[]): number[] {
  const total = sum(weights);
  if (!amount || !weights.length || total <= 0) return weights.map(() => 0);
  let left = amount;
  return weights.map((w, i) => {
    const share = i === weights.length - 1 ? left : cents((amount * w) / total);
    left = cents(left - share);
    return share;
  });
}

export interface PoForMoney {
  id: string;
  lines: { id: string; qty: { toString(): string }; unitCost: Dec }[];
}

/**
 * Invoiced against each PO line (the one rule for it): the approved / paid invoice lines matched to
 * it, plus each approved / paid invoice on its PO that isn't matched line by line, spread over the
 * PO's lines: what's still open on each line first, anything beyond by line value. Before tax, credits negative. So an invoice keyed against the PO only
 * draws the PO's commitment down instead of counting as another cost as well.
 * (BudgetCard's "actual" is wider: it also counts invoices that aren't on a PO.)
 */
export async function invoicedAgainstPos(pos: PoForMoney[]): Promise<Map<string, number>> {
  const out = await lineMatched(pos.flatMap((p) => p.lines.map((l) => l.id)));
  const withLines = pos.filter((p) => p.lines.length);
  const invoices = await inChunks(
    withLines.map((p) => p.id),
    (ids) =>
      db.apInvoice.findMany({
        where: { purchaseOrderId: { in: ids }, status: { in: [...INVOICED_STATUSES] } },
        select: { purchaseOrderId: true, kind: true, subtotal: true, total: true, gst: true, pst: true, lines: { where: { poLineId: { not: null } }, select: { amount: true, qty: true, unitPrice: true } } },
      }),
  );
  const rest = new Map<string, number>();
  for (const inv of invoices) rest.set(inv.purchaseOrderId!, cents((rest.get(inv.purchaseOrderId!) ?? 0) + unmatchedPart(inv)));
  for (const p of withLines) {
    const r = rest.get(p.id);
    if (!r) continue;
    const value = p.lines.map((l) => num(l.qty) * num(l.unitCost));
    const open = p.lines.map((l, i) => Math.max(0, value[i]! - (out.get(l.id) ?? 0)));
    const openSum = sum(open);
    // Fill what's still open on each line first (in proportion); anything beyond that, or a credit, by line value.
    const first = r > 0 && openSum > 0 ? spread(cents(Math.min(r, openSum)), open) : p.lines.map(() => 0);
    const beyond = spread(cents(r - sum(first)), sum(value) > 0 ? value : sum(p.lines.map((l) => num(l.qty))) > 0 ? p.lines.map((l) => num(l.qty)) : p.lines.map(() => 1));
    p.lines.forEach((l, i) => out.set(l.id, cents((out.get(l.id) ?? 0) + first[i]! + beyond[i]!)));
  }
  return out;
}

/** Committed, invoiced against it and still open, for one PO line (committed only on committed / complete POs). */
export function poLineMoney(line: { id: string; qty: { toString(): string }; unitCost: Dec }, poStatus: string, invoiced: Map<string, number>) {
  const committed = poStatus === 'ISSUED' || poStatus === 'CLOSED' ? cents(num(line.qty) * num(line.unitCost)) : 0;
  const inv = invoiced.get(line.id) ?? 0;
  return { committed, invoiced: inv, open: committed ? openCommitment(committed, inv) : 0 };
}

/** Quantity received into a yard from the vendor, per PO line (yard receipts; returns not counted). */
export async function yardReceivedByPoLine(poLineIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const rows = await inChunks(poLineIds, (ids) => db.yardReceiptLine.findMany({ where: { purchaseOrderLineId: { in: ids }, bolLineId: null }, select: { purchaseOrderLineId: true, qtyReceived: true } }));
  for (const r of rows) out.set(r.purchaseOrderLineId!, (out.get(r.purchaseOrderLineId!) ?? 0) + num(r.qtyReceived));
  return out;
}

export interface PoBolLine {
  bolLineId: string;
  poLineId: string;
  qty: number;
  /** Picked up at the vendor (the first leg): its receipt counts as the PO arriving */
  fromVendor: boolean;
  received: number;
  drop: { plannedDate: string | null; siteId: string | null; siteType: string | null; done: boolean };
  pickup: { plannedDate: string | null; siteId: string | null };
  /** Same as pickup.plannedDate */
  pickupDate: string | null;
  bol: { id: string; bolNumber: number | null; direction: string; status: string; companyId: string; pdfFileId: string | null; shippedAt: Date | null };
}

const bolLineSelect = {
  id: true,
  purchaseOrderLineId: true,
  sourceLotId: true,
  bolId: true,
  qty: true,
  sourceLot: { select: { purchaseOrderLineId: true, source: true } },
  siteReceiptLines: { select: { qtyReceived: true } },
  dropStop: { select: { plannedDate: true, completedAt: true, location: { select: { siteId: true, site: { select: { type: true } } } } } },
  pickupStop: { select: { plannedDate: true, location: { select: { siteId: true } } } },
  bol: { select: { id: true, bolNumber: true, direction: true, status: true, companyId: true, pdfFileId: true, shippedAt: true } },
} as const;

const findBolLines = (where: object) => db.bOLLine.findMany({ where: { bol: { status: { not: 'CANCELLED' } }, ...where }, select: bolLineSelect });
type FoundBolLine = Awaited<ReturnType<typeof findBolLines>>[number];

/**
 * Every BOL line that carried these PO lines: linked directly (the BOL line or its lot names the PO
 * line, or it's the PO's ship-direct BOL), or further along — material received into a yard and moved
 * on again (each leg's lot points at the lot it came from). Cancelled BOLs are left out.
 */
export async function bolLinesForPoLines(poLineIds: string[], directBolIds: string[] = []): Promise<PoBolLine[]> {
  if (!poLineIds.length && !directBolIds.length) return [];
  const wanted = new Set(poLineIds);
  const direct = new Map<string, FoundBolLine>();
  for (const l of [
    ...(await inChunks(poLineIds, (ids) => findBolLines({ OR: [{ purchaseOrderLineId: { in: ids } }, { sourceLot: { purchaseOrderLineId: { in: ids } } }] }))),
    ...(await inChunks(directBolIds, (ids) => findBolLines({ bolId: { in: ids } }))),
  ])
    direct.set(l.id, l);
  // Lots that hold the PO's material (set up at the vendor, received at a yard, or delivered on a BOL), then every lot moved on from them.
  const lots = await inChunks(poLineIds, (ids) =>
    db.inventoryLot.findMany({
      where: {
        OR: [
          { purchaseOrderLineId: { in: ids } },
          { yardReceiptLine: { purchaseOrderLineId: { in: ids } } },
          { siteReceiptLine: { bolLine: { OR: [{ purchaseOrderLineId: { in: ids } }, { sourceLot: { purchaseOrderLineId: { in: ids } } }] } } },
        ],
      },
      select: { id: true, purchaseOrderLineId: true, yardReceiptLine: { select: { purchaseOrderLineId: true } }, siteReceiptLine: { select: { bolLine: { select: { purchaseOrderLineId: true, sourceLot: { select: { purchaseOrderLineId: true } } } } } } },
    }),
  );
  const lotLine = new Map<string, string>();
  for (const l of lots) {
    const via = [l.purchaseOrderLineId, l.yardReceiptLine?.purchaseOrderLineId, l.siteReceiptLine?.bolLine.purchaseOrderLineId, l.siteReceiptLine?.bolLine.sourceLot?.purchaseOrderLineId].find((x) => x && wanted.has(x));
    if (via) lotLine.set(l.id, via);
  }
  let frontier = [...lotLine.keys()];
  for (let depth = 0; frontier.length && depth < 10; depth++) {
    const kids = await inChunks(frontier, (ids) => db.inventoryLot.findMany({ where: { parentLotId: { in: ids } }, select: { id: true, parentLotId: true } }));
    frontier = [];
    for (const k of kids) {
      if (lotLine.has(k.id)) continue;
      lotLine.set(k.id, lotLine.get(k.parentLotId!)!);
      frontier.push(k.id);
    }
  }
  const chained = (await inChunks([...lotLine.keys()], (ids) => findBolLines({ sourceLotId: { in: ids } }))).filter((l) => !direct.has(l.id));
  const out: PoBolLine[] = [];
  const push = (l: FoundBolLine, poLineId: string | null | undefined) => {
    if (!poLineId) return;
    const pickup = { plannedDate: isoDay(l.pickupStop.plannedDate), siteId: l.pickupStop.location.siteId };
    out.push({
      bolLineId: l.id,
      poLineId,
      qty: num(l.qty),
      fromVendor: l.sourceLot?.source === 'VENDOR',
      received: l.siteReceiptLines.reduce((t, r) => t + num(r.qtyReceived), 0),
      drop: { plannedDate: isoDay(l.dropStop.plannedDate), siteId: l.dropStop.location.siteId, siteType: l.dropStop.location.site?.type ?? null, done: !!l.dropStop.completedAt },
      pickup,
      pickupDate: pickup.plannedDate,
      bol: l.bol,
    });
  };
  for (const l of direct.values()) push(l, [l.purchaseOrderLineId, l.sourceLot?.purchaseOrderLineId].find((x) => x && wanted.has(x)));
  for (const l of chained) push(l, lotLine.get(l.sourceLotId!));
  return out;
}

/** What has arrived per PO line: received at a yard, or delivered from the vendor on a BOL (later legs don't count twice). */
export function arrivedByPoLine(yardReceived: Map<string, number>, bolLines: PoBolLine[]): Map<string, number> {
  const out = new Map(yardReceived);
  for (const b of bolLines) if (b.fromVendor && b.received > 0) out.set(b.poLineId, (out.get(b.poLineId) ?? 0) + b.received);
  return out;
}

/**
 * A leg bringing material toward this job: not a return, not leaving the job, and dropping at the
 * job or on the way there (a yard or other stop) — not at another job.
 */
export const inboundTo = (b: PoBolLine, siteId: string) => b.bol.direction !== 'RETURN' && b.pickup.siteId !== siteId && (b.drop.siteId === siteId || b.drop.siteType !== 'JOB');

// ---------------------------------------------------------------------------
// Order lists a PO came from
// ---------------------------------------------------------------------------
/** Select this as a PO's orderForm (and as orderLine.orderForm on its lines) for orderListsOf. */
export const orderListSelect = { select: { id: true, listNo: true, site: { select: { jobNumber: true } } } } as const;
type ListRef = { id: string; listNo: number | null; site: { jobNumber: string } };

/** Every order list a PO's lines came from, and the list made from the PO, each labelled with its own job ("JOB#2249 LIST#3"), A–Z. */
export function orderListsOf(po: { orderForm: ListRef | null; lines: { orderLine: { orderForm: ListRef } | null }[] }): RepositoryOrderList[] {
  const out = new Map<string, RepositoryOrderList>();
  const add = (of: ListRef) => {
    if (!out.has(of.id)) out.set(of.id, { id: of.id, label: formatListLabel(of.site.jobNumber, of.listNo), madeFromPo: of.id === po.orderForm?.id });
  };
  for (const l of po.lines) if (l.orderLine) add(l.orderLine.orderForm);
  if (po.orderForm) add(po.orderForm);
  return [...out.values()].sort((a, b) => a.label.localeCompare(b.label, 'en-CA', { numeric: true }));
}
