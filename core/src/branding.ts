// Product branding. Fill in the owner details once, here, before publishing the website.
// Any owner field left empty ('') is hidden on the public pages instead of showing a placeholder.
// Nothing here may reference a customer company.
export const BRANDING = {
  productName: 'Bowron',
  tagline: 'Construction procurement, from order to site',
  /** Legal name of the business that provides Bowron (footer, privacy policy, terms). */
  legalName: '',
  /** A monitored inbox for support and sales questions (footer, pricing, "Book a demo"). */
  supportEmail: '',
  /** Where "Book a demo" goes, e.g. a booking page. Empty = an email to supportEmail. */
  demoUrl: '',
  /** Postal address for privacy requests and legal notices. */
  mailingAddress: '',
  /** The marketing website, if it lives somewhere other than this app's /welcome page. */
  websiteUrl: '',
  /** An outside privacy policy link. Empty = the built-in /legal/privacy page. */
  privacyPolicyUrl: '',
  /** An outside terms of service link. Empty = the built-in /legal/terms page. */
  termsUrl: '',
  /** Used when no company is selected (login screen on a new device). */
  defaultThemeColor: '#1F4E79',
} as const;

/** The owner-detail fields above that the public pages show only once filled in. */
export const BRANDING_OWNER_FIELDS = ['legalName', 'supportEmail', 'demoUrl', 'mailingAddress', 'websiteUrl', 'privacyPolicyUrl', 'termsUrl'] as const;
export type BrandingOwnerField = (typeof BRANDING_OWNER_FIELDS)[number];
type OwnerDetails = Partial<Record<BrandingOwnerField, string>>;

/** Template values that must never reach a public page. */
const PLACEHOLDER = /\b(your name|your company|example\.(com|org|net)|lorem ipsum)\b/i;

/** A branding value that is filled in for real, or null when it's empty or still a template placeholder. */
export function brandingValue(field: BrandingOwnerField, source: OwnerDetails = BRANDING): string | null {
  const v = (source[field] ?? '').trim();
  return v && !PLACEHOLDER.test(v) ? v : null;
}

/** Owner-detail fields still to fill in (shown to the platform owner as a to-do). */
export function missingBrandingFields(source: OwnerDetails = BRANDING): BrandingOwnerField[] {
  return BRANDING_OWNER_FIELDS.filter((f) => brandingValue(f, source) === null);
}

/** mailto: link to the support inbox with an optional subject, or null when no inbox is set. */
export function supportMailto(subject?: string, source: OwnerDetails = BRANDING): string | null {
  const email = brandingValue('supportEmail', source);
  if (!email) return null;
  return `mailto:${email}${subject ? `?subject=${encodeURIComponent(subject)}` : ''}`;
}

/** Where "Book a demo" goes: the booking page, else an email to support, else null (hide the button). */
export function demoHref(source: OwnerDetails = BRANDING): string | null {
  return brandingValue('demoUrl', source) ?? supportMailto(`${BRANDING.productName} demo`, source);
}
