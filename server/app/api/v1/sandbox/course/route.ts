import { isSandbox } from '@/lib/env';
import { notFound } from '@/lib/errors';
import { route } from '@/lib/http';
import { getCourse } from '@/services/course';

/** Guided course: sandbox copy of Bowron only. */
const sandbox = route({
  GET: async ({ auth }) => getCourse(auth),
});

type Handler = typeof sandbox.GET;
/** Outside the sandbox the endpoint doesn’t exist: 404 for every method, before sign-in or any rate limit. Unsupported methods: 404 too. */
const hidden: Handler = async () =>
  Response.json({ error: { code: 'not_found', message: notFound('Page').message } }, { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
const when = (h: Handler): Handler => (req, ctx) => (isSandbox() ? h(req, ctx) : hidden(req, ctx));

export const GET = when(sandbox.GET);
export const OPTIONS = when(sandbox.OPTIONS);
export const HEAD = hidden;
export const POST = hidden;
export const PUT = hidden;
export const PATCH = hidden;
export const DELETE = hidden;
