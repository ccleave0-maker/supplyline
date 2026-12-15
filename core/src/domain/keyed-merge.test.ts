import { describe, expect, it } from 'vitest';
import { mergeKeyed, mergeValue } from './keyed-merge';

type Row = { code: string; amount: number };
const r = (code: string, amount: number): Row => ({ code, amount });
const merge = (base: Row[], mine: Row[], current: Row[]) =>
  mergeKeyed(base, mine, current, (x) => x.code, (a, b) => a.amount === b.amount);

describe('mergeKeyed', () => {
  it('applies only what this person changed; rows others added stay', () => {
    const base = [r('A', 1), r('B', 2)];
    const out = merge(base, [r('A', 5), r('B', 2), r('N', 9)], [r('A', 1), r('B', 2), r('X', 7)]);
    expect(out).toEqual({ upsert: [r('A', 5), r('N', 9)], remove: [], conflicts: [] });
  });

  it('removes rows this person removed, unless someone else changed them', () => {
    expect(merge([r('A', 1), r('B', 2)], [], [r('A', 1), r('B', 3)])).toEqual({ upsert: [], remove: ['A'], conflicts: ['B'] });
  });

  it('a row both changed differently is a conflict; the same change is not', () => {
    expect(merge([r('A', 1)], [r('A', 2)], [r('A', 3)]).conflicts).toEqual(['A']);
    expect(merge([r('A', 1)], [r('A', 2)], [r('A', 2)])).toEqual({ upsert: [], remove: [], conflicts: [] });
  });

  it('a row both added with different values is a conflict', () => {
    expect(merge([], [r('A', 2)], [r('A', 3)]).conflicts).toEqual(['A']);
  });

  it('a row someone else removed that this person changed comes back', () => {
    expect(merge([r('A', 1)], [r('A', 2)], [])).toEqual({ upsert: [r('A', 2)], remove: [], conflicts: [] });
  });
});

describe('mergeValue', () => {
  it('keeps what is saved when not changed here, takes mine when only I changed it, else a conflict', () => {
    expect(mergeValue(1, 1, 5)).toEqual({ value: 5, conflict: false });
    expect(mergeValue(1, 2, 1)).toEqual({ value: 2, conflict: false });
    expect(mergeValue(1, 2, 2)).toEqual({ value: 2, conflict: false });
    expect(mergeValue(1, 2, 3)).toEqual({ value: 3, conflict: true });
    expect(mergeValue<number | null>(null, 5, null)).toEqual({ value: 5, conflict: false });
  });
});
