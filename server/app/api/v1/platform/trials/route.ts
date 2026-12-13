import { trialCreateInput } from '@supplyline/core/models';
import { authenticate } from '@/lib/auth';
import { ApiError } from '@/lib/errors';
import { parseJson, route } from '@/lib/http';
import { assertSandbox, createTrialForSomeone } from '@/services/sandbox';

// Platform owner: start a sandbox trial for someone. On the live site this answers 404
// before anything else (even before sign-in is checked), so it can't be told apart from a
// route that doesn't exist.
export const { POST, OPTIONS } = route({
  POST: {
    public: true,
    handler: async ({ req }) => {
      assertSandbox();
      const auth = await authenticate(req);
      if (auth.mfaPending) throw new ApiError(403, 'mfa_required', 'Enter the code from your authenticator app to continue.');
      return createTrialForSomeone(auth, await parseJson(req, trialCreateInput));
    },
  },
});
