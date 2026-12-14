import { poNumberingInput } from '@supplyline/core/models';
import { parseJson, route } from '@/lib/http';
import { getPoNumbering, savePoNumbering } from '@/services/po-numbers';

// The organization's PO numbering: style, the shared next count, and "no number until emailed".
export const { GET, PUT, OPTIONS } = route({
  GET: async ({ auth }) => getPoNumbering(auth),
  PUT: async ({ req, auth }) => savePoNumbering(auth, await parseJson(req, poNumberingInput)),
});
