// Voice memory (see models/ai.ts): the pure rules shared by the apps and the server, so both
// agree on what counts as a correction worth remembering.

import type { VoiceMemoryField, VoiceMemoryPair } from '../models/ai';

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
 * Trivial edits are left out, repeats dropped, at most `max` pairs.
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
      const key = `${field}|${normalizeHeard(heard)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ heard, meant, field });
      if (out.length >= max) return out;
    }
  }
  return out;
}
