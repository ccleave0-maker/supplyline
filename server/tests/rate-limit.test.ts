import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rateLimit, rateLimitKeyCount, resetRateLimits, sweepRateLimits } from '../src/lib/rate-limit';

beforeEach(() => {
  resetRateLimits();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-13T12:00:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('rate limits', () => {
  it('allows max hits per window, then refuses until the window has passed', () => {
    for (let i = 0; i < 3; i++) rateLimit('a', 3, 60_000);
    expect(() => rateLimit('a', 3, 60_000, 'Slow down')).toThrow('Slow down');
    vi.advanceTimersByTime(60_001);
    expect(() => rateLimit('a', 3, 60_000)).not.toThrow();
  });

  it('a sweep keeps a long window (e.g. an hour) until that window has passed', () => {
    for (let i = 0; i < 5; i++) rateLimit('hourly', 5, 60 * 60_000);
    rateLimit('minute', 30, 60_000);
    vi.advanceTimersByTime(11 * 60_000); // longer than the old fixed 10-minute idle rule
    sweepRateLimits();
    expect(rateLimitKeyCount()).toBe(1); // the one-minute key is gone, the hourly one is kept
    expect(() => rateLimit('hourly', 5, 60 * 60_000)).toThrow(); // still limited
    vi.advanceTimersByTime(50 * 60_000);
    sweepRateLimits();
    expect(rateLimitKeyCount()).toBe(0);
    expect(() => rateLimit('hourly', 5, 60 * 60_000)).not.toThrow();
  });

  it('sweeps on its own every 5,000 calls', () => {
    rateLimit('old', 1, 1000);
    vi.advanceTimersByTime(2000);
    for (let i = 0; i < 5000; i++) rateLimit(`k${i % 10}`, 10_000, 60_000);
    expect(rateLimitKeyCount()).toBe(10);
  });
});
