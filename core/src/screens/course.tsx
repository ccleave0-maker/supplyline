'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { usePlatform } from '@supplyline/platform';
import type { CourseLookKey } from '../models';
import { Badge, Button, Card, cx, ErrorBanner, Notice, Spinner } from '../ui/components';
import { useAsync } from '../ui/hooks';
import { useApiMeta } from '../ui/meta';
import { useAuthed, useLive } from '../ui/session';

// ---------------------------------------------------------------------------
// Guided tour (sandbox copy of Bowron only): the course card on Home.
// Hidden everywhere else, and when the person hides it (remembered per person).
// A new trial's sample data is made just after sign-up: until it's ready the card
// says "Setting up your sample data…" (and checks again every few seconds). With the
// card hidden, a small notice on Home says the same until it's ready (or that it failed).
// ---------------------------------------------------------------------------

const hiddenKey = (userId: string) => `guided-tour-hidden:${userId}`;
/** How often the card checks again while the sample data is being set up. */
const SETUP_POLL_MS = 4000;

/**
 * Look-only course steps (repository, PM view, order sheet): tell the sandbox this screen was
 * opened. Only in the sandbox copy of Bowron; never called on the live site.
 */
export function useCourseSeen(key: CourseLookKey, ready = true) {
  const { api } = useAuthed();
  const sandbox = useApiMeta()?.sandbox === true;
  useEffect(() => {
    if (sandbox && ready) void api.courseSeen(key).catch(() => undefined);
  }, [api, sandbox, ready, key]);
}

