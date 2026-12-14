'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { usePlatform } from '@supplyline/platform';
import { BRANDING, brandingValue, demoHref, supportMailto } from '../branding';
import { paths } from '../routes';
import { Badge, Button, ButtonLink, Card, Checkbox, EmptyState, ErrorBanner, Notice, PageHeader, PageLoading, TextField, useDocumentTitle } from '../ui/components';
import { ColorModeToggle } from '../ui/color-mode';
import { useAction, useAsync } from '../ui/hooks';
import { useAuthed, useSession } from '../ui/session';

// ---------------------------------------------------------------------------
// Billing (organization admins)
// ---------------------------------------------------------------------------
export function BillingScreen() {
  const params = useSearchParams();
  const platform = usePlatform();
  const { api } = useAuthed();
  const b = useAsync(() => api.billing.get(), [api]);
  const [seats, setSeats] = useState('');
  useEffect(() => {
    if (b.data) setSeats(String(Math.max(b.data.seats, b.data.seatsUsed)));
  }, [b.data]);
  const checkout = useAction(async (plan: 'STANDARD' | 'PRO') => {
    const r = await api.billing.checkout(plan, Math.max(1, Number(seats) || 1));
    await platform.openExternal(r.url);
  });
  const portal = useAction(async () => platform.openExternal((await api.billing.portal()).url));
  if (!b.data) return b.error ? <ErrorBanner error={b.error} /> : <PageLoading />;
  const d = b.data;
  const supportEmail = brandingValue('supportEmail');
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={`${BRANDING.productName} subscription`} subtitle={`Your ${BRANDING.productName} plan and seats. (Customer invoices are under Billing (AR).)`} />
      {params.get('done') && <Notice>Thanks — your subscription is being set up. It shows here within a minute.</Notice>}
      <ErrorBanner error={checkout.error || portal.error} />
      <Card title={d.planLabel}>
        <dl className="grid gap-3 sm:grid-cols-3">
          <div>
            <dt className="text-sm text-muted">People</dt>
            <dd className="text-ink">
              {d.seatsUsed} of {d.seats} seats
            </dd>
          </div>
          {d.trialEndsAt && (
            <div>
              <dt className="text-sm text-muted">Trial ends</dt>
              <dd className="text-ink">
                {d.trialEndsAt}
                {d.trialDaysLeft != null && ` (${d.trialDaysLeft < 0 ? 'ended' : `${d.trialDaysLeft} days left`})`}
              </dd>
            </div>
          )}
          <div>
            <dt className="text-sm text-muted">Status</dt>
            <dd>
              <Badge tone={d.status === 'PAST_DUE' ? 'danger' : d.status === 'ACTIVE' ? 'ok' : 'neutral'}>{{ ACTIVE: 'Paid up', PAST_DUE: 'Payment failed', CANCELLED: 'Cancelled', NONE: 'No subscription' }[d.status]}</Badge>
            </dd>
          </div>
        </dl>
        {d.seatsUsed > d.seats && <p className="mt-2 text-sm text-danger">You have more people than seats — add seats when you subscribe or renew.</p>}
      </Card>
      {d.onlinePayments && d.plans.length > 0 && (
        <Card title="Subscribe">
          <div className="sm:w-48">
            <TextField label="Seats" inputMode="numeric" value={seats} onChange={(e) => setSeats(e.target.value.replace(/\D/g, ''))} hint="One per person who signs in." />
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {d.plans.map((p) => (
              <Button key={p.key} busy={checkout.busy} onClick={() => void checkout.run(p.key as 'STANDARD')}>
                {p.label}
              </Button>
            ))}
          </div>
          <p className="mt-2 text-sm text-muted">You’ll pay securely on Stripe’s page; card details never touch Bowron.</p>
        </Card>
      )}
      {d.canManage && (
        <Button variant="secondary" busy={portal.busy} onClick={() => void portal.run()}>
          Change card, see invoices or cancel
        </Button>
      )}
      {!d.onlinePayments && (
        <Notice>
          To change your plan or seats, contact the {BRANDING.productName} team
          {supportEmail ? (
            <>
              {' '}at{' '}
              <a className="underline" href={supportMailto(`${BRANDING.productName} subscription`) ?? undefined}>
                {supportEmail}
              </a>
            </>
          ) : null}
          .
        </Notice>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Error log (platform owner)
// ---------------------------------------------------------------------------
export function ErrorsScreen() {
  const { api } = useAuthed();
  const [all, setAll] = useState(false);
  const list = useAsync(() => api.platform.errors(all), [api, all]);
  const [open, setOpen] = useState<string | null>(null);
  const fix = useAction(async (id: string) => {
    await api.platform.resolveError(id);
    await list.reload();
  });
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Error log" subtitle="Unexpected errors from the server and the apps, grouped. Mark one fixed once a new version is out — it comes back if it happens again." />
      <Checkbox label="Show fixed ones too" checked={all} onChange={setAll} />
      <ErrorBanner error={list.error || fix.error} />
      {list.data?.length === 0 && <EmptyState title="No errors" />}
      {(list.data ?? []).map((e) => (
        <Card key={e.id}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="break-words font-semibold text-ink">{e.message}</p>
              <p className="text-sm text-muted">
                {[e.source === 'SERVER' ? 'Server' : `App${e.app ? ` (${e.app}${e.version ? ` ${e.version}` : ''})` : ''}`, `${e.count}×`, `last ${new Date(e.lastAt).toLocaleString('en-CA')}`, e.organizationName, e.path].filter(Boolean).join(' · ')}
              </p>
            </div>
            <div className="flex gap-2">
              {e.stack && (
                <Button variant="ghost" onClick={() => setOpen(open === e.id ? null : e.id)}>
                  {open === e.id ? 'Hide details' : 'Details'}
                </Button>
              )}
              {!e.resolved && (
                <Button variant="secondary" busy={fix.busy} onClick={() => void fix.run(e.id)}>
                  Mark fixed
                </Button>
              )}
            </div>
          </div>
          {open === e.id && <pre className="mt-2 max-h-80 overflow-auto rounded bg-surface-2 p-2 text-xs text-ink">{e.stack}</pre>}
        </Card>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Push notifications on this device (Web Push)
// ---------------------------------------------------------------------------
function keyBytes(base64url: string) {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export function PushToggle() {
  const { api, me } = useAuthed();
  const key = me.features.webPushKey;
  const supported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    if (!supported) return;
    void navigator.serviceWorker.getRegistration().then(async (r) => setOn(!!(await r?.pushManager.getSubscription())));
  }, [supported]);
  const toggle = useAction(async (want: boolean) => {
    const reg = (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register('/sw.js'));
    await navigator.serviceWorker.ready;
    if (want) {
      if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked for Bowron. Allow them in the browser’s site settings, then try again.');
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key!) });
      const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
      await api.push.register({ endpoint: j.endpoint, keys: j.keys });
      setOn(true);
    } else {
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await api.push.unregister(sub.endpoint);
        await sub.unsubscribe();
      }
      setOn(false);
    }
  });
  if (!key) return <p className="text-sm text-muted">Push notifications aren’t set up on this server yet.</p>;
  if (!supported) return <p className="text-sm text-muted">This device can’t get push notifications from Bowron here. Use the bell at the top, or install Bowron from the browser (“Add to Home Screen”).</p>;
  return (
    <div>
      <Checkbox label="Push notifications on this device" description="Get BOL, delivery, approval and action-item alerts even when Bowron is closed." checked={!!on} disabled={on === null || toggle.busy} onChange={(v) => void toggle.run(v)} />
      <ErrorBanner error={toggle.error} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Public pages: website, pricing, privacy, terms, page not found (no sign-in)
// Owner details (legal name, support email, demo link, address) come from
// core/src/branding.ts; anything not filled in there is left out, never faked.
// ---------------------------------------------------------------------------

/** The "B" tile + wordmark, linking to the website home. Shared by every public page and the sign-in screen. */
export function BrandWordmark({ size = 36, className }: { size?: number; className?: string }) {
  return (
    <Link href={paths.welcome()} className={`inline-flex min-h-12 items-center gap-2 rounded-lg ${className ?? ''}`} aria-label={`${BRANDING.productName} home`}>
      <span aria-hidden="true" style={{ height: size, width: size }} className="flex items-center justify-center rounded-lg bg-brand text-lg font-black text-brand-fg shadow">
        {BRANDING.productName.slice(0, 1)}
      </span>
      <span className="text-xl font-black tracking-tight text-ink">{BRANDING.productName}</span>
    </Link>
  );
}

/** Footer links: Privacy, Terms, support email, © owner. Each link is a 44px+ tap target. */
export function PublicFooterLinks({ className }: { className?: string }) {
  const owner = brandingValue('legalName');
  const email = brandingValue('supportEmail');
  const privacy = brandingValue('privacyPolicyUrl');
  const terms = brandingValue('termsUrl');
  const link = 'inline-flex min-h-11 items-center px-2 underline-offset-2 hover:text-ink hover:underline';
  return (
    <nav aria-label="Legal and contact" className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted ${className ?? ''}`}>
      {privacy ? (
        <a href={privacy} className={link}>
          Privacy
        </a>
      ) : (
        <Link href={paths.privacy()} className={link}>
          Privacy
        </Link>
      )}
      {terms ? (
        <a href={terms} className={link}>
          Terms
        </a>
      ) : (
        <Link href={paths.terms()} className={link}>
          Terms
        </Link>
      )}
      {email && (
        <a href={supportMailto() ?? undefined} className={link}>
          {email}
        </a>
      )}
      <span className="px-2">
        © {new Date().getFullYear()} {owner ?? BRANDING.productName}
      </span>
    </nav>
  );
}

function PublicPage({ title, docTitle, children }: { title: string; docTitle?: string; children: ReactNode }) {
  useDocumentTitle(docTitle ?? title);
  return (
    <div className="flex min-h-dvh flex-col bg-surface-2">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-2">
          <BrandWordmark />
          <nav aria-label="Site" className="flex items-center gap-1 sm:gap-2">
            <Link href={paths.pricing()} className="inline-flex min-h-12 items-center rounded-lg px-3 font-semibold text-ink hover:bg-surface-2">
              Pricing
            </Link>
            <Link href={paths.login()} className="inline-flex min-h-12 items-center rounded-lg px-3 font-semibold text-brand-ink hover:bg-surface-2">
              Sign in
            </Link>
            <ColorModeToggle />
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8">
        <h1 className="mb-4 text-3xl font-black tracking-tight text-balance text-ink sm:text-4xl">{title}</h1>
        {children}
      </main>
      <footer className="border-t border-line bg-surface">
        <PublicFooterLinks className="mx-auto max-w-5xl px-2 py-3" />
      </footer>
    </div>
  );
}

const FEATURES: [string, string][] = [
  ['Order lists from the field', 'Crews order on a phone, tablet or PC — typed, pasted from Excel, or by voice. Every list is numbered per job.'],
  ['Yard, buying and POs', 'Stock checks, quotes read by AI, purchase orders with PST/GST worked out, vendor follow-ups.'],
  ['Shipping and loads', 'Multi-stop BOLs with QR codes, a load builder that flags oversize and overweight, and a schedule.'],
  ['Receiving by photo', 'Snap the BOL or packing slip — Bowron matches it and flags shortages.'],
  ['Vendor invoices and billing', 'AP inbox matched to POs, approvals, holdback, customer invoices and accountant exports.'],
  ['Meetings and action items', 'Run your 70-30 meeting step by step, record it, and send the minutes with who-does-what.'],
];

/** "Book a demo" when the owner has set a contact; otherwise "See pricing" leads. */
function ProspectButtons() {
  const demo = demoHref();
  return (
    <div className="mt-6 flex flex-wrap gap-2">
      {demo ? (
        <>
          <a href={demo} className="sl-btn inline-flex min-h-12 items-center justify-center rounded-lg bg-brand px-5 font-semibold text-brand-fg hover:brightness-95">
            Book a demo
          </a>
          <ButtonLink href={paths.pricing()} variant="secondary">
            See pricing
          </ButtonLink>
        </>
      ) : (
        <ButtonLink href={paths.pricing()}>See pricing</ButtonLink>
      )}
    </div>
  );
}

export function WelcomeScreen() {
  return (
    <PublicPage title={BRANDING.tagline} docTitle={`${BRANDING.productName}: ${BRANDING.tagline.toLowerCase()}`}>
      <p className="max-w-2xl text-lg text-muted">{BRANDING.productName} keeps materials moving for construction companies — from the crew’s order list to the yard, the truck and the site, with every document filed where your office expects it.</p>
      <ProspectButtons />
      <p className="mt-3 text-sm text-muted">
        Already on a team?{' '}
        <Link href={paths.login()} className="inline-flex min-h-11 items-center font-semibold text-brand-ink underline">
          Sign in
        </Link>
      </p>
      <div className="mt-8 grid gap-3 sm:grid-cols-2">
        {FEATURES.map(([t, d]) => (
          <Card key={t} title={t}>
            <p className="text-muted">{d}</p>
          </Card>
        ))}
      </div>
      <p className="mt-6 text-sm text-muted">Works on iPhone, Android, Windows and in any browser. Your data is stored in Canada.</p>
    </PublicPage>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h2 className="mb-2 text-xl font-semibold text-ink">{title}</h2>
      <div className="flex flex-col gap-2 text-ink">{children}</div>
    </section>
  );
}

/** How to reach the owner, from whatever is filled in (email, postal address). Nothing when neither is set. */
function ContactLine({ prefix, subject }: { prefix: string; subject?: string }) {
  const email = brandingValue('supportEmail');
  const address = brandingValue('mailingAddress');
  if (!email && !address) return null;
  return (
    <p>
      {prefix}{' '}
      {email && (
        <a className="underline" href={supportMailto(subject) ?? undefined}>
          {email}
        </a>
      )}
      {email && address && ', or by mail: '}
      {address}.
    </p>
  );
}

export function PricingScreen() {
  const email = brandingValue('supportEmail');
  return (
    <PublicPage title="Pricing">
      <p className="max-w-2xl text-lg text-ink">
        {BRANDING.productName} is priced per person who signs in (a seat), billed in Canadian dollars, plus applicable taxes. Every plan includes the phone, tablet, Windows and browser apps.
      </p>
      <p className="mt-2 max-w-2xl text-muted">Online sign-up is coming soon. Until then, we set up each company with you and quote by the number of seats.</p>
      <ProspectButtons />
      {email && (
        <p className="mt-3 text-ink">
          Or email{' '}
          <a className="underline" href={supportMailto(`${BRANDING.productName} subscription`) ?? undefined}>
            {email}
          </a>
          .
        </p>
      )}
      <h2 className="mt-8 mb-3 text-xl font-semibold text-ink">What’s included</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        {FEATURES.map(([t, d]) => (
          <Card key={t} title={t}>
            <p className="text-muted">{d}</p>
          </Card>
        ))}
      </div>
      <p className="mt-6 text-sm text-muted">
        Already on a team? Ask your administrator to invite you, then{' '}
        <Link href={paths.login()} className="inline-flex min-h-11 items-center font-semibold text-brand-ink underline">
          sign in
        </Link>
        .
      </p>
    </PublicPage>
  );
}

/** "Bowron is a service provided by <legal name> (“we”) …" — the name is left out until it's filled in. */
function providedBy(what: string, to = ''): string {
  const owner = brandingValue('legalName');
  return `${BRANDING.productName} is ${what} ${owner ? `provided by ${owner} (“we”)` : 'that we provide'}${to}.`;
}

export function PrivacyScreen() {
  return (
    <PublicPage title="Privacy policy">
      <Section title="Who we are">
        <p>{providedBy('a service')} We follow Canada’s PIPEDA and, where they apply, provincial privacy laws (for example BC PIPA and Alberta PIPA).</p>
        <ContactLine prefix="Questions or privacy requests:" subject={`${BRANDING.productName} privacy`} />
      </Section>
      <Section title="What we collect">
        <p>Account details (name, work email, phone, role), the business records your organization puts in (jobs, orders, purchase orders, BOLs, invoices, photos, documents, meeting notes and recordings), and technical logs (sign-in times, device type, app version, errors).</p>
        <p>We don’t sell personal information or use it for advertising.</p>
      </Section>
      <Section title="Why">
        <p>To run the service for your organization, keep it secure, send the emails and notifications you set up, and support you. Your organization controls its data; we process it on its behalf.</p>
      </Section>
      <Section title="Where it’s kept, and who helps us">
        <p>Data is stored in Canada. Service providers we use: database and file storage, hosting, email delivery, AI reading and voice (only when your organization turns it on and with its own key where it chooses), speech-to-text (optional), and card payments (card details go to the payment provider, never to us). A current list is available on request.</p>
      </Section>
      <Section title="How long">
        <p>For as long as your organization’s account is active, then deleted within 90 days of closing unless the law requires us to keep it. Admins can export everything at any time (Admin › Export everything).</p>
      </Section>
      <Section title="Your choices">
        <p>You can see and correct your profile, ask your organization’s admin for your data, or delete your own account from Account in the app. Contact us to make a privacy request or complaint; you can also contact the Office of the Privacy Commissioner of Canada.</p>
      </Section>
      <Section title="Security">
        <p>Encrypted connections, encrypted stored keys, one-time sign-in codes (no passwords to steal), per-organization separation, audit trails and regular backups.</p>
      </Section>
      <Section title="Changes">
        <p>We’ll post changes here and tell admins of important ones.</p>
      </Section>
    </PublicPage>
  );
}

export function TermsScreen() {
  return (
    <PublicPage title="Terms of service">
      <Section title="The service">
        <p>{providedBy('a subscription service', ' to businesses (“you”)')} By using it you agree to these terms on behalf of your organization.</p>
        <ContactLine prefix="Questions about these terms:" subject={`${BRANDING.productName} terms`} />
      </Section>
      <Section title="Your account and data">
        <p>You’re responsible for who you invite and what they do. Your data stays yours: you can export it at any time, and we only use it to provide and support the service. Keep sign-in emails secure.</p>
      </Section>
      <Section title="Acceptable use">
        <p>No unlawful use, no attempts to break or overload the service, no access to other organizations’ data, and no reselling without our written agreement.</p>
      </Section>
      <Section title="Subscriptions and payment">
        <p>Plans are billed per seat in Canadian dollars, monthly or as agreed, plus applicable taxes. Trials end on the date shown under {BRANDING.productName} subscription. You can cancel any time; the plan runs to the end of the paid period. Late payments may lead to suspension after notice.</p>
      </Section>
      <Section title="AI features">
        <p>AI reading and voice features suggest information; a person always checks before anything is saved or sent. You’re responsible for decisions made with the suggestions.</p>
      </Section>
      <Section title="Availability and support">
        <p>We aim for high availability and fix problems promptly, but the service is provided “as is” without guarantees of uninterrupted operation. Planned maintenance is announced where practical.</p>
      </Section>
      <Section title="Liability">
        <p>To the extent the law allows, our total liability is limited to the fees you paid in the 12 months before the claim, and we’re not liable for indirect or lost-profit damages.</p>
      </Section>
      <Section title="Ending">
        <p>Either side may end the subscription with notice. After it ends you have 30 days to export your data, then it’s deleted.</p>
      </Section>
      <Section title="Law">
        <p>These terms are governed by the laws of British Columbia and the federal laws of Canada that apply there.</p>
      </Section>
    </PublicPage>
  );
}

/** Unknown or mistyped address: say so, instead of showing the sign-in form. */
export function NotFoundScreen() {
  const { status } = useSession();
  if (status === 'authenticated')
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title="We couldn’t find that page" docTitle="Page not found" subtitle="The link may be old or mistyped." />
        <div className="flex flex-wrap gap-2">
          <ButtonLink href={paths.home()}>Go to Home</ButtonLink>
          <ButtonLink href={paths.search()} variant="secondary">
            Search
          </ButtonLink>
        </div>
      </div>
    );
  return (
    <PublicPage title="We couldn’t find that page" docTitle="Page not found">
      <p className="max-w-2xl text-lg text-muted">The link may be old or mistyped. Nothing has changed with your account.</p>
      <div className="mt-6 flex flex-wrap gap-2">
        <ButtonLink href={paths.home()}>Go to the home page</ButtonLink>
        <ButtonLink href={paths.login()} variant="secondary">
          Sign in
        </ButtonLink>
      </div>
    </PublicPage>
  );
}
