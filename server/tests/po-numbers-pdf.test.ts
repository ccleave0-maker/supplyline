import { afterAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PURCHASING } from '@supplyline/core/models';
import { db } from '../src/lib/db';

// The PO PDF can fail to render: make it fail on demand.
const pdf = vi.hoisted(() => ({ fail: false }));
vi.mock('../src/pdf/po-pdf', async (original) => {
  const real = await original<typeof import('../src/pdf/po-pdf')>();
  return { ...real, renderPoPdf: (...args: Parameters<typeof real.renderPoPdf>) => (pdf.fail ? Promise.reject(new Error('PDF render failed')) : real.renderPoPdf(...args)) };
});

const { savePoNumbering } = await import('../src/services/po-numbers');
const { createPo, getPo, issuePo, savePurchasingSettings } = await import('../src/services/purchasing');
const { makeOrg, makeUser, uid } = await import('./helpers');

afterAll(() => db.$disconnect());

describe('PO numbers held until emailed: the PO PDF failed', () => {
  it('numbers the PO but never emails the supplier without the PO; the PO shows "resend"', async () => {
    const o = await makeOrg();
    const { auth: admin } = await makeUser(o.org.id, ['ADMIN'], null);
    const { auth: buyer } = await makeUser(o.org.id, ['PROCUREMENT'], o.a.id);
    await savePurchasingSettings(admin, o.a.id, { ...DEFAULT_PURCHASING, poPrefix: 'AAA-', poNextNumber: 5001 });
    await savePoNumbering(admin, { style: 'JOB', nextCount: 10, holdUntilEmailed: true });
    const vendor = await db.contact.create({ data: { organizationId: o.org.id, type: 'VENDOR', name: 'Sales desk', businessName: 'Coastal Steel', email: `sales-${uid()}@example.com` } });
    const draft = await createPo(buyer, {
      companyId: o.a.id,
      poNumber: '',
      vendorName: 'Coastal Steel',
      vendorContactId: vendor.id,
      siteId: o.jobA.id,
      expectedDate: '2026-11-20',
      deliverToYardId: o.yard.id,
      lines: [{ description: 'Pipe pile 324 mm', qty: 10, uom: 'EA', unitCost: 50 }],
    });
    pdf.fail = true;
    const po = await issuePo(buyer, draft.id);
    pdf.fail = false;
    expect([po.status, po.poNumber, po.vendorSentAt]).toEqual(['ISSUED', '2249-PO0010', null]);
    expect(await db.emailOutbox.count({ where: { relatedId: po.id, templateKey: 'PO_TO_VENDOR' } })).toBe(0);
    expect((await getPo(buyer, po.id)).vendorEmailFailed).toBe(true);
  });
});
