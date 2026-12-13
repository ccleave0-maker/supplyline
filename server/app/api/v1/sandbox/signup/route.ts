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

/** Outside the sandbox the endpoint doesn’t exist: 404 for every method, before any rate limit. */
const hidden = async () =>
  Response.json({ error: { code: 'not_found', message: notFound('Page').message } }, { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

export const GET: typeof sandbox.GET = (req, ctx) => (isSandbox() ? sandbox.GET(req, ctx) : hidden());
export const POST: typeof sandbox.POST = (req, ctx) => (isSandbox() ? sandbox.POST(req, ctx) : hidden());
export const OPTIONS: typeof sandbox.OPTIONS = (req, ctx) => (isSandbox() ? sandbox.OPTIONS(req, ctx) : hidden());
