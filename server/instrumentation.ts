// Runs once when the server starts. Every hour: tomorrow's delivery reminders to
// each job, and PO follow-ups (vendor shipping-status requests, yard "has it arrived?") (DELIVERY_REMINDERS="off" to turn it off, e.g. when
// an outside scheduler calls /api/cron/reminders instead).
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NODE_ENV === 'test') return;
  const { env, isSandbox } = await import('./src/lib/env');
  // Maintenance task named by OPS_TASK (e.g. clear-records:dry-run:<token>): runs once, in the
  // background, a few seconds after start. Unset = nothing. See src/services/ops-tasks.ts.
  const { startOpsTaskFromEnv } = await import('./src/services/ops-tasks');
  startOpsTaskFromEnv();
  // Sandbox copy only: delete trials whose end date has passed (and everything in them), daily.
  if (isSandbox()) {
    const { cleanupExpiredSandboxTrials } = await import('./src/services/sandbox');
    const cleanup = () =>
      cleanupExpiredSandboxTrials()
        .then((r) => (r.deleted.length || r.failed.length) && console.log(`[sandbox] deleted ${r.deleted.length} expired trial(s), ${r.failed.length} failed`))
        .catch((e) => console.error('[sandbox] trial cleanup failed', e));
    setTimeout(cleanup, 5 * 60_000);
    setInterval(cleanup, 24 * 60 * 60_000).unref();
    // Trials whose sample data failed, or stopped when the server restarted: try again (a few times in all).
    const { retryStuckSampleData } = await import('./src/services/sandbox-sample');
    const retry = () =>
      retryStuckSampleData()
        .then((n) => n && console.log(`[sandbox] finished the sample data for ${n} trial(s) on a retry`))
        .catch((e) => console.error('[sandbox] sample data retry failed', e));
    setTimeout(retry, 6 * 60_000);
    setInterval(retry, 15 * 60_000).unref();
  }
  // Live and sandbox: mask the code in sign-in emails kept by older versions (a one-time clean-up,
  // repeated daily for any an older copy of the server wrote while this one was starting).
  const { redactStoredSignInCodes } = await import('./src/services/auth');
  const redact = () =>
    redactStoredSignInCodes()
      .then((n) => n && console.log(`[auth] masked the code in ${n} stored sign-in email(s)`))
      .catch((e) => console.error('[auth] masking stored sign-in codes failed', e));
  setTimeout(redact, 20_000);
  setInterval(redact, 24 * 60 * 60_000).unref();
  if (env().DELIVERY_REMINDERS === 'off') return;
  const { sendDeliveryReminders } = await import('./src/services/schedule');
  const { runPoFollowUps } = await import('./src/services/purchasing');
  const run = () => {
    sendDeliveryReminders()
      .then((n) => n && console.log(`[reminders] sent ${n} delivery reminder(s)`))
      .catch((e) => console.error('[reminders] failed', e));
    runPoFollowUps()
      .then((r) => (r.followUps || r.prompts) && console.log(`[po] ${r.followUps} vendor follow-up(s), ${r.prompts} arrival prompt(s)`))
      .catch((e) => console.error('[po] follow-ups failed', e));
  };
  setTimeout(run, 60_000);
  setInterval(run, 60 * 60_000).unref();
  // AP: pick up invoices dropped into each company's network inbox folder. A scan can outlast the 2 minutes;
  // scanApFolders then joins the one still running (and "Check the folder now" waits its turn), so they never overlap.
  const { scanApFolders } = await import('./src/services/ap-folders');
  const scan = () =>
    scanApFolders()
      .then((r) => r.imported && console.log(`[ap] brought in ${r.imported} invoice(s) from the network folder`))
      .catch((e) => console.error('[ap] folder scan failed', e));
  setTimeout(scan, 30_000);
  setInterval(scan, 2 * 60_000).unref();
  // Network filing: copy new documents into each company's folders (DIRECT mode).
  const { processFiling } = await import('./src/services/filing');
  const file = () =>
    processFiling()
      .then((r) => (r.done || r.failed) && console.log(`[filing] filed ${r.done}, ${r.failed} waiting to retry`))
      .catch((e) => console.error('[filing] failed', e));
  setTimeout(file, 45_000);
  setInterval(file, 60_000).unref();
  // Health checks: every 5 minutes, each organization runs when its own interval (Admin › Health) is up.
  const { runDueHealthChecks } = await import('./src/services/health');
  const { pruneNotifications } = await import('./src/services/polish');
  const health = () => runDueHealthChecks().catch((e) => console.error('[health] failed', e));
  setTimeout(health, 90_000);
  setInterval(health, 5 * 60_000).unref();
  setInterval(() => void pruneNotifications().catch(() => {}), 24 * 60 * 60_000).unref();
  // Security: tell admins about new warnings from the audit trail.
  const { runSecurityAlerts } = await import('./src/services/security');
  setInterval(() => void runSecurityAlerts().catch((e) => console.error('[security] alerts failed', e)), 5 * 60_000).unref();
  const { pruneAssistant } = await import('./src/services/assistant');
  setInterval(() => void pruneAssistant().catch((e) => console.error('[assistant] prune failed', e)), 24 * 60 * 60_000).unref();
  // Reports: saved reports and export mappings on a schedule, and the weekly update to each PM.
  const { runScheduledReports, runPmWeekly } = await import('./src/services/report-builder');
  const reports = () => {
    runScheduledReports()
      .then((n) => n && console.log(`[reports] sent ${n} scheduled report(s)`))
      .catch((e) => console.error('[reports] failed', e));
    runPmWeekly()
      .then((n) => n && console.log(`[reports] sent ${n} weekly PM update(s)`))
      .catch((e) => console.error('[reports] PM weekly failed', e));
  };
  setTimeout(reports, 120_000);
  setInterval(reports, 10 * 60_000).unref();
  // Push notifications: send new ones to phones / PCs that turned them on.
  const { dispatchPushes } = await import('./src/services/push');
  setInterval(() => void dispatchPushes().catch((e) => console.error('[push] failed', e)), 20_000).unref();
}
