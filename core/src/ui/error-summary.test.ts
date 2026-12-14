import { describe, expect, it } from 'vitest';
import { errorSummary, fieldError, formError } from './hooks';

describe('form errors named beside the buttons', () => {
  const labels = { poNumber: 'PO #', vendorName: 'Vendor' };

  it('marks fields the same way a server 400 does', () => {
    const e = formError({ vendorName: 'Enter the vendor' });
    expect(fieldError(e, 'vendorName')).toBe('Enter the vendor');
    expect(e.message).toMatch(/marked in red/);
  });

  it('names the fields to fix, with lines counted once', () => {
    expect(errorSummary(formError({ vendorName: 'x' }), labels)).toBe('Fix Vendor to save.');
    expect(errorSummary(formError({ poNumber: 'x', vendorName: 'y', 'line-0-qty': 'z', 'line-1-cost': 'w' }), labels)).toBe('Fix PO #, Vendor and a line to save.');
    expect(errorSummary(formError({ 'lines.2.qty': 'z', notes: 'n' }), labels)).toBe('Fix a line and the fields marked in red to save.');
  });

  it('is empty for errors that mark no fields', () => {
    expect(errorSummary(new Error('Network down'), labels)).toBeNull();
    expect(errorSummary(null, labels)).toBeNull();
  });
});
