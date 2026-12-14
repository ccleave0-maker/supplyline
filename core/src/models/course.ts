// Guided course (sandbox copy of Bowron only): a hands-on tour of the main flow, from
// placing an order (typed, then by voice), the load board and purchase orders through the yard, BOLs and the job, to the vendor's invoice,
// then a look at the repository, the PM view and an order sheet. Steps tick themselves off
// from real data (or, for the look-only ones, when the screen has been opened).

import { z } from 'zod';

export const COURSE_STEP_KEYS = [
  'placeOrder',
  'voiceOrder',
  'loadBoard',
  'poShip',
  'poYard',
  'yard',
  'ship',
  'site',
  'stockCheck',
  'approve',
  'reject',
  'repository',
  'pm',
  'orderSheet',
] as const;
export type CourseStepKey = (typeof COURSE_STEP_KEYS)[number];

/** Steps that only ask you to look at a screen: they tick when you open it (POST /sandbox/course/seen). */
export const COURSE_LOOK_KEYS = ['repository', 'pm', 'orderSheet'] as const satisfies readonly CourseStepKey[];
export type CourseLookKey = (typeof COURSE_LOOK_KEYS)[number];

/**
 * Keys from the first, seven-step course (links or saved state may still use them):
 * the step that took each one's place.
 */
export const LEGACY_COURSE_STEP_KEYS = { order: 'orderSheet', po: 'poYard', send: 'poShip', invoice: 'approve' } as const satisfies Record<string, CourseStepKey>;

/** A step key, old or new, as today's key (null when it isn't one). */
export function courseStepKey(k: string): CourseStepKey | null {
  if ((COURSE_STEP_KEYS as readonly string[]).includes(k)) return k as CourseStepKey;
  return (LEGACY_COURSE_STEP_KEYS as Record<string, CourseStepKey>)[k] ?? null;
}

/** POST /sandbox/course/seen: a look-only step's screen was opened. */
export const courseSeenInput = z.object({ key: z.string().trim().min(1).max(40) });
export type CourseSeenInput = z.infer<typeof courseSeenInput>;

export interface CourseStep {
  key: CourseStepKey;
  title: string;
  /** One or two plain sentences: what to do */
  what: string;
  /** Screen to open (a path from `paths`) */
  link: string;
  /** A sample record to try it on (from the trial's sample data), when there is one */
  sample: { label: string; link: string } | null;
  /** Only asks you to look at a screen */
  lookOnly: boolean;
  /**
   * Not needed to finish the course (e.g. ordering by voice when voice isn't available in this
   * sandbox): left out of doneCount / total and never the next step.
   */
  optional: boolean;
  /** A plain note shown with the step (why it's optional), or null */
  note: string | null;
  done: boolean;
}

export interface CourseView {
  steps: CourseStep[];
  /** Done steps, not counting optional ones */
  doneCount: number;
  /** Steps needed to finish (optional ones left out) */
  total: number;
  /** First step not done yet, skipping optional ones (null when the course is finished) */
  nextKey: CourseStepKey | null;
  /**
   * The trial's sample data: 'seeding' while it's being set up (nothing ticks yet),
   * 'done', 'failed' (the trial works, with less to look at), or null (none: older trials).
   */
  sampleData: 'seeding' | 'done' | 'failed' | null;
}
