// The PM view of one job, "Job costs & materials": what's on order, on the way, received and
// overdue, and the money by cost code and by PO — budget, committed, invoiced against those
// commitments, open commitment, other costs and what's left. Plus "My jobs" for project managers.
//
// "Invoiced against commitments" comes from the one shared rule (po-facts.ts), the same one the
// repository uses. BudgetCard's figures (getBudget) are left exactly as they were.

import { displayPoNumber, effectiveCostCode, etaToSite, formatListLabel, signedAmount, INVOICED_STATUSES, UNCODED } from '@supplyline/core/domain';
import type { JobCostRow, JobCostsView, JobMaterialLine, JobPoMoneyRow, MyJob, RepositoryOrderList } from '@supplyline/core/models';
import type { AuthContext } from '../lib/auth';
import { db } from '../lib/db';
import { jobGuard } from './accounting';
import { bolLabel } from './bols';
import { fileUrl } from './files';
import { arrivedByPoLine, bolLinesForPoLines, invoicedAgainstPoLines, poLineMoney, yardReceivedByPoLine } from './po-facts';
import { canSeePrices } from './purchasing';
import { todayLocal } from './project';

const n = (d: { toString(): string } | null | undefined) => (d == null ? 0 : Number(d));
const cents = (x: number) => Math.round(x * 100) / 100;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

