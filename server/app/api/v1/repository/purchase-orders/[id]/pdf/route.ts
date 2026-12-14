import { route } from '@/lib/http';
import { getRepositoryPoPdf } from '@/services/repository';

// A copy of a PO seen in the order & invoice repository (AP included). ?packing=1 for the copy without prices.
export const { GET, OPTIONS } = route({
  GET: async ({ auth, params, url }) => {
    const { bytes, fileName } = await getRepositoryPoPdf(auth, params.id!, url.searchParams.get('packing') === '1');
    return new Response(new Uint8Array(bytes), {
      headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${fileName}"`, 'Cache-Control': 'no-store' },
    });
  },
});
