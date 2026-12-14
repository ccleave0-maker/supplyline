import { AsyncLocalStorage } from 'node:async_hooks';

// "Sample data" mode. While a new sandbox trial is being filled with sample orders,
// POs, loads and invoices, the real services run (so the samples look exactly like
// real work), but nobody should be emailed, notified or pushed about any of it:
//   - sendEmail records the email as DISCARDED with a note instead of sending it;
//   - notifications are not created (so nothing is pushed to a phone either);
//   - live "something changed" events are not published.
// Only code run inside runAsSampleData() is quiet. Everything the person does
// afterwards, in their own requests, behaves normally.

const store = new AsyncLocalStorage<{ sampleData: true }>();

/** Runs fn in quiet "sample data" mode (see above). */
export function runAsSampleData<T>(fn: () => Promise<T>): Promise<T> {
  return store.run({ sampleData: true }, fn);
}

/** True while sample data is being made (inside runAsSampleData). */
export function isSampleData(): boolean {
  return store.getStore()?.sampleData === true;
}

/** The note stored on an email that was not sent because it was made by the sample data. */
export const SAMPLE_EMAIL_NOTE = 'Sample data: made while setting up the sample data for this trial, so it was not sent.';
