// In-memory rate limits (per server process). Enough for one instance; when
// running several instances behind a load balancer, add a shared store.

import { tooMany } from './errors';

/** Each key keeps its recent hits and its own window, so a sweep never forgets a long window early. */
const buckets = new Map<string, { hits: number[]; windowMs: number }>();
let sweeps = 0;

/** Allow `max` hits per `windowMs` for this key; throws 429 beyond that. */
export function rateLimit(key: string, max: number, windowMs: number, message = 'Too many requests. Wait a minute and try again.') {
  const now = Date.now();
  const hits = (buckets.get(key)?.hits ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= max) {
    buckets.set(key, { hits, windowMs });
    throw tooMany(message);
  }
  hits.push(now);
  buckets.set(key, { hits, windowMs });
  if (++sweeps % 5000 === 0) sweepRateLimits(now);
}

/** Forgets keys with no hit inside their own window (runs every 5,000 calls; exported for tests). */
export function sweepRateLimits(now = Date.now()) {
  for (const [k, b] of buckets) if (!b.hits.some((t) => now - t < b.windowMs)) buckets.delete(k);
}

export const resetRateLimits = () => buckets.clear();
/** For tests: how many keys are being tracked. */
export const rateLimitKeyCount = () => buckets.size;
