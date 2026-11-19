# Backlog

Ideas and requests noted while getting the site live (November 2026), in rough priority order.
None are started. Each entry says what exists today and what the work would involve.

## 1. Sandbox copy of the site ("test mode")
A second pair of Railway services (`test.bowron.net`, `api-test.bowron.net`) using the unused
Railway Postgres in the same project. Reset nightly from the organization file plus sample
jobs; email provider set to `console` or routed to the owner only. No app code; Railway and
DNS setup following docs/OPERATIONS.md section 3. Replaces the idea of "test records that
disappear" inside the live site, which would still email vendors and consume PO numbers.

## 2. Try as user (admin acts as another user)
Admin › People & access › a user › "Try as this user". Server issues a one-hour session for
the target flagged with the admin's id; the app shows a banner with Exit; every action is
audited as the admin acting for the user. Admins may not try other admins or the owner.
Nothing like this exists yet. Touches: session table, auth service, one API route, the shell
banner, the user screen.

## 3. Owner can delete anything
Audit which record types lack a delete (soft delete + recycle bin) and add one for Admin.
Report the list before building.

## 4. Emergency purchase orders from a job (weekends)
Request: a job may cut up to **2 emergency POs per week** from the job side, available only
on Saturday and Sunday, sent to the supplier, with notifications to procurement and
operations.
What exists: POs are cut only by Procurement/Admin (`procurement:work`); Site users raise
orders, not POs. Notifications to a job's members and admins exist (`notifyJob`,
`issuePo`); companies have an "Operations manager" recipient role in accounting settings;
weekend detection would use `SCHEDULE_TIMEZONE`.
Work: a per-job weekly counter (resets Monday, timezone-aware), an "emergency" flag on the
PO, a permission that lets Site users create and issue a PO only when the window and quota
allow, a visible "Emergency PO (n of 2 left this week)" action on the Orders screen on
weekends, and notifications to procurement, the operations manager recipients and the
vendor. Open questions: should the quota be adjustable per job; may procurement review or
cancel an emergency PO on Monday; does the window follow the job's company timezone.

## 5. Company edit page follows the header company switcher
Switching the active company in the header re-themes the app but the edit form keeps the
company from the page address. Make the edit page navigate to the newly chosen company and
reset its form while loading. `core/src/screens/companies.tsx`.

## 6. Windows desktop app (Tauri)
`apps/pc` still has placeholder values (`com.example.bowron.desktop`, update endpoint at
`api.example.com`) and needs `NEXT_PUBLIC_API_URL`. Until then, the web app installs as a PWA
from Chrome or Edge. Build needs Rust and MSVC build tools on the PC.

## 7. Staging environment
`staging` branch → separate Railway environment and database (GO-LIVE section 4, step 8).
Overlaps with item 1; one of the two can serve both purposes.

## 8. Next.js upgrade
Builds print a security advisory for Next.js 16.4.0. Upgrade and rerun the test suite.

## 9. Create purchase orders from the command line (PowerShell)
Request: raise POs from a PowerShell prompt based on a set of criteria, for example a job,
a vendor and a list of items or a rule such as "everything under $X for job 2249 from
vendor Y". Two possible shapes: (a) a small `bowron` command-line tool that calls the
existing `/api/v1` purchase-order endpoints with a personal API token, taking criteria as
flags or a CSV; (b) the same through the in-app assistant using plain-language prompts.
Either way the server-side rules (role, company, "May buy for", approvals) still apply.
Decide (a) or (b), and whether created POs should be drafts for review or issued directly.
