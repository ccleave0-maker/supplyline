import { describe, expect, it } from 'vitest';
import { rebaseEditorLines } from './po-edit';

type Row = { id?: string; orderLineId: string | null; orderLabel: string | null; description: string; qty: string };
const blank = (r: Row) => !r.description.trim() && !r.qty.trim();
const row = (description: string, qty: string, over: Partial<Row> = {}): Row => ({ orderLineId: null, orderLabel: null, description, qty, ...over });

describe('rebaseEditorLines (the PO editor after its own save)', () => {
  it('gives new rows the ids they were saved with and keeps blank rows', () => {
    const rows = [row('Pipe pile', '10', { id: 'a' }), row('', ''), row('Splice plate', '4')];
    const out = rebaseEditorLines(rows, blank, [
      { id: 'a', orderLineId: 'ol1', orderLabel: 'List 3 · #1' },
      { id: 'b', orderLineId: null, orderLabel: null },
    ]);
    expect(out).toEqual([row('Pipe pile', '10', { id: 'a', orderLineId: 'ol1', orderLabel: 'List 3 · #1' }), row('', ''), row('Splice plate', '4', { id: 'b' })]);
  });

  it('refuses when the saved lines do not match the rows one for one', () => {
    expect(rebaseEditorLines([row('Pipe pile', '10')], blank, [])).toBeNull();
    expect(rebaseEditorLines([row('Pipe pile', '10')], blank, [{ id: 'a', orderLineId: null }, { id: 'b', orderLineId: null }])).toBeNull();
  });
});