export function GuidedTourCard() {
  const { api, me } = useAuthed();
  const platform = usePlatform();
  const sandbox = useApiMeta()?.sandbox === true;

  // null until the saved choice has loaded (so the card doesn't flash).
  const [hidden, setHidden] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    platform.prefs
      .get(hiddenKey(me.user.id))
      .then((v) => !cancelled && setHidden(v === '1'))
      .catch(() => !cancelled && setHidden(false));
    return () => {
      cancelled = true;
    };
  }, [platform, me.user.id]);
  const setHide = useCallback(
    (hide: boolean) => {
      setHidden(hide);
      void (hide ? platform.prefs.set(hiddenKey(me.user.id), '1') : platform.prefs.remove(hiddenKey(me.user.id)));
    },
    [platform, me.user.id],
  );

  const showing = sandbox && hidden === false;
  // Loaded with the card hidden too, for the sample data notice (sandbox only, never the live site).
  const loaded = sandbox && hidden !== null;
  const course = useAsync(() => (loaded ? api.course() : Promise.resolve(null)), [api, loaded, hidden]);
  const { reload } = course;
  const sampleData = course.data?.sampleData ?? null;
  const settingUp = sampleData === 'seeding';
  // With the card hidden, only the sample data notice needs keeping up to date (until it's ready).
  const watching = showing || (loaded && (settingUp || sampleData === 'failed'));
  // Loads each time Home opens; also refreshes on live changes and when the person comes back to this tab.
  useLive(() => {
    if (watching) void reload();
  });
  // While the sample data is being set up nothing is published, so check again now and then.
  useEffect(() => {
    if (!loaded || !settingUp) return;
    const t = setInterval(() => void reload(), SETUP_POLL_MS);
    return () => clearInterval(t);
  }, [loaded, settingUp, reload]);
  useEffect(() => {
    if (!watching) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [watching, reload]);

  if (!sandbox || hidden === null) return null;
  if (hidden)
    return (
      <>
        {(sampleData === 'seeding' || sampleData === 'failed') && <SampleDataNotice state={sampleData} />}
        <div className="-mt-2 text-right">
          <button type="button" className="min-h-12 px-2 text-sm font-semibold text-brand-ink hover:underline" onClick={() => setHide(false)}>
            Show guided tour
          </button>
        </div>
      </>
    );

  const c = course.data;
  const finished = c && c.doneCount === c.total;
  return (
    <Card
      title="Guided tour"
      className="border-brand"
      actions={
        <Button variant="ghost" onClick={() => setHide(true)}>
          Hide
        </Button>
      }
    >
      <ErrorBanner error={course.error} onRetry={reload} />
      {!c && course.loading && <Spinner small label="Loading the guided tour" />}
      {c && c.sampleData === 'seeding' && (
        <div className="mb-3 flex items-center gap-2 rounded-xl border border-line bg-surface-2 px-4 py-3" role="status">
          <Spinner small label="Setting up your sample data" />
          <span className="text-ink">
            Setting up your sample data… This takes about a minute: orders, POs, loads and invoices for the sample companies. Wait until it’s ready before trying the steps: what’s done while it’s being set up doesn’t tick.
          </span>
        </div>
      )}
      {c && c.sampleData === 'failed' && (
        <p className="mb-2 text-sm text-muted">Some of the sample data couldn’t be set up, so a few screens have less on them. Everything still works.</p>
      )}
      {c && (
        <>
          <p className="mb-1 text-muted">
            {finished
              ? 'All done — nice work. You’ve seen the whole flow: ordering, loads and POs, the yard, BOLs and the job, invoices, and the views for the office and the PM.'
              : 'Try Bowron with this sample company. It already has a week of sample work in it; each step ticks itself off once you’ve done it yourself.'}
          </p>
          <div className="mb-3 flex items-center gap-3">
            <div
              className="h-2 flex-1 overflow-hidden rounded-full bg-surface-2"
              role="progressbar"
              aria-label="Guided tour progress"
              aria-valuemin={0}
              aria-valuemax={c.total}
              aria-valuenow={c.doneCount}
            >
              <div className="h-full rounded-full bg-brand" style={{ width: `${(c.doneCount / c.total) * 100}%` }} />
            </div>
            <span className="shrink-0 text-sm font-semibold text-ink">
              {c.doneCount} of {c.total} done
            </span>
          </div>
          <ol className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
            {c.steps.map((s, i) => {
              const next = s.key === c.nextKey;
              // Optional (e.g. voice when this sandbox has no Claude key): never "not done", just optional.
              const muted = s.done || s.optional;
              return (
                <li key={s.key}>
                  <Link
                    href={s.link}
                    aria-current={next ? 'step' : undefined}
                    className={cx('flex min-h-14 items-start gap-3 px-4 py-3 hover:bg-surface-2', next && 'bg-surface-2')}
                  >
                    <span
                      aria-hidden="true"
                      className={cx(
                        'mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-sm font-bold',
                        s.done ? 'border-ok text-ok' : next ? 'border-brand bg-brand text-brand-fg' : 'border-line text-muted',
                        !s.done && s.optional && 'border-dashed',
                      )}
                    >
                      {s.done ? '✓' : i + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cx('block font-semibold break-words', s.done ? 'text-muted line-through' : muted ? 'text-muted' : 'text-ink')}>
                        {s.title}
                        <span className="sr-only">{s.done ? ' (done)' : s.optional ? ' (optional)' : ' (not done yet)'}</span>
                      </span>
                      {s.note && !s.done && <span className="block text-sm font-semibold text-ink">{s.note}</span>}
                      {!s.done && <span className="block text-sm text-muted">{s.what}</span>}
                      {!s.done && s.lookOnly && <span className="block text-xs text-muted">Ticks when you open it.</span>}
                    </span>
                    {next && <Badge tone="brand">Next</Badge>}
                    {!s.done && s.optional && <Badge>Optional</Badge>}
                    <span aria-hidden="true" className="sl-chevron self-center text-muted">
                      ›
                    </span>
                  </Link>
                  {!s.done && s.sample && (
                    <Link href={s.sample.link} className="-mt-2 block px-4 pb-3 pl-14 text-sm font-semibold text-brand-ink hover:underline">
                      Try it on {s.sample.label} ›
                    </Link>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
    </Card>
  );
}

/** With the guided tour hidden: the sample data is still being set up, or some of it couldn't be. Gone once it's ready. */
function SampleDataNotice({ state }: { state: 'seeding' | 'failed' }) {
  return (
    <div role="status">
      <Notice>
        {state === 'seeding' ? (
          <span className="flex items-center gap-2">
            <span aria-hidden="true">
              <Spinner small />
            </span>
            <span>Setting up your sample data… This takes about a minute. Wait until it’s ready before trying the guided tour’s steps: what’s done while it’s being set up doesn’t tick.</span>
          </span>
        ) : (
          'Some of the sample data couldn’t be set up, so a few screens have less on them. Everything still works.'
        )}
      </Notice>
    </div>
  );
}
