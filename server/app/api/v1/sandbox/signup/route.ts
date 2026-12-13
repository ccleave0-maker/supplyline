import { sandboxSignupInput } from '@supplyline/core/models';
import { clientInfo } from '@/lib/client';
import { parseJson, route } from '@/lib/http';
import { env } from '@/lib/env';
import { assertSandbox, sandboxSignup } from '@/services/sandbox';

// "Try Bowron free" on the sandbox copy. 404 on the live site.
export const { GET, POST, OPTIONS } = route({
  GET: {
    public: true,
    handler: async () => {
      assertSandbox();
      return { trialDays: env().SANDBOX_TRIAL_DAYS };
    },
  },
  POST: {
    public: true,
    handler: async ({ req }) => {
      assertSandbox();
      return sandboxSignup(await parseJson(req, sandboxSignupInput), clientInfo(req));
    },
  },
});
