'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { usePlatform } from '@supplyline/platform';
import { formatCad, formatDay } from '../domain/inventory';
import { poFileName } from '../domain/numbering';
import {
  AP_STATUS_LABELS,
  BOL_STATUS_LABELS,
  DEFAULT_REPOSITORY_COLUMNS,
  INVOICE_STATE_LABELS,
  INVOICE_STATES,
  PO_STATUS_LABELS,
  REPOSITORY_COLUMNS,
  REPOSITORY_SORT_LABELS,
  REPOSITORY_SORTS,
  type ExportColumn,
  type InvoiceState,
  type MissingInvoiceResult,
  type PoStatus,
  type RepositoryColumnKey,
  type RepositoryQuery,
  type RepositoryRow,
  type RepositorySort,
} from '../models';
import { paths } from '../routes';
import { Badge, Button, Card, Checkbox, ConfirmDialog, EmptyState, ErrorBanner, FilterTabs, Notice, PageHeader, PageLoading, SelectField, TextArea, TextField, cx } from '../ui/components';
import { ExportButtons, OpenPdfButton, type ExportRow } from '../ui/export';
import { useAction, useAsync, useDebounced, useWideScreen } from '../ui/hooks';
import { useAuthed } from '../ui/session';
import { useCourseSeen } from './course';
import { poTone } from './purchasing';

// Arrived at a yard or delivered to site (wider than the PO screens' "Received", which counts yard receipts only).
const RECEIVED: Record<RepositoryRow['received'], string> = { NONE: 'Nothing arrived', PART: 'Part arrived', FULL: 'All arrived' };
const ETA_FROM: Record<NonNullable<RepositoryRow['etaFrom']>, string> = { BOL: 'BOL drop', LINE: 'vendor ETA', PO: 'expected date' };
const STATUS_FILTERS: { value: string; label: string; status?: PoStatus[] }[] = [
  { value: '', label: 'All statuses (drafts too)' },
  { value: 'OPEN', label: 'Open (draft, waiting, issued)', status: ['DRAFT', 'PENDING_APPROVAL', 'ISSUED'] },
  ...(['DRAFT', 'PENDING_APPROVAL', 'ISSUED', 'CLOSED', 'CANCELLED'] as const).map((s) => ({ value: s, label: PO_STATUS_LABELS[s], status: [s] })),
];
const invoiceTone = (s: InvoiceState) => (s === 'FULL' ? 'ok' : s === 'MISSING' || s === 'REJECTED' ? 'danger' : s === 'NONE' ? 'neutral' : 'brand');
const PAGE_SIZE = 25;

/** The column choice is kept per person on this device. */
const columnsKey = (userId: string) => `repository.columns.${userId}`;

function useColumnChoice(userId: string) {
  const platform = usePlatform();
  const [chosen, setChosen] = useState<RepositoryColumnKey[]>(DEFAULT_REPOSITORY_COLUMNS);
  useEffect(() => {
    let live = true;
    void platform.prefs.get(columnsKey(userId)).then((saved) => {
      if (!live || !saved) return;
      try {
        const keys = (JSON.parse(saved) as string[]).filter((k): k is RepositoryColumnKey => REPOSITORY_COLUMNS.some((c) => c.key === k));
        if (keys.length) setChosen(keys);
      } catch {
        /* a bad saved value: keep the defaults */
      }
    });
    return () => {
      live = false;
    };
  }, [platform, userId]);
  const toggle = (key: RepositoryColumnKey, on: boolean) => {
    setChosen((was) => {
      // Keep the screen's column order, whatever order they were ticked in.
      const next = REPOSITORY_COLUMNS.filter((col) => 'always' in col || (col.key === key ? on : was.includes(col.key))).map((col) => col.key);
      void platform.prefs.set(columnsKey(userId), JSON.stringify(next));
      return next;
    });
  };
  const reset = () => {
    setChosen(DEFAULT_REPOSITORY_COLUMNS);
    void platform.prefs.remove(columnsKey(userId));
  };
  return { chosen, toggle, reset };
}

