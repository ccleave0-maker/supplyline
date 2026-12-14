// Voice memory: each person's own words, so voice gets their orders right.
//
// Bowron can't adapt the speech engine to someone's voice, but it can learn their WORDS:
// shorthand, trade names, job and vendor names, and the corrections they make. Two ways in:
//  - learned: after a voice fill, the order list (and any screen using the shared voice fill)
//    remembers what voice put in each text field; when the person saves, the fields they changed
//    are sent here (POST /ai/voice-memory/learn) as "heard → meant" pairs. Only a fix of a
//    mis-heard word is learned (isLearnableVoiceFix: close to what voice wrote; not a change of
//    mind, a new size or another unit code), at most VOICE_MEMORY_PER_SAVE per save, and nothing
//    when the person switched "Learn from my corrections" off. When what voice wrote was the
//    meaning of a learned word and the person changed it, that learned word is dropped instead.
//  - taught: "My voice words" (account area): "When I say … I mean …".
// Used by voiceFill (the person's top words go in the prompt) and by server transcription (the
// words they mean, job and vendor names bias the recognition), see ai.ts.
//
// Privacy: only words are kept, never audio. Every query is limited to the signed-in person
// (admins don't see anyone else's list). Rows go with the user (FK cascade, and deleteOwnAccount)
// and with the organization (deleteOrganizationCompletely finds them by organizationId).

import { isLearnableVoiceFix, isSizeOnlyEdit, isTrivialVoiceEdit, normalizeHeard } from '@supplyline/core/domain';
import {
  VOICE_MEMORY_MAX,
  VOICE_MEMORY_PER_SAVE,
  type VoiceMemoryField,
  type VoiceMemoryLearnInput,
  type VoiceMemoryList,
  type VoiceMemoryView,
  voiceMemoryInput,
} from '@supplyline/core/models';
import type { z } from 'zod';
import type { AuthContext } from '../lib/auth';
import { db } from '../lib/db';
import { badRequest, conflict, notFound } from '../lib/errors';

type Row = { id: string; heard: string; meant: string; field: string; uses: number; source: string; createdAt: Date; lastUsedAt: Date };
const view = (r: Row): VoiceMemoryView => ({
  id: r.id,
  heard: r.heard,
  meant: r.meant,
  field: r.field as VoiceMemoryField,
  uses: r.uses,
  source: r.source === 'taught' ? 'taught' : 'correction',
  createdAt: r.createdAt.toISOString(),
  lastUsedAt: r.lastUsedAt.toISOString(),
});
/** This person's own rows, never anyone else's. */
const mine = (auth: AuthContext) => ({ userId: auth.userId, organizationId: auth.orgId });

export async function listVoiceMemory(auth: AuthContext): Promise<VoiceMemoryList> {
  const [user, rows] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: auth.userId }, select: { voiceMemoryLearn: true } }),
    db.voiceMemory.findMany({ where: mine(auth), orderBy: [{ lastUsedAt: 'desc' }, { createdAt: 'desc' }], take: VOICE_MEMORY_MAX }),
  ]);
  return { learn: user.voiceMemoryLearn, words: rows.map(view) };
}

export async function setVoiceMemoryLearn(auth: AuthContext, learn: boolean): Promise<{ learn: boolean }> {
  await db.user.update({ where: { id: auth.userId }, data: { voiceMemoryLearn: learn } });
  return { learn };
}

/** A meaning as stored: one line, single spaces (it goes to the AI as data, see voiceFill). */
const cleanMeant = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 300);

const isUniqueClash = (e: unknown) => (e as { code?: string } | null)?.code === 'P2002';

/** "When I say … I mean …": a new word, or a new meaning for one they already have. */
export async function teachVoiceWord(auth: AuthContext, raw: z.input<typeof voiceMemoryInput>): Promise<VoiceMemoryView> {
  const input = voiceMemoryInput.parse(raw);
  const heard = normalizeHeard(input.heard);
  const meant = cleanMeant(input.meant);
  if (!heard) throw badRequest('Enter what you say.');
  if (!meant) throw badRequest('Enter what you mean.');
  const row = await db.voiceMemory.upsert({
    where: { userId_heard_field: { userId: auth.userId, heard, field: input.field } },
    create: { ...mine(auth), heard, meant, field: input.field, source: 'taught' },
    update: { meant, lastUsedAt: new Date() },
  });
  await prune(auth);
  return view(row);
}

