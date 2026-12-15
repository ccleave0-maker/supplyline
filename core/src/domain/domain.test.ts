import { describe, expect, it } from 'vitest';
import {
  alreadyOnPoMessage,
  bolLineRef,
  sameVendor,
  sameVendorExact,
  brandInkColors,
  brandTextColor,
  PAGE_BACKGROUNDS,
  contrastRatio,
  displayPoNumber,
  formatJobPoNumber,
  formatLineNo,
  formatListLabel,
  HELD_PO_LABEL,
  initialsFromName,
  isHeldPoNumber,
  jobPoCount,
  poFileName,
  poRef,
  maskEmail,
  normalizeEmail,
  parseLineNo,
  parseListLabel,
  readableTextOn,
  withJobNumber,
} from './index';
import { can } from '../permissions';

describe('PO numbers', () => {
  it('job number (no spaces) + PO + the shared count padded to 4 digits; equipment uses EQ', () => {
    expect(formatJobPoNumber('26-BC265', 123)).toBe('26-BC265-PO0123');
    expect(formatJobPoNumber(' 26 BC 265 ', 7)).toBe('26BC265-PO0007');
    expect(formatJobPoNumber(null, 12345)).toBe('EQ-PO12345');
    expect([jobPoCount('26-BC265-PO0123'), jobPoCount('2249-po77'), jobPoCount('FCP-1001'), jobPoCount('PO0123')]).toEqual([123, 77, null, null]);
  });
  it('a PO waiting for its number never shows the placeholder', () => {
    expect([isHeldPoNumber('~HELD~1A2B3C'), isHeldPoNumber('FCP-1001'), isHeldPoNumber('')]).toEqual([true, false, false]);
    // A real number someone typed that happens to start with "Draft-" is just a number.
    expect([isHeldPoNumber('DRAFT-2'), displayPoNumber('Draft-2')]).toEqual([false, 'Draft-2']);
    expect(displayPoNumber('~HELD~1A2B3C')).toBe(HELD_PO_LABEL);
    expect([poRef('FCP-1001'), poRef('~HELD~1A2B3C')]).toEqual(['PO FCP-1001', 'PO (no number yet — given when emailed to the supplier)']);
    // Buying's 'already on a PO' answer doesn't blame someone else (it may have been the buyer's own last save).
    expect(alreadyOnPoMessage(formatLineNo(3), poRef('0101'))).toBe('L3 was just put on PO 0101 (maybe by your last save). Reload to see what’s left to buy.');
    expect([poFileName('26-BC265-PO0123'), poFileName('FCP 1001/A', true), poFileName('~HELD~1A2B3C'), poFileName('~held~1a', true)]).toEqual([
      'PO-26-BC265-PO0123.pdf',
      'Packing-list-FCP-1001-A.pdf',
      'PO-DRAFT.pdf',
      'Packing-list-DRAFT.pdf',
    ]);
  });
  it('moving a job-style PO to another job keeps its count', () => {
    expect([withJobNumber('26-BC265-PO0123', '30-XY100'), withJobNumber('26-BC265-PO0123', null), withJobNumber('FCP-1001', '30-XY100')]).toEqual(['30-XY100-PO0123', 'EQ-PO0123', null]);
  });
});

describe('list numbering', () => {
  it('formats job list labels with free-text job numbers', () => {
    expect(formatListLabel('2249', 1)).toBe('JOB#2249 LIST#1');
    expect(formatListLabel('26-BC249', 12)).toBe('JOB#26-BC249 LIST#12');
    expect(formatListLabel(' 2249 ', null)).toBe('JOB#2249 DRAFT');
  });

  it('parses list labels back', () => {
    expect(parseListLabel('JOB#26-BC249 LIST#3')).toEqual({ jobNumber: '26-BC249', listNo: 3 });
    expect(parseListLabel('job 2249 list 7')).toEqual({ jobNumber: '2249', listNo: 7 });
    expect(parseListLabel('2249-7')).toBeNull();
  });

  it('formats and parses line numbers', () => {
    expect(formatLineNo(1)).toBe('L1');
    expect(() => formatLineNo(0)).toThrow();
    expect(parseLineNo('L12')).toBe(12);
    expect(parseLineNo('3')).toBe(3);
    expect(parseLineNo('L0')).toBeNull();
    expect(parseLineNo('line')).toBeNull();
  });
});

