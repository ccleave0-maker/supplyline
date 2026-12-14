export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * An email address made safe for logs and lists: first letter + *** + @domain
 * ("Chris@Gmail.com" → "c***@gmail.com"). Anything odd in it is replaced, so it can't break a log line.
 */
export function maskEmail(email: string): string {
  const e = normalizeEmail(email);
  const at = e.lastIndexOf('@');
  const domain = at >= 0 ? e.slice(at).replace(/[^\x21-\x7e]/g, '?') : '';
  const first = at > 0 && /^[\x21-\x7e]$/.test(e[0]!) ? e[0]! : '';
  return `${first}***${domain}`;
}

/** "Jane van der Berg" → "JB" (skips lower-case particles); single names give the first two letters. */
export function initialsFromName(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((p) => /^[A-Za-z]/.test(p));
  if (parts.length === 0) return 'XX';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  const first = parts[0]![0]!;
  const last = parts.filter((p) => p[0] === p[0]!.toUpperCase()).at(-1) ?? parts.at(-1)!;
  return (first + last[0]!).toUpperCase();
}
