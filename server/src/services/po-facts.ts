// Facts about purchase-order lines that the order & invoice repository and the PM view
// ("Job costs & materials") share, so both always give the same numbers:
//  - what's been invoiced against each PO line (the one rule for it),
//  - what's arrived (yard receipts, deliveries from the vendor),
//  - the BOLs that carried it, following material through yards (multi-leg moves).
// Narrow selects only: these run for many POs at once.

import { openCommitment, signedAmount, INVOICED_STATUSES } from '@supplyline/core/domain';
import { db } from '../lib/db';

const n = (d: { toString(): string } | null | undefined) => (d == null ? 0 : Number(d));
const cents = (x: number) => Math.round(x * 100) / 100;
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

/**
 * Invoiced against each PO line: the approved / paid vendor invoice lines matched to it, before tax,
 * credits negative. (BudgetCard's "actual" is wider: it also counts invoices not matched to a line.)
 */
export async function invoicedAgainstPoLines(poLineIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!poLineIds.length) return out;
  const lines = await db.apInvoiceLine.findMany({
    where: { poLineId: { in: poLineIds }, invoice: { status: { in: [...INVOICED_STATUSES] } } },
    select: { poLineId: true, amount: true, qty: true, unitPrice: true, invoice: { select: { kind: true } } },
  });
  for (const l of lines) {
    const amt = l.amount != null ? n(l.amount) : n(l.qty) * n(l.unitPrice);
    out.set(l.poLineId!, cents((out.get(l.poLineId!) ?? 0) + signedAmount(l.invoice.kind, Math.abs(amt))));
  }
  return out;
}

/** Committed, invoiced against it and still open, for one PO line (committed only on committed / complete POs). */
export function poLineMoney(line: { id: string; qty: { toString(): string }; unitCost: { toString(): string } | null }, poStatus: string, invoiced: Map<string, number>) {
  const committed = poStatus === 'ISSUED' || poStatus === 'CLOSED' ? cents(n(line.qty) * n(line.unitCost)) : 0;
  const inv = invoiced.get(line.id) ?? 0;
  return { committed, invoiced: inv, open: committed ? openCommitment(committed, inv) : 0 };
}

/** Quantity received into a yard from the vendor, per PO line (yard receipts; returns not counted). */
export async function yardReceivedByPoLine(poLineIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!poLineIds.length) return out;
  const rows = await db.yardReceiptLine.findMany({ where: { purchaseOrderLineId: { in: poLineIds }, bolLineId: null }, select: { purchaseOrderLineId: true, qtyReceived: true } });
  for (const r of rows) out.set(r.purchaseOrderLineId!, (out.get(r.purchaseOrderLineId!) ?? 0) + n(r.qtyReceived));
  return out;
}

export interface PoBolLine {
  bolLineId: string;
  poLineId: string;
  qty: number;
  /** Picked up at the vendor (the first leg): its receipt counts as the PO arriving */
  fromVendor: boolean;
  received: number;
  drop: { plannedDate: string | null; siteId: string | null; done: boolean };
  pickupDate: string | null;
  bol: { id: string; bolNumber: number | null; direction: string; status: string; companyId: string; pdfFileId: string | null; shippedAt: Date | null };
}

const bolLineSelect = {
  id: true,
  purchaseOrderLineId: true,
  bolId: true,
  qty: true,
  sourceLot: { select: { purchaseOrderLineId: true, source: true } },
  siteReceiptLines: { select: { qtyReceived: true } },
  dropStop: { select: { plannedDate: true, completedAt: true, location: { select: { siteId: true } } } },
  pickupStop: { select: { plannedDate: true } },
  bol: { select: { id: true, bolNumber: true, direction: true, status: true, companyId: true, pdfFileId: true, shippedAt: true } },
} as const;

/**
 * Every BOL line that carried these PO lines: linked directly (the BOL line or its lot names the PO
 * line, or it's the PO's ship-direct BOL), or further along — material received into a yard and moved
 * on again (each leg's lot points at the lot it came from). Cancelled BOLs are left out.
 */