export async function getJobCosts(auth: AuthContext, siteId: string): Promise<JobCostsView> {
  const site = await jobGuard(auth, siteId, false);
  const today = todayLocal();
  const [company, pm, pos, budgets, codes, invoices] = await Promise.all([
    site.companyId ? db.company.findUnique({ where: { id: site.companyId }, select: { name: true, settings: true } }) : null,
    site.projectManagerId ? db.user.findUnique({ where: { id: site.projectManagerId }, select: { name: true } }) : null,
    db.purchaseOrder.findMany({
      where: { siteId, status: { in: ['ISSUED', 'CLOSED'] } },
      orderBy: [{ orderedDate: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        poNumber: true,
        status: true,
        expectedDate: true,
        directBolId: true,
        vendor: { select: { name: true } },
        orderForm: { select: { id: true, listNo: true } },
        lines: {
          orderBy: [{ lineNo: 'asc' }, { createdAt: 'asc' }],
          select: { id: true, lineNo: true, description: true, uom: true, qty: true, unitCost: true, costCode: true, vendorEta: true, orderLine: { select: { lineNo: true, costCode: true, orderFormId: true, orderForm: { select: { listNo: true } } } } },
        },
      },
    }),
    db.jobBudget.findMany({ where: { siteId } }),
    site.companyId ? db.costCode.findMany({ where: { companyId: site.companyId, OR: [{ siteId: null }, { siteId }] }, select: { code: true, siteId: true, description: true, category: true } }) : [],
    db.apInvoice.findMany({
      where: { siteId, status: { in: [...INVOICED_STATUSES] } },
      select: { kind: true, subtotal: true, total: true, gst: true, pst: true, costCode: true, lines: { select: { amount: true, qty: true, unitPrice: true, poLineId: true, poLine: { select: { costCode: true, orderLine: { select: { costCode: true } } } } } } },
    }),
  ]);
  const showPrices = canSeePrices(auth, { company: { settings: company?.settings ?? null }, site });
  const lineIds = pos.flatMap((p) => p.lines.map((l) => l.id));
  const [yardReceived, bolLines, invoiced] = await Promise.all([
    yardReceivedByPoLine(lineIds),
    bolLinesForPoLines(
      lineIds,
      pos.map((p) => p.directBolId).filter((x): x is string => !!x),
    ),
    invoicedAgainstPoLines(lineIds),
  ]);
  const arrived = arrivedByPoLine(yardReceived, bolLines);

  // ---- Materials
  const lines: JobMaterialLine[] = pos.flatMap((po) =>
    po.lines.map((l, i) => {
      const legs = bolLines.filter((b) => b.poLineId === l.id);
      const ordered = n(l.qty);
      const received = r3(arrived.get(l.id) ?? 0);
      // On BOLs that have left and aren't all received yet (any leg still moving it).
      const onTheWay = r3(legs.filter((b) => b.bol.status === 'ISSUED' || b.bol.status === 'PARTIALLY_RECEIVED').reduce((t, b) => t + Math.max(0, b.qty - b.received), 0));
      const outstanding = r3(Math.max(0, ordered - received));
      const { eta } = etaToSite({ drops: legs.map((b) => ({ plannedDate: b.drop.plannedDate, toSite: b.drop.siteId === siteId, done: b.drop.done })), lineEtas: [day(l.vendorEta)], expectedDate: day(po.expectedDate) });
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
        orderLabel: l.orderLine ? `${formatListLabel(site.jobNumber, l.orderLine.orderForm.listNo)} L${l.orderLine.lineNo}` : null,
      };
    }),
  );
  const bolIds = [...new Set(bolLines.map((b) => b.bol.id))];
  const moving = await db.billOfLading.findMany({
    where: {
      organizationId: auth.orgId,
      status: { in: ['ISSUED', 'PARTIALLY_RECEIVED'] },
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
  for (const b of budgets) row(b.costCode).budget = cents(row(b.costCode).budget + n(b.amount));
  const byPo: JobPoMoneyRow[] = [];
  const committedLineIds = new Set<string>();
  for (const po of pos) {
    const p: JobPoMoneyRow = { poId: po.id, poNumber: po.poNumber, poLabel: displayPoNumber(po.poNumber), vendorName: po.vendor.name, status: po.status, committed: 0, invoicedAgainstCommitments: 0, openCommitment: 0, orderLists: listsOf(po, site.jobNumber) };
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
  // Other costs: approved / paid invoices on the job not matched to one of its committed PO lines.
  for (const inv of invoices) {
    if (!inv.lines.length) {
      const amt = inv.subtotal != null ? n(inv.subtotal) : n(inv.total) - n(inv.gst) - n(inv.pst);
      const r = row(inv.costCode ?? UNCODED);
      r.otherCosts = cents(r.otherCosts + signedAmount(inv.kind, Math.abs(amt)));
      continue;
    }
    for (const l of inv.lines) {
      if (l.poLineId && committedLineIds.has(l.poLineId)) continue;
      const amt = l.amount != null ? n(l.amount) : n(l.qty) * n(l.unitPrice);
      const r = row(effectiveCostCode(l.poLine?.costCode, l.poLine?.orderLine?.costCode) ?? inv.costCode ?? UNCODED);
      r.otherCosts = cents(r.otherCosts + signedAmount(inv.kind, Math.abs(amt)));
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
    onTheWay: moving.map((b) => ({ id: b.id, label: bolLabel(b), status: b.status, deliveryDate: day(b.stops.at(-1)?.plannedDate), lines: b._count.lines, fileUrl: fileUrl(b.pdfFileId) })),
    received: lines.filter((l) => l.received > 0),
    overdue: lines.filter((l) => l.overdue),
    byCostCode: showPrices ? byCostCode : null,
    byPo: showPrices ? byPo : null,
    totals: showPrices
      ? { budget: sum('budget'), committed: sum('committed'), invoicedAgainstCommitments: sum('invoicedAgainstCommitments'), openCommitment: sum('openCommitment'), otherCosts: sum('otherCosts'), remaining: sum('remaining') }
      : null,
  };
}

function listsOf(po: { orderForm: { id: string; listNo: number | null } | null; lines: { orderLine: { orderFormId: string; orderForm: { listNo: number | null } } | null }[] }, jobNumber: string): RepositoryOrderList[] {
  const out = new Map<string, RepositoryOrderList>();
  for (const l of po.lines) if (l.orderLine && !out.has(l.orderLine.orderFormId)) out.set(l.orderLine.orderFormId, { id: l.orderLine.orderFormId, label: formatListLabel(jobNumber, l.orderLine.orderForm.listNo), madeFromPo: l.orderLine.orderFormId === po.orderForm?.id });
  if (po.orderForm && !out.has(po.orderForm.id)) out.set(po.orderForm.id, { id: po.orderForm.id, label: formatListLabel(jobNumber, po.orderForm.listNo), madeFromPo: true });
  return [...out.values()];
}

/** Jobs this person is the project manager of. */
export async function myJobs(auth: AuthContext): Promise<MyJob[]> {
  const today = new Date(`${todayLocal()}T00:00:00Z`);
  const sites = await db.site.findMany({
    where: { organizationId: auth.orgId, type: 'JOB', projectManagerId: auth.userId },
    select: {
      id: true,
      jobNumber: true,
      name: true,
      active: true,
      company: { select: { name: true } },
      purchaseOrders: { where: { status: 'ISSUED' }, select: { expectedDate: true } },
    },
    orderBy: [{ active: 'desc' }, { jobNumber: 'asc' }],
  });
  return sites.map((s) => ({
    id: s.id,
    label: `JOB#${s.jobNumber} ${s.name}${s.active ? '' : ' (inactive)'}`,
    companyName: s.company?.name ?? null,
    openPos: s.purchaseOrders.length,
    overdue: s.purchaseOrders.filter((p) => p.expectedDate && p.expectedDate < today).length,
  }));
}

