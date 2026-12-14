import { route } from '@/lib/http';
import { listRepository } from '@/services/repository';

// Order & invoice repository: filters, sort and page in the query string (see repositoryQuery).
export const { GET, OPTIONS } = route({
  GET: async ({ auth, url }) => {
    const q: Record<string, string> = {};
    for (const [k, v] of url.searchParams) q[k] = v;
    return listRepository(auth, q);
  },
});
