import { trialCreateInput } from '@supplyline/core/models';
import { isSandbox } from '@/lib/env';
import { notFound } from '@/lib/errors';
import { parseJson, route } from '@/lib/http';
import { createTrialForSomeone } from '@/services/sandbox';

/** Platform owner: start a free trial for someone. Sandbox copy of Bowron only. */
const sandbox = route({
  POST: async ({ req, auth }) => createTrialForSomeone(auth, await parseJson(req, trialCreateInput)),
});

/** Outside the sandbox the endpoint doesn’t exist: 404 for every method, before sign-in or any rate limit. */
const hidden = async () =>
  Response.json({ error: { code: 'not_found', message: notFound('Page').message } }, { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

export const POST: typeof sandbox.POST = (req, ctx) => (isSandbox() ? sandbox.POST(req, ctx) : hidden());
export const OPTIONS: typeof sandbox.OPTIONS = (req, ctx) => (isSandbox() ? sandbox.OPTIONS(req, ctx) : hidden());
