'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** Loads data and re-loads when deps change. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const result = await fnRef.current();
      if (mine === seq.current) setData(result);
    } catch (e) {
      if (mine === seq.current) setError(e);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, error, loading, reload, setData };
}

/** Wraps a save/submit action with busy + error state. */
export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = useCallback(
    async (...args: A): Promise<R | undefined> => {
      setBusy(true);
      setError(null);
      try {
        return await fn(...args);
      } catch (e) {
        setError(e);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [fn],
  );
  return { run, busy, error, setError };
}

/** Returns `value` once it has stopped changing for `ms` (for search boxes). */
export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** True when the screen is at least `minWidth` px wide (desktop/tablet layouts). */
export function useWideScreen(minWidth = 768): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${minWidth}px)`);
    const update = () => setWide(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [minWidth]);
  return wide;
}

export function fieldError(error: unknown, field: string): string | undefined {
  const fields = (error as { fields?: Record<string, string> } | null)?.fields;
  return fields?.[field];
}

/** A form error raised in the browser that marks fields the same way a server 400 does (read with fieldError). */
export function formError(fields: Record<string, string>, message = 'Check the fields marked in red.'): Error & { fields: Record<string, string>; formCheck: true } {
  return Object.assign(new Error(message), { fields, formCheck: true as const });
}

/**
 * True for an error raised by formError (the form's own checks, whose fields are all marked on the
 * form). A form hides its ErrorBanner only for these: a server error can name fields the form doesn't
 * show (e.g. "lines" or "lines.0.description"), so its message must stay on screen.
 */
export function isFormError(error: unknown): boolean {
  return !!(error as { formCheck?: boolean } | null)?.formCheck;
}

/**
 * The short "what to fix" line for FormErrorSummary beside a form's buttons: names the fields with
 * problems (labels by field key; line keys count as "a line"). Null when the error marks no fields.
 */
export function errorSummary(error: unknown, labels: Record<string, string>): string | null {
  const fields = (error as { fields?: Record<string, string> } | null)?.fields;
  const keys = fields ? Object.keys(fields) : [];
  if (!keys.length) return null;
  const named = [...new Set(keys.map((k) => labels[k] ?? (/^lines?[-.]/.test(k) || k.startsWith('qty-') || k.startsWith('cost-') ? 'a line' : 'the fields marked in red')))];
  const list = named.length === 1 ? named[0] : `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}`;
  return `Fix ${list} to save.`;
}
