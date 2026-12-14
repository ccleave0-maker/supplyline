import { describe, expect, it } from 'vitest';
import { isTrivialVoiceEdit, normalizeHeard, tagVoiceRow, untagVoiceRows, VOICE_TAG, voiceCorrections } from './voice-memory';

const FIELDS = { description: 'description', uom: 'uom' } as const;
const row = (description: string, quantity = '', uom = '') => ({ description, quantity, uom, costCode: '', orderedByInitials: 'TT', requiredOnSite: '' });

describe('voice memory', () => {
  it('normalizes what was heard: lower-case, single spaces, at most 200 characters', () => {
    expect(normalizeHeard('  Twenty   Five MIL\tbar ')).toBe('twenty five mil bar');
    expect(normalizeHeard('x'.repeat(300))).toHaveLength(200);
  });

  it('trivial edits are not worth remembering', () => {
    expect(isTrivialVoiceEdit('tie wire', 'Tie  Wire')).toBe(true);
    expect(isTrivialVoiceEdit('10', '12')).toBe(true);
    expect(isTrivialVoiceEdit('form ply', '')).toBe(true);
    expect(isTrivialVoiceEdit('', 'Form ply')).toBe(true);
    expect(isTrivialVoiceEdit('25 mil bar', '25M rebar')).toBe(false);
  });

  it('remembers only what voice filled in, then the person changed', () => {
    // Voice added two rows; the person typed a third themselves.
    const voiced = tagVoiceRow(row('25 mil bar', '10', 'LENGTHS'), { description: '25 mil bar', quantity: 10, uom: 'LENGTHS' }, FIELDS);
    const kept = tagVoiceRow(row('Tie wire', '5', 'ROLL'), { description: 'Tie wire', uom: 'ROLL' }, FIELDS);
    expect((voiced as Record<string, unknown>)[VOICE_TAG]).toEqual({ description: '25 mil bar', uom: 'LENGTHS' }); // quantity isn't learned
    const typed = row('Form ply', '20', 'SHEET');
    // The person fixes the first row's description and unit, and only the quantity of the second.
    const rows = [{ ...voiced, description: '25M rebar, 6 m', uom: 'EA' }, { ...kept, quantity: '8', description: 'tie  WIRE' }, { ...typed, description: 'Form ply 3/4' }];
    expect(voiceCorrections(rows, FIELDS)).toEqual([
      { heard: '25 mil bar', meant: '25M rebar, 6 m', field: 'description' },
      { heard: 'LENGTHS', meant: 'EA', field: 'uom' },
    ]);
    // What's saved has no marks.
    expect(untagVoiceRows(rows).every((r) => !(VOICE_TAG in r))).toBe(true);
    expect(untagVoiceRows(rows)[0]).toEqual({ ...row('25M rebar, 6 m', '10', 'EA') });
  });

  it('a later voice fill on the same row updates its marks; at most `max` pairs, no repeats', () => {
    let r = tagVoiceRow(row('pipe'), { description: 'pipe' }, FIELDS);
    r = tagVoiceRow({ ...r, description: 'pipe pile' }, { description: 'pipe pile' }, FIELDS);
    expect(voiceCorrections([{ ...r, description: 'HP 310x110 pile' }], FIELDS)).toEqual([{ heard: 'pipe pile', meant: 'HP 310x110 pile', field: 'description' }]);
    const many = Array.from({ length: 30 }, (_, i) => ({ ...tagVoiceRow(row(`thing ${i}`), { description: `thing ${i}` }, FIELDS), description: `Thing number ${i}` }));
    expect(voiceCorrections(many, FIELDS, 20)).toHaveLength(20);
    const twice = [many[0]!, many[0]!];
    expect(voiceCorrections(twice, FIELDS)).toHaveLength(1);
    // Nothing voice filled: nothing to learn (and the row is returned as it was).
    const plain = row('Typed');
    expect(tagVoiceRow(plain, { quantity: 3 }, FIELDS)).toBe(plain);
  });
});
