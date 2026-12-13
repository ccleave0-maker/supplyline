import { sandboxSignupInput } from '@supplyline/core/models';
import { clientInfo } from '@/lib/client';
import { env, isSandbox } from '@/lib/env';
import { notFound } from '@/lib/errors';
import { parseJson, route } from '@/lib/http';
import { sandboxSignup } from '@/services/sandbox';

/** "Try Bowron free": sandbox copy of Bowron only. GET says how long a trial lasts. */
const sandbox = route({
  GET: { public: true, handler: async () => ({ trialDays: env().SANDBOX_TRIAL_DAYS }) },
  POST: { public: true, handler: async ({ req }) => sandboxSignup(await parseJson(req, sandboxSignupInput), clientInfo(req)) },
});

type Handler = typeof sandbox.POST;
/** Outside the sandbox the endpoint doesn’t exist: 404 for every method, before any rate limit. Unsupported methods: 404 too. */
const hidden: Handler = async () =>
  Response.json({ error: { code: 'not_found', message: notFound('Page').message } }, { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
const when = (h: Handler): Handler => (req, ctx) => (isSandbox() ? h(req, ctx) : hidden(req, ctx));

export const GET = when(sandbox.GET);
export const POST = when(sandbox.POST);
export const OPTIONS = when(sandbox.OPTIONS);
export const HEAD = hidden;
export const PUT = hidden;
export const PATCH = hidden;
export const DELETE = hidden;
