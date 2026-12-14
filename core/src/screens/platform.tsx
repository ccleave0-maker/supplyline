'use client';

import { useEffect, useState } from 'react';
import { PLANS, type OrgListItem, type OrgUpdateInput, type SignInEmailItem } from '../models';
import { usePlatform } from '@supplyline/platform';
import { missingBrandingFields } from '../branding';
import { Badge, Button, Card, Checkbox, ConfirmDialog, DangerZone, EmptyState, ErrorBanner, Notice, PageHeader, PageLoading, SelectField, TextArea, TextField } from '../ui/components';
import { fieldError, useAction, useAsync } from '../ui/hooks';
import { useApiMeta } from '../ui/meta';
import { useAuthed } from '../ui/session';

/** Platform owner only: customer organizations and the shared-AI-key fallback. */
export function PlatformScreen() {
  const { api } = useAuthed();
  const orgs = useAsync(() => api.platform.listOrgs(), [api]);
  /** The sandbox has no invitations: trials (below) take the place of new organizations. */
  const sandbox = !!useApiMeta()?.sandbox;
  const [form, setForm] = useState({ name: '', slug: '', adminName: '', adminEmail: '' });
  const create = useAction(async () => {
    await api.platform.createOrg(form);
    setForm({ name: '', slug: '', adminName: '', adminEmail: '' });
    await orgs.reload();
  });
  const err = (f: string) => fieldError(create.error, f);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Platform" subtitle="Customer organizations. Each one is fully separate." />
      <BrandingToDo />
      <ErrorBanner error={orgs.error} onRetry={orgs.reload} />
      {orgs.loading && !orgs.data ? <PageLoading /> : (orgs.data ?? []).map((o) => <OrgCard key={o.id} org={o} onChanged={orgs.reload} />)}
      <SandboxTrialCard onCreated={orgs.reload} />
      <SignInEmailsCard />
      <DesktopReleaseCard />

      {!sandbox && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void create.run();
          }}
        >
          <Card title="New organization">
            <ErrorBanner error={create.error} />
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField label="Organization name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} error={err('name')} />
              <TextField
                label="Short name"
                hint="lower-case, e.g. acme-group"
                required
                value={form.slug}
                onChange={(e) => setForm({ ...form, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })}
                error={err('slug')}
              />
              <TextField label="Their admin's name" required value={form.adminName} onChange={(e) => setForm({ ...form, adminName: e.target.value })} error={err('adminName')} />
              <TextField label="Their admin's email" type="email" required value={form.adminEmail} onChange={(e) => setForm({ ...form, adminEmail: e.target.value })} error={err('adminEmail')} />
            </div>
            <div className="mt-4">
              <Button type="submit" busy={create.busy}>
                Create and invite admin
              </Button>
            </div>
          </Card>
        </form>
      )}
    </div>
  );
}

/** Sandbox copy only: start a free trial (sample companies, jobs and suppliers) for someone. */
function SandboxTrialCard({ onCreated }: { onCreated: () => void }) {
  const { api } = useAuthed();
  const sandbox = !!useApiMeta()?.sandbox;
  const [trialDays, setTrialDays] = useState<number | null>(null);
  const [form, setForm] = useState({ name: '', email: '', companyName: '' });
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    if (sandbox) api.sandbox.info().then((i) => setTrialDays(i.trialDays), () => undefined);
  }, [api, sandbox]);
  const create = useAction(async () => {
    await api.platform.createTrial({ name: form.name, email: form.email, companyName: form.companyName.trim() || undefined });
    setDone(form.email.trim().toLowerCase());
    setForm({ name: '', email: '', companyName: '' });
    onCreated();
  });
  if (!sandbox) return null;
  const err = (f: string) => fieldError(create.error, f);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setDone(null);
        void create.run();
      }}
    >
      <Card title="Start a free trial for someone">
        <p className="mb-3 text-muted">They get their own copy with sample companies, a yard, jobs and suppliers, and an email telling them how to sign in. {trialDays ? `It’s deleted after ${trialDays} days.` : 'It’s deleted when the trial ends.'}</p>
        <ErrorBanner error={create.error} />
        {done && <p className="mb-3 rounded-lg bg-surface-2 p-3 text-ink">Trial started. We emailed {done} how to sign in.</p>}
        <div className="grid gap-4 sm:grid-cols-3">
          <TextField label="Their name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} error={err('name')} />
          <TextField label="Their email" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} error={err('email')} />
          <TextField label="Their company" hint="Optional" value={form.companyName} onChange={(e) => setForm({ ...form, companyName: e.target.value })} error={err('companyName')} />
        </div>
        <div className="mt-4">
          <Button type="submit" busy={create.busy}>
            Start trial
          </Button>
        </div>
      </Card>
    </form>
  );
}

