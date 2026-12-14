'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { jobForNewOrder } from '../domain/order-validation';
import { ORDER_STATUS_LABELS } from '../domain/status';
import { can } from '../permissions';
import { paths } from '../routes';
import { Badge, Button, Card, EmptyState, ErrorBanner, List, ListRow, PageHeader, PageLoading, SelectField } from '../ui/components';
import { useAction, useAsync, useWideScreen } from '../ui/hooks';
import { useAuthed, useLive } from '../ui/session';
import { statusTone } from './order';
import { OrderListDropZone } from './documents';

export function OrdersScreen() {
  const router = useRouter();
  const params = useSearchParams();
  const { api, me, activeCompany } = useAuthed();
  const [siteId, setSiteId] = useState(params.get('siteId') ?? '');
  const [status, setStatus] = useState('');

  const jobs = useAsync(() => api.sites.list({ type: 'JOB', companyId: activeCompany?.id }), [api, activeCompany?.id]);
  const orders = useAsync(
    () => api.orders.list({ siteId: siteId || undefined, companyId: activeCompany?.id, status: status || undefined }),
    [api, siteId, status, activeCompany?.id],
  );
  useLive(() => void orders.reload());

  const canCreate = can(me.user, 'order:create');
  const wide = useWideScreen();
  const jobSelect = useRef<HTMLSelectElement>(null);
  /** "+ New order list" was tapped with no job chosen: the next job picked starts the list. */
  const [pickingJob, setPickingJob] = useState(false);
  const create = useAction(async (forSite: string) => {
    const { id } = await api.orders.create(forSite);
    router.push(paths.order(id));
  });
  const startNew = useCallback(() => {
    const job = jobForNewOrder((jobs.data ?? []).map((j) => j.id), siteId);
    if (job) return void create.run(job);
    setPickingJob(true);
    jobSelect.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    jobSelect.current?.focus({ preventScroll: true });
  }, [jobs.data, siteId, create]);

  // Arrived from Home's "+ New order list": start once the jobs are known. `new=1` is taken out of the
  // address first (replace, not push), so pressing Back from the new list comes back to the plain list
  // instead of loading ?new=1 again and making another empty draft each time.
  const wantsNew = params.get('new') === '1';
  const started = useRef(false);
  useEffect(() => {
    if (!wantsNew || !canCreate || !jobs.data || started.current) return;
    started.current = true;
    router.replace(paths.orders(siteId || undefined));
    startNew();
  }, [wantsNew, canCreate, jobs.data, startNew, router, siteId]);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Order lists"
        subtitle={activeCompany?.name}
        actions={
          canCreate && (
            <Button busy={create.busy} onClick={startNew}>
              + New order list
            </Button>
          )
        }
      />
      <ErrorBanner error={create.error} />
      {pickingJob && !siteId && (
        <p role="status" className="rounded-lg border border-brand bg-surface p-3 font-semibold text-ink">
          Which job is the new order list for? Pick it below.
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          ref={jobSelect}
          label="Job"
          placeholder="All my jobs"
          value={siteId}
          onChange={(e) => {
            const v = e.target.value;
            setSiteId(v);
            router.replace(paths.orders(v || undefined));
            if (pickingJob && v) {
              setPickingJob(false);
              void create.run(v);
            }
          }}
          options={(jobs.data ?? []).map((j) => ({ value: j.id, label: `JOB#${j.jobNumber} · ${j.name}` }))}
        />
        <SelectField
          label="Status"
          placeholder="Any status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          options={Object.entries(ORDER_STATUS_LABELS).map(([value, label]) => ({ value, label }))}
        />
      </div>

      {canCreate && siteId && (
        <Card>
          <Button busy={create.busy} onClick={() => void create.run(siteId)} className="w-full sm:w-auto">
            + New order list for this job
          </Button>
          <OrderListDropZone siteId={siteId} compact={!wide} />
        </Card>
      )}

      <ErrorBanner error={orders.error} onRetry={orders.reload} />
      {orders.loading && !orders.data ? (
        <PageLoading />
      ) : orders.data?.length ? (
        <List>
          {orders.data.map((o) => (
            <ListRow
              key={o.id}
              href={paths.order(o.id)}
              title={`${o.label} · ${o.siteName}`}
              subtitle={`${o.lineCount} line${o.lineCount === 1 ? '' : 's'} · ${
                o.submittedAt ? `submitted ${new Date(o.submittedAt).toLocaleDateString('en-CA', { dateStyle: 'medium' })} by ${o.submittedByName}` : `started by ${o.createdByName}`
              }`}
              right={<Badge tone={statusTone(o.status)}>{ORDER_STATUS_LABELS[o.status]}</Badge>}
            />
          ))}
        </List>
      ) : (
        <EmptyState title={siteId ? 'No order lists for this job yet' : 'No order lists yet'}>
          {canCreate ? (siteId ? 'Tap “+ New order list” to start one.' : 'Tap “+ New order list” and pick the job.') : undefined}
        </EmptyState>
      )}
    </div>
  );
}
