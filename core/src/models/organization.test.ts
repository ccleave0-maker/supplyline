import { describe, expect, it } from 'vitest';
import { orgUpdateInput } from './organization';

describe('orgUpdateInput.trialEndsAt', () => {
  it('accepts a real date', () => {
    expect(orgUpdateInput.parse({ trialEndsAt: '2027-01-31' }).trialEndsAt).toBe('2027-01-31');
  });
  it('accepts clearing the date', () => {
    expect(orgUpdateInput.parse({ trialEndsAt: null }).trialEndsAt).toBeNull();
  });
  it('rejects anything that is not YYYY-MM-DD', () => {
    for (const bad of ['dddd-dd-dd', '2027-1-31', '31/01/2027', '2027-01-31T00:00:00Z', '']) {
      expect(orgUpdateInput.safeParse({ trialEndsAt: bad }).success).toBe(false);
    }
  });
});
