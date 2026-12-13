// Guided course (sandbox copy of Bowron only): a short hands-on tour of the main flow,
// from a site order through to the vendor's invoice. Steps tick themselves off from real data.

export const COURSE_STEP_KEYS = ['order', 'po', 'send', 'yard', 'ship', 'site', 'invoice'] as const;
export type CourseStepKey = (typeof COURSE_STEP_KEYS)[number];

export interface CourseStep {
  key: CourseStepKey;
  title: string;
  /** One sentence: what to do */
  what: string;
  /** Screen to open (a path from `paths`) */
  link: string;
  done: boolean;
}

export interface CourseView {
  steps: CourseStep[];
  doneCount: number;
  total: number;
  /** First step not done yet (null when the course is finished) */
  nextKey: CourseStepKey | null;
}
