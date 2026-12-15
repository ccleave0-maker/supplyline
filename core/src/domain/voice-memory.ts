// Voice memory (see models/ai.ts): the pure rules shared by the apps and the server, so both
// agree on what counts as a correction worth remembering.

import type { VoiceMemoryField, VoiceMemoryPair } from '../models/ai';
import { UOM_SUGGESTIONS } from '../models/order';

/** What was heard, as stored: lower-case, single spaces, at most 200 characters. */
export function normalizeHeard(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * Not worth remembering: nothing left, no change but case or spaces, or only numbers changed
 * (quantities are said fresh each time).
 */
export function isTrivialVoiceEdit(heard: string, meant: string): boolean {
  const h = normalizeHeard(heard);
  const m = normalizeHeard(meant);
  if (!h || !m || h === m) return true;
  const numeric = (v: string) => /^[\d\s.,+-]+$/.test(v);
  return numeric(h) && numeric(m);
}

/** Words for a size or length, which change from order to order (not what someone calls a thing). */
const SIZE_WORDS = new Set(['m', 'mm', 'cm', 'km', 'ft', 'in', 'inch', 'inches', 'metre', 'metres', 'meter', 'meters', 'foot', 'feet', 'lf', 'x']);
const tokens = (s: string) => normalizeHeard(s).split(/[^\p{L}\p{N}./]+/u).filter(Boolean);
const isSizeToken = (t: string) => /\d/.test(t) || SIZE_WORDS.has(t);

/**
 * Only a size, length or number changed ("25M rebar" → "20M rebar", "pipe, 6 m" → "pipe, 12 m",
 * "Form ply 3/4" → "Form ply 5/8"): the person picked a different size, not a different word.
 */
export function isSizeOnlyEdit(heard: string, meant: string): boolean {
  const words = (s: string) => tokens(s).filter((t) => !isSizeToken(t)).sort().join(' ');
  return words(heard) === words(meant);
}

/** Edits to turn `a` into `b` (Levenshtein). With `inside`, `a` may match anywhere in `b` (b's extra words are free). */
function editDistance(a: string, b: string, inside = false): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => (inside ? 0 : j));
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return inside ? Math.min(...prev) : prev[b.length]!;
}

/** How alike (0–1) what voice wrote and what the person wrote are: the whole text, or voice's words inside a longer text. */
export function voiceFixSimilarity(heard: string, meant: string): number {
  const h = normalizeHeard(heard);
  const m = normalizeHeard(meant);
  if (!h || !m) return 0;
  const whole = 1 - editDistance(h, m) / Math.max(h.length, m.length);
  const inside = 1 - editDistance(h, m, true) / h.length;
  return Math.max(whole, inside);
}
/** At least this alike to count as a fix of a mis-heard word rather than a different item. */
export const VOICE_FIX_SIMILARITY = 0.6;

/**
 * Worth remembering as "when they say X they mean Y": a real fix of what voice wrote, not a change
 * of mind. Units: only when voice wrote something that isn't a unit code (e.g. "STICKS" → "EA");
 * changing one unit code for another is a choice for that order. Text: not when only a size or a
 * number changed, and only when the new text is close to what voice wrote (a different spelling,
 * or the same words with more detail), so "tie wire" → "Rebar chairs" is never learned.
 */
export function isLearnableVoiceFix(heard: string, meant: string, field: VoiceMemoryField): boolean {
  if (isTrivialVoiceEdit(heard, meant)) return false;
  if (field === 'uom') return !(UOM_SUGGESTIONS as readonly string[]).includes(heard.trim().toUpperCase());
  if (isSizeOnlyEdit(heard, meant)) return false;
  return voiceFixSimilarity(heard, meant) >= VOICE_FIX_SIMILARITY;
}

/** Where a row remembers what voice put in it (kept on the row in memory only; never saved). */
export const VOICE_TAG = '__voice';
type Tagged = { [VOICE_TAG]?: Record<string, string> };

/** Marks the fields voice just filled on this row (only the fields that can be learned). */
export function tagVoiceRow<R extends object>(row: R, values: Record<string, unknown>, fields: Readonly<Record<string, VoiceMemoryField>>): R {
  const tag: Record<string, string> = { ...((row as Tagged)[VOICE_TAG] ?? {}) };
  let any = false;
  for (const [k, v] of Object.entries(values)) {
    if (!(k in fields) || v == null) continue;
    const s = String(v).trim();
    if (!s) continue;
    tag[k] = s;
    any = true;
  }
  return any ? ({ ...row, [VOICE_TAG]: tag } as R) : row;
}

/**
 * After a voice fill changed a row: marks only the fields voice actually changed (a value it just
 * repeated stays the person's own), and keeps the marks the row already had.
 */
export function tagVoiceChanges<R extends object>(before: R, after: R, fields: Readonly<Record<string, VoiceMemoryField>>): R {
  const was = before as Record<string, unknown>;
  const now = after as Record<string, unknown>;
  const changed: Record<string, unknown> = {};
  for (const k of Object.keys(fields)) {
    if (now[k] == null) continue;
    if (String(now[k]).trim() !== String(was[k] ?? '').trim()) changed[k] = now[k];
  }
  const kept = (before as Tagged)[VOICE_TAG];
  return tagVoiceRow(kept ? ({ ...after, [VOICE_TAG]: kept } as R) : after, changed, fields);
}

/** The rows without their voice marks (what's saved). */
export function untagVoiceRows<R extends object>(rows: R[]): R[] {
  return rows.map((r) => {
    if (!(VOICE_TAG in r)) return r;
    const { [VOICE_TAG]: _drop, ...rest } = r as R & Tagged;
    void _drop;
    return rest as R;
  });
}

/**
 * What the person corrected after voice filled the rows in: for each field voice filled (rows
 * they typed themselves have no marks, so never count), what voice put there and what it is now.
 * Left out: trivial edits, size-only edits, and unit changes from one unit code to another (see
 * isLearnableVoiceFix: a choice for that order, never a word to remember or forget). Other text
 * changes are all sent: the server learns the ones that are a fix of a mis-heard word, and drops
 * a learned word whose meaning the person just changed. Repeats dropped, at most `max` pairs.
 */
export function voiceCorrections<R extends object>(rows: R[], fields: Readonly<Record<string, VoiceMemoryField>>, max = 20): VoiceMemoryPair[] {
  const out: VoiceMemoryPair[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const tag = (row as Tagged)[VOICE_TAG];
    if (!tag) continue;
    for (const [k, heard] of Object.entries(tag)) {
      const field = fields[k];
      if (!field) continue;
      const now = (row as Record<string, unknown>)[k];
      const meant = typeof now === 'string' || typeof now === 'number' ? String(now).trim() : '';
      if (isTrivialVoiceEdit(heard, meant)) continue;
      if (field === 'uom' ? !isLearnableVoiceFix(heard, meant, field) : isSizeOnlyEdit(heard, meant)) continue;
      const key = `${field}|${normalizeHeard(heard)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ heard, meant, field });
      if (out.length >= max) return out;
    }
  }
  return out;
}
