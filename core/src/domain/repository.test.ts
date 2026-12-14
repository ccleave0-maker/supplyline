import { describe, expect, it } from 'vitest';
import { categoryFor, effectiveCostCode, etaToSite, fullyInvoiced, invoiceStateOf, isMissingInvoice, openCommitment, signedAmount } from './repository';
import { toCsv } from '../ui/export';

describe('order & invoice repository rules', () => {
  it('uses the PO line cost code, else the order line one', () => {
    expect(effectiveCostCode('300', '310')).toBe('300');
    expect(effectiveCostCode(null, '310')).toBe('310');
    expect(effectiveCostCode('', null)).toBeNull();
  });

  it('names the category: Equipment, the codes’ categories A–Z, or Uncategorised', () => {
    const cats: Record<string, string> = { '300': 'Rebar', '310': 'Concrete' };
    expect(categoryFor({ equipment: true, codes: ['300'], categoryOf: (c) => cats[c] })).toBe('Equipment');
    expect(categoryFor({ equipment: false, codes: ['300', '310', '300'], categoryOf: (c) => cats[c] })).toBe('Concrete, Rebar');
    expect(categoryFor({ equipment: false, codes: ['999'], categoryOf: (c) => cats[c] })).toBe('Uncategorised');
    expect(categoryFor({ equipment: false, codes: [], categoryOf: () => null })).toBe('Uncategorised');
  });

  it('counts credits against what was invoiced and never shows a negative open commitment', () => {
    expect(signedAmount('CREDIT', 50)).toBe(-50);
    expect(signedAmount('INVOICE', 50)).toBe(50);
    expect(openCommitment(1000, 400)).toBe(600);
    expect(openCommitment(1000, 1200)).toBe(0);
  });

  it('is fully invoiced by live invoices, by amount when priced', () => {
    const inv = (amount: number, status = 'APPROVED', kind = 'INVOICE') => ({ kind, status, amount });
    expect(fullyInvoiced({ status: 'ISSUED', subtotal: 1000, invoices: [inv(1000)] })).toBe(true);
    expect(fullyInvoiced({ status: 'ISSUED', subtotal: 1000, invoices: [inv(1000), inv(100, 'APPROVED', 'CREDIT')] })).toBe(false);
    expect(fullyInvoiced({ status: 'ISSUED', subtotal: 1000, invoices: [inv(1000, 'REJECTED')] })).toBe(false);
    expect(fullyInvoiced({ status: 'CLOSED', subtotal: 1000, invoices: [] })).toBe(true);
    expect(fullyInvoiced({ status: 'ISSUED', subtotal: 0, invoices: [inv(0, 'RECEIVED')] })).toBe(true);
  });

  it('flags a missing invoice once something arrived or the ETA passed', () => {
    const base = { status: 'ISSUED', somethingArrived: false, eta: null, today: '2026-12-14', fullyInvoiced: false };
    expect(isMissingInvoice(base)).toBe(false);
    expect(isMissingInvoice({ ...base, somethingArrived: true })).toBe(true);
    expect(isMissingInvoice({ ...base, eta: '2026-12-01' })).toBe(true);
    expect(isMissingInvoice({ ...base, eta: '2026-12-20' })).toBe(false);
    expect(isMissingInvoice({ ...base, status: 'DRAFT', somethingArrived: true })).toBe(false);
    expect(isMissingInvoice({ ...base, somethingArrived: true, fullyInvoiced: true })).toBe(false);
  });

  it('gives one invoice state per PO', () => {
    expect(invoiceStateOf({ fullyInvoiced: true, missing: false, invoices: [{ status: 'APPROVED' }] })).toBe('FULL');
    expect(invoiceStateOf({ fullyInvoiced: true, missing: false, invoices: [{ status: 'IN_APPROVAL' }] })).toBe('IN_APPROVAL');
    expect(invoiceStateOf({ fullyInvoiced: false, missing: true, invoices: [{ status: 'APPROVED' }] })).toBe('MISSING');
    expect(invoiceStateOf({ fullyInvoiced: false, missing: false, invoices: [{ status: 'APPROVED' }] })).toBe('APPROVED');
    expect(invoiceStateOf({ fullyInvoiced: false, missing: false, invoices: [{ status: 'REJECTED' }] })).toBe('REJECTED');
    expect(invoiceStateOf({ fullyInvoiced: false, missing: true, invoices: [] })).toBe('MISSING');
    expect(invoiceStateOf({ fullyInvoiced: false, missing: false, invoices: [] })).toBe('NONE');
  });

  it('takes the ETA from the BOL to the job, else the vendor line ETA, else the expected date', () => {
    expect(
      etaToSite({
        drops: [
          { plannedDate: '2026-12-10', toSite: false, done: true },
          { plannedDate: '2026-12-18', toSite: true, done: false },
        ],
        lineEtas: ['2026-12-05'],
        expectedDate: '2026-12-01',
      }),
    ).toEqual({ eta: '2026-12-18', from: 'BOL' });
    expect(etaToSite({ drops: [], lineEtas: [null, '2026-12-09', '2026-12-07'], expectedDate: '2026-12-01' })).toEqual({ eta: '2026-12-07', from: 'LINE' });
    expect(etaToSite({ drops: [], lineEtas: [], expectedDate: '2026-12-01' })).toEqual({ eta: '2026-12-01', from: 'PO' });
    expect(etaToSite({ drops: [], lineEtas: [], expectedDate: null })).toEqual({ eta: null, from: null });
  });

  it('writes CSV with quotes only where needed', () => {
    expect(
      toCsv(
        [
          { key: 'a', label: 'PO #' },
          { key: 'b', label: 'Vendor' },
        ],
        [{ a: 'PO-1', b: 'Smith, "Bob" Ltd.' }, { a: 'PO-2', b: null }],
      ),
    ).toBe('PO #,Vendor\r\nPO-1,"Smith, ""Bob"" Ltd."\r\nPO-2,');
  });
});
