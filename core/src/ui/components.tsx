'use client';

import Link from 'next/link';
import {
  forwardRef,
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { BRANDING } from '../branding';
import { readableTextOn } from '../domain/color';

export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ');
}

// Every interactive control is at least 48px tall (≥ 44pt iOS / 48dp Android).
const base =
  'sl-btn inline-flex min-h-12 items-center justify-center gap-2 rounded-lg px-4 text-base font-semibold transition disabled:cursor-not-allowed disabled:opacity-50';
const variants = {
  primary: 'bg-brand text-brand-fg hover:brightness-95 active:brightness-90',
  secondary: 'border border-line bg-surface text-ink hover:bg-surface-2',
  danger: 'bg-danger text-danger-fg hover:brightness-95',
  /** Destructive but not the main action (Delete draft…, Cancel BOL, Remove): red outline, never a plain link. */
  dangerOutline: 'border border-danger bg-surface text-danger hover:bg-surface-2',
  ghost: 'text-brand-ink hover:bg-surface-2 disabled:text-muted disabled:hover:bg-transparent',
};
type Variant = keyof typeof variants;

export function Button({
  variant = 'primary',
  busy,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button {...rest} disabled={rest.disabled || busy} aria-busy={busy || undefined} className={cx(base, variants[variant], className)}>
      {busy && <Spinner small />}
      {children}
    </button>
  );
}

export function ButtonLink({ href, variant = 'primary', className, children }: { href: string; variant?: Variant; className?: string; children: ReactNode }) {
  return (
    <Link href={href} className={cx(base, variants[variant], className)}>
      {children}
    </Link>
  );
}

export function Spinner({ small, label = 'Loading' }: { small?: boolean; label?: string }) {
  return (
    <span
      role="status"
      aria-label={label}
      className={cx('inline-block animate-spin rounded-full border-2 border-current border-r-transparent', small ? 'h-4 w-4' : 'h-8 w-8')}
    />
  );
}

export function PageLoading() {
  return (
    <div className="flex justify-center py-16 text-brand-ink">
      <Spinner />
    </div>
  );
}

interface FieldProps {
  label: string;
  error?: string;
  hint?: ReactNode;
}

