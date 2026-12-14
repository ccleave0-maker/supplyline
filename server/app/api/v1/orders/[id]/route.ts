import { z } from 'zod';
import { parseSaveDraft } from '@supplyline/core/models';
import { parseJson, route } from '@/lib/http';
import { deleteDraft, getOrder, saveDraft } from '@/services/orders';

export const { GET, PUT, DELETE, OPTIONS } = route({
  GET: async ({ auth, params }) => getOrder(auth, params.id!),
  // Current apps send changes; older installed apps send the whole list. saveDraft checks either shape.
  PUT: async ({ req, auth, params }) => saveDraft(auth, params.id!, parseSaveDraft(await parseJson(req, z.unknown()))),
  DELETE: async ({ auth, params }) => {
    await deleteDraft(auth, params.id!);
    return { ok: true };
  },
});
