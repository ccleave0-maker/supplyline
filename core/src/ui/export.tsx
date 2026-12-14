'use client';

import { usePlatform } from '@supplyline/platform';
import type { ExportColumn } from '../models';
import { Button, ErrorBanner } from './components';
import { useAction } from './hooks';
import { useAuthed } from './session';

export type ExportRow = Record<string, string | number | null | undefined>;

/**
 * Excel / PDF / Print for whatever list is on screen. Pass the columns and the
 * rows you are showing (already filtered); the server builds the file.
 */
/** CSV text for a table (quotes doubled, a value with a comma / quote / line break quoted). */
export function toCsv(columns: ExportColumn[], rows: ExportRow[]): string {
  const cell = (v: string | number | null | undefined) => {
    const t = v == null ? '' : String(v);
    return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  return [columns.map((c) => cell(c.label)), ...rows.map((r) => columns.map((c) => cell(r[c.key])))].map((line) => line.join(',')).join('\r\n');
}

export function ExportButtons({
  title,
  subtitle,
  companyId,
  columns,
  rows,
  className,
  csv,
  loadRows,
}: {
  title: string;
  subtitle?: string | null;
  companyId?: string | null;
  columns: ExportColumn[];
  rows: ExportRow[];
  className?: string;
  /** Also offer a CSV download */
  csv?: boolean;
  /** Fetch every row to export (e.g. all pages), instead of just `rows` */
  loadRows?: () => Promise<ExportRow[]>;
}) {
  const { api } = useAuthed();
  const platform = usePlatform();
  const clean = (list: ExportRow[]) => list.map((r) => Object.fromEntries(columns.map((c) => [c.key, r[c.key] ?? null])) as Record<string, string | number | null>);
  const fileName = (ext: string) => `${title.replace(/[^\w\- ]+/g, ' ').trim().replace(/\s+/g, '-')}-${new Date().toISOString().slice(0, 10)}.${ext}`;
  const file = useAction(async (format: 'xlsx' | 'pdf' | 'csv', print: boolean) => {
    const all = clean(loadRows ? await loadRows() : rows);
    if (format === 'csv') {
      // A byte-order mark so Excel opens accents (é, ’) correctly.
      await platform.files.saveFile(fileName('csv'), new Blob(['\uFEFF', toCsv(columns, all)], { type: 'text/csv;charset=utf-8' }));
      return;
    }
    const blob = await api.exports.table({ format, title, subtitle: subtitle ?? null, companyId: companyId ?? null, columns, rows: all });
    if (print) await platform.print.printPdf(blob, title);
    else await platform.files.saveFile(fileName(format), blob);
  });
  return (
    <div className={className}>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" busy={file.busy} disabled={!rows.length} onClick={() => void file.run('xlsx', false)} aria-label={`Download ${title} as Excel`}>
          ⬇ Excel
        </Button>
        {csv && (
          <Button variant="secondary" busy={file.busy} disabled={!rows.length} onClick={() => void file.run('csv', false)} aria-label={`Download ${title} as CSV`}>
            ⬇ CSV
          </Button>
        )}
        <Button variant="secondary" busy={file.busy} disabled={!rows.length} onClick={() => void file.run('pdf', false)} aria-label={`Download ${title} as PDF`}>
          ⬇ PDF
        </Button>
        <Button variant="secondary" busy={file.busy} disabled={!rows.length} onClick={() => void file.run('pdf', true)}>
          🖨 Print
        </Button>
      </div>
      <ErrorBanner error={file.error} />
    </div>
  );
}

/** Save / print buttons for a document the server already makes as a PDF (BOL, PO, packing list…). */
export function PdfButtons({ fileName, load, label = 'PDF', title }: { fileName: string; load: () => Promise<Blob>; label?: string; title: string }) {
  const platform = usePlatform();
  const save = useAction(async () => platform.files.saveFile(fileName, await load()));
  const print = useAction(async () => platform.print.printPdf(await load(), title));
  return (
    <>
      <Button variant="secondary" busy={save.busy} onClick={() => void save.run()}>
        ⬇ {label}
      </Button>
      <Button variant="secondary" busy={print.busy} onClick={() => void print.run()}>
        🖨 Print {label === 'PDF' ? '' : label}
      </Button>
      <ErrorBanner error={save.error || print.error} />
    </>
  );
}

/**
 * One click to open a document the server makes as a PDF (PO copy, BOL…). It needs the sign-in,
 * so it's fetched first and then opened / saved like PdfButtons does.
 */
export function OpenPdfButton({ label, fileName, load, ariaLabel }: { label: string; fileName: string; load: () => Promise<Blob>; ariaLabel?: string }) {
  const platform = usePlatform();
  const open = useAction(async () => platform.files.saveFile(fileName, await load()));
  return (
    <>
      <Button variant="ghost" className="min-h-11 px-2 underline" busy={open.busy} aria-label={ariaLabel} onClick={() => void open.run()}>
        {label}
      </Button>
      {open.error ? <ErrorBanner error={open.error} /> : null}
    </>
  );
}
