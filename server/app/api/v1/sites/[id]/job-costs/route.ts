import { route } from '@/lib/http';
import { getJobCosts } from '@/services/job-costs';

// PM view: "Job costs & materials" for one job.
export const { GET, OPTIONS } = route({
  GET: async ({ auth, params }) => getJobCosts(auth, params.id!),
});
