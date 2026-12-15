import { draftPresenceInput } from '@supplyline/core/models';
import { parseJson, route } from '@/lib/http';
import { draftPresence } from '@/services/draft-presence';

export const { POST, OPTIONS } = route({
  POST: async ({ req, auth, params }) => draftPresence(auth, params.id!, await parseJson(req, draftPresenceInput)),
});