const KIND_LABEL: Record<SignInEmailItem['kind'], string> = { code: 'Sign-in code', 'no-trial': 'No trial yet (sandbox note)', 'trial-ended': 'Trial ended (sandbox note)' };
const STATUS_TONE: Record<SignInEmailItem['status'], 'ok' | 'danger' | 'neutral'> = { sent: 'ok', failed: 'danger', held: 'neutral', 'not sent': 'neutral' };

/** Outcome names from the server log, in plain words. */
const OUTCOME_LABEL: Record<string, string> = {
  sent: 'code sent',
  'no-account': 'no account (nothing sent)',
  'access-removed': 'access removed (nothing sent)',
  'no-account-help-sent': 'no trial, note sent',
  'trial-ended': 'trial ended, note sent',
  'rate-limited': 'too many requests',
  'email-failed': 'email failed',
  held: 'email held',
  'not-sent': 'email not sent',
  ok: 'right code, signed in',
  'wrong-code': 'wrong code',
  locked: 'wrong code, now locked',
  expired: 'expired or no code',
  'too-many-tries': 'too many tries',
  'refused-trial-ended': 'right code, but the trial has ended',
  'refused-trials-full': 'right code, but free trials are full today',
  refused: 'right code, but sign-in refused (no access, or an error)',
};
const outcomes = (counts: Record<string, number>) =>
  Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${OUTCOME_LABEL[k] ?? k}: ${n}`)
    .join(' · ') || 'none';

/** Did a sign-in code go out? The latest sign-in emails across all organizations (addresses masked, never the code). */
function SignInEmailsCard() {
  const { api } = useAuthed();
  const list = useAsync(() => api.platform.signInEmails(), [api]);
  const counts = list.data?.counts;
  return (
    <Card
      title="Sign-in emails"
      actions={
        <Button variant="ghost" busy={list.loading} onClick={() => void list.reload()}>
          Refresh
        </Button>
      }
    >
      <p className="mb-3 text-muted">The latest 100 sign-in emails across all organizations, newest first. Addresses are shortened, and the codes are never shown.</p>
      <ErrorBanner error={list.error} onRetry={list.reload} />
      {counts && (
        <div className="mb-3 rounded-lg border border-line p-3 text-sm">
          <p className="font-semibold text-ink">
            Last {counts.hours} hours on this server (counts restart when the server restarts; this one started {new Date(counts.since).toLocaleString('en-CA')})
          </p>
          <p className="mt-1 text-muted">Code requests: {outcomes(counts.requests)}</p>
          <p className="text-muted">Code checks: {outcomes(counts.checks)}</p>
        </div>
      )}
      {list.data?.emails.length === 0 && <EmptyState title="No sign-in emails yet" />}
      {!!list.data?.emails.length && (
        <ul className="flex flex-col divide-y divide-line">
          {list.data.emails.map((e) => (
            <li key={e.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
              <span className="min-w-0">
                <span className="block break-all font-medium text-ink">{e.to || '(no address)'}</span>
                <span className="block text-sm text-muted">
                  {new Date(e.createdAt).toLocaleString('en-CA')} · {KIND_LABEL[e.kind]}
                </span>
                {e.error && <span className="block text-sm break-words text-danger">{e.error}</span>}
              </span>
              <Badge tone={STATUS_TONE[e.status]}>{e.status}</Badge>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** The website hides owner details that aren't filled in yet: list them so they get done. */
function BrandingToDo() {
  const missing = missingBrandingFields();
  if (!missing.length) return null;
  return (
    <Notice>
      <strong>Website details to fill in</strong> (in core/src/branding.ts): {missing.join(', ')}. Until then the public pages leave these out — for example there is no “Book a demo”
      button without a support email or demo link. The Windows app installer takes its publisher name from legalName too.
    </Notice>
  );
}

function OrgCard({ org, onChanged }: { org: OrgListItem; onChanged: () => void }) {
  const { api } = useAuthed();
  const [cap, setCap] = useState(org.aiFallbackMonthlyCapCad?.toString() ?? '');
  const [askSuspend, setAskSuspend] = useState(false);
  const [typed, setTyped] = useState('');
  const update = useAction(async (input: Parameters<typeof api.platform.updateOrg>[1]) => {
    await api.platform.updateOrg(org.id, input);
    onChanged();
  });
  const suspend = useAction(async () => {
    await api.platform.updateOrg(org.id, { status: 'SUSPENDED' });
    setAskSuspend(false);
    setTyped('');
    onChanged();
  });
  const suspended = org.status === 'SUSPENDED';
  const capNumber = cap.trim() === '' ? null : Number(cap);

  return (
    <Card
      title={
        <span className="flex flex-wrap items-center gap-2">
          {org.name} {org.status === 'SUSPENDED' ? <Badge tone="danger">Suspended</Badge> : <Badge tone="ok">Active</Badge>}
        </span>
      }
    >
      <p className="mb-3 text-muted">
        {org.slug} · {org.companyCount} companies · {org.userCount} people · since {new Date(org.createdAt).toLocaleDateString()}
      </p>
      {suspended && (
        <div role="status" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border-2 border-danger bg-surface p-3">
          <span className="font-semibold text-danger">Suspended: nobody in {org.name} can sign in.</span>
          <Button variant="secondary" busy={update.busy} onClick={() => void update.run({ status: 'ACTIVE' })}>
            Re-activate organization
          </Button>
        </div>
      )}
      <ErrorBanner error={update.error} />
      <div className="flex flex-col gap-3 rounded-lg border border-line p-3">
        <Checkbox
          label="Allow my Claude key as a fallback"
          description="Off by default. Used only when this organization has no key of its own, and only up to the cap below."
          checked={org.aiFallbackEnabled}
          onChange={(v) => void update.run({ aiFallbackEnabled: v })}
        />
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="sm:w-56">
            <TextField label="Fallback monthly cap (CAD)" inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value.replace(/[^\d.]/g, ''))} />
          </div>
          <Button
            variant="secondary"
            disabled={capNumber !== null && Number.isNaN(capNumber)}
            busy={update.busy}
            onClick={() => void update.run({ aiFallbackMonthlyCapCad: capNumber })}
          >
            Save cap
          </Button>
        </div>
      </div>
      <PlanEditor org={org} save={(input) => update.run(input)} busy={update.busy} />
      {!suspended && (
        <DangerZone>
          <p className="mb-3 text-sm text-muted">Suspending signs everyone in this organization out and stops them signing in. Their data is kept, and you can re-activate any time.</p>
          <Button variant="dangerOutline" onClick={() => setAskSuspend(true)}>
            Suspend organization…
          </Button>
        </DangerZone>
      )}
      <ConfirmDialog
        open={askSuspend}
        title={`Suspend ${org.name}?`}
        tone="danger"
        confirmLabel="Suspend organization"
        cancelLabel="Keep it active"
        busy={suspend.busy}
        error={suspend.error}
        confirmDisabled={typed.trim().toLowerCase() !== org.slug.toLowerCase()}
        onConfirm={() => void suspend.run()}
        onCancel={() => {
          setAskSuspend(false);
          setTyped('');
        }}
      >
        <p className="mb-3">
          {org.userCount} {org.userCount === 1 ? 'person' : 'people'} will be signed out and can’t sign in until you re-activate it. Nothing is deleted.
        </p>
        <TextField label={`Type ${org.slug} to confirm`} autoCapitalize="none" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </ConfirmDialog>
    </Card>
  );
}

/** Plan, seats, trial end and notes (for invoiced customers; Stripe updates these itself). */
function PlanEditor({ org, save, busy }: { org: OrgListItem; save: (input: OrgUpdateInput) => Promise<unknown>; busy: boolean }) {
  const [plan, setPlan] = useState(org.plan);
  const [seats, setSeats] = useState(String(org.seats));
  const [trial, setTrial] = useState(org.trialEndsAt ?? '');
  const [notes, setNotes] = useState(org.billingNotes ?? '');
  return (
    <div className="mt-3 rounded-lg border border-line p-3">
      <p className="mb-2 font-semibold text-ink">
        Subscription <Badge tone={org.billingStatus === 'PAST_DUE' ? 'danger' : org.billingStatus === 'ACTIVE' ? 'ok' : 'neutral'}>{org.billingStatus === 'NONE' ? 'not paying online' : org.billingStatus.toLowerCase().replace('_', ' ')}</Badge>
      </p>
      <div className="grid gap-3 sm:grid-cols-4">
        <SelectField label="Plan" value={plan} onChange={(e) => setPlan(e.target.value)} options={PLANS.map((p) => ({ value: p.key, label: p.label }))} />
        <TextField label="Seats" inputMode="numeric" value={seats} onChange={(e) => setSeats(e.target.value.replace(/\D/g, ''))} />
        <TextField label="Trial ends" type="date" value={trial} disabled={plan !== 'TRIAL'} onChange={(e) => setTrial(e.target.value)} />
        <TextField label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      <Button
        className="mt-2"
        variant="secondary"
        busy={busy}
        onClick={() => void save({ plan: plan as OrgUpdateInput['plan'], seats: Math.max(1, Number(seats) || 1), trialEndsAt: plan === 'TRIAL' ? trial || null : null, billingNotes: notes.trim() || null })}
      >
        Save subscription
      </Button>
    </div>
  );
}

/** Publish a new PC app version: every installed copy offers "Restart to update". */
function DesktopReleaseCard() {
  const { api } = useAuthed();
  const platform = usePlatform();
  const current = useAsync(() => api.platform.desktopRelease(), [api]);
  const [version, setVersion] = useState('');
  const [notes, setNotes] = useState('');
  const [signature, setSignature] = useState('');
  const publish = useAction(async () => {
    const f = (await platform.files.pickFiles({ accept: '.exe' }))[0];
    if (!f) return;
    await api.platform.publishDesktopRelease(f.blob, f.name, { version: version.trim(), notes, signature });
    setVersion('');
    setNotes('');
    setSignature('');
    await current.reload();
  });
  return (
    <Card title="PC app updates">
      <p className="mb-2 text-muted">
        Now offered: {current.data?.version ? `${current.data.version} (${new Date(current.data.pubDate).toLocaleDateString()})` : 'nothing yet'}. Publishing a new version makes every installed PC app offer “Restart to update”.
      </p>
      <details className="mb-2 text-sm text-muted">
        <summary className="min-h-11 cursor-pointer font-semibold text-ink">Advanced: how to make a new version (for the developer)</summary>
        <p className="mt-1">Build with “pnpm desktop:build” (after raising the version), then publish the …-setup.exe and paste its .sig file here.</p>
      </details>
      <ErrorBanner error={current.error || publish.error} />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Version" placeholder="0.2.0" value={version} onChange={(e) => setVersion(e.target.value)} />
        <TextField label="What’s new (shown to people)" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      <TextArea label="Signature (.sig file contents)" value={signature} onChange={(e) => setSignature(e.target.value)} />
      <Button className="mt-2" busy={publish.busy} disabled={!version.trim() || !signature.trim()} onClick={() => void publish.run()}>
        Choose installer and publish
      </Button>
    </Card>
  );
}
