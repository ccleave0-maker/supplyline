// Sandbox trials: organizations made by "Try Bowron free" (or by the platform owner) on
// the sandbox copy of Bowron. They carry { sandboxTrial: true } in their settings, stop
// working once trialEndsAt has passed, and are then deleted by the daily cleanup.
// Production never has such organizations, so none of this changes anything there.

export const TRIAL_ENDED_MESSAGE = 'Your free Bowron trial has ended, and its sample data is being removed. Thanks for trying Bowron!';

export function isSandboxTrial(settings: unknown): boolean {
  return (settings as { sandboxTrial?: unknown } | null)?.sandboxTrial === true;
}

/** True once a sandbox trial's end date has passed (never for ordinary organizations). */
export function sandboxTrialEnded(org: { settings: unknown; trialEndsAt: Date | null }, now = new Date()): boolean {
  return isSandboxTrial(org.settings) && !!org.trialEndsAt && org.trialEndsAt.getTime() <= now.getTime();
}

/** Whole days left, rounded up (0 on the last day once it has passed). */
export function trialDaysLeft(trialEndsAt: Date, now = new Date()): number {
  return Math.max(0, Math.ceil((trialEndsAt.getTime() - now.getTime()) / 86_400_000));
}

/** No invitations in the sandbox: each person proves their own email by starting a trial. */
export const SANDBOX_NO_INVITES_MESSAGE = 'In the sandbox, colleagues start their own free trial at /try';
