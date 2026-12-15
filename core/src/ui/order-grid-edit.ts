import { emptyDraftRow, isBlankRow, type DraftRow, type ItemSuggestion } from '../models';

/*
 * Edits made in the order list grid. Each works on the list as it is when the edit is applied and
 * finds its row by id, never by position: other people's lines can come into the list at any
 * moment (see DraftEditor), so a row number from the last screen update may already be stale.
 */

export const DRAFT_COLS = ['description', 'quantity', 'uom', 'costCode', 'orderedByInitials', 'requiredOnSite'] as const;
export type DraftCol = (typeof DRAFT_COLS)[number];

/** Always keep exactly one empty row at the bottom, like a spreadsheet. */
export function withTrailingBlank(rows: DraftRow[], initials: string): DraftRow[] {
  const out = [...rows];
  while (out.length > 1 && isBlankRow(out[out.length - 1]!) && isBlankRow(out[out.length - 2]!)) out.pop();
  if (out.length === 0 || !isBlankRow(out[out.length - 1]!)) out.push(emptyDraftRow(initials));
  return out;
}

/** Accepts 2026-10-15, 10/15/2026 or 15/10/2026-style input from pasted spreadsheets. */
function normalizeDate(v: string): string {
  const s = v.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (!m) return s;
  let [a, b] = [Number(m[1]), Number(m[2])];
  if (a > 12) [a, b] = [b, a]; // day/month order
  return `${m[3]}-${String(a).padStart(2, '0')}-${String(b).padStart(2, '0')}`;
}

function clean(col: DraftCol, value: string): string {
  if (col === 'uom' || col === 'orderedByInitials') return value.toUpperCase();
  if (col === 'requiredOnSite') return normalizeDate(value);
  return value;
}

/** Types into one cell. Picking a suggestion fills its unit and cost code when they're empty. */
export function setDraftCell(rows: DraftRow[], rowId: string, col: DraftCol, value: string, initials: string, items?: ItemSuggestion[]): DraftRow[] {
  const hit = col === 'description' ? items?.find((s) => s.description === value) : undefined;
  const next = rows.map((row) =>
    row.id === rowId
      ? {
          ...row,
          [col]: clean(col, value),
          ...(hit && !row.uom.trim() && hit.uom ? { uom: hit.uom } : {}),
          ...(hit && !row.costCode.trim() && hit.costCode ? { costCode: hit.costCode } : {}),
        }
      : row,
  );
  return withTrailingBlank(next, initials);
}

export function removeDraftRow(rows: DraftRow[], rowId: string, initials: string): DraftRow[] {
  return withTrailingBlank(
    rows.filter((r) => r.id !== rowId),
    initials,
  );
}

/** Text copied from Excel/Sheets with more than one cell (tabs or several lines). */
export const isPastedBlock = (text: string) => /[\t\n]/.test(text.replace(/\r?\n$/, ''));

/** Pastes a block copied from Excel/Sheets, filling cells from that row and column down and across. */
export function pasteDraftBlock(rows: DraftRow[], rowId: string, col: number, text: string, initials: string): DraftRow[] {
  const start = rows.findIndex((r) => r.id === rowId);
  if (start < 0 || !isPastedBlock(text)) return rows;
  const lines = text.replace(/\r/g, '').split('\n');
  if (lines.at(-1) === '') lines.pop();
  const next = [...rows];
  lines.forEach((line, i) => {
    const target = start + i;
    while (next.length <= target) next.push(emptyDraftRow(initials));
    const row = { ...next[target]! };
    line.split('\t').forEach((cell, j) => {
      const c = DRAFT_COLS[col + j];
      if (c) row[c] = clean(c, cell.trim());
    });
    if (!row.orderedByInitials) row.orderedByInitials = initials;
    next[target] = row;
  });
  return withTrailingBlank(next, initials);
}
