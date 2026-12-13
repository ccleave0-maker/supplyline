import { afterAll, describe, expect, it } from 'vitest';
import { db } from '../src/lib/db';
import { isSandbox } from '../src/lib/env';
import { sendEmail } from '../src/integrations/email';
import { makeOrg, makeUser, uid } from './helpers';

// This file runs the server as the sandbox copy of Bowron. (Set before the first env() read.)
process.env.SANDBOX_MODE = 'on';
afterAll(async () => {
  delete process.env.SANDBOX_MODE;
  await db.$disconnect();
});

const msg = (to: string[], cc: string[] = []) => ({ fromName: 'Test via Bowron', to, cc, subject: 'PO 1001', text: 'Hello' });
const outbox = (id: string) => db.emailOutbox.findUniqueOrThrow({ where: { id } });

describe('sandbox email', () => {
  it('runs in sandbox mode', () => {
    expect(isSandbox()).toBe(true);
  });

  it("delivers to the organization's own users unchanged apart from the [Sandbox] label", async () => {
    const { org } = await makeOrg();
    const { user } = await makeUser(org.id, ['SITE'], null);
    const r = await sendEmail(msg([user.email]), { organizationId: org.id });
    expect(r.ok).toBe(true);
    const row = await outbox(r.outboxId);
    expect(row.status).toBe('SENT');
    expect(row.to).toEqual([user.email]);
    expect(row.subject).toBe('[Sandbox] PO 1001');
    expect(row.bodyText).toBe('Hello');
  });

  it("sends a vendor's email to the organization's admins instead, saying who it was for", async () => {
    const { org } = await makeOrg();
    const { user: admin } = await makeUser(org.id, ['ADMIN'], null);
    await makeUser(org.id, ['PROCUREMENT'], null);
    const vendor = `vendor-${uid()}@realsupplier.example`;
    const r = await sendEmail(msg([vendor]), { organizationId: org.id });
    const row = await outbox(r.outboxId);
    expect(row.status).toBe('SENT');
    expect(row.to).toEqual([admin.email]);
    expect(row.to).not.toContain(vendor);
    expect(row.subject).toBe('[Sandbox] PO 1001');
  });

  it('keeps users, drops outsiders from cc, and never mails another organization', async () => {
    const { org } = await makeOrg();
    const { org: other } = await makeOrg();
    const { user: admin } = await makeUser(org.id, ['ADMIN'], null);
    const { user: site } = await makeUser(org.id, ['SITE'], null);
    const { user: stranger } = await makeUser(other.id, ['ADMIN'], null);
    const r = await sendEmail(msg([site.email], [stranger.email, 'someone@outside.example']), { organizationId: org.id });
    const row = await outbox(r.outboxId);
    expect(row.to.sort()).toEqual([admin.email, site.email].sort());
    expect(row.cc).toEqual([]);
    expect([...row.to, ...row.cc]).not.toContain(stranger.email);
  });

  it('does not treat a pending invitation as a way out (there are no invitations in the sandbox)', async () => {
    const { org } = await makeOrg();
    const { user: admin } = await makeUser(org.id, ['ADMIN'], null);
    const invited = `new-${uid()}@outside.example`;
    await db.invite.create({
      data: { organizationId: org.id, email: invited, roles: ['SITE'], invitedById: admin.id, expiresAt: new Date(Date.now() + 86_400_000) },
    });
    const r = await sendEmail(msg([invited]), { organizationId: org.id });
    expect((await outbox(r.outboxId)).to).toEqual([admin.email]);
  });

  it('lets a sign-in code reach someone who just asked for a free trial, and nothing else', async () => {
    const asked = `asked-${uid()}@example.com`;
    await db.platformSetting.create({ data: { key: `sandbox-signup:${asked}`, value: { name: 'Asker', companyName: null, createdAt: new Date().toISOString() } } });
    const code = await sendEmail(msg([asked]), { organizationId: null, relatedType: 'login' });
    expect(await outbox(code.outboxId)).toMatchObject({ status: 'SENT', to: [asked] });
    const other = await sendEmail(msg([asked]), { organizationId: null, relatedType: 'report' });
    expect((await outbox(other.outboxId)).status).toBe('DISCARDED');
    await db.platformSetting.delete({ where: { key: `sandbox-signup:${asked}` } });
  });

  it('does not send at all when nobody in the sandbox can receive it', async () => {
    const r = await sendEmail(msg([`nobody-${uid()}@outside.example`]), { organizationId: null });
    const row = await outbox(r.outboxId);
    expect(row.status).toBe('DISCARDED');
    expect(row.error).toMatch(/Sandbox/);
  });

  it('also applies to an email held for review and sent later', async () => {
    const { org } = await makeOrg();
    const { user: admin } = await makeUser(org.id, ['ADMIN'], null);
    const r = await sendEmail(msg([`vendor-${uid()}@realsupplier.example`]), { organizationId: org.id, review: true });
    expect((await outbox(r.outboxId)).status).toBe('REVIEW');
    const { deliverRecord } = await import('../src/integrations/email');
    const row0 = await outbox(r.outboxId);
    await deliverRecord(row0.id, { fromName: row0.fromName, to: row0.to, cc: row0.cc, subject: row0.subject, text: row0.bodyText ?? '' });
    const row = await outbox(r.outboxId);
    expect(row.status).toBe('SENT');
    expect(row.to).toEqual([admin.email]);
  });
});