export async function updateVoiceWord(auth: AuthContext, id: string, raw: z.input<typeof voiceMemoryInput>): Promise<VoiceMemoryView> {
  const input = voiceMemoryInput.parse(raw);
  const heard = normalizeHeard(input.heard);
  const meant = cleanMeant(input.meant);
  if (!heard) throw badRequest('Enter what you say.');
  if (!meant) throw badRequest('Enter what you mean.');
  const found = await db.voiceMemory.findFirst({ where: { id, ...mine(auth) }, select: { id: true } });
  if (!found) throw notFound('Word');
  try {
    return view(await db.voiceMemory.update({ where: { id }, data: { heard, meant, field: input.field } }));
  } catch (e) {
    if (isUniqueClash(e)) throw conflict('You already have that word. Change that one instead.');
    throw e;
  }
}

export async function deleteVoiceWord(auth: AuthContext, id: string): Promise<{ ok: true }> {
  const r = await db.voiceMemory.deleteMany({ where: { id, ...mine(auth) } });
  if (!r.count) throw notFound('Word');
  return { ok: true };
}

export async function deleteAllVoiceWords(auth: AuthContext): Promise<{ deleted: number }> {
  const r = await db.voiceMemory.deleteMany({ where: mine(auth) });
  return { deleted: r.count };
}

/**
 * Corrections after a voice fill: what voice put in a field, and what the person saved instead.
 *  - When what voice wrote is the meaning of a word it learned from an earlier fix, and the person
 *    changed it (not just its size), that word was wrong: it is deleted, and nothing new is learned
 *    from the pair (what voice wrote came from the memory, not from what was said). Words the
 *    person added themselves stay; they can change them on My voice words.
 *  - Otherwise only a fix of a mis-heard word is learned (isLearnableVoiceFix), at most
 *    VOICE_MEMORY_PER_SAVE per call.
 * Nothing at all when the person switched learning off.
 */
export async function learnVoiceCorrections(auth: AuthContext, input: VoiceMemoryLearnInput): Promise<{ learned: number; forgotten: number; off: boolean }> {
  const user = await db.user.findUniqueOrThrow({ where: { id: auth.userId }, select: { voiceMemoryLearn: true } });
  if (!user.voiceMemoryLearn) return { learned: 0, forgotten: 0, off: true };
  const changed = input.pairs
    .map((p) => ({ heard: normalizeHeard(p.heard), meant: cleanMeant(p.meant), field: p.field }))
    .filter((p) => !isTrivialVoiceEdit(p.heard, p.meant) && (p.field === 'uom' || !isSizeOnlyEdit(p.heard, p.meant)))
    .slice(0, VOICE_MEMORY_PER_SAVE * 2);
  // Words whose meaning voice used here and the person then changed (units are chosen per order: never).
  const known = changed.some((p) => p.field !== 'uom')
    ? await db.voiceMemory.findMany({ where: { ...mine(auth), field: { not: 'uom' } }, select: { id: true, meant: true, field: true, source: true } })
    : [];
  const rejected = new Set<string>();
  const fromMemory = new Set<number>();
  changed.forEach((p, i) => {
    if (p.field === 'uom') return;
    for (const w of known)
      if ((w.field === p.field || w.field === 'any') && normalizeHeard(w.meant) === p.heard) {
        fromMemory.add(i);
        if (w.source === 'correction') rejected.add(w.id);
      }
  });
  if (rejected.size) await db.voiceMemory.deleteMany({ where: { id: { in: [...rejected] }, ...mine(auth) } });

  const seen = new Set<string>();
  const pairs: { heard: string; meant: string; field: VoiceMemoryField }[] = [];
  changed.forEach((p, i) => {
    if (pairs.length >= VOICE_MEMORY_PER_SAVE || fromMemory.has(i) || !isLearnableVoiceFix(p.heard, p.meant, p.field)) return;
    const key = `${p.field}|${p.heard}`;
    if (seen.has(key)) return;
    seen.add(key);
    pairs.push(p);
  });
  const now = new Date();
  for (const p of pairs)
    await db.voiceMemory.upsert({
      where: { userId_heard_field: { userId: auth.userId, heard: p.heard, field: p.field } },
      create: { ...mine(auth), ...p, source: 'correction' },
      update: { meant: p.meant, uses: { increment: 1 }, lastUsedAt: now },
    });
  if (pairs.length) await prune(auth);
  return { learned: pairs.length, forgotten: rejected.size, off: false };
}

