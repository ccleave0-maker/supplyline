import type { Db, Tx } from './db';

/**
 * Organization.settings and Company.settings are single JSON values that many screens share
 * (health, security, PO numbering, AP approvers, appearance …, plus the sandbox's sampleData
 * and courseSeen marks). Reading the whole value, changing one key and writing it all back
 * loses whatever someone else saved in between. These write only the one key, in a single
 * statement (jsonb_set, as markCourseSeen and the sample-data marker already do), so saves
 * of different keys never undo each other.
 */
export async function setOrgSetting(tx: Tx | Db, orgId: string, key: string, value: unknown): Promise<void> {
  const json = JSON.stringify(value ?? null);
  await tx.$executeRaw`UPDATE "Organization"
    SET "settings" = jsonb_set(CASE WHEN jsonb_typeof("settings") = 'object' THEN "settings" ELSE '{}'::jsonb END, ARRAY[${key}::text], ${json}::jsonb, true),
        "updatedAt" = now()
    WHERE "id" = ${orgId}`;
}

/** setOrgSetting for one company's settings. */
export async function setCompanySetting(tx: Tx | Db, companyId: string, key: string, value: unknown): Promise<void> {
  const json = JSON.stringify(value ?? null);
  await tx.$executeRaw`UPDATE "Company"
    SET "settings" = jsonb_set(CASE WHEN jsonb_typeof("settings") = 'object' THEN "settings" ELSE '{}'::jsonb END, ARRAY[${key}::text], ${json}::jsonb, true),
        "updatedAt" = now()
    WHERE "id" = ${companyId}`;
}
