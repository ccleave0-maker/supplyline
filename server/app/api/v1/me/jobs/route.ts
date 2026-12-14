import { route } from '@/lib/http';
import { myJobs } from '@/services/job-costs';

// "My jobs": the jobs this person is the project manager of.
export const { GET, OPTIONS } = route({
  GET: async ({ auth }) => myJobs(auth),
});
