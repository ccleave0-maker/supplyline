// Building a BOL from a purchase order: pick the PO's material that's already
// in a yard, or — when it hasn't come in — pick it up at the vendor (the vendor
// becomes a pickup stop; the material is "at the vendor" until the truck takes it).

import type { PoForBol, PoShipping, PostPoLoadInput } from '@supplyline/core/models';
import { audit } from '../lib/audit';
import { requirePermission, type AuthContext } from '../lib/auth';
import { db, type Tx } from '../lib/db';
import { badRequest, conflict, notFound } from '../lib/errors';
import { lockRow, lockRows } from '../lib/locks';
import { accessibleCompanyIds } from './access';

const n = (d: { toString(): string } | null | undefined) => (d == null ? 0 : Number(d));
const r3 = (x: number) => Math.round(x * 1000) / 1000;

async function loadPo(auth: AuthContext, poId: string, client: Tx | typeof db = db) {
  const po = await client.purchaseOrder.findFirst({
    where: { id: poId, organizationId: auth.orgId, companyId: { in: await accessibleCompanyIds(auth) } },
    include: {
      vendor: { select: { id: true, name: true } },
      site: { select: { id: true, jobNumber: true, name: true } },
      equipment: { select: { id: true, unitNumber: true, description: true } },
      deliverTo: { select: { id: true, name: true } },
      lines: { orderBy: { lineNo: 'asc' }, include: { orderLine: { select: { id: true, lineNo: true, description: true, uom: true } }, yardReceiptLines: { select: { qtyReceived: true, bolLineId: true } } } },
    },
  });
  if (!po) throw notFound('Purchase order');
  return po;
}

