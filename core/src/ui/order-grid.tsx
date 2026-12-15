'use client';

import { ItemList } from './suggest';
import type { ItemSuggestion } from '../models';
import { Fragment, useId, useRef, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import { formatLineNo } from '../domain/numbering';
import { UOM_SUGGESTIONS, type DraftRow, type RowErrors } from '../models/order';
import { DRAFT_COLS, isPastedBlock, pasteDraftBlock, removeDraftRow, setDraftCell, type DraftCol } from './order-grid-edit';
import { cx } from './components';
import { useWideScreen } from './hooks';

const COLS = DRAFT_COLS;
type Col = DraftCol;

export { withTrailingBlank } from './order-grid-edit';

export const COL_LABELS: Record<Col, string> = {
  description: 'Description',
  quantity: 'Qty',
  uom: 'Unit',
  costCode: 'Cost code',
  orderedByInitials: 'Ordered by',
  requiredOnSite: 'Required on site',
};

interface GridProps {
  rows: DraftRow[];
  /**
   * Called with each edit as a function of the list. The editor applies it to its latest rows,
   * which may already hold lines that came in from other people since this screen was drawn.
   */
  onChange: (update: (rows: DraftRow[]) => DraftRow[]) => void;
  errors: RowErrors;
  costCodes: { code: string; description: string | null }[];
  initials: string;
  /** Items ordered before that match what's being typed */
  items?: ItemSuggestion[];
  onTyping?: (description: string) => void;
  /** A note shown on a row (e.g. a conflict to settle), by row id */
  notices?: Record<string, ReactNode>;
  /** The person editing: rows last changed by someone else say who */
  myUserId?: string;
}

/** "Changed by Mike Smith at Dec. 14, 2026, 2:14 p.m." for a row someone else last changed. */
function changedBy(row: DraftRow, myUserId: string | undefined): string | null {
  if (!row.lastEditedBy || !myUserId || row.editedById === myUserId) return null;
  const at = row.editedAt ? new Date(row.editedAt) : null;
  const when = at && !Number.isNaN(at.getTime()) ? ` at ${at.toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' })}` : '';
  return `Changed by ${row.lastEditedBy}${when}`;
}

export function DraftGrid(props: GridProps) {
  const wide = useWideScreen(900);
  return wide ? <GridTable {...props} /> : <GridCards {...props} />;
}

function useGridEditing({ onChange, initials, items, onTyping }: GridProps) {
  const setCell = (rowId: string, col: Col, value: string) => {
    if (col === 'description') onTyping?.(value);
    onChange((rows) => setDraftCell(rows, rowId, col, value, initials, items));
  };
  const removeRow = (rowId: string) => onChange((rows) => removeDraftRow(rows, rowId, initials));
  /** Paste a block copied from Excel/Sheets: fills cells starting at that row and column. */
  const pasteBlock = (rowId: string, c: number, text: string): boolean => {
    if (!isPastedBlock(text)) return false;
    onChange((rows) => pasteDraftBlock(rows, rowId, c, text, initials));
    return true;
  };
  return { setCell, removeRow, pasteBlock };
}

function CodeList({ id, costCodes }: { id: string; costCodes: GridProps['costCodes'] }) {
  return (
    <datalist id={id}>
      {costCodes.map((c) => (
        <option key={c.code} value={c.code}>
          {c.description ?? ''}
        </option>
      ))}
    </datalist>
  );
}

function UomList({ id }: { id: string }) {
  return (
    <datalist id={id}>
      {UOM_SUGGESTIONS.map((u) => (
        <option key={u} value={u} />
      ))}
    </datalist>
  );
}

function GridTable(props: GridProps) {
  const { rows, errors, costCodes } = props;
  const { setCell, removeRow, pasteBlock } = useGridEditing(props);
  const tableRef = useRef<HTMLTableElement>(null);
  const uid = useId();

  const focusCell = (r: number, c: number) => {
    requestAnimationFrame(() => {
      tableRef.current?.querySelector<HTMLInputElement>(`[data-cell="${r}-${c}"]`)?.focus();
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>, r: number, c: number) => {
    const isDate = COLS[c] === 'requiredOnSite';
    if (e.key === 'Enter') {
      e.preventDefault();
      focusCell(e.shiftKey ? Math.max(0, r - 1) : r + 1, c);
    } else if (e.key === 'ArrowDown' && !isDate) {
      e.preventDefault();
      focusCell(Math.min(rows.length - 1, r + 1), c);
    } else if (e.key === 'ArrowUp' && !isDate) {
      e.preventDefault();
      focusCell(Math.max(0, r - 1), c);
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLInputElement>, rowId: string, c: number) => {
    if (pasteBlock(rowId, c, e.clipboardData.getData('text/plain'))) e.preventDefault();
  };

  const widths: Record<Col, string> = {
    description: 'min-w-72',
    quantity: 'w-24',
    uom: 'w-24',
    costCode: 'w-32',
    orderedByInitials: 'w-24',
    requiredOnSite: 'w-40',
  };

  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-surface">
      <UomList id={`${uid}-uom`} />
      <CodeList id={`${uid}-codes`} costCodes={costCodes} />
      <ItemList id={`${uid}-items`} items={props.items ?? []} />
      <table ref={tableRef} className="w-full border-collapse text-base">
        <thead className="sticky top-0 bg-surface-2 text-left text-sm text-muted">
          <tr>
            <th scope="col" className="w-14 px-2 py-2">L#</th>
            {COLS.map((c) => (
              <th key={c} scope="col" className={cx('px-2 py-2 font-semibold', widths[c])}>
                {COL_LABELS[c]}
              </th>
            ))}
            <th scope="col" className="w-12">
              <span className="sr-only">Delete</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => {
            const last = r === rows.length - 1;
            const rowErr = errors[r + 1] ?? {};
            const notice = props.notices?.[row.id];
            const by = changedBy(row, props.myUserId);
            // Keyed by the row's id, so rows other people add never move the cursor.
            return (
              <Fragment key={row.id}>
                <tr className={cx('border-t border-line', !!notice && 'bg-warn-bg')}>
                  <th scope="row" className="px-2 text-left font-mono text-sm text-muted" title={by ?? undefined}>
                    {last ? '+' : formatLineNo(r + 1)}
                    {by && <span className="sr-only"> ({by})</span>}
                    {by && (
                      <span aria-hidden="true" className="ml-1 text-xs text-brand-ink">
                        •
                      </span>
                    )}
                  </th>
                  {COLS.map((col, c) => {
                    const err = rowErr[col];
                    return (
                      <td key={col} className="p-0.5">
                        <input
                          data-cell={`${r}-${c}`}
                          aria-label={`${last ? 'New line' : formatLineNo(r + 1)} ${COL_LABELS[col]}`}
                          aria-invalid={!!err}
                          title={err}
                          value={row[col]}
                          onChange={(e) => setCell(row.id, col, e.target.value)}
                          onKeyDown={(e) => onKeyDown(e, r, c)}
                          onPaste={(e) => onPaste(e, row.id, c)}
                          type={col === 'requiredOnSite' ? 'date' : 'text'}
                          inputMode={col === 'quantity' ? 'decimal' : undefined}
                          list={col === 'uom' ? `${uid}-uom` : col === 'costCode' && costCodes.length ? `${uid}-codes` : col === 'description' ? `${uid}-items` : undefined}
                          maxLength={col === 'orderedByInitials' ? 4 : undefined}
                          placeholder={last && col === 'description' ? 'Type or paste from Excel…' : undefined}
                          className={cx(
                            'min-h-11 w-full rounded-md border bg-transparent px-2 text-ink focus:bg-surface',
                            err ? 'border-danger bg-danger/5' : 'border-transparent hover:border-line',
                            col === 'quantity' && 'text-right',
                          )}
                        />
                      </td>
                    );
                  })}
                  <td className="text-center">
                    {!last && (
                      <button
                        type="button"
                        onClick={() => removeRow(row.id)}
                        aria-label={`Delete ${formatLineNo(r + 1)}`}
                        className="h-11 w-11 rounded-md text-muted hover:bg-surface-2 hover:text-danger"
                      >
                        ✕
                      </button>
                    )}
                  </td>
                </tr>
                {!!notice && (
                  <tr className="bg-warn-bg">
                    <td colSpan={COLS.length + 2} className="px-2 pb-2">
                      {notice}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      <p className="border-t border-line px-3 py-2 text-sm text-muted">
        Enter moves down · ↑ ↓ move between lines · paste rows straight from Excel (Description, Qty, Unit, Cost code, By, Date)
      </p>
    </div>
  );
}

/** Phone layout: one card per line with large fields. */
function GridCards(props: GridProps) {
  const { rows, errors, costCodes } = props;
  const { setCell, removeRow } = useGridEditing(props);
  const uid = useId();

  return (
    <div className="flex flex-col gap-3">
      <UomList id={`${uid}-uom`} />
      <CodeList id={`${uid}-codes`} costCodes={costCodes} />
      <ItemList id={`${uid}-items`} items={props.items ?? []} />
      {rows.map((row, r) => {
        const last = r === rows.length - 1;
        const err = errors[r + 1] ?? {};
        const field = (col: Col, extra: Record<string, unknown> = {}) => (
          <label className="flex flex-col gap-1">
            <span className="text-sm font-semibold text-ink">{COL_LABELS[col]}</span>
            <input
              aria-invalid={!!err[col]}
              value={row[col]}
              onChange={(e) => setCell(row.id, col, e.target.value)}
              className={cx('min-h-12 w-full rounded-lg border bg-surface px-3 text-base text-ink', err[col] ? 'border-danger' : 'border-line')}
              {...extra}
            />
            {err[col] && <span className="text-sm text-danger">{err[col]}</span>}
          </label>
        );
        return (
          <fieldset key={row.id} className={cx('rounded-xl border bg-surface p-3', last ? 'border-dashed border-line' : 'border-line')}>
            <legend className="px-1 font-bold text-ink">{last ? 'New line' : formatLineNo(r + 1)}</legend>
            <div className="flex flex-col gap-3">
              {props.notices?.[row.id]}
              {changedBy(row, props.myUserId) && <p className="text-sm text-muted">{changedBy(row, props.myUserId)}</p>}
              {field('description', { placeholder: last ? 'What do you need?' : undefined, list: `${uid}-items` })}
              <div className="grid grid-cols-2 gap-3">
                {field('quantity', { inputMode: 'decimal' })}
                {field('uom', { list: `${uid}-uom`, autoCapitalize: 'characters' })}
              </div>
              <div className="grid grid-cols-2 gap-3">
                {field('costCode', { list: costCodes.length ? `${uid}-codes` : undefined })}
                {field('orderedByInitials', { maxLength: 4, autoCapitalize: 'characters' })}
              </div>
              {field('requiredOnSite', { type: 'date' })}
              {!last && (
                <button type="button" onClick={() => removeRow(row.id)} className="min-h-12 self-start rounded-lg px-3 font-semibold text-danger">
                  Delete {formatLineNo(r + 1)}
                </button>
              )}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}