function FieldWrap({ id, label, error, hint, children }: FieldProps & { id: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-semibold text-ink">
        {label}
      </label>
      {children}
      {hint && !error && (
        <p id={`${id}-hint`} className="text-sm text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-sm font-medium text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

const inputClass =
  'min-h-12 w-full rounded-lg border border-line bg-surface px-3 text-base text-ink placeholder:text-muted aria-[invalid=true]:border-danger';

export const TextField = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & FieldProps>(function TextField(
  { label, error, hint, id, className, ...rest },
  ref,
) {
  const auto = useId();
  const fid = id ?? auto;
  return (
    <FieldWrap id={fid} label={label} error={error} hint={hint}>
      <input
        ref={ref}
        id={fid}
        aria-invalid={!!error}
        aria-describedby={error ? `${fid}-error` : hint ? `${fid}-hint` : undefined}
        className={cx(inputClass, className)}
        {...rest}
      />
    </FieldWrap>
  );
});

export function TextArea({ label, error, hint, id, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & FieldProps) {
  const auto = useId();
  const fid = id ?? auto;
  return (
    <FieldWrap id={fid} label={label} error={error} hint={hint}>
      <textarea id={fid} aria-invalid={!!error} rows={3} className={cx(inputClass, 'py-2')} {...rest} />
    </FieldWrap>
  );
}

export function SelectField({
  label,
  error,
  hint,
  id,
  options,
  placeholder,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & FieldProps & { options: { value: string; label: string }[]; placeholder?: string; ref?: Ref<HTMLSelectElement> }) {
  const auto = useId();
  const fid = id ?? auto;
  return (
    <FieldWrap id={fid} label={label} error={error} hint={hint}>
      <select id={fid} aria-invalid={!!error} className={inputClass} {...rest}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </FieldWrap>
  );
}

export function Checkbox({ label, description, checked, onChange, disabled }: { label: string; description?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <label htmlFor={id} className="flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-1">
      <input
        id={id}
        type="checkbox"
        className="h-6 w-6 shrink-0 accent-[var(--brand)]"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="flex flex-col">
        <span className="text-base text-ink">{label}</span>
        {description && <span className="text-sm text-muted">{description}</span>}
      </span>
    </label>
  );
}

export function Card({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx('rounded-xl border border-line bg-surface p-4 shadow-sm', className)}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title && <h2 className="text-lg font-bold text-ink">{title}</h2>}
          {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, subtitle, back, actions, docTitle }: { title: ReactNode; subtitle?: ReactNode; back?: string; actions?: ReactNode; docTitle?: string }) {
  // The browser tab / history / screen reader announce which page is open (WCAG 2.4.2).
  useDocumentTitle(docTitle ?? (typeof title === 'string' ? title : null));
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        {back && (
          <Link href={back} className="mb-1 inline-flex min-h-12 items-center gap-1 rounded-lg pr-3 text-base font-semibold text-brand-ink hover:bg-surface hover:underline">
            <span aria-hidden="true" className="text-xl leading-none">
              ‹
            </span>
            Back
          </Link>
        )}
        <h1 className="text-2xl font-bold break-words text-ink">{title}</h1>
        {subtitle && <p className="mt-1 text-base text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function ErrorBanner({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : String(error);
  return (
    <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger bg-surface p-3 text-danger">
      <span className="font-medium">{message}</span>
      {onRetry && (
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

/** A message box. warn (default) is for tips and cautions; ok is for success ("✓ Saved"), so they never look alike. */
export function Notice({ children, tone = 'warn' }: { children: ReactNode; tone?: 'warn' | 'ok' }) {
  if (tone === 'ok')
    return (
      <div role="status" className="mb-4 flex items-start gap-2 rounded-lg border border-ok bg-surface p-3 text-ink">
        <span aria-hidden="true" className="font-bold text-ok">
          ✓
        </span>
        <span>{children}</span>
      </div>
    );
  return <div className="mb-4 rounded-lg bg-warn-bg p-3 text-warn-ink">{children}</div>;
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-line p-6 text-center">
      <p className="text-lg font-semibold text-ink">{title}</p>
      {children && <div className="mt-2 text-muted">{children}</div>}
    </div>
  );
}

/**
 * A status pill. Statuses are tinted outlines, never the filled brand colour, so they
 * can't be mistaken for a button (filled brand is kept for actions).
 */
export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'brand' | 'ok' | 'danger' }) {
  const tones = {
    neutral: 'bg-surface-2 text-ink border border-line',
    brand: 'border border-brand bg-brand/10 text-ink',
    ok: 'border border-ok text-ok',
    danger: 'border border-danger text-danger',
  };
  return <span className={cx('inline-flex items-center rounded-full px-2.5 py-0.5 text-sm font-semibold whitespace-nowrap', tones[tone])}>{children}</span>;
}

/** A tappable list row (≥ 56px) that links somewhere. */
export function ListRow({ href, title, subtitle, right }: { href: string; title: ReactNode; subtitle?: ReactNode; right?: ReactNode }) {
  return (
    <li>
      <Link href={href} className="sl-row flex min-h-14 items-center justify-between gap-3 px-4 py-3 hover:bg-surface-2">
        <span className="min-w-0">
          <span className="sl-row-title block font-semibold break-words text-ink">{title}</span>
          {subtitle && <span className="block text-sm text-muted">{subtitle}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-2 text-muted">
          {right}
          <span aria-hidden="true" className="sl-chevron">›</span>
        </span>
      </Link>
    </li>
  );
}

export function List({ children }: { children: ReactNode }) {
  return <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">{children}</ul>;
}

/** Company logo, or a monogram badge in the company colour when no logo is set. */
export function CompanyMark({
  name,
  code,
  logoUrl,
  color,
  size = 40,
}: {
  name: string;
  code: string;
  logoUrl: string | null;
  /** Company theme colour; defaults to the active brand colour */
  color?: string;
  size?: number;
}) {
  if (logoUrl) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={logoUrl} alt={`${name} logo`} style={{ height: size, maxWidth: size * 3 }} className="object-contain" />;
  }
  return (
    <span
      aria-label={`${name} logo`}
      role="img"
      style={{
        height: size,
        minWidth: size,
        fontSize: size * 0.36,
        ...(color ? { background: color, color: readableTextOn(color) } : {}),
      }}
      className="inline-flex items-center justify-center rounded-lg bg-brand px-1.5 font-black tracking-tight text-brand-fg"
    >
      {code}
    </span>
  );
}

/** Tap to call (phones open the dialer; PCs hand off to Teams/Skype/etc.). */
export function PhoneLink({ number, className }: { number: string | null | undefined; className?: string }) {
  if (!number) return null;
  return (
    <a href={`tel:${number.replace(/[^\d+]/g, '')}`} className={cx('font-semibold text-brand-ink underline-offset-2 hover:underline', className)}>
      {number}
    </a>
  );
}

/** Tap to email. */
export function EmailLink({ email, className }: { email: string | null | undefined; className?: string }) {
  if (!email) return null;
  return (
    <a href={`mailto:${email}`} className={cx('font-semibold break-all text-brand-ink underline-offset-2 hover:underline', className)}>
      {email}
    </a>
  );
}

/** Titles asked for by the pages on screen; the most recent one wins (so two never fight). */
const titleStack: { want: string }[] = [];

/** Sets the browser tab title: "Page · Company · Bowron". Pass null to leave it alone. */
export function useDocumentTitle(title: string | null | undefined) {
  useEffect(() => {
    if (!title) return;
    const product = BRANDING.productName;
    const company = document.documentElement.dataset.company;
    const parts = [title, company, title.includes(product) ? null : product];
    const entry = { want: parts.filter((x, i, all) => x && all.indexOf(x) === i).join(' · ') };
    titleStack.push(entry);
    const apply = () => {
      const top = titleStack[titleStack.length - 1];
      if (top && document.title !== top.want) document.title = top.want;
    };
    apply();
    // Next.js writes the layout's <title> back after hydration: keep ours while this page is open.
    const watch = new MutationObserver(apply);
    watch.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => {
      watch.disconnect();
      titleStack.splice(titleStack.indexOf(entry), 1);
      apply();
    };
  }, [title]);
}

/**
 * After a failed submit: bring the first field marked invalid into view and put the cursor
 * in it, so the error is never off-screen. Runs after React has drawn the error messages.
 */
export function focusFirstError(root: ParentNode | null = typeof document === 'undefined' ? null : document) {
  if (!root) return;
  const go = () => {
    const el = root.querySelector<HTMLElement>('[aria-invalid="true"], [data-form-error]');
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.focus({ preventScroll: true });
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(go));
  else setTimeout(go, 0);
}

/** A short "what to fix" message right next to the submit button, with a jump to the first problem. */
export function FormErrorSummary({ message, onJump }: { message: ReactNode | null | undefined; onJump?: () => void }) {
  if (!message) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-danger bg-surface px-3 py-2 text-danger">
      <span className="font-medium">{message}</span>
      <button type="button" className="min-h-11 font-semibold underline" onClick={onJump ?? (() => focusFirstError())}>
        Show me
      </button>
    </div>
  );
}

/**
 * Ask before doing something: a bottom sheet on phones, a centred box on PCs. The buttons
 * are on screen straight away. tone="danger" for anything destructive.
 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'primary',
  busy,
  confirmDisabled,
  error,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  busy?: boolean;
  confirmDisabled?: boolean;
  error?: unknown;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelFn = useRef(onCancel);
  cancelFn.current = onCancel;
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    // Destructive: start on the safe button. Otherwise on the confirm button.
    (tone === 'danger' ? cancelRef : confirmRef).current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancelFn.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      before?.focus?.();
    };
  }, [open, tone]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="safe-bottom w-full max-w-lg rounded-t-2xl border border-line bg-surface p-4 shadow-2xl sm:rounded-2xl sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="mb-2 text-xl font-bold text-ink">
          {title}
        </h2>
        {children && <div className="mb-4 text-ink">{children}</div>}
        <ErrorBanner error={error} />
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button ref={cancelRef} type="button" variant="secondary" onClick={onCancel} className="w-full sm:w-auto">
            {cancelLabel}
          </Button>
          <Button ref={confirmRef} type="button" variant={tone} busy={busy} disabled={confirmDisabled} onClick={onConfirm} className="w-full sm:w-auto">
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** A clearly separated, red-edged box for actions that lock people out or delete things. */
export function DangerZone({ title = 'Danger zone', children }: { title?: string; children: ReactNode }) {
  return (
    <section className="mt-4 rounded-xl border-2 border-danger/60 p-4">
      <h3 className="mb-2 font-bold text-danger">{title}</h3>
      {children}
    </section>
  );
}

/**
 * Filter tabs (To check, Open, Overdue…). The chosen tab is a soft tint with a thick
 * underline, never the filled primary-button colour, so it can't be mistaken for an action.
 */
export function FilterTabs<K extends string>({
  tabs,
  value,
  onChange,
  label = 'Show',
}: {
  tabs: readonly { key: K; label: ReactNode; count?: number }[];
  value: K;
  onChange: (k: K) => void;
  label?: string;
}) {
  return (
    <div className="flex flex-wrap gap-1 border-b border-line" role="tablist" aria-label={label}>
      {tabs.map((t) => {
        const on = t.key === value;
        return (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(t.key)}
            className={cx(
              '-mb-px inline-flex min-h-12 items-center gap-2 rounded-t-lg border-b-4 px-3 font-semibold',
              on ? 'border-brand bg-brand/10 text-ink' : 'border-transparent text-muted hover:bg-surface-2 hover:text-ink',
            )}
          >
            {t.label}
            {t.count != null && t.count > 0 && <span className="rounded-full bg-surface-2 px-2 text-sm text-ink ring-1 ring-line">{t.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
