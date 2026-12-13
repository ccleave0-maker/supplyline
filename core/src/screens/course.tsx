'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { usePlatform } from '@supplyline/platform';
import { Badge, Button, Card, cx, ErrorBanner, Spinner } from '../ui/components';
import { useAsync } from '../ui/hooks';
import { useAuthed, useLive } from '../ui/session';

// ---------------------------------------------------------------------------
// Guided tour (sandbox copy of Bowron only): the course card on Home.
// Hidden everywhere else, and when the person hides it (remembered per person).
// ---------------------------------------------------------------------------

const hiddenKey = (userId: string) => `guided-tour-hidden:${userId}`;

export function GuidedTourCard() {
  const { api, me } = useAuthed();
  const platform = usePlatform();
  const meta = useAsync(() => api.meta().catch(() => null), [api]);
  const sandbox = meta.data?.sandbox === true;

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
  const course = useAsync(() => (showing ? api.course() : Promise.resolve(null)), [api, showing]);
  const { reload } = course;
  // Loads each time Home opens; also refreshes on live changes and when the person comes back to this tab.
  useLive(() => {
    if (showing) void reload();
  });
  useEffect(() => {
    if (!showing) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [showing, reload]);

  if (!sandbox || hidden === null) return null;
  if (hidden)
    return (
      <div className="-mt-2 text-right">
        <button type="button" className="min-h-12 px-2 text-sm font-semibold text-brand-ink hover:underline" onClick={() => setHide(false)}>
          Show guided tour
        </button>
      </div>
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
      {c && (
        <>
          <p className="mb-1 text-muted">
            {finished
              ? 'All done — nice work. You’ve taken an order all the way from the job to the vendor’s invoice.'
              : 'Try Bowron’s main flow with this sample company: each step ticks itself off once you’ve done it.'}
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
                      )}
                    >
                      {s.done ? '✓' : i + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cx('block font-semibold break-words', s.done ? 'text-muted line-through' : 'text-ink')}>
                        {s.title}
                        <span className="sr-only">{s.done ? ' (done)' : ' (not done yet)'}</span>
                      </span>
                      {!s.done && <span className="block text-sm text-muted">{s.what}</span>}
                    </span>
                    {next && <Badge tone="brand">Next</Badge>}
                    <span aria-hidden="true" className="sl-chevron self-center text-muted">
                      ›
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </Card>
  );
}