export async function bolLinesForPoLines(poLineIds: string[], directBolIds: string[] = []): Promise<PoBolLine[]> {
  if (!poLineIds.length && !directBolIds.length) return [];
  const wanted = new Set(poLineIds);
  const direct = await db.bOLLine.findMany({
    where: {
      bol: { status: { not: 'CANCELLED' } },
      OR: [{ purchaseOrderLineId: { in: poLineIds } }, { sourceLot: { purchaseOrderLineId: { in: poLineIds } } }, ...(directBolIds.length ? [{ bolId: { in: directBolIds } }] : [])],
    },
    select: bolLineSelect,
  });
  // Lots that hold the PO's material (set up at the vendor, received at a yard, or delivered on a BOL), then every lot moved on from them.
  const lots = await db.inventoryLot.findMany({
    where: {
      OR: [
        { purchaseOrderLineId: { in: poLineIds } },
        { yardReceiptLine: { purchaseOrderLineId: { in: poLineIds } } },
        { siteReceiptLine: { bolLine: { OR: [{ purchaseOrderLineId: { in: poLineIds } }, { sourceLot: { purchaseOrderLineId: { in: poLineIds } } }] } } },
      ],
    },
    select: { id: true, purchaseOrderLineId: true, yardReceiptLine: { select: { purchaseOrderLineId: true } }, siteReceiptLine: { select: { bolLine: { select: { purchaseOrderLineId: true, sourceLot: { select: { purchaseOrderLineId: true } } } } } } },
  });
  const lotLine = new Map<string, string>();
  for (const l of lots) {
    const via = [l.purchaseOrderLineId, l.yardReceiptLine?.purchaseOrderLineId, l.siteReceiptLine?.bolLine.purchaseOrderLineId, l.siteReceiptLine?.bolLine.sourceLot?.purchaseOrderLineId].find((x) => x && wanted.has(x));
    if (via) lotLine.set(l.id, via);
  }
  let frontier = [...lotLine.keys()];
  for (let depth = 0; frontier.length && depth < 10; depth++) {
    const kids = await db.inventoryLot.findMany({ where: { parentLotId: { in: frontier } }, select: { id: true, parentLotId: true } });
    frontier = [];
    for (const k of kids) {
      if (lotLine.has(k.id)) continue;
      lotLine.set(k.id, lotLine.get(k.parentLotId!)!);
      frontier.push(k.id);
    }
  }
  const seen = new Set(direct.map((l) => l.id));
  const chained = lotLine.size
    ? await db.bOLLine.findMany({ where: { bol: { status: { not: 'CANCELLED' } }, sourceLotId: { in: [...lotLine.keys()] }, id: { notIn: [...seen] } }, select: { ...bolLineSelect, sourceLotId: true } })
    : [];
  const out: PoBolLine[] = [];
  const push = (l: (typeof direct)[number], poLineId: string | null | undefined) => {
    if (!poLineId) return;
    out.push({
      bolLineId: l.id,
      poLineId,
      qty: n(l.qty),
      fromVendor: l.sourceLot?.source === 'VENDOR',
      received: l.siteReceiptLines.reduce((t, r) => t + n(r.qtyReceived), 0),
      drop: { plannedDate: day(l.dropStop.plannedDate), siteId: l.dropStop.location.siteId, done: !!l.dropStop.completedAt },
      pickupDate: day(l.pickupStop.plannedDate),
      bol: l.bol,
    });
  };
  for (const l of direct) push(l, [l.purchaseOrderLineId, l.sourceLot?.purchaseOrderLineId].find((x) => x && wanted.has(x)));
  for (const l of chained) push(l, lotLine.get(l.sourceLotId!));
  return out;
}

/** What has arrived per PO line: received at a yard, or delivered from the vendor on a BOL (later legs don't count twice). */
export function arrivedByPoLine(yardReceived: Map<string, number>, bolLines: PoBolLine[]): Map<string, number> {
  const out = new Map(yardReceived);
  for (const b of bolLines) if (b.fromVendor && b.received > 0) out.set(b.poLineId, (out.get(b.poLineId) ?? 0) + b.received);
  return out;
}