/** Keeps each person's list to VOICE_MEMORY_MAX words: the least recently used go. */
async function prune(auth: AuthContext) {
  const extra = await db.voiceMemory.findMany({ where: mine(auth), orderBy: [{ lastUsedAt: 'desc' }, { createdAt: 'desc' }], skip: VOICE_MEMORY_MAX, select: { id: true } });
  if (extra.length) await db.voiceMemory.deleteMany({ where: { id: { in: extra.map((r) => r.id) } } });
}

// ───────────────────────── Used by voice (ai.ts) ─────────────────────────

/** Words that go in a voice prompt, at most: the most used first, then the most recent. */
export const VOICE_PROMPT_WORDS = 60;
/** Characters the person's words may take in a prompt, at most (keeps every request small). */
export const VOICE_PROMPT_CHARS = 2500;

/** The person's top words for the voice-fill prompt, within the budget. */
export async function promptWords(auth: AuthContext): Promise<{ id: string; heard: string; meant: string; field: string }[]> {
  const rows = await db.voiceMemory.findMany({
    where: mine(auth),
    orderBy: [{ uses: 'desc' }, { lastUsedAt: 'desc' }],
    take: VOICE_PROMPT_WORDS,
    select: { id: true, heard: true, meant: true, field: true },
  });
  const out: typeof rows = [];
  let used = 0;
  for (const r of rows) {
    const len = r.heard.length + r.meant.length + r.field.length + 20;
    if (used + len > VOICE_PROMPT_CHARS) break;
    used += len;
    out.push(r);
  }
  return out;
}

/**
 * Words from the prompt that the answer actually used: the person said the heard words and the
 * meaning turns up in what voice filled in. Only those count as used (uses + 1, lastUsedAt now),
 * so the list ranks what really helps rather than everything that was merely sent.
 */
export async function markWordsUsed(words: { id: string; heard: string; meant: string }[], transcript: string, answer: unknown): Promise<number> {
  if (!words.length) return 0;
  const said = ` ${normalizeHeard(transcript).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const filled = JSON.stringify(answer ?? '').toLowerCase();
  const ids = words
    .filter((w) => {
      const heard = w.heard.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      return heard && said.includes(` ${heard} `) && filled.includes(w.meant.toLowerCase());
    })
    .map((w) => w.id);
  if (!ids.length) return 0;
  await db.voiceMemory.updateMany({ where: { id: { in: ids } }, data: { uses: { increment: 1 }, lastUsedAt: new Date() } });
  return ids.length;
}

/** Whisper's prompt is short (about 224 tokens): what we add stays under this many characters. */
export const TRANSCRIBE_HINT_CHARS = 600;

/**
 * Words to bias server speech-to-text towards: what this person usually means, then the
 * organization's job names and vendor names. Comma-separated, within TRANSCRIBE_HINT_CHARS.
 */
export async function transcriptionHints(auth: AuthContext): Promise<string> {
  const [words, sites, vendors] = await Promise.all([
    db.voiceMemory.findMany({ where: mine(auth), orderBy: [{ uses: 'desc' }, { lastUsedAt: 'desc' }], take: 30, select: { meant: true } }),
    db.site.findMany({ where: { organizationId: auth.orgId, active: true, type: 'JOB' }, orderBy: { updatedAt: 'desc' }, take: 30, select: { name: true } }),
    db.vendor.findMany({ where: { company: { organizationId: auth.orgId } }, distinct: ['name'], take: 30, select: { name: true } }),
  ]);
  const terms: string[] = [];
  const seen = new Set<string>();
  let used = 0;
  for (const t of [...words.map((w) => w.meant), ...sites.map((s) => s.name), ...vendors.map((v) => v.name)]) {
    const term = t.replace(/[\r\n,]+/g, ' ').trim().slice(0, 80);
    const k = term.toLowerCase();
    if (!term || seen.has(k)) continue;
    if (used + term.length + 2 > TRANSCRIBE_HINT_CHARS) break;
    seen.add(k);
    used += term.length + 2;
    terms.push(term);
  }
  return terms.join(', ');
}
