import { route } from '@/lib/http';
import { listSignInEmails } from '@/services/auth';

/** Platform owner only: the latest sign-in emails (masked addresses, never codes) and sign-in outcome counts. */
export const { GET, OPTIONS } = route({
  GET: async ({ auth }) => listSignInEmails(auth),
});
