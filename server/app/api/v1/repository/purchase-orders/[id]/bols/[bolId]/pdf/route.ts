import { route } from '@/lib/http';
import { getRepositoryBolPdf } from '@/services/repository';

// A copy of a BOL that moved a PO seen in the order & invoice repository (AP included).
export const { GET, OPTIONS } = route({
  GET: async ({ auth, params }) => {
    const { bytes, fileName } = await getRepositoryBolPdf(auth, params.id!, params.bolId!);
    return new Response(new Uint8Array(bytes), {
      headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${fileName}"`, 'Cache-Control': 'no-store' },
    });
  },
});
