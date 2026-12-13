import { trialCreateInput } from '@supplyline/core/models';
import { isSandbox } from '@/lib/env';
import { notFound } from '@/lib/errors';
import { parseJson, route } from '@/lib/http';
import { createTrialForSomeone } from '@/services/sandbox';

/** Platform owner: start a free trial for someone. Sandbox copy of Bowron only. */
const sandbox = route({
  POST: async ({ req, auth }) => createTrialForSomeone(auth, await parseJson(req, trialCreateInput)),
});

type Handler = typeof sandbox.POST;
/** Outside the sandbox the endpoint doesn’t exist: 404 for every method, before sign-in or any rate limit. Unsupported methods: 404 too. */
const hidden: Handler = async () =>
  Response.json({ error: { code: 'not_found', message: notFound('Page').message } }, { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
const when = (h: Handler): Handler => (req, ctx) => (isSandbox() ? h(req, ctx) : hidden(req, ctx));

export const POST = when(sandbox.POST);
export const OPTIONS = when(sandbox.OPTIONS);
export const GET = hidden;
export const HEAD = hidden;
export const PUT = hidden;
export const PATCH = hidden;
export const DELETE = hidden;
