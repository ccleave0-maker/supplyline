import { missingInvoiceInput } from '@supplyline/core/models';
import { parseJson, route } from '@/lib/http';
import { requestMissingInvoice } from '@/services/repository';

// "Missing invoice": email the vendor asking for the invoice (or an update).
export const { POST, OPTIONS } = route({
  POST: async ({ req, auth, params }) => requestMissingInvoice(auth, params.id!, await parseJson(req, missingInvoiceInput)),
});
