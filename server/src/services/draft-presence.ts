import { firstName } from '@supplyline/core/domain';
import type { DraftPresence, DraftPresenceInput } from '@supplyline/core/models';
import { db } from '../lib/db';
import { requirePermission, type AuthContext } from '../lib/auth';
import { notFound } from '../lib/errors';
import { assertSiteVisible } from './access';

/*
 * "Also editing: Mike" on a draft order list. Each open editor sends a heartbeat about every 20 s;
 * anyone heard from in the last 45 s counts as having the draft open.
 *
 * Kept in memory in this server process: there is one server today, and losing it on a restart
 * only hides the note for one heartbeat. If the server is ever run as several copies, move this
 * to the database (or Postgres NOTIFY, like the live events in lib/events.ts).
 */

export const PRESENCE_WINDOW_MS = 45_000;

type Seen = { userId: string; name: string; at: number };
const globalForPresence = globalThis as unknown as { supplylineDraftPresence?: Map<string, Map<string, Seen>> };
const open = (globalForPresence.supplylineDraftPresence ??= new Map());

function prune(now: number) {
  for (const [orderId, editors] of open) {
    for (const [clientId, s] of editors) if (now - s.at > PRESENCE_WINDOW_MS) editors.delete(clientId);
    if (!editors.size) open.delete(orderId);
  }
}

/** Heartbeat from an open draft: says who else has it open, and the list's current version. */
export async function draftPresence(auth: AuthContext, orderId: string, input: DraftPresenceInput, now = Date.now()): Promise<DraftPresence> {
  requirePermission(auth, 'order:view');
  const o = await db.orderForm.findFirst({ where: { id: orderId, organizationId: auth.orgId }, select: { siteId: true, status: true, draftVersion: true } });
  if (!o) throw notFound('Order list');
  await assertSiteVisible(auth, o.siteId);
  prune(now);
  // Keyed per organization too, so ids can never cross between organizations.
  const key = `${auth.orgId}:${orderId}`;
  const editors = open.get(key) ?? new Map<string, Seen>();
  const clientKey = `${auth.userId}:${input.clientId}`;
  if (input.leaving || o.status !== 'DRAFT') editors.delete(clientKey);
  else editors.set(clientKey, { userId: auth.userId, name: auth.name, at: now });
  if (editors.size) open.set(key, editors);
  else open.delete(key);
  const editing = [...editors.entries()]
    .filter(([k]) => k !== clientKey)
    .map(([, s]) => ({ name: s.userId === auth.userId ? 'You on another device' : firstName(s.name), you: s.userId === auth.userId }));
  return { version: o.draftVersion, status: o.status, editing };
}
