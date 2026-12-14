'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { formatCad, formatDay, formatQty } from '../domain/inventory';
import { BOL_STATUS_LABELS, PO_STATUS_LABELS, type JobCostRow, type JobMaterialLine, type RepositoryOrderList, type SiteDetail } from '../models';
import { can } from '../permissions';
import { paths } from '../routes';
import { Badge, ButtonLink, Card, EmptyState, ErrorBanner, List, ListRow, PageHeader, PageLoading, cx } from '../ui/components';
import { ExportButtons } from '../ui/export';
import { useAsync, useWideScreen } from '../ui/hooks';
import { useAuthed } from '../ui/session';
import { useCourseSeen } from './course';
import { poTone } from './purchasing';

/** Who sees the job's costs: the same people the server lets in (jobGuard). */
export function canSeeJobCosts(user: Parameters<typeof can>[0] & { id: string }, site: Pick<SiteDetail, 'type' | 'projectManager'>): boolean {
  return site.type === 'JOB' && (can(user, 'po:view') || can(user, 'ap:work') || site.projectManager?.id === user.id);
}

/** Buttons on the job page: the PM view and this job's order & invoice repository. */
export function JobCostsLinks({ site }: { site: Pick<SiteDetail, 'id' | 'type' | 'projectManager'> }) {
  const { me } = useAuthed();
  if (!canSeeJobCosts(me.user, site)) return null;
  return (
    <div className="grid grid-cols-2 gap-2">
      <ButtonLink href={paths.jobCosts(site.id)} variant="secondary">
        Job costs & materials
      </ButtonLink>
      <ButtonLink href={paths.repository({ siteId: site.id })} variant="secondary">
        Orders & invoices (repository)
      </ButtonLink>
    </div>
  );
}

const money = (n: number) => formatCad(n);

function OrderLists({ lists }: { lists: RepositoryOrderList[] }) {
  if (!lists.length) return null;
  return (
    <span className="text-sm">
      {lists.map((l, i) => (
        <span key={l.id}>
          {i > 0 && ', '}
          <Link href={paths.order(l.id)} className="text-brand-ink underline">
            {l.label}
          </Link>
        </span>
      ))}
    </span>
  );
}

