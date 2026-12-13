import { isSandbox } from '@/lib/env';
import { notFound } from '@/lib/errors';
import { route } from '@/lib/http';
import { getCourse } from '@/services/course';

/** Guided course: sandbox copy of Bowron only. */
const sandbox = route({
  GET: async ({ auth }) => getCourse(auth),
});

/** Outside the sandbox the endpoint doesn’t exist: 404 for every method, even before signing in. */
const hidden = route({
  GET: {
    public: true,
    handler: async () => {
      throw notFound('Page');
    },
  },
});

export const GET: typeof sandbox.GET = (req, ctx) => (isSandbox() ? sandbox.GET(req, ctx) : hidden.GET(req, ctx));
export const OPTIONS: typeof sandbox.OPTIONS = (req, ctx) => (isSandbox() ? sandbox.OPTIONS(req, ctx) : hidden.GET(req, ctx));
