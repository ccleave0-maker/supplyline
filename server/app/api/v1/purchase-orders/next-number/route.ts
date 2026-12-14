import { badRequest } from '@/lib/errors';
import { route } from '@/lib/http';
import { suggestPoNumber } from '@/services/purchasing';

export const { GET, OPTIONS } = route({
  GET: async ({ auth, url }) => {
    const companyId = url.searchParams.get('companyId');
    if (!companyId) throw badRequest('Pick the company.');
    // The job / unit (optional): job-style numbers start with the job number.
    return suggestPoNumber(auth, companyId, { siteId: url.searchParams.get('siteId') || null, equipmentId: url.searchParams.get('equipmentId') || null });
  },
});
