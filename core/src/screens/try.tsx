'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { usePlatform } from '@supplyline/platform';
import { BRANDING } from '../branding';
import { paths } from '../routes';
import { ColorModeToggle } from '../ui/color-mode';
import { Button, ErrorBanner, PageLoading, TextField } from '../ui/components';
import { fieldError, useAction } from '../ui/hooks';
import { loadApiMeta } from '../ui/meta';
import { useSession } from '../ui/session';
import { applyTheme } from '../ui/theme';
import { PENDING_KEY } from './login';

/**
 * "Try Bowron free" (sandbox copy only): name, email and company name make a trial with
 * sample companies, jobs and suppliers; then on to the sign-in code, email filled in.
 */
export function TryScreen() {
  const router = useRouter();
  const platform = usePlatform();
  const { api, status } = useSession();
  /** null while checking; 0 when free trials aren't offered here (the live site) */
  const [trialDays, setTrialDays] = useState<number | null>(null);
  /** Couldn't find out (offline, server busy): shown with a Retry button */
  const [loadError, setLoadError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [form, setForm] = useState({ name: '', email: '', companyName: '' });

  useEffect(() => applyTheme(null), []);
  useEffect(() => {
    if (status === 'authenticated') router.replace(paths.home());
  }, [status, router]);
  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    (async () => {
      const m = await loadApiMeta(api);
      if (!m.sandbox) return 0;
      try {
        return (await api.sandbox.info()).trialDays;
      } catch (e) {
        if ((e as { status?: number }).status === 404) return 0; // not the sandbox after all
        throw e;
      }
    })().then(
      (days) => !cancelled && setTrialDays(days),
      (e) => !cancelled && setLoadError(e),
    );
    return () => {
      cancelled = true;
    };
  }, [api, attempt]);

  const start = useAction(async () => {
    const email = form.email.trim().toLowerCase();
    const r = await api.sandbox.signup({ name: form.name, email, companyName: form.companyName.trim() || undefined });
    // The sign-in screen picks this up and opens at the code step with the email filled in.
    await platform.prefs.set(PENDING_KEY, JSON.stringify({ email, at: Date.now(), signup: true, ...(r.devCode ? { devCode: r.devCode } : {}) }));
    router.push(paths.login());
  });
  const err = (f: string) => fieldError(start.error, f);

  return (
    <div className="sl-screen flex min-h-dvh flex-col bg-surface">
      <div className="flex items-center justify-between">
        <Link href={paths.login()} className="flex items-center gap-2">
          <span aria-hidden="true" className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand font-black text-brand-fg">
            {BRANDING.productName.slice(0, 1)}
          </span>
          <span className="font-black tracking-tight text-ink">{BRANDING.productName}</span>
        </Link>
        <ColorModeToggle />
      </div>

      <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-10">
        {loadError ? (
          <ErrorBanner error={loadError} onRetry={() => setAttempt((n) => n + 1)} />
        ) : trialDays === null ? (
          <PageLoading />
        ) : trialDays === 0 ? (
          <>
            <h1 className="text-3xl font-black tracking-tight text-ink">Free trials aren’t offered here</h1>
            <p className="mt-2 mb-8 text-muted">Access to {BRANDING.productName} is by invitation. Ask your administrator if you need an account.</p>
            <Link href={paths.login()} className="font-semibold text-brand-ink underline">
              Back to sign in
            </Link>
          </>
        ) : (
          <>
            <h1 className="text-3xl font-black tracking-tight text-ink">
              Try {BRANDING.productName} free for {trialDays} days
            </h1>
            <p className="mt-2 mb-8 text-muted">
              You get your own copy with sample companies, a yard, jobs and suppliers to try things on. No card, no password. After {trialDays} days the trial and everything in it are deleted.
            </p>

            <ErrorBanner error={start.error} />

            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                void start.run();
              }}
            >
              <TextField label="Your name" autoComplete="name" required maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} error={err('name')} />
              <TextField
                label="Work email"
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="none"
                placeholder="you@company.com"
                required
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                error={err('email')}
                hint="We’ll email you a 6-digit code to sign in."
              />
              <TextField
                label="Company name"
                autoComplete="organization"
                maxLength={160}
                value={form.companyName}
                onChange={(e) => setForm({ ...form, companyName: e.target.value })}
                error={err('companyName')}
                hint="Optional. The companies and jobs inside the trial are made up."
              />
              <Button type="submit" busy={start.busy} className="w-full shadow-lg shadow-black/10">
                Start my free trial →
              </Button>
            </form>

            <p className="mt-8 text-sm text-muted">
              Already trying {BRANDING.productName}?{' '}
              <Link href={paths.login()} className="font-semibold text-brand-ink underline">
                Sign in
              </Link>
            </p>
          </>
        )}
      </main>

      <footer className="flex justify-center gap-6 text-sm text-muted">
        <Link href={paths.privacy()} className="hover:text-ink">
          Privacy
        </Link>
        <Link href={paths.terms()} className="hover:text-ink">
          Terms
        </Link>
      </footer>
    </div>
  );
}
