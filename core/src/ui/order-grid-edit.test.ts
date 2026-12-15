import { describe, expect, it } from 'vitest';
import type { DraftRow } from '../models';
import { pasteDraftBlock, removeDraftRow, setDraftCell } from './order-grid-edit';

const row = (id: string, description: string): DraftRow => ({ id, description, quantity: '1', uom: 'EA', costCode: '', orderedByInitials: 'SL', requiredOnSite: '' });
const blank = (id: string): DraftRow => ({ id, description: '', quantity: '', uom: '', costCode: '', orderedByInitials: 'SL', requiredOnSite: '' });
const texts = (rows: DraftRow[]) => rows.map((r) => r.description);

describe('order list grid edits', () => {
  // The screen was drawn with [Rebar, Wire, blank]; Mike's "Tie wire" came in just before the keystroke.
  const latest = [row('a', 'Rebar'), row('m', 'Tie wire'), row('b', 'Wire'), blank('z')];

  it('typing changes the row by id, on the latest list, and keeps lines others added', () => {
    const next = setDraftCell(latest, 'b', 'description', 'Wire 16ga', 'SL');
    expect(texts(next)).toEqual(['Rebar', 'Tie wire', 'Wire 16ga', '']);
    expect(setDraftCell(latest, 'z', 'uom', 'ea', 'SL').map((r) => r.uom)).toEqual(['EA', 'EA', 'EA', 'EA', '']);
  });

  it('delete removes that row only', () => {
    expect(texts(removeDraftRow(latest, 'b', 'SL'))).toEqual(['Rebar', 'Tie wire', '']);
    expect(texts(removeDraftRow(latest, 'gone', 'SL'))).toEqual(['Rebar', 'Tie wire', 'Wire', '']);
  });

  it('paste fills from that row down', () => {
    const next = pasteDraftBlock(latest, 'b', 0, 'Plywood\t4\nNails\t2\n', 'SL');
    expect(next.map((r) => `${r.description}:${r.quantity}`)).toEqual(['Rebar:1', 'Tie wire:1', 'Plywood:4', 'Nails:2', ':']);
    expect(pasteDraftBlock(latest, 'b', 0, 'just text', 'SL')).toBe(latest);
  });
});
