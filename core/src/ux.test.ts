import { describe, expect, it } from 'vitest';
import { BRANDING, brandingValue, demoHref, missingBrandingFields, supportMailto } from './branding';
import { describeRowErrors, jobForNewOrder } from './domain/order-validation';
import { isKnownRoute, paths } from './routes';

describe('website owner details', () => {
  it('never shows template placeholders: they count as not filled in', () => {
    expect(brandingValue('legalName', { legalName: 'Your Name' })).toBeNull();
    expect(brandingValue('supportEmail', { supportEmail: 'support@example.com' })).toBeNull();
    expect(brandingValue('supportEmail', { supportEmail: '  ' })).toBeNull();
    expect(brandingValue('legalName', { legalName: 'Acme Software Ltd.' })).toBe('Acme Software Ltd.');
  });
  it('ships with no placeholder text at all', () => {
    for (const v of Object.values(BRANDING)) expect(String(v)).not.toMatch(/your name|example\.com/i);
  });
  it('hides contact links until an inbox is set, and prefers a demo booking link', () => {
    expect(supportMailto('Hi', {})).toBeNull();
    expect(demoHref({})).toBeNull();
    expect(supportMailto('Bowron demo', { supportEmail: 'hello@bowron.ca' })).toBe('mailto:hello@bowron.ca?subject=Bowron%20demo');
    expect(demoHref({ supportEmail: 'hello@bowron.ca' })).toMatch(/^mailto:hello@bowron\.ca\?subject=/);
    expect(demoHref({ supportEmail: 'hello@bowron.ca', demoUrl: 'https://cal.example.ca/bowron' })).toBe('https://cal.example.ca/bowron');
  });
  it('lists what is still to fill in', () => {
    expect(missingBrandingFields({ legalName: 'Acme Software Ltd.', supportEmail: 'hello@bowron.ca' })).not.toContain('legalName');
    expect(missingBrandingFields({})).toContain('supportEmail');
  });
});

describe('order list submit', () => {
  it('names the first line to fix, and how many more', () => {
    expect(describeRowErrors({})).toBeNull();
    expect(describeRowErrors({ 1: { quantity: 'Quantity is required', uom: 'Unit is required' } })).toBe('Line 1: Quantity is required · Unit is required');
    expect(describeRowErrors({ 4: { uom: 'Unit is required' }, 2: { quantity: 'Quantity is required' } })).toBe('Line 2: Quantity is required (and 1 more line)');
  });
  it('picks the job for a new order list when there is no question which', () => {
    expect(jobForNewOrder(['a'])).toBe('a');
    expect(jobForNewOrder(['a', 'b'])).toBeNull();
    expect(jobForNewOrder(['a', 'b'], 'b')).toBe('b');
    expect(jobForNewOrder(['a', 'b'], 'zzz')).toBeNull();
    expect(jobForNewOrder([])).toBeNull();
  });
});

describe('page not found', () => {
  it('knows the app screens, with or without the trailing slash', () => {
    expect(isKnownRoute('/')).toBe(true);
    expect(isKnownRoute('/purchase-orders/view/')).toBe(true);
    expect(isKnownRoute('/more')).toBe(true);
    expect(isKnownRoute(paths.welcome())).toBe(true);
    expect(isKnownRoute('/nonexistent-page/')).toBe(false);
    expect(isKnownRoute('/index.html')).toBe(true);
    expect(isKnownRoute('/login/index.html')).toBe(true);
    expect(isKnownRoute('/login.html')).toBe(true);
  });
});

describe('network filing defaults', () => {
  it('every default folder is nested with backslashes (no "{company}Exports{year}")', async () => {
    const { FILING_DOC_TYPES } = await import('./models/integrations');
    for (const d of FILING_DOC_TYPES) expect(d.folder).toMatch(/^\{company\}\\[^\\]/);
    expect(FILING_DOC_TYPES.find((d) => d.key === 'EXPORTS')?.folder).toBe('{company}\\Exports\\{year}');
  });
});