/** Open job POs you can build a BOL from (for the picker). */
export async function posForBol(auth: AuthContext, companyId: string) {
  requirePermission(auth, 'bol:create');
  if (!(await accessibleCompanyIds(auth)).includes(companyId)) throw notFound('Company');
  const pos = await db.purchaseOrder.findMany({
    where: { companyId, status: { in: ['ISSUED', 'CLOSED'] }, siteId: { not: null } },
    include: { vendor: { select: { name: true } }, site: { select: { jobNumber: true, name: true } } },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  return pos.map((p) => ({ id: p.id, poNumber: p.poNumber, vendorName: p.vendor.name, siteLabel: p.site ? `JOB#${p.site.jobNumber} ${p.site.name}` : null, status: p.status }));
}

export async function poForBol(auth: AuthContext, poId: string): Promise<PoForBol> {
  requirePermission(auth, 'bol:create');
  return viewFor(auth, poId);
}

/** `client`: pass the transaction (after locking the PO) to count what's set up as of now. */
async function viewFor(auth: AuthContext, poId: string, client: Tx | typeof db = db): Promise<PoForBol> {
  const po = await loadPo(auth, poId, client);
  const lineIds = po.lines.map((l) => l.id);
  // What's in yards from this PO (received, still there) and what's waiting at the vendor.
  const received = await client.inventoryLot.findMany({
    where: { organizationId: auth.orgId, qtyAvailable: { gt: 0 }, status: { in: ['IN_STOCK', 'STAGED'] }, yardReceiptLine: { purchaseOrderLineId: { in: lineIds } } },
    include: { location: { select: { businessName: true } }, yardReceiptLine: { select: { purchaseOrderLineId: true } } },
  });
  const vendorLots = await client.inventoryLot.findMany({ where: { organizationId: auth.orgId, source: 'VENDOR', purchaseOrderLineId: { in: lineIds } }, include: { location: { select: { businessName: true } } } });
  const vendorLoc = await client.shippingLocation.findFirst({ where: { organizationId: auth.orgId, vendorId: po.vendor.id } });
  return {
    po: { id: po.id, poNumber: po.poNumber, vendorName: po.vendor.name, companyId: po.companyId, siteId: po.siteId, siteLabel: po.site ? `JOB#${po.site.jobNumber} ${po.site.name}` : null },
    vendorLocationId: vendorLoc?.id ?? null,
    lines: po.lines.map((l) => {
      const ordered = n(l.qty);
      const receivedQty = l.yardReceiptLines.filter((y) => !y.bolLineId).reduce((s, y) => s + n(y.qtyReceived), 0);
      const setUpAtVendor = vendorLots.filter((v) => v.purchaseOrderLineId === l.id).reduce((s, v) => s + n(v.qtyIn), 0);
      return {
        poLineId: l.id,
        lineNo: l.lineNo ?? l.orderLine?.lineNo ?? null,
        description: l.description ?? l.orderLine?.description ?? '',
        uom: l.uom ?? l.orderLine?.uom ?? '',
        ordered,
        linkedToOrderList: !!l.orderLineId,
        inYards: received.filter((x) => x.yardReceiptLine?.purchaseOrderLineId === l.id).map((x) => ({ lotId: x.id, locationId: x.locationId, locationName: x.location.businessName, qtyAvailable: n(x.qtyAvailable) })),
        atVendor: vendorLots.filter((v) => v.purchaseOrderLineId === l.id && n(v.qtyAvailable) > 0).map((v) => ({ lotId: v.id, locationId: v.locationId, locationName: v.location.businessName, qtyAvailable: n(v.qtyAvailable) })),
        canPickUpAtVendor: (l.orderLineId && po.siteId) || po.equipmentId ? Math.max(0, r3(ordered - receivedQty - setUpAtVendor)) : 0,
      };
    }),
  };
}

/** Make the vendor a pickup stop for these PO lines; returns the lots to put on the BOL. */
export async function pickUpAtVendor(auth: AuthContext, poId: string, lines: { poLineId: string; qty: number }[]) {
  requirePermission(auth, 'bol:create');
  return stage(auth, poId, lines);
}

async function stage(auth: AuthContext, poId: string, lines: { poLineId: string; qty: number }[]) {
  const po = await loadPo(auth, poId);
  if (!po.siteId && !po.equipmentId) throw badRequest('Only purchase orders for a job or a piece of equipment can be picked up at the vendor.');
  const seen = await viewFor(auth, poId);
  return db.$transaction(async (tx) => {
    // Queue behind anyone else setting this PO up at the vendor, then count what's left as of now:
    // two people posting the same PO at once can't make two loads of the same material.
    // Order lines first, then the PO (as Buying takes them): the vendor lots made below point at
    // these order lines, so taking the PO first could deadlock with someone editing a PO line.
    await lockRows(tx, 'OrderLine', po.lines.map((l) => l.orderLineId).filter((x): x is string => !!x));
    await lockRow(tx, 'PurchaseOrder', poId);
    const view = await viewFor(auth, poId, tx);
    const left = (v: PoForBol, poLineId: string) => v.lines.find((l) => l.poLineId === poLineId)?.canPickUpAtVendor ?? 0;
    if (lines.some((w) => w.qty > 0 && w.qty <= left(seen, w.poLineId) + 1e-6 && w.qty > left(view, w.poLineId) + 1e-6)) {
      throw conflict(
        view.lines.every((l) => l.canPickUpAtVendor <= 0)
          ? 'Everything on this PO is already received or on a load. Reload to see it.'
          : 'Someone else just put part of this PO on a load. Reload to see what’s left.',
      );
    }
    let loc = await tx.shippingLocation.findFirst({ where: { organizationId: auth.orgId, vendorId: po.vendor.id } });
    if (!loc) {
      const v = await tx.vendor.findUnique({ where: { id: po.vendor.id }, include: { contact: true } });
      loc = await tx.shippingLocation.create({
        data: {
          organizationId: auth.orgId,
          companyId: po.companyId,
          vendorId: po.vendor.id,
          businessName: po.vendor.name,
          phone: v?.contact?.phone ?? null,
          cell: v?.contact?.cell ?? null,
          source: 'AUTO',
          notes: 'Vendor pick-up (made from a PO). Add the address in Locations.',
        },
      });
    }
    const lots: { lotId: string; poLineId: string; qty: number }[] = [];
    for (const want of lines) {
      if (!(want.qty > 0)) continue;
      const line = po.lines.find((l) => l.id === want.poLineId);
      const v = view.lines.find((l) => l.poLineId === want.poLineId);
      if (!line || !v || (!line.orderLineId && !po.equipmentId)) throw badRequest('That PO line can’t be picked up at the vendor.');
      if (want.qty > v.canPickUpAtVendor + 1e-6) throw badRequest(`Only ${v.canPickUpAtVendor} ${v.uom} of "${v.description}" is left to pick up.`);
      const lot = await tx.inventoryLot.create({
        data: {
          organizationId: auth.orgId,
          companyId: po.companyId,
          orderLineId: line.orderLineId ?? null,
          finalSiteId: po.siteId ?? null,
          equipmentId: po.siteId ? null : po.equipmentId,
          locationId: loc.id,
          status: 'IN_STOCK',
          source: 'VENDOR',
          purchaseOrderLineId: line.id,
          description: v.description,
          uom: v.uom,
          qtyIn: want.qty,
          qtyAvailable: want.qty,
        },
      });
      lots.push({ lotId: lot.id, poLineId: line.id, qty: want.qty });
    }
    await audit(tx, auth, 'bol.vendor_pickup', 'PurchaseOrder', po.id, null, { lines });
    return { locationId: loc.id, lots };
  });
}

/**
 * Ship direct: everything on the PO is set up at the vendor and a BOL is made from the
 * vendor to the job (or the PO's ship-to), dated with the PO's ETA, issued and marked
 * shipped — so the site is told and can receive it like any load. Returns the BOL id.
 */
export async function shipDirectFromPo(auth: AuthContext, poId: string): Promise<string | null> {
  const po = await db.purchaseOrder.findFirst({ where: { id: poId, organizationId: auth.orgId }, include: { vendor: { select: { name: true } } } });
  if (!po?.siteId || po.directBolId) return po?.directBolId ?? null;
  const view = await viewFor(auth, poId);
  const lines = view.lines.filter((l) => l.canPickUpAtVendor > 0).map((l) => ({ poLineId: l.poLineId, qty: l.canPickUpAtVendor }));
  if (!lines.length) return null;
  const staged = await stage(auth, poId, lines);
  const drop = po.shipToLocationId ?? (await db.shippingLocation.findFirst({ where: { siteId: po.siteId } }))?.id;
  if (!drop) throw badRequest('The job has no location to deliver to.');
  const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
  const { createDirectBol } = await import('./bols');
  const bolId = await createDirectBol(auth, {
    companyId: po.companyId,
    notes: `Ship direct — PO ${po.poNumber} from ${po.vendor.name}`,
    scheduledDate: day(po.orderedDate),
    stops: [
      { key: 'p', kind: 'PICKUP', locationId: staged.locationId, plannedDate: day(po.orderedDate) },
      { key: 'd', kind: 'DROP', locationId: drop, plannedDate: day(po.expectedDate) },
    ],
    lines: staged.lots.map((l) => ({ lotId: l.lotId, qty: l.qty, pickupKey: 'p', dropKey: 'd' })),
  });
  await db.purchaseOrder.update({ where: { id: poId }, data: { directBolId: bolId } });
  return bolId;
}

// ---------------------------------------------------------------------------
// The PO on Bowron's own load board (when the vendor isn't arranging shipping)
// ---------------------------------------------------------------------------
type DestinationPo = { deliverToYardId: string | null; shipToLocationId: string | null; siteId: string | null };
/** The rule for where a PO's material goes: its delivery yard, else the job's ship-to location, else the job. */
function destinationRule(po: DestinationPo): { siteId: string } | { locationId: string } | null {
  if (po.deliverToYardId) return { siteId: po.deliverToYardId };
  if (po.shipToLocationId) return { locationId: po.shipToLocationId };
  if (po.siteId) return { siteId: po.siteId };
  return null;
}

/** Where the PO's material goes: its delivery yard, else the job's ship-to (or the job). */
export async function destinationOf(po: DestinationPo) {
  const rule = destinationRule(po);
  if (!rule) return null;
  if ('locationId' in rule) return db.shippingLocation.findUnique({ where: { id: rule.locationId }, select: { id: true, businessName: true } });
  return db.shippingLocation.findFirst({ where: { siteId: rule.siteId }, select: { id: true, businessName: true } });
}

export interface PoDestination {
  id: string;
  businessName: string;
  address: string | null;
  kind: 'YARD' | 'SHIP_TO' | 'JOB';
}

/** destinationOf for many POs at once (same rule), keyed by PO id, with the address. */
export async function destinationsOf<P extends DestinationPo & { id: string }>(pos: P[]): Promise<Map<string, PoDestination>> {
  const rules = pos.map((p) => [p, destinationRule(p)] as const);
  const siteIds = [...new Set(rules.flatMap(([, r]) => (r && 'siteId' in r ? [r.siteId] : [])))];
  const locIds = [...new Set(rules.flatMap(([, r]) => (r && 'locationId' in r ? [r.locationId] : [])))];
  const select = { id: true, siteId: true, businessName: true, address: true, city: true, province: true } as const;
  const locs = siteIds.length || locIds.length ? await db.shippingLocation.findMany({ where: { OR: [{ siteId: { in: siteIds } }, { id: { in: locIds } }] }, select }) : [];
  const out = new Map<string, PoDestination>();
  for (const [p, r] of rules) {
    if (!r) continue;
    const loc = 'locationId' in r ? locs.find((l) => l.id === r.locationId) : locs.find((l) => l.siteId === r.siteId);
    if (!loc) continue;
    const kind = p.deliverToYardId ? 'YARD' : 'locationId' in r ? 'SHIP_TO' : 'JOB';
    out.set(p.id, { id: loc.id, businessName: loc.businessName, address: [loc.address, loc.city, loc.province].filter(Boolean).join(', ') || null, kind });
  }
  return out;
}

/** The loads made for a PO, and where it stands: on the load board, shipped, delivered. */
export async function poShipping(auth: AuthContext, poId: string): Promise<PoShipping> {
  const po = await loadPo(auth, poId);
  const lineIds = po.lines.map((l) => l.id);
  const bolLines = await db.bOLLine.findMany({
    where: { OR: [{ sourceLot: { purchaseOrderLineId: { in: lineIds } } }, ...(po.directBolId ? [{ bolId: po.directBolId }] : [])], bol: { status: { not: 'CANCELLED' } } },
    select: { bol: { select: { id: true, bolNumber: true, title: true, status: true, priority: true, stops: { orderBy: { seq: 'asc' }, select: { kind: true, plannedDate: true } } } } },
  });
  const bols = [...new Map(bolLines.map((l) => [l.bol.id, l.bol])).values()];
  const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
  const loads = bols.map((b) => ({
    id: b.id,
    label: b.bolNumber ? `BOL #${b.bolNumber}` : 'Planned load',
    status: b.status,
    priority: b.priority,
    pickupDate: day(b.stops.find((s) => s.kind === 'PICKUP')?.plannedDate),
    deliveryDate: day(b.stops.filter((s) => s.kind === 'DROP').at(-1)?.plannedDate),
  }));
  const state: PoShipping['state'] = !loads.length
    ? 'NONE'
    : loads.every((l) => l.status === 'RECEIVED')
      ? 'DELIVERED'
      : loads.some((l) => ['ISSUED', 'PARTIALLY_RECEIVED', 'RECEIVED'].includes(l.status))
        ? 'SHIPPED'
        : 'POSTED';
  const view = await viewFor(auth, poId);
  const left = view.lines.reduce((t, l) => t + l.canPickUpAtVendor, 0);
  const dest = await destinationOf(po);
  return {
    state,
    loads,
    canPost: po.status === 'ISSUED' && !po.shipDirect && left > 0 && !!dest,
    destination: dest?.businessName ?? (po.equipmentId ? 'Pick a yard to deliver to on the PO' : null),
  };
}

/**
 * Post the PO to the load board: everything still to come is set up at the vendor and a
 * planned load is made from the vendor to the yard (or the job). When the yard ships it
 * (issues the BOL) the PO shows as shipped, and receiving it adds to that yard's or job's
 * inventory — the usual BOL → inventory steps.
 */
export async function postPoToLoadBoard(auth: AuthContext, poId: string, input: PostPoLoadInput) {
  requirePermission(auth, 'procurement:work');
  const po = await loadPo(auth, poId);
  if (po.status !== 'ISSUED') throw badRequest('Commit the PO first — then it can go on the load board.');
  if (po.shipDirect) throw badRequest('This PO is set to ship direct — the vendor is delivering it.');
  const dest = await destinationOf(po);
  if (!dest) throw badRequest(po.equipmentId ? 'Choose the yard it’s delivered to on the PO first.' : 'The job has no location to deliver to — add one on the job’s page.');
  const view = await viewFor(auth, poId);
  const lines = view.lines.filter((l) => l.canPickUpAtVendor > 0).map((l) => ({ poLineId: l.poLineId, qty: l.canPickUpAtVendor }));
  if (!lines.length) throw badRequest('Everything on this PO is already received or on a load.');
  const staged = await stage(auth, poId, lines);
  const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
  const pickup = input.pickupDate ?? day(po.orderedDate);
  const delivery = input.deliveryDate ?? day(po.expectedDate) ?? pickup;
  const { createPoLoad } = await import('./bols');
  const bolId = await createPoLoad(auth, {
    companyId: po.companyId,
    title: `PO ${po.poNumber} — ${po.vendor.name}`.slice(0, 120),
    priority: input.priority,
    notes: [input.notes, `Pick up PO ${po.poNumber} at ${po.vendor.name} for ${po.site ? `JOB#${po.site.jobNumber} ${po.site.name}` : po.equipment ? `unit ${po.equipment.unitNumber}` : dest.businessName}.`].filter(Boolean).join('\n'),
    scheduledDate: pickup,
    stops: [
      { key: 'p', kind: 'PICKUP', locationId: staged.locationId, plannedDate: pickup },
      { key: 'd', kind: 'DROP', locationId: dest.id, plannedDate: delivery },
    ],
    lines: staged.lots.map((l) => ({ lotId: l.lotId, qty: l.qty, pickupKey: 'p', dropKey: 'd' })),
  });
  await audit(db, auth, 'po.post_load', 'PurchaseOrder', po.id, null, { bolId, priority: input.priority });
  return { bolId };
}