/** The text of one cell, for Excel / CSV / PDF. */
function exportValue(r: RepositoryRow, key: RepositoryColumnKey): string | number | null {
  switch (key) {
    case 'poNumber':
      return r.poLabel;
    case 'company':
      return r.companyName;
    case 'target':
      return r.target;
    case 'status':
      return PO_STATUS_LABELS[r.status];
    case 'orderedDate':
      return r.orderedDate;
    case 'received':
      return RECEIVED[r.received];
    case 'orderLists':
      return r.orderLists.map((l) => l.label).join(', ');
    case 'vendor':
      return r.vendorName;
    case 'vendorContact':
      return r.vendorContact;
    case 'emails':
      return r.emails.map((e) => `${e.who} ${e.email}`).join('; ');
    case 'shipTo':
      return r.shipTo;
    case 'eta':
      return r.eta ? `${r.eta}${r.overdue ? ' (overdue)' : ''}` : null;
    case 'total':
      return r.money?.totals.total ?? null;
    case 'invoiced':
      return r.money?.invoiced ?? null;
    case 'openCommitment':
      return r.money?.openCommitment ?? null;
    case 'costCodes':
      return r.costCodes.join(', ');
    case 'category':
      return r.category;
    case 'invoiceState':
      return INVOICE_STATE_LABELS[r.invoiceState] + (r.invoiceRequestedAt ? ` · requested ${r.invoiceRequestedAt.slice(0, 10)}` : '');
    case 'invoices':
      return r.invoices
        .map((i) => `${i.kind === 'CREDIT' ? 'Credit ' : ''}${i.invoiceNumber ?? 'no #'} ${AP_STATUS_LABELS[i.status]}${i.amount != null ? ` ${formatCad(i.amount)}` : ''}`)
        .join('; ');
    case 'bols':
      return [...r.bols.map((b) => `${b.label} (${BOL_STATUS_LABELS[b.status]})`), ...r.paperwork.map((p) => `Yard receipt ${p.receivedAt.slice(0, 10)}`)].join('; ');
  }
}

