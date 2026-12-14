import { route } from '@/lib/http';
import { listUnmatchedInvoices } from '@/services/repository';

// Vendor invoices with no PO (the company-wide repository's own section).
export const { GET, OPTIONS } = route({
  GET: async ({ auth, url }) => listUnmatchedInvoices(auth, { companyId: url.searchParams.get('companyId') ?? undefined, q: url.searchParams.get('q') ?? undefined }),
});
