import type { CostCodeInput, CostCodeItem, CostCodeUpdateInput } from '@supplyline/core/models';
import { db } from '../lib/db';
import { audit } from '../lib/audit';
import { requirePermission, type AuthContext } from '../lib/auth';
import { badRequest, conflict, notFound } from '../lib/errors';
import { assertCompanyAccessible, assertSiteVisible } from './access';

const toItem = (c: { id: string; code: string; description: string | null; siteId: string | null; category: string | null }): CostCodeItem => ({ id: c.id, code: c.code, description: c.description, siteId: c.siteId, category: c.category });

/** Company-wide codes plus the job's own codes. */
export async function costCodesFor(companyId: string, siteId: string | null) {
  return db.costCode.findMany({
    where: { companyId, active: true, OR: [{ siteId: null }, ...(siteId ? [{ siteId }] : [])] },
    orderBy: { code: 'asc' },
  });
}

export async function listCostCodes(auth: AuthContext, companyId: string, siteId?: string): Promise<CostCodeItem[]> {
  await assertCompanyAccessible(auth, companyId);
  if (siteId) await assertSiteVisible(auth, siteId);
  const codes = await costCodesFor(companyId, siteId ?? null);
  return codes.map(toItem);
}

export async function createCostCode(auth: AuthContext, companyId: string, input: CostCodeInput) {
  requirePermission(auth, 'costcode:manage');
  await assertCompanyAccessible(auth, companyId);
  if (input.siteId) {
    const site = await assertSiteVisible(auth, input.siteId);
    if (site.companyId !== companyId) throw badRequest('That job belongs to a different company.');
  }
  const existing = await db.costCode.findFirst({
    where: { companyId, siteId: input.siteId ?? null, code: { equals: input.code, mode: 'insensitive' } },
  });
  if (existing?.active) throw conflict(`Cost code ${input.code} already exists.`);
  const c = existing
    ? await db.costCode.update({ where: { id: existing.id }, data: { active: true, description: input.description ?? null, ...(input.category !== undefined ? { category: input.category || null } : {}) } })
    : await db.costCode.create({ data: { companyId, siteId: input.siteId ?? null, code: input.code, description: input.description ?? null, category: input.category || null } });
  await audit(db, auth, 'costcode.create', 'CostCode', c.id, null, input);
  return toItem(c);
}

/** Change a code's description or category (the code itself stays: orders already use it). */
export async function updateCostCode(auth: AuthContext, companyId: string, id: string, input: CostCodeUpdateInput) {
  requirePermission(auth, 'costcode:manage');
  await assertCompanyAccessible(auth, companyId);
  const c = await db.costCode.findFirst({ where: { id, companyId } });
  if (!c) throw notFound('Cost code');
  const data = {
    ...(input.description !== undefined ? { description: input.description || null } : {}),
    ...(input.category !== undefined ? { category: input.category || null } : {}),
  };
  const updated = await db.costCode.update({ where: { id }, data });
  await audit(db, auth, 'costcode.update', 'CostCode', id, { description: c.description, category: c.category }, data);
  return toItem(updated);
}

export async function removeCostCode(auth: AuthContext, companyId: string, id: string) {
  requirePermission(auth, 'costcode:manage');
  await assertCompanyAccessible(auth, companyId);
  const c = await db.costCode.findFirst({ where: { id, companyId } });
  if (!c) throw notFound('Cost code');
  // Deactivate rather than delete: old orders keep showing the code they used.
  await db.costCode.update({ where: { id }, data: { active: false } });
  await audit(db, auth, 'costcode.remove', 'CostCode', id, { code: c.code }, null);
}
