import { submitOrderInput } from '@supplyline/core/models';
import { route } from '@/lib/http';
import { submitOrder } from '@/services/orders';

export const { POST, OPTIONS } = route({
  // Older apps send no body; current apps send the list version the person is looking at.
  POST: async ({ req, auth, params }) => submitOrder(auth, params.id!, submitOrderInput.parse((await req.json().catch(() => ({}))) ?? {})),
});