function MaterialTable({ lines, empty, show }: { lines: JobMaterialLine[]; empty: string; show: 'onOrder' | 'received' | 'overdue' }) {
  const wide = useWideScreen();
  if (!lines.length) return <p className="text-muted">{empty}</p>;
  const what = (l: JobMaterialLine) => (
    <>
      {l.description}
      {l.costCode && <span className="text-muted"> · {l.costCode}</span>}
    </>
  );
  const po = (l: JobMaterialLine) => (
    <>
      <Link href={paths.po(l.poId)} className="font-semibold text-brand-ink underline">
        {l.poLabel}
      </Link>{' '}
      <span className="text-muted">{l.vendorName}</span>
      {l.orderId && (
        <>
          {' · '}
          <Link href={paths.order(l.orderId)} className="text-brand-ink underline">
            {l.orderLabel}
          </Link>
        </>
      )}
    </>
  );
  if (!wide)
    return (
      <ul className="flex flex-col divide-y divide-line">
        {lines.map((l) => (
          <li key={l.poLineId} className="py-2">
            <div className="font-semibold">{what(l)}</div>
            <div className="text-sm">{po(l)}</div>
            <div className={cx('text-sm', l.overdue && 'font-semibold text-danger')}>
              Ordered {formatQty(l.ordered)} {l.uom} · received {formatQty(l.received)}
              {l.onTheWay > 0 && ` · on the way ${formatQty(l.onTheWay)}`}
              {show !== 'received' && ` · outstanding ${formatQty(l.outstanding)}`}
              {show !== 'received' && l.eta && ` · ETA ${formatDay(l.eta)}`}
              {l.overdue && ' · overdue'}
            </div>
          </li>
        ))}
      </ul>
    );
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-muted">
          <tr>
            <th className="px-2 py-1">Item</th>
            <th className="px-2 py-1">PO / order list</th>
            <th className="px-2 py-1 text-right">Ordered</th>
            <th className="px-2 py-1 text-right">Received</th>
            <th className="px-2 py-1 text-right">On the way</th>
            {show !== 'received' && <th className="px-2 py-1 text-right">Outstanding</th>}
            {show !== 'received' && <th className="px-2 py-1">ETA</th>}
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.poLineId} className={cx('border-t border-line align-top', l.overdue && show !== 'received' && 'text-danger')}>
              <td className="px-2 py-1">{what(l)}</td>
              <td className="px-2 py-1">{po(l)}</td>
              <td className="px-2 py-1 text-right whitespace-nowrap">
                {formatQty(l.ordered)} {l.uom}
              </td>
              <td className="px-2 py-1 text-right">{formatQty(l.received)}</td>
              <td className="px-2 py-1 text-right">{l.onTheWay ? formatQty(l.onTheWay) : '—'}</td>
              {show !== 'received' && <td className="px-2 py-1 text-right font-semibold">{formatQty(l.outstanding)}</td>}
              {show !== 'received' && (
                <td className="px-2 py-1 whitespace-nowrap">
                  {formatDay(l.eta)}
                  {l.overdue && ' · overdue'}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const costColumns = [
  { key: 'code', label: 'Cost code' },
  { key: 'desc', label: 'Description', width: 2 },
  { key: 'category', label: 'Category' },
  { key: 'budget', label: 'Budget', align: 'right' as const },
  { key: 'committed', label: 'Committed', align: 'right' as const },
  { key: 'invoiced', label: 'Invoiced vs POs', align: 'right' as const },
  { key: 'open', label: 'Open commitment', align: 'right' as const },
  { key: 'other', label: 'Other costs', align: 'right' as const },
  { key: 'left', label: 'Remaining', align: 'right' as const },
];
const costRow = (r: JobCostRow) => ({
  code: r.costCode,
  desc: r.description,
  category: r.category,
  budget: r.budget,
  committed: r.committed,
  invoiced: r.invoicedAgainstCommitments,
  open: r.openCommitment,
  other: r.otherCosts,
  left: r.remaining,
});

/** PM view: what's on order, on the way, received and late, and the money by cost code and PO. */
export function JobCostsScreen() {
  const id = useSearchParams().get('id') ?? '';
  const { api } = useAuthed();
  const view = useAsync(() => api.jobCosts(id), [api, id]);
  useCourseSeen('pm', !!view.data); // guided tour, sandbox only: once the job's costs have opened
  if (view.loading && !view.data) return <PageLoading />;
  if (view.error || !view.data) return <ErrorBanner error={view.error ?? 'Not found'} onRetry={view.reload} />;
  const v = view.data;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        back={paths.site(v.site.id)}
        title="Job costs & materials"
        docTitle={`Job costs · ${v.site.label}`}
        subtitle={`${v.site.label}${v.site.companyName ? ` · ${v.site.companyName}` : ''}${v.site.projectManagerName ? ` · PM ${v.site.projectManagerName}` : ''}`}
        actions={
          <>
            <ButtonLink href={paths.repository({ siteId: v.site.id })} variant="secondary">
              Orders & invoices
            </ButtonLink>
            <ButtonLink href={paths.orders(v.site.id)} variant="secondary">
              Order lists
            </ButtonLink>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Lines on order" value={v.onOrder.length} />
        <Stat label="Loads on the way" value={v.onTheWay.length} />
        <Stat label="Lines received" value={v.received.length} />
        <Stat label="Overdue" value={v.overdue.length} danger={v.overdue.length > 0} />
      </div>

      {v.overdue.length > 0 && (
        <Card title={`Outstanding and overdue (${v.overdue.length})`}>
          <MaterialTable lines={v.overdue} show="overdue" empty="Nothing overdue." />
        </Card>
      )}

      <Card title={`On order (${v.onOrder.length})`}>
        <MaterialTable lines={v.onOrder} show="onOrder" empty="Nothing waiting: every issued PO line is in." />
      </Card>

      <Card title={`On the way (${v.onTheWay.length})`}>
        {v.onTheWay.length ? (
          <List>
            {v.onTheWay.map((b) => (
              <ListRow
                key={b.id}
                href={paths.bol(b.id)}
                title={b.label}
                subtitle={`${b.lines} line${b.lines === 1 ? '' : 's'}${b.deliveryDate ? ` · delivery ${formatDay(b.deliveryDate)}` : ''}`}
                right={<Badge tone="brand">{BOL_STATUS_LABELS[b.status]}</Badge>}
              />
            ))}
          </List>
        ) : (
          <p className="text-muted">No loads moving to this job right now.</p>
        )}
      </Card>

      <Card title={`Received (${v.received.length})`}>
        <MaterialTable lines={v.received} show="received" empty="Nothing received yet." />
      </Card>

      {v.byCostCode && v.totals ? (
        <Card title="Money by cost code (CAD, before tax)">
          <p className="mb-2 text-sm text-muted">
            Committed is issued and complete POs. Invoiced counts approved and paid invoices against those POs (credits take away): matched to a line, or entered against the PO only (taken off what’s still open on its lines). Other costs are approved invoices on the job that aren’t against one of its POs.
            Remaining = budget − (invoiced + open commitment + other costs).
          </p>
          {v.byCostCode.length ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-muted">
                    <tr>
                      <th className="px-2 py-1">Cost code</th>
                      <th className="px-2 py-1 text-right">Budget</th>
                      <th className="px-2 py-1 text-right">Committed</th>
                      <th className="px-2 py-1 text-right">Invoiced vs POs</th>
                      <th className="px-2 py-1 text-right">Open commitment</th>
                      <th className="px-2 py-1 text-right">Other costs</th>
                      <th className="px-2 py-1 text-right">Remaining</th>
                    </tr>
                  </thead>
                  <tbody>
                    {v.byCostCode.map((r) => (
                      <tr key={r.costCode} className={cx('border-t border-line', r.over && 'text-danger')}>
                        <td className="px-2 py-1">
                          {r.costCode}
                          {r.description && <span className="text-muted"> {r.description}</span>}
                          {r.category && <span className="block text-xs text-muted">{r.category}</span>}
                        </td>
                        <td className="px-2 py-1 text-right">{money(r.budget)}</td>
                        <td className="px-2 py-1 text-right">{money(r.committed)}</td>
                        <td className="px-2 py-1 text-right">{money(r.invoicedAgainstCommitments)}</td>
                        <td className="px-2 py-1 text-right">{money(r.openCommitment)}</td>
                        <td className="px-2 py-1 text-right">{money(r.otherCosts)}</td>
                        <td className="px-2 py-1 text-right font-semibold">
                          {money(r.remaining)}
                          {r.over && ' ⚠'}
                        </td>
                      </tr>
                    ))}
                    <tr className="border-t-2 border-line font-bold">
                      <td className="px-2 py-1">Total</td>
                      <td className="px-2 py-1 text-right">{money(v.totals.budget)}</td>
                      <td className="px-2 py-1 text-right">{money(v.totals.committed)}</td>
                      <td className="px-2 py-1 text-right">{money(v.totals.invoicedAgainstCommitments)}</td>
                      <td className="px-2 py-1 text-right">{money(v.totals.openCommitment)}</td>
                      <td className="px-2 py-1 text-right">{money(v.totals.otherCosts)}</td>
                      <td className="px-2 py-1 text-right">{money(v.totals.remaining)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <ExportButtons className="mt-3" title={`Job costs ${v.site.label}`} companyId={v.site.companyId} columns={costColumns} rows={v.byCostCode.map(costRow)} csv />
            </>
          ) : (
            <p className="text-muted">No budget, POs or invoices yet.</p>
          )}
        </Card>
      ) : (
        <Card title="Money">
          <p className="text-muted">Prices on this company’s POs are hidden for your role.</p>
        </Card>
      )}

      {v.byPo && (
        <Card title="Money by PO (CAD, before tax)">
          {v.byPo.length ? (
            <List>
              {v.byPo.map((p) => (
                <li key={p.poId} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3">
                  <span className="min-w-0">
                    <Link href={paths.po(p.poId)} className="font-semibold text-brand-ink underline">
                      {p.poLabel}
                    </Link>{' '}
                    <span className="text-muted">{p.vendorName}</span> <Badge tone={poTone(p.status)}>{PO_STATUS_LABELS[p.status]}</Badge>
                    <span className="block">
                      <OrderLists lists={p.orderLists} />
                    </span>
                  </span>
                  <span className="text-right text-sm">
                    Committed {money(p.committed)} · invoiced {money(p.invoicedAgainstCommitments)}
                    <span className="block font-semibold">Open {money(p.openCommitment)}</span>
                  </span>
                </li>
              ))}
            </List>
          ) : (
            <p className="text-muted">No issued POs on this job yet.</p>
          )}
        </Card>
      )}
    </div>
  );
}

function Stat({ label, value, danger }: { label: string; value: number; danger?: boolean }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-3">
      <div className={cx('text-2xl font-bold', danger ? 'text-danger' : 'text-ink')}>{value}</div>
      <div className="text-sm text-muted">{label}</div>
    </div>
  );
}

/** "My jobs": the jobs this person is the project manager on. */
export function MyJobsScreen() {
  const { api } = useAuthed();
  const jobs = useAsync(() => api.myJobs(), [api]);
  return (
    <div>
      <PageHeader title="My jobs" subtitle="Jobs you’re the project manager on: what’s on order, late, and the money." />
      <ErrorBanner error={jobs.error} onRetry={jobs.reload} />
      {!jobs.data ? (
        jobs.error ? null : <PageLoading />
      ) : !jobs.data.length ? (
        <EmptyState title="You aren’t the project manager on any job">An admin sets the project manager on the job page.</EmptyState>
      ) : (
        <List>
          {jobs.data.map((j) => (
            <ListRow
              key={j.id}
              href={paths.jobCosts(j.id)}
              title={j.label}
              subtitle={`${j.companyName ? `${j.companyName} · ` : ''}${j.openPos} PO${j.openPos === 1 ? '' : 's'} with material to come`}
              right={j.overdue > 0 ? <Badge tone="danger">{`${j.overdue} overdue line${j.overdue === 1 ? '' : 's'}`}</Badge> : undefined}
            />
          ))}
        </List>
      )}
    </div>
  );
}
