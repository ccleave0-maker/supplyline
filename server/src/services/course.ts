import type { CourseStep, CourseStepKey, CourseView } from '@supplyline/core/models';
import { paths } from '@supplyline/core/routes';
import type { AuthContext } from '../lib/auth';
import { db } from '../lib/db';
import { isSandbox } from '../lib/env';
import { notFound } from '../lib/errors';
import { accessibleCompanyIds, siteWhereFor } from './access';

// ---------------------------------------------------------------------------
// Guided course (sandbox copy of Bowron only)
//
// Seven hands-on steps through the main flow. Each step ticks itself off from
// real records in the person's organization, limited to what they can see
// (their companies / business units and jobs, as on the dashboard).
//
// What counts: trial organizations may be pre-filled with sample data when
// they're created, so a step only counts when the ACTION itself happened more
// than SAMPLE_GRACE_MS after the organization's createdAt. "The action" is the
// timestamp of the thing the step asks for, not just when the record was made:
//   order   – an order list submitted (OrderForm.submittedAt); lists Bowron makes
//             by itself from lines typed on a PO (sourcePurchaseOrderId) don't count
//   po      – a purchase order created (PurchaseOrder.createdAt)
//   send    – a PO sent to the vendor (PurchaseOrder.vendorSentAt, set whichever way
//             it went: straight away or after "Emails to review")
//   yard    – a vendor delivery received at a yard (YardReceipt.receivedAt; returns
//             coming back from a job don't count)
//   ship    – an outbound BOL issued (BillOfLading.issuedAt)
//   site    – an outbound BOL received at a job (SiteReceipt.receivedAt)
//   invoice – a vendor invoice logged (ApInvoice.createdAt) or dealt with: approved,
//             rejected, or an approval step decided (approvedAt / rejectedAt /
//             ApApproval.decidedAt)
// So acting on a sample record later (sending a sample PO, receiving a sample BOL)
// counts, because the person did it; the sample records themselves never do.
// Creator fields alone can't tell sample data apart: they're required on most
// models, so sample data has to name a user too.
// ---------------------------------------------------------------------------

/** Records made within this long of the organization's creation are sample data. */
export const SAMPLE_GRACE_MS = 60_000;

const STEPS: Omit<CourseStep, 'done'>[] = [
  {
    key: 'order',
    title: 'Raise an order for a job',
    what: 'Open Orders, start a list for a job, add a line or two and tap Finalize / Submit.',
    link: paths.orders(),
  },
  {
    key: 'po',
    title: 'Turn it into a purchase order',
    what: 'In Buying, open the new list, tick its lines and choose Add to PO… to make the purchase order.',
    link: paths.procurement(),
  },
  {
    key: 'send',
    title: 'Send the PO to the vendor',
    what: 'Open the PO and tap Send to vendor; in the sandbox the email comes to your own inbox instead of a real vendor.',
    link: paths.pos(),
  },
  {
    key: 'yard',
    title: 'Receive it at the yard',
    what: 'In Receive a delivery, look up the PO number and enter what arrived.',
    link: paths.yardReceive(),
  },
  {
    key: 'ship',
    title: 'Ship it to the job with a BOL',
    what: 'Make a new bill of lading (BOL) from the yard to the job and tap Issue BOL.',
    link: paths.bolNew(),
  },
  {
    key: 'site',
    title: 'Receive it on site',
    what: 'Open Receive a BOL, find it by its number and confirm what arrived at the job.',
    link: paths.bolReceive(),
  },
  {
    key: 'invoice',
    title: 'Review a vendor invoice',
    what: 'In Vendor invoices (AP), upload the vendor’s invoice (any PDF will do) and check it against the PO.',
    link: paths.ap(),
  },
];

export async function getCourse(auth: AuthContext): Promise<CourseView> {
  if (!isSandbox()) throw notFound('Page');
  const org = await db.organization.findUniqueOrThrow({ where: { id: auth.orgId }, select: { createdAt: true } });
  const after = { gt: new Date(org.createdAt.getTime() + SAMPLE_GRACE_MS) };
  const organizationId = auth.orgId;
  const companyId = { in: await accessibleCompanyIds(auth) };
  const siteId = { in: (await db.site.findMany({ where: await siteWhereFor(auth), select: { id: true } })).map((s) => s.id) };
  const found = (p: Promise<unknown>) => p.then((r) => r !== null);

  const [order, po, send, yard, ship, site, invoice] = await Promise.all([
    found(db.orderForm.findFirst({ where: { organizationId, companyId, siteId, sourcePurchaseOrderId: null, submittedAt: after }, select: { id: true } })),
    found(db.purchaseOrder.findFirst({ where: { organizationId, companyId, createdAt: after }, select: { id: true } })),
    found(db.purchaseOrder.findFirst({ where: { organizationId, companyId, vendorSentAt: after }, select: { id: true } })),
    found(db.yardReceipt.findFirst({ where: { organizationId, companyId, returnBolId: null, receivedAt: after }, select: { id: true } })),
    found(db.billOfLading.findFirst({ where: { organizationId, companyId, direction: 'OUTBOUND', issuedAt: after }, select: { id: true } })),
    found(
      db.siteReceipt.findFirst({
        where: { organizationId, siteId, site: { type: 'JOB' }, bol: { companyId, direction: 'OUTBOUND' }, receivedAt: after },
        select: { id: true },
      }),
    ),
    found(
      db.apInvoice.findFirst({
        where: { organizationId, companyId, OR: [{ createdAt: after }, { approvedAt: after }, { rejectedAt: after }, { approvals: { some: { decidedAt: after } } }] },
        select: { id: true },
      }),
    ),
  ]);

  const done: Record<CourseStepKey, boolean> = { order, po, send, yard, ship, site, invoice };
  const steps = STEPS.map((s) => ({ ...s, done: done[s.key] }));
  return {
    steps,
    doneCount: steps.filter((s) => s.done).length,
    total: steps.length,
    nextKey: steps.find((s) => !s.done)?.key ?? null,
  };
}
