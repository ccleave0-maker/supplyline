// The PM view of one job, "Job costs & materials": what's on order, on the way, received and
// overdue, and the money by cost code and by PO — budget, committed, invoiced against those
// commitments, open commitment, other costs and what's left. Plus "My jobs" for project managers.
//
// "Invoiced against commitments" comes from the one shared rule (po-facts.ts), the same one the
// repository uses. BudgetCard's figures (getBudget) are left exactly as they were.

import { cents, displayPoNumber, effectiveCostCode, etaToSite, formatListLabel, signedAmount, INVOICED_STATUSES, UNCODED } from '@supplyline/core/domain';
import type { JobCostRow, JobCostsView, JobMaterialLine, JobPoMoneyRow, MyJob } from '@supplyline/core/models';
import type { Prisma } from '../generated/prisma/client';
import type { AuthContext } from '../lib/auth';
import { db } from '../lib/db';
import { jobGuard } from './accounting';
import { bolLabel } from './bols';
import { fileUrl } from './files';
import {
  arrivedByPoLine,
  bolLinesForPoLines,
  inboundTo,
  invoicedAgainstPos,
  invoiceLineAmount,
  invoiceNet,
  isoDay,
  num,
  orderListSelect,
  orderListsOf,
  poLineMoney,
  yardReceivedByPoLine,
  type PoBolLine,
} from './po-facts';
import { canSeePrices } from './purchasing';
import { todayLocal } from './project';

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** What working out a job's materials needs about each PO (the PM view and "My jobs" both use it). */
const materialPoSelect = {
  id: true,
  poNumber: true,
  status: true,
  siteId: true,
  expectedDate: true,
  directBolId: true,
  vendor: { select: { name: true } },
  orderForm: orderListSelect,
  lines: {
    orderBy: [{ lineNo: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, lineNo: true, description: true, uom: true, qty: true, unitCost: true, costCode: true, vendorEta: true, orderLine: { select: { lineNo: true, costCode: true, orderFormId: true, orderForm: orderListSelect } } },
  },
} satisfies Prisma.PurchaseOrderSelect;
type MaterialPo = Prisma.PurchaseOrderGetPayload<{ select: typeof materialPoSelect }>;

/**
 * Each PO line's materials on its job: ordered, arrived, on the way (on BOLs coming toward the job
 * that aren't all received yet), outstanding, ETA to site and overdue (outstanding and the ETA has passed).
 */
async function materialsOf(pos: MaterialPo[], today: string): Promise<{ lines: JobMaterialLine[]; bolLines: PoBolLine[] }> {
  const lineIds = pos.flatMap((p) => p.lines.map((l) => l.id));
  const [yardReceived, bolLines] = await Promise.all([
    yardReceivedByPoLine(lineIds),
    bolLinesForPoLines(
      lineIds,
      pos.map((p) => p.directBolId).filter((x): x is string => !!x),
    ),
  ]);
  const arrived = arrivedByPoLine(yardReceived, bolLines);
  const lines = pos.flatMap((po) =>
    po.lines.map((l, i): JobMaterialLine => {
      const siteId = po.siteId ?? '';
      const legs = bolLines.filter((b) => b.poLineId === l.id);
      const ordered = num(l.qty);
      const received = r3(arrived.get(l.id) ?? 0);
      // Returns, moves off the job and transfers to other jobs aren't coming here.
      const onTheWay = r3(legs.filter((b) => (b.bol.status === 'ISSUED' || b.bol.status === 'PARTIALLY_RECEIVED') && inboundTo(b, siteId)).reduce((t, b) => t + Math.max(0, b.qty - b.received), 0));
      const outstanding = r3(Math.max(0, ordered - received));
      const { eta } = etaToSite({ drops: legs.map((b) => ({ plannedDate: b.drop.plannedDate, toSite: b.drop.siteId === siteId, done: b.drop.done })), lineEtas: [isoDay(l.vendorEta)], expectedDate: isoDay(po.expectedDate) });
      return {
        poId: po.id,
        poNumber: po.poNumber,
        poLabel: displayPoNumber(po.poNumber),
        vendorName: po.vendor.name,
        poLineId: l.id,
        lineNo: l.lineNo ?? i + 1,
        description: l.description ?? '',
        uom: l.uom ?? 'EA',
        ordered,
        received,
        onTheWay,
        outstanding,
        eta,
        overdue: outstanding > 0 && !!eta && eta < today,
        costCode: effectiveCostCode(l.costCode, l.orderLine?.costCode),
        orderId: l.orderLine?.orderFormId ?? null,
        orderLabel: l.orderLine ? `${formatListLabel(l.orderLine.orderForm.site.jobNumber, l.orderLine.orderForm.listNo)} L${l.orderLine.lineNo}` : null,
      };
    }),
  );
  return { lines, bolLines };
}

export async function getJobCosts(auth: AuthContext, siteId: string): Promise<JobCostsView> {
  const site = await jobGuard(auth, siteId, false);
  const today = todayLocal();
  const [company, pm, pos, budgets, codes, invoices] = await Promise.all([
    site.companyId ? db.company.findUnique({ where: { id: site.companyId }, select: { name: true, settings: true } }) : null,
    site.projectManagerId ? db.user.findUnique({ where: { id: site.projectManagerId }, select: { name: true } }) : null,
    db.purchaseOrder.findMany({ where: { siteId, status: { in: ['ISSUED', 'CLOSED'] } }, orderBy: [{ orderedDate: 'asc' }, { createdAt: 'asc' }], select: materialPoSelect }),
    db.jobBudget.findMany({ where: { siteId } }),
    site.companyId ? db.costCode.findMany({ where: { companyId: site.companyId, OR: [{ siteId: null }, { siteId }] }, select: { code: true, siteId: true, description: true, category: true } }) : [],
    db.apInvoice.findMany({
      where: { siteId, status: { in: [...INVOICED_STATUSES] } },
      select: { kind: true, purchaseOrderId: true, subtotal: true, total: true, gst: true, pst: true, costCode: true, lines: { select: { amount: true, qty: true, unitPrice: true, poLineId: true, poLine: { select: { costCode: true, orderLine: { select: { costCode: true } } } } } } },
    }),
  ]);
  const showPrices = canSeePrices(auth, { company: { settings: company?.settings ?? null }, site });
  const [{ lines, bolLines }, invoiced] = await Promise.all([materialsOf(pos, today), invoicedAgainstPos(pos)]);

  // ---- Materials
  const bolIds = [...new Set(bolLines.filter((b) => inboundTo(b, siteId)).map((b) => b.bol.id))];
  const moving = await db.billOfLading.findMany({
    where: {
      organizationId: auth.orgId,
      status: { in: ['ISSUED', 'PARTIALLY_RECEIVED'] },
      direction: { not: 'RETURN' },
      OR: [{ id: { in: bolIds } }, { stops: { some: { kind: 'DROP', location: { siteId } } } }],
    },
    select: { id: true, bolNumber: true, direction: true, status: true, pdfFileId: true, stops: { where: { kind: 'DROP' }, orderBy: { seq: 'asc' }, select: { plannedDate: true } }, _count: { select: { lines: true } } },
    orderBy: { createdAt: 'asc' },
  });

  // ---- Money
  const describe = (code: string) => codes.find((c) => c.code === code && c.siteId === siteId) ?? codes.find((c) => c.code === code && !c.siteId);
  const rows = new Map<string, JobCostRow>();
  const row = (code: string) => {
    let r = rows.get(code);
    if (!r) {
      const c = describe(code);
      r = { costCode: code, description: c?.description ?? null, category: c?.category ?? null, budget: 0, committed: 0, invoicedAgainstCommitments: 0, openCommitment: 0, otherCosts: 0, remaining: 0, over: false };
      rows.set(code, r);
    }
    return r;
  };
  for (const b of budgets) row(b.costCode).budget = cents(row(b.costCode).budget + num(b.amount));
  const byPo: JobPoMoneyRow[] = [];
  const committedLineIds = new Set<string>();
  const committedPoIds = new Set(pos.map((p) => p.id));
  for (const po of pos) {
    const p: JobPoMoneyRow = { poId: po.id, poNumber: po.poNumber, poLabel: displayPoNumber(po.poNumber), vendorName: po.vendor.name, status: po.status, committed: 0, invoicedAgainstCommitments: 0, openCommitment: 0, orderLists: orderListsOf(po) };
    for (const l of po.lines) {
      committedLineIds.add(l.id);
      const m = poLineMoney(l, po.status, invoiced);
      const r = row(effectiveCostCode(l.costCode, l.orderLine?.costCode) ?? UNCODED);
      r.committed = cents(r.committed + m.committed);
      r.invoicedAgainstCommitments = cents(r.invoicedAgainstCommitments + m.invoiced);
      r.openCommitment = cents(r.openCommitment + m.open);
      p.committed = cents(p.committed + m.committed);
      p.invoicedAgainstCommitments = cents(p.invoicedAgainstCommitments + m.invoiced);
      p.openCommitment = cents(p.openCommitment + m.open);
    }
    byPo.push(p);
  }
  // Other costs: approved / paid invoices on the job not drawn against one of its committed POs. An invoice
  // on a committed PO that isn't matched line by line is already counted against that PO (invoicedAgainstPos).
  for (const inv of invoices) {
    const onCommittedPo = !!inv.purchaseOrderId && committedPoIds.has(inv.purchaseOrderId);
    if (!inv.lines.length) {
      if (onCommittedPo) continue;
      const r = row(inv.costCode ?? UNCODED);
      r.otherCosts = cents(r.otherCosts + signedAmount(inv.kind, Math.abs(invoiceNet(inv))));
      continue;
    }
    for (const l of inv.lines) {
      if (l.poLineId ? committedLineIds.has(l.poLineId) : onCommittedPo) continue;
      const r = row(effectiveCostCode(l.poLine?.costCode, l.poLine?.orderLine?.costCode) ?? inv.costCode ?? UNCODED);
      r.otherCosts = cents(r.otherCosts + signedAmount(inv.kind, Math.abs(invoiceLineAmount(l))));
    }
  }
  const byCostCode = [...rows.values()]
    .map((r) => {
      const spent = r.invoicedAgainstCommitments + r.openCommitment + r.otherCosts;
      return { ...r, remaining: cents(r.budget - spent), over: r.budget > 0 ? spent > r.budget + 0.005 : spent > 0.005 };
    })
    .sort((a, b) => (a.costCode === UNCODED ? 1 : b.costCode === UNCODED ? -1 : a.costCode.localeCompare(b.costCode, 'en-CA', { numeric: true })));
  const sum = (k: 'budget' | 'committed' | 'invoicedAgainstCommitments' | 'openCommitment' | 'otherCosts' | 'remaining') => cents(byCostCode.reduce((t, r) => t + r[k], 0));

  return {
    site: { id: site.id, label: `JOB#${site.jobNumber} ${site.name}`, companyId: site.companyId, companyName: company?.name ?? null, projectManagerName: pm?.name ?? null },
    showPrices,
    onOrder: lines.filter((l) => l.outstanding > 0),
    onTheWay: moving.map((b) => ({ id: b.id, label: bolLabel(b), status: b.status, deliveryDate: isoDay(b.stops.at(-1)?.plannedDate), lines: b._count.lines, fileUrl: fileUrl(b.pdfFileId) })),
    received: lines.filter((l) => l.received > 0),
    overdue: lines.filter((l) => l.overdue),
    byCostCode: showPrices ? byCostCode : null,
    byPo: showPrices ? byPo : null,
    totals: showPrices
      ? { budget: sum('budget'), committed: sum('committed'), invoicedAgainstCommitments: sum('invoicedAgainstCommitments'), openCommitment: sum('openCommitment'), otherCosts: sum('otherCosts'), remaining: sum('remaining') }
      : null,
  };
}

/** Jobs this person is the project manager of, with the same materials rules as the job's "Job costs & materials". */
export async function myJobs(auth: AuthContext): Promise<MyJob[]> {
  const today = todayLocal();
  const sites = await db.site.findMany({
    where: { organizationId: auth.orgId, type: 'JOB', projectManagerId: auth.userId },
    select: { id: true, jobNumber: true, name: true, active: true, company: { select: { name: true } } },
    orderBy: [{ active: 'desc' }, { jobNumber: 'asc' }],
  });
  if (!sites.length) return [];
  const pos = await db.purchaseOrder.findMany({ where: { siteId: { in: sites.map((s) => s.id) }, status: 'ISSUED' }, select: materialPoSelect });
  const { lines } = await materialsOf(pos, today);
  const siteOfPo = new Map(pos.map((p) => [p.id, p.siteId]));
  return sites.map((s) => {
    const mine = lines.filter((l) => siteOfPo.get(l.poId) === s.id);
    return {
      id: s.id,
      label: `JOB#${s.jobNumber} ${s.name}${s.active ? '' : ' (inactive)'}`,
      companyName: s.company?.name ?? null,
      openPos: new Set(mine.filter((l) => l.outstanding > 0).map((l) => l.poId)).size,
      overdue: mine.filter((l) => l.overdue).length,
    };
  });
}