describe('people', () => {
  it('normalizes emails', () => {
    expect(normalizeEmail('  Someone@Gmail.COM ')).toBe('someone@gmail.com');
  });
  it('masks emails for logs and lists: first letter + *** + @domain', () => {
    expect(maskEmail(' Chris.Cleave@Gmail.com ')).toBe('c***@gmail.com');
    expect(maskEmail('a@b.ca')).toBe('a***@b.ca');
    expect(maskEmail('no-at-sign')).toBe('***');
    expect(maskEmail('@x.com')).toBe('***@x.com');
    expect(maskEmail('x@evil.com\n[auth] fake')).toBe('x***@evil.com?[auth]?fake');
  });
  it('derives initials', () => {
    expect(initialsFromName('Jane Smith')).toBe('JS');
    expect(initialsFromName('Jane van der Berg')).toBe('JB');
    expect(initialsFromName('Cher')).toBe('CH');
  });
});

describe('theme colours', () => {
  it('picks readable text on company colours', () => {
    expect(readableTextOn('#E8701A')).toBe('#000000'); // orange
    expect(readableTextOn('#2E7D32')).toBe('#ffffff'); // green
    expect(readableTextOn('#C62828')).toBe('#ffffff'); // red
  });
  it('darkens brand colours until they pass AA on white', () => {
    for (const c of ['#E8701A', '#2E7D32', '#C62828', '#FFD400']) {
      expect(contrastRatio(brandTextColor(c), '#ffffff')).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('keeps brand links readable on the grey page and dark panels, close to the brand', () => {
    for (const c of ['#E8701A', '#2E7D32', '#C62828', '#FFD400', '#1F4E79', '#b45714']) {
      const ink = brandInkColors(c);
      for (const bg of PAGE_BACKGROUNDS.light) expect(contrastRatio(ink.light, bg)).toBeGreaterThanOrEqual(4.5);
      for (const bg of PAGE_BACKGROUNDS.dark) expect(contrastRatio(ink.dark, bg)).toBeGreaterThanOrEqual(4.5);
    }
    // The review's orange link (4.4:1 on the grey page) only needs a small nudge.
    const orange = brandInkColors('#b45714').light;
    expect(contrastRatio(orange, '#f3f4f6')).toBeLessThan(5.5);
    // A colour that already passes is left exactly as it is.
    expect(brandInkColors('#1F4E79').light).toBe('#1F4E79');
  });
});

describe('permissions', () => {
  const site = { roles: ['SITE'] as const, isPlatformOwner: false };
  const admin = { roles: ['ADMIN'] as const, isPlatformOwner: false };
  const owner = { roles: ['ADMIN'] as const, isPlatformOwner: true };
  it('enforces the role matrix', () => {
    expect(can(site, 'site:view')).toBe(true);
    expect(can(site, 'site:edit')).toBe(false);
    expect(can(admin, 'org:manage')).toBe(true);
    expect(can(admin, 'platform:manage')).toBe(false);
    expect(can(owner, 'platform:manage')).toBe(true);
    expect(can(null, 'site:view')).toBe(false);
  });
});

describe('vendor names for emails', () => {
  it('matches only the same name (ignoring case, punctuation and Ltd./Inc.)', () => {
    expect(sameVendorExact('Coastal Steel Ltd.', 'COASTAL STEEL')).toBe(true);
    expect(sameVendorExact('ABC', 'ABC Rentals')).toBe(false);
    expect(sameVendorExact('Wurth', 'Wurth Canada Rentals')).toBe(false);
    expect(sameVendorExact(null, 'ABC')).toBe(false);
    // The loose match is unchanged for lookups.
    expect(sameVendor('ABC', 'ABC Rentals')).toBe(true);
  });
});

describe('BOL line names', () => {
  it('uses one name everywhere: order line, typed-in item or added item', () => {
    expect(bolLineRef({ orderLabel: 'JOB#2249 LIST#1', orderLineNo: 3 })).toBe('JOB#2249 LIST#1 L3');
    expect(bolLineRef({ orderLabel: null, orderLineNo: null, manual: true })).toBe('Typed-in item');
    expect(bolLineRef({ orderLabel: null, orderLineNo: null, manual: false })).toBe('Added item');
  });
});