export function RepositoryScreen() {
  const { api, me } = useAuthed();
  useCourseSeen('repository'); // guided tour, sandbox only
  const params = useSearchParams();
  const wide = useWideScreen();
  const siteId = params.get('siteId') ?? '';
  const startState = params.get('invoiceState');
  const [companyId, setCompanyId] = useState('');
  const [vendor, setVendor] = useState('');
  const [statusKey, setStatusKey] = useState('');
  const [invoiceState, setInvoiceState] = useState<InvoiceState | ''>(INVOICE_STATES.includes(startState as InvoiceState) ? (startState as InvoiceState) : '');
  const [costCode, setCostCode] = useState('');
  const [category, setCategory] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [text, setText] = useState(params.get('q') ?? '');
  const q = useDebounced(text.trim());
  const [sort, setSort] = useState<RepositorySort>('orderedDate');
  const [dir, setDir] = useState<'asc' | 'desc'>('desc');
  const [showColumns, setShowColumns] = useState(false);
  const { chosen, toggle, reset } = useColumnChoice(me.user.id);
  const [asking, setAsking] = useState<RepositoryRow | null>(null);
  const [note, setNote] = useState('');
  const [sent, setSent] = useState<MissingInvoiceResult | null>(null);

  const filters: RepositoryQuery = {
    siteId: siteId || undefined,
    companyId: companyId || undefined,
    vendor: vendor || undefined,
    status: STATUS_FILTERS.find((s) => s.value === statusKey)?.status,
    invoiceState: invoiceState || undefined,
    costCode: costCode || undefined,
    category: category || undefined,
    from: from || undefined,
    to: to || undefined,
    q: q || undefined,
    sort,
    dir,
  };
  const filterKey = JSON.stringify(filters);
  // A new filter starts again on page 1.
  const [paging, setPaging] = useState({ key: filterKey, page: 1 });
  const page = paging.key === filterKey ? paging.page : 1;
  const setPage = (fn: (p: number) => number) => setPaging({ key: filterKey, page: fn(page) });
  const data = useAsync(() => api.repository.list({ ...filters, page, pageSize: PAGE_SIZE }), [filterKey, page]);
  const site = useAsync(() => (siteId ? api.sites.get(siteId) : Promise.resolve(null)), [siteId]);
  const unmatched = useAsync(() => (siteId ? Promise.resolve([]) : api.repository.unmatched({ companyId: companyId || null, q: q || undefined })), [siteId, companyId, q]);

  const request = useAction(async () => {
    if (!asking) return;
    const r = await api.repository.requestInvoice(asking.id, { note: note.trim() || null });
    setSent(r);
    setAsking(null);
    setNote('');
    await data.reload();
  });

  const d = data.data;
  const showMoney = !!d?.rows.some((r) => r.showPrices);
  const columns = REPOSITORY_COLUMNS.filter((col) => chosen.includes(col.key) && (!('money' in col) || showMoney));
  const exportColumns: ExportColumn[] = columns.map((col) => ({ key: col.key, label: col.label, ...('money' in col ? { align: 'right' as const } : {}) }));
  const toExport = (rows: RepositoryRow[]): ExportRow[] => rows.map((r) => Object.fromEntries(columns.map((col) => [col.key, exportValue(r, col.key)])));
  const pages = d ? Math.max(1, Math.ceil(d.total / d.pageSize)) : 1;
  const siteLabel = site.data ? `JOB#${site.data.jobNumber} ${site.data.name}` : null;

  const tabs = useMemo(() => [{ key: '' as const, label: 'All' }, ...INVOICE_STATES.map((s) => ({ key: s, label: INVOICE_STATE_LABELS[s] }))], []);

  return (
    <div>
      <PageHeader
        title="Order & invoice repository"
        docTitle={siteLabel ? `Repository · ${siteLabel}` : 'Order & invoice repository'}
        back={siteId ? paths.site(siteId) : undefined}
        subtitle={siteId ? (siteLabel ?? 'This job') : 'Every PO with its order lists, invoices, BOLs and paperwork, across your companies.'}
        actions={
          siteId ? (
            <Link href={paths.jobCosts(siteId)} className="inline-flex min-h-12 items-center rounded-lg px-3 font-semibold text-brand-ink underline">
              Job costs & materials
            </Link>
          ) : undefined
        }
      />
      <ErrorBanner error={site.error} />
      {sent && <Notice tone={sent.state === 'SENT' ? 'ok' : 'warn'}>{sent.message}</Notice>}

      <Card className="mb-4">
        <div className="mb-3 overflow-x-auto">
          <FilterTabs label="Invoice state" value={invoiceState} onChange={setInvoiceState} tabs={tabs} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <TextField label="Search" type="search" placeholder="PO #, vendor, item, invoice #, LIST#3, BOL #12" value={text} onChange={(e) => setText(e.target.value)} />
          {!siteId && me.companies.length > 1 && (
            <SelectField label="Company" value={companyId} onChange={(e) => setCompanyId(e.target.value)} placeholder="All companies" options={me.companies.map((co) => ({ value: co.id, label: co.name }))} />
          )}
          <SelectField label="Vendor" value={vendor} onChange={(e) => setVendor(e.target.value)} placeholder="All vendors" options={(d?.options.vendors ?? []).map((v) => ({ value: v, label: v }))} />
          <SelectField label="PO status" value={statusKey} onChange={(e) => setStatusKey(e.target.value)} options={STATUS_FILTERS.map((s) => ({ value: s.value, label: s.label }))} />
          <SelectField label="Cost code" value={costCode} onChange={(e) => setCostCode(e.target.value)} placeholder="All cost codes" options={(d?.options.costCodes ?? []).map((v) => ({ value: v, label: v }))} />
          <SelectField label="Category" value={category} onChange={(e) => setCategory(e.target.value)} placeholder="All categories" options={(d?.options.categories ?? []).map((v) => ({ value: v, label: v }))} />
          <TextField label="Ordered from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <TextField label="Ordered to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          <SelectField label="Sort by" value={sort} onChange={(e) => setSort(e.target.value as RepositorySort)} options={REPOSITORY_SORTS.filter((s) => s !== 'total' || showMoney).map((s) => ({ value: s, label: REPOSITORY_SORT_LABELS[s] }))} />
          <SelectField
            label="Order"
            value={dir}
            onChange={(e) => setDir(e.target.value as 'asc' | 'desc')}
            options={[
              { value: 'desc', label: 'Newest / highest / Z first' },
              { value: 'asc', label: 'Oldest / lowest / A first' },
            ]}
          />
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="secondary" aria-expanded={showColumns} onClick={() => setShowColumns((s) => !s)}>
            Columns ({columns.length})
          </Button>
          {d && (
            <ExportButtons
              title={siteLabel ? `PO repository ${siteLabel}` : 'PO repository'}
              subtitle={`${d.total} PO${d.total === 1 ? '' : 's'}`}
              companyId={companyId || null}
              columns={exportColumns}
              rows={toExport(d.rows)}
              csv
              loadRows={async () => toExport((await api.repository.list({ ...filters, page: 1, pageSize: 5000 })).rows)}
            />
          )}
        </div>
        {showColumns && (
          <fieldset className="mt-3 rounded-lg border border-line p-3">
            <legend className="px-1 font-semibold">Show these columns (saved on this device)</legend>
            <div className="grid sm:grid-cols-2 lg:grid-cols-4">
              {REPOSITORY_COLUMNS.filter((col) => !('money' in col) || showMoney).map((col) => (
                <Checkbox key={col.key} label={col.label} checked={chosen.includes(col.key)} disabled={'always' in col} onChange={(on) => toggle(col.key, on)} />
              ))}
            </div>
            <Button variant="ghost" onClick={reset}>
              Back to the usual columns
            </Button>
          </fieldset>
        )}
      </Card>

      <ErrorBanner error={data.error} onRetry={() => void data.reload()} />
      {!d ? (
        data.error ? null : <PageLoading />
      ) : !d.rows.length ? (
        <EmptyState title="No purchase orders match">Try fewer filters, or a different search.</EmptyState>
      ) : (
        <>
          {d.truncated && <Notice>More POs match than can be sorted at once. Only the most recent 5,000 are shown: narrow the filters to see older ones.</Notice>}
          <p className="mb-2 text-sm text-muted" aria-live="polite">
            {d.total} PO{d.total === 1 ? '' : 's'} · page {d.page} of {pages}
          </p>
          {wide ? (
            <div className="overflow-x-auto rounded-xl border border-line bg-surface">
              <table className="w-full text-left text-sm">
                <thead className="text-muted">
                  <tr>
                    {columns.map((col) => (
                      <th key={col.key} scope="col" className={cx('px-2 py-2 align-bottom', 'money' in col && 'text-right')}>
                        {col.label}
                      </th>
                    ))}
                    {d.canRequestInvoices && <th className="px-2 py-2" aria-label="Actions" />}
                  </tr>
                </thead>
                <tbody>
                  {d.rows.map((r) => (
                    <tr key={r.id} className="border-t border-line align-top">
                      {columns.map((col) => (
                        <td key={col.key} className={cx('px-2 py-2', 'money' in col && 'text-right whitespace-nowrap')}>
                          <Cell row={r} col={col.key} />
                        </td>
                      ))}
                      {d.canRequestInvoices && (
                        <td className="px-2 py-2">
                          <RequestButton row={r} onAsk={setAsking} />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {d.rows.map((r) => (
                <Card key={r.id}>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2">
                    {columns.map((col) => (
                      <div key={col.key} className="contents">
                        <dt className="text-sm text-muted">{col.label}</dt>
                        <dd className="min-w-0 break-words">
                          <Cell row={r} col={col.key} />
                        </dd>
                      </div>
                    ))}
                  </dl>
                  {d.canRequestInvoices && (
                    <div className="mt-2">
                      <RequestButton row={r} onAsk={setAsking} />
                    </div>
                  )}
                </Card>
              ))}
            </div>
          )}
          {pages > 1 && (
            <nav className="mt-3 flex flex-wrap items-center gap-2" aria-label="Pages">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                ‹ Previous
              </Button>
              <span className="text-muted">
                Page {d.page} of {pages}
              </span>
              <Button variant="secondary" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                Next ›
              </Button>
            </nav>
          )}
        </>
      )}

      {!siteId && (unmatched.data?.length ?? 0) > 0 && (
        <Card className="mt-4" title={`Invoices not matched to a PO (${unmatched.data!.length})`}>
          <p className="mb-2 text-sm text-muted">Invoices in AP that aren’t on any PO yet. Match them to their PO in AP so they count against it.</p>
          <ul className="flex flex-col divide-y divide-line">
            {unmatched.data!.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  <span className="font-semibold">{i.vendorName ?? 'Unknown vendor'}</span> · invoice {i.invoiceNumber ?? '(no number)'} · {formatDay(i.invoiceDate)}
                  {i.poNumberText && <span className="text-muted"> · says PO {i.poNumberText}</span>}
                  <span className="text-muted"> · {i.companyName}</span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <Badge>{AP_STATUS_LABELS[i.status]}</Badge>
                  {i.amount != null && <span className="font-semibold">{formatCad(i.amount)}</span>}
                  {i.fileUrl && <FileLink url={i.fileUrl} label="Open copy" />}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <ErrorBanner error={unmatched.error} />

      <ConfirmDialog
        open={!!asking}
        title={`Ask for the invoice on ${asking?.poLabel ?? ''}`}
        confirmLabel="Send the request"
        busy={request.busy}
        error={request.error}
        onConfirm={() => void request.run()}
        onCancel={() => {
          setAsking(null);
          request.setError(null);
        }}
      >
        <p className="mb-3">
          Emails {asking?.vendorName} asking for the invoice. It goes to their accounts (AP) contact, else the contact on the PO, else the vendor contact. With no address on file it waits in
          Emails to review.
        </p>
        <TextArea label="Note to add (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
      </ConfirmDialog>
    </div>
  );
}

function RequestButton({ row, onAsk }: { row: RepositoryRow; onAsk: (r: RepositoryRow) => void }) {
  if (!row.canRequestInvoice) return null;
  return (
    <Button variant={row.missingInvoice ? 'secondary' : 'ghost'} className="whitespace-nowrap" onClick={() => onAsk(row)}>
      Missing invoice
    </Button>
  );
}

function FileLink({ url, label }: { url: string; label: string }) {
  const { api } = useAuthed();
  return (
    <a href={api.fileUrl(url) ?? undefined} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center font-semibold text-brand-ink underline">
      {label}
    </a>
  );
}

function Cell({ row: r, col }: { row: RepositoryRow; col: RepositoryColumnKey }): ReactNode {
  const { api } = useAuthed();
  switch (col) {
    case 'poNumber':
      return (
        <div className="flex flex-col items-start">
          {r.canOpenPo ? (
            <Link href={paths.po(r.id)} className="font-semibold text-brand-ink underline">
              {r.poLabel}
            </Link>
          ) : (
            <span className="font-semibold">{r.poLabel}</span>
          )}
          <OpenPdfButton label="Open PO copy" ariaLabel={`Open a copy of ${r.poLabel}`} fileName={poFileName(r.poNumber, !r.showPrices)} load={() => api.repository.poPdf(r.id, !r.showPrices)} />
        </div>
      );
    case 'company':
      return r.companyName;
    case 'target':
      return r.siteId ? (
        <Link href={paths.site(r.siteId)} className="text-brand-ink underline">
          {r.target}
        </Link>
      ) : (
        r.target
      );
    case 'status':
      return <Badge tone={poTone(r.status)}>{PO_STATUS_LABELS[r.status]}</Badge>;
    case 'orderedDate':
      return formatDay(r.orderedDate);
    case 'received':
      return RECEIVED[r.received];
    case 'orderLists':
      return r.orderLists.length ? (
        <ul>
          {r.orderLists.map((l) => (
            <li key={l.id}>
              <Link href={paths.order(l.id)} className="text-brand-ink underline">
                {l.label}
              </Link>
              {l.madeFromPo && <span className="text-muted"> (made from this PO)</span>}
            </li>
          ))}
        </ul>
      ) : (
        <span className="text-muted">—</span>
      );
    case 'vendor':
      return r.vendorName;
    case 'vendorContact':
      return r.vendorContact ?? <span className="text-muted">—</span>;
    case 'emails':
      return r.emails.length ? (
        <ul>
          {r.emails.map((e) => (
            <li key={e.email}>
              <span className="text-muted">{e.who} </span>
              <a href={`mailto:${e.email}`} className="break-all text-brand-ink underline">
                {e.email}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <span className="text-muted">No email on file</span>
      );
    case 'shipTo':
      return r.shipTo ?? <span className="text-muted">—</span>;
    case 'eta':
      return r.eta ? (
        <span className={cx(r.overdue && 'font-semibold text-danger')}>
          {formatDay(r.eta)}
          {r.etaFrom && <span className="block text-xs text-muted">from {ETA_FROM[r.etaFrom]}</span>}
          {r.overdue && <span className="block">Overdue</span>}
        </span>
      ) : (
        <span className="text-muted">—</span>
      );
    case 'total':
      return r.money ? formatCad(r.money.totals.total) : '—';
    case 'invoiced':
      return r.money ? formatCad(r.money.invoiced) : '—';
    case 'openCommitment':
      return r.money ? formatCad(r.money.openCommitment) : '—';
    case 'costCodes':
      return r.costCodes.join(', ') || <span className="text-muted">—</span>;
    case 'category':
      return r.category;
    case 'invoiceState':
      return (
        <div className="flex flex-col items-start gap-1">
          <Badge tone={invoiceTone(r.invoiceState)}>{INVOICE_STATE_LABELS[r.invoiceState]}</Badge>
          {r.invoiceRequestedAt && (
            <span className="text-xs text-muted">
              Invoice requested {formatDay(r.invoiceRequestedAt.slice(0, 10))}
              {r.invoiceRequestHeld && ' (waiting in Emails to review)'}
            </span>
          )}
          {r.invoiceRequestFailedAt && <span className="text-xs text-danger">Invoice request on {formatDay(r.invoiceRequestFailedAt.slice(0, 10))} didn’t go out — ask again</span>}
        </div>
      );
    case 'invoices':
      return r.invoices.length ? (
        <ul className="flex flex-col gap-1">
          {r.invoices.map((i) => (
            <li key={i.id}>
              <span className="font-semibold">
                {i.kind === 'CREDIT' ? 'Credit ' : ''}
                {i.invoiceNumber ?? '(no number)'}
              </span>{' '}
              <span className="text-muted">{formatDay(i.invoiceDate)}</span> · {AP_STATUS_LABELS[i.status]}
              {i.amount != null && <> · {formatCad(i.amount)}</>}
              {i.status === 'REJECTED' && (
                <span className="block text-xs text-danger">
                  {i.rejectedReason ? `Rejected: ${i.rejectedReason}` : 'Rejected'}
                  {i.rejectionSentAt ? ` · letter sent ${formatDay(i.rejectionSentAt.slice(0, 10))}${i.rejectionSentTo ? ` to ${i.rejectionSentTo}` : ''}` : ' · letter not sent yet'}
                </span>
              )}
              {i.fileUrl && (
                <>
                  {' '}
                  <FileLink url={i.fileUrl} label="Open copy" />
                </>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <span className="text-muted">None yet</span>
      );
    case 'bols':
      return r.bols.length || r.paperwork.length ? (
        <ul className="flex flex-col gap-1">
          {r.bols.map((b) => (
            <li key={b.id}>
              {b.canOpen ? (
                <Link href={paths.bol(b.id)} className="font-semibold text-brand-ink underline">
                  {b.label}
                </Link>
              ) : (
                <span className="font-semibold">{b.label}</span>
              )}{' '}
              <span className="text-muted">
                {BOL_STATUS_LABELS[b.status]}
                {b.deliveryDate ? ` · ${formatDay(b.deliveryDate)}` : ''}
                {b.toSite ? ' · to the job' : ''}
              </span>{' '}
              {b.fileUrl ? <FileLink url={b.fileUrl} label="Open copy" /> : <OpenPdfButton label="Open copy" ariaLabel={`Open a copy of ${b.label}`} fileName={`${b.label.replace(/[^\w-]+/g, '-')}.pdf`} load={() => api.repository.bolPdf(r.id, b.id)} />}
            </li>
          ))}
          {r.paperwork.map((p) => (
            <li key={p.receiptId}>
              <span className="font-semibold">Yard receipt</span>{' '}
              <span className="text-muted">
                {p.yardName} · {formatDay(p.receivedAt.slice(0, 10))}
              </span>
              {p.files.map((f) => (
                <span key={f.id}>
                  {' '}
                  <FileLink url={f.url} label={f.kind === 'REPORT' ? 'Receiving report' : f.fileName} />
                </span>
              ))}
            </li>
          ))}
        </ul>
      ) : (
        <span className="text-muted">None yet</span>
      );
  }
}
