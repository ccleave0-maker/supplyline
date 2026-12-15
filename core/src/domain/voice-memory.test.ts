import { describe, expect, it } from 'vitest';
import { isLearnableVoiceFix, isSizeOnlyEdit, isTrivialVoiceEdit, normalizeHeard, tagVoiceChanges, tagVoiceRow, untagVoiceRows, VOICE_TAG, voiceCorrections } from './voice-memory';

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

  it('learns a fix of a mis-heard word, never a change of mind, a new size or another unit', () => {
    // Fixes: a different spelling, or the same words with more detail.
    expect(isLearnableVoiceFix('25 mil bar', '25M rebar', 'description')).toBe(true);
    expect(isLearnableVoiceFix('fridge job', 'Bridge job', 'description')).toBe(true);
    expect(isLearnableVoiceFix('sono tube', 'Sonotube', 'description')).toBe(true);
    expect(isLearnableVoiceFix('geotextile', 'Geotextile fabric', 'description')).toBe(true);
    // A different item: the person changed their mind.
    expect(isLearnableVoiceFix('tie wire', 'Rebar chairs', 'description')).toBe(false);
    expect(isLearnableVoiceFix('15M rebar', 'Rebar chairs', 'description')).toBe(false);
    // Only a size or a length changed.
    expect(isSizeOnlyEdit('20M rebar', '15M rebar')).toBe(true);
    expect(isLearnableVoiceFix('20M rebar', '15M rebar', 'description')).toBe(false);
    expect(isLearnableVoiceFix('25M rebar', '20M rebar', 'description')).toBe(false);
    expect(isLearnableVoiceFix('Form ply 3/4', 'Form ply 5/8', 'description')).toBe(false);
    expect(isLearnableVoiceFix('Pipe, 6 m', 'Pipe, 12 m', 'description')).toBe(false);
    expect(isLearnableVoiceFix('Culvert', 'Culvert 600 mm', 'description')).toBe(false);
    // Units: one unit code for another is a choice for that order; a word that isn't a unit is a fix.
    expect(isLearnableVoiceFix('M', 'ROLL', 'uom')).toBe(false);
    expect(isLearnableVoiceFix('EA', 'BUNDLE', 'uom')).toBe(false);
    expect(isLearnableVoiceFix('STICKS', 'EA', 'uom')).toBe(true);
  });

  it('never sends a unit swap or a size-only edit', () => {
    const r = tagVoiceRow(row('Geotextile', '50', 'M'), { description: 'Geotextile', uom: 'M' }, FIELDS);
    expect(voiceCorrections([{ ...r, uom: 'ROLL' }], FIELDS)).toEqual([]);
    const bar = tagVoiceRow(row('25M rebar', '10', 'EA'), { description: '25M rebar', uom: 'EA' }, FIELDS);
    expect(voiceCorrections([{ ...bar, description: '20M rebar' }], FIELDS)).toEqual([]);
  });

  it('marks only what voice changed: a value it repeated stays the person’s own', () => {
    // The person typed this row; voice changed only the quantity and repeated the description and unit.
    const typed = row('Form ply 3/4', '5', 'SHEET');
    const after = { ...typed, description: 'Form ply 3/4', quantity: '10', uom: 'SHEET' };
    const tagged = tagVoiceChanges(typed, after, FIELDS);
    expect(VOICE_TAG in tagged).toBe(false);
    expect(voiceCorrections([{ ...tagged, description: 'Form ply 5/8 sanded' }], FIELDS)).toEqual([]);
    // A field voice did change is marked; marks the row already had are kept.
    const once = tagVoiceChanges(row('', ''), row('Tie wire', '5', 'ROLL'), FIELDS);
    const twice = tagVoiceChanges(once, { ...once, uom: 'BOX' }, FIELDS);
    expect((twice as Record<string, unknown>)[VOICE_TAG]).toEqual({ description: 'Tie wire', uom: 'BOX' });
    const echoed = tagVoiceChanges(once, { ...once }, FIELDS);
    expect((echoed as Record<string, unknown>)[VOICE_TAG]).toEqual({ description: 'Tie wire', uom: 'ROLL' });
  });
});
