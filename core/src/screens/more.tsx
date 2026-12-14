'use client';

import Link from 'next/link';
import { paths } from '../routes';
import { useMoreMenu } from '../ui/app-shell';
import { PageHeader } from '../ui/components';
import { useAuthed } from '../ui/session';

/** One big tappable row: icon, label, chevron. */
function MenuRow({ href, icon, label, hint }: { href: string; icon: string; label: string; hint?: string }) {
  return (
    <li>
      <Link href={href} className="sl-row flex min-h-14 items-center gap-3 px-4 py-2 hover:bg-surface-2">
        <span aria-hidden="true" className="w-7 shrink-0 text-center text-xl">
          {icon}
        </span>
        <span className="min-w-0 flex-1">
          <span className="sl-row-title block font-semibold break-words text-ink">{label}</span>
          {hint && <span className="block text-sm text-muted">{hint}</span>}
        </span>
        <span aria-hidden="true" className="sl-chevron text-muted">
          ›
        </span>
      </Link>
    </li>
  );
}

const listClass = 'divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface';

/**
 * The phone "More" tab: only places to go, under the same area headings as the PC sidebar.
 * Settings (profile, two-step sign-in, nicknames, dark mode, sign out) sit behind one
 * "Account & settings" row at the foot.
 */
export function MoreScreen() {
  const { me } = useAuthed();
  const groups = useMoreMenu();
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="More" />
      <ul className={listClass}>
        <MenuRow href={paths.myMenu()} icon="↕" label="Arrange my menu" hint="Put the menu in your order, or hide what you don't use" />
      </ul>
      {groups.map((g, i) => (
        <section key={g.name ?? `top-${i}`} aria-label={g.name ?? 'Places'}>
          {g.name && (
            <h2 className="mb-2 flex items-center gap-2 px-1 text-sm font-bold tracking-wide text-muted uppercase">
              <span aria-hidden="true">{g.icon}</span>
              {g.name}
            </h2>
          )}
          <ul className={listClass}>
            {g.items.map((item) => (
              <MenuRow key={item.href} href={item.href} icon={item.icon} label={item.label} />
            ))}
          </ul>
        </section>
      ))}
      <ul className={listClass}>
        <MenuRow href={paths.account()} icon="👤" label="Account & settings" hint={`${me.user.name} · notifications, two-step sign-in, dark mode, sign out`} />
      </ul>
    </div>
  );
}
