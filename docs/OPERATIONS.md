# Operations: how Bowron is hosted, and what to do when it breaks

Standard operating procedures for the live system. Written after the first deployment
(November 2026), which took several days of trial and error; everything below is what
actually worked. Keep it current: when you change a setting in a dashboard, change it here.

Never put a secret in this file, in a chat, or in a screenshot. Secrets live only in the
Railway Variables tab and in your password manager.

## 1. Where everything lives

| Piece | Where | Address |
|---|---|---|
| Code | GitHub, `ccleave0-maker/supplyline`, branch `main` | github.com |
| Server (API) | Railway › project `supplyline` › service **server** | https://api.bowron.net |
| Web app (screens) | Railway › project `supplyline` › service **web** | https://bowron.net |
| Database and file storage | Supabase › project `ccleave0-maker's Project` (ref `mfcsxmuyopumxivsczdj`, region us-east-1) | supabase.com |
| Sign-in and notification email | Resend, domain `bowron.net` | resend.com |

The Railway project also contains a **Postgres** service. It is not used; the server talks to
Supabase. It can be deleted.

## 2. How a change reaches the site

1. Merge a pull request into `main` on GitHub.
2. GitHub runs the tests (`CI` workflow) and the `Deploy` workflow.
3. When both pass, Railway builds and deploys each service. "Wait for CI" is on, so a failing
   test blocks the deploy and the live site stays as it was.
   Railway waits for **every** GitHub workflow that runs on the commit, not only these two, and
   skips the deploy if any of them fails. That is why the "Windows desktop app" build does not
   run on pushes to `main` (only on pull requests, once a week, and on "Run workflow"): keep it
   that way, or a slow or broken Windows build would hold back the live site. If that build
   fails on the latest `main` commit, a redeploy of that commit may still be held back by it.
4. The **server** runs its pre-deploy command first (database migrations), then starts. A new
   version only takes traffic after `/api/health` answers 200.
5. The **web** service builds the screens and serves them. A new version only takes traffic
   after `/` answers 200.

Nothing in the repository configures Railway any more. Railway's "config as code"
(`railway.json`) was deprecated and stops working on 2026-12-01; the services never used it.
All settings are in the Railway dashboard, listed in section 3.

## 3. Railway settings (the source of truth)

### server service

| Setting | Where | Value |
|---|---|---|
| Builder | Variables tab | variable `RAILWAY_DOCKERFILE_PATH` = `server/Dockerfile` (the Build section then shows Dockerfile) |
| Root Directory | Settings › Source | empty |
| Branch connected to production | Settings › Source | `main` |
| Auto deploy | Settings › Source, under the branch | **enabled** |
| Wait for CI | Settings › Source | on |
| Custom Start Command | Settings › Deploy | `node server/server.js` |
| Pre-deploy Command | Settings › Deploy | `prisma migrate deploy --config server/prisma.deploy.config.mjs` |
| Pre-deploy Timeout | Settings › Deploy | `300` |
| Healthcheck Path | Settings › Deploy | `/api/health` (the slash-path only, nothing else) |
| Restart Policy | Settings › Deploy | On failure, 5 retries |
| Domain | Settings › Networking | `api.bowron.net` → port **4000** |
| `PORT` | Variables tab | `4000` |

### web service

| Setting | Where | Value |
|---|---|---|
| Branch connected to production | Settings › Source | `main`, auto deploy enabled |
| Builder | Settings › Build | Railpack (default) |
| Custom Build Command | Settings › Build | `pnpm --filter @supplyline/app-web... build` (three dots included) |
| Custom Start Command | Settings › Deploy | `pnpm --filter @supplyline/app-web start` |
| Healthcheck Path | Settings › Deploy | `/` |
| Domains | Settings › Networking | `bowron.net` and `app.bowron.net` → port **3000** |
| `PORT` | Variables tab | `3000` |
| `NEXT_PUBLIC_API_URL` | Variables tab | `https://api.bowron.net` |

The web service needs **no other variables**. Supabase keys and the like belong on the server.

### server variables (names only)

Required, the server refuses to start without them: `DATABASE_URL`, `AUTH_SECRET`,
`ENCRYPTION_KEY`.

Everything else, see `server/src/lib/env.ts` for the full list: `NODE_ENV=production`,
`APP_URL`, `CORS_ORIGINS` (comma-separated, no trailing slashes), `STORAGE_PROVIDER=supabase`,
`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_BUCKET`, `EMAIL_PROVIDER=resend`,
`RESEND_API_KEY`, `EMAIL_FROM_ADDRESS`, `SCHEDULE_TIMEZONE`, `DELIVERY_REMINDERS`,
`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `SETUP_TOKEN`.

`DATABASE_URL` is the Supabase **Session pooler** string and must end with `?sslmode=no-verify`:

```
postgresql://postgres.<project-ref>:<database password>@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=no-verify
```

The user is `postgres.<project-ref>`, not plain `postgres`. The password is the **database
password** (Supabase › Database › Settings), not an API key. `no-verify` is needed because
Supabase signs its certificate with its own authority; `require` fails with
"self-signed certificate in certificate chain".

## 4. Checking that the site is up

- https://api.bowron.net/api/health should show `{"ok":true}`. `{"ok":false}` means the server
  runs but cannot reach the database.
- https://bowron.net should show the sign-in page.
- Railway › service › Deployments: the top row should be **Active**.

## 5. When a deploy fails: where to look, in order

1. **Deployments tab › failed row › Diagnose.** Railway's own summary; often enough.
2. **View logs › Deploy Logs.** Runtime errors. The server prints the real cause, for example
   `Server configuration is invalid: DATABASE_URL ...` or `Authentication failed ... P1000`.
3. **View logs › Build Logs › bottom.** The health check attempts and their HTTP status.
4. **Details tab › click the red step.** Pre-deploy command output lives here, not in Deploy Logs.

### Symptoms and causes seen so far

| Symptom | Cause | Fix |
|---|---|---|
| Domain shows Railway's "Application failed to respond" while the service says Online | The domain's port and the `PORT` variable differ, or a wrong start command is running | Settings › Networking port must equal `PORT`; check Custom Start Command |
| Start command contains `sh -c 'exec node -e ... offline for maintenance'` | A placeholder start command was pasted into the service, and keeps the old deployment alive | Replace with the value in section 3 and Deploy |
| Health check fails, every attempt HTTP 404 | The Healthcheck Path field contains extra words, e.g. `Healthcheck Path: /` | The field must hold only the path |
| Health check fails, every attempt HTTP 500 | Wrong program running (the web service running the server), or server missing required variables | Set the web start command; add the three required variables |
| Health check fails, HTTP 503 | Server runs but database login fails | `DATABASE_URL` password or user, see section 3 |
| Pre-deploy command fails in 3 seconds | Database password wrong, or `DATABASE_URL` empty | Fix the variable; expand the red step for the exact text |
| `self-signed certificate in certificate chain` | `DATABASE_URL` ends with `sslmode=require` | Use `sslmode=no-verify` |
| GitHub `Deploy` workflow fails with `Connection url is empty` | No `DATABASE_URL` secret in the GitHub `production` environment | Add the secret (direct connection string), or ignore: the job now skips itself and Railway's pre-deploy applies migrations |
| New commits never deploy | A GitHub workflow failing on that commit while "Wait for CI" is on: usually `Deploy` or `CI`, but Railway waits for every workflow on the commit, including "Windows desktop app" (GitHub › Actions, filter by the commit) | Fix the workflow failure, or push any commit after it is fixed |
| One service deploys a merge and the other shows no new row at all | That service has no branch connected, or auto deploy is disabled (found on the server, December 2026) | Settings › Source › connect `main` and enable auto deploy; meanwhile Ctrl+K › Deploy Latest Commit |

An old deployment stays live while new ones fail. That is a feature, but it also means a
service can look "Online" while running something months old. Always check the top row's time.

## 6. Loading your organization, and first sign-in

Needed once per database, and again whenever `server/prisma/private/my-org.json` changes.
Run on your PC in PowerShell:

```powershell
cd C:\Users\cclea\supplyline
git pull
notepad server\prisma\private\my-org.json      # check it; it is ignored by git
$env:DATABASE_URL = "<paste the Railway DATABASE_URL value, in quotes>"
pnpm.cmd db:setup-private
```

- Type `$env:DATABASE_URL = "` first, then right-click to paste, then type the closing `"`.
  A `>>` prompt means a quote is missing: press Ctrl+C and start the line again.
- `pnpm.cmd` avoids the "running scripts is disabled" error; or run
  `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once.
- Expect `Owner/admin: <your email>` and `Done.` Close the window afterwards.
- Do **not** run `pnpm db:seed` against production; it loads fictional demo companies.

Then sign in at https://bowron.net with the owner email. The 6-digit code arrives by email
from Resend; if nothing arrives, Railway › server › Deploy Logs says why
(`EMAIL_PROVIDER` not `resend`, or the Resend domain not verified).

Admin pages: https://bowron.net/admin/companies/ (logos, colours, order emails),
`/admin/users/`, `/admin/ai/` (Claude key), `/admin/security/`.

## 7. Rotating secrets

Rotate anything that has been pasted into a chat, an email or a screenshot.

**Database password.** Supabase › Database › Settings › Reset database password › Generate ›
copy. Railway › server › Variables › `DATABASE_URL` › replace only the part between
`postgres.<ref>:` and `@` › Deploy. Check `/api/health`. There is no fallback once the old
password is reset, so check the value before deploying.

**Supabase secret key** (`SUPABASE_SERVICE_ROLE_KEY`, file storage). Supabase › Project
Settings › API Keys › Create new API key (name: lowercase letters, digits, underscore) › copy
the `sb_secret_...` value › Railway variable › Deploy › test an upload under Admin › Companies ›
then delete the old key in Supabase.

**Resend key.** Resend › API Keys › create › Railway `RESEND_API_KEY` › Deploy › request a
sign-in code › delete the old key.

**`ENCRYPTION_KEY`.** Do not rotate casually: AI keys stored in the app are encrypted with it
and become unreadable. Keep a copy in the password manager.

**Railway and Supabase account tokens.** Delete any you are not actively using
(railway.com/account/tokens).

## 8. Security settings that must stay as they are

- Supabase › Integrations › **Data API: disabled.** The app never uses it; with it on, every
  table is reachable from the internet with a public key. Re-check after upgrades.
- Supabase › Database › Settings › **Enforce SSL on incoming connections: on.**
- Supabase › Project Settings › API Keys › **Legacy API keys: disabled.**
- Supabase storage bucket `supplyline`: **private**.
- Two-factor authentication on the Supabase, Railway, GitHub, Resend and Proton accounts.
- `CORS_ORIGINS` lists only the real app addresses.

Optional, worth doing before real data: Supabase › Database › Settings › Network Restrictions
(allow only Railway's static outbound IP and the office); Supabase Add-ons › Point-in-time
recovery.

## 9. Dependency updates (Dependabot)

`.github/dependabot.yml` opens pull requests every Monday morning: one grouped minor/patch
pull request per ecosystem (npm, cargo, docker, GitHub Actions) and a separate one for each
major upgrade. Security fixes arrive as their own pull requests whenever an advisory lands,
once Dependabot security updates are on (GitHub › Settings › Code security and analysis).

To merge: wait for the `CI` check to be green, skim the package list in the pull request,
Squash and merge one at a time, then check https://api.bowron.net/api/health a few minutes
later. Never merge a red one. Treat major upgrades as normal code changes and try the app
locally first when the package is user-facing (Next, React, Prisma, Tauri, Capacitor).

## 10. The sandbox (a separate copy of Bowron to try things in)

A full copy of Bowron that staff and prospects can use freely. Nothing in it touches the live
site, and it is safe to break.

| Piece | Where |
|---|---|
| App | https://sandbox-web-production-dc352779.up.railway.app |
| API | https://sandbox-server-production-1cdbf5d1.up.railway.app |
| Railway services | **sandbox-server**, **sandbox-web** (same project, environment production) |
| Database | its own database `bowron_sandbox` inside the Railway **Postgres** service |
| Files | volume `sandbox-server-volume` at `/app/server/.storage` (`STORAGE_PROVIDER=local`) |

**How it differs from the live site**
- `SANDBOX_MODE=on` on sandbox-server. Every page shows "Sandbox: nothing here is real".
- **Email:** it sends through the same Resend account (`RESEND_API_KEY` and `EMAIL_FROM_ADDRESS`
  are references to the live server's variables, not copies), but only to people who use the
  sandbox. Anything addressed to an outsider (a vendor, a customer) goes to the organization's
  admins instead, with a note saying who it would have gone to. See
  `server/src/integrations/email/index.ts` (`sandboxReroute`).
- Its own `AUTH_SECRET` and `ENCRYPTION_KEY`: sign-ins and stored keys don't carry over.
- Guided tour on Home (12 steps). Steps that ask the person to do something tick when they do it;
  "have a look" steps (repository, PM view, order sheet) tick when the page is opened. Each step
  links to a sample record to try it on (`server/src/services/course.ts`).
- **Free trials:** "No trial yet? Start one free" on the sign-in screen opens `/try`. A trial is created
  only after the person enters the code emailed to them; they become admin of their own organization
  filled with made-up companies, a yard, jobs and suppliers. The platform owner can also start a trial
  for someone from the Platform screen. Trial length: `SANDBOX_TRIAL_DAYS` (default 7).
- **Sample data in each trial:** right after sign-up the sandbox fills the trial in the background
  with about 8 order lists, 20 POs, 20 BOLs and 18 invoices (each with a SAMPLE PDF), two equipment
  units, trailers, budgets and cost codes, all made through the app's normal services. It is quiet:
  no emails, notifications or live updates go to the person. A failure goes to the platform Error log
  and never blocks sign-up; opening Home, and a sandbox timer every 15 minutes, retry a stuck or
  failed fill (up to 3 tries in all; each step checks what is already there, so nothing is made
  twice). Work the person did before a retry keeps counting in the guided tour. Deleting a trial
  stops its fill first. Progress is kept in `Organization.settings.sampleData`
  (`server/src/services/sandbox-sample.ts`).
- **Expiry and clean-up:** when a trial ends its people can't sign in; once a day the sandbox deletes
  expired trials and everything that belongs to them (`server/src/services/sandbox.ts`).
- **Sign-in with no trial:** plain "Sign in" with an email that has no trial still answers the same
  on the page (nobody can find out who has an account), but the sandbox emails that address a short
  note with the link to start a trial. Someone whose trial has ended gets a note saying so (and that
  they can start again once it has been removed) instead of a code. The live site sends nothing to
  an address without access (`sendSignInHelp` in `server/src/services/sandbox.ts`).
- **Limits:** 5 sign-ups per address per hour, 300 sign-up emails and 50 new trials per day. When the
  day's trials are used up, people see "Free trials are full for today". The sign-in notes above have
  their own limits (5 sign-in emails per address per 15 minutes, codes and notes together; 5 notes per
  IP per hour; and the 300 a day, of which at most 100 may be notes); past a limit the note is quietly
  skipped. Notes never use up the sign-ups from an IP or stop an address getting its trial code.
- **No invitations** in the sandbox (they could be abused to email anyone from Bowron's sender); each
  colleague starts their own trial.
- Deploys the same way as the live site: from `main`, after CI passes (auto deploy and wait for
  CI are on for both sandbox services).

**Railway settings** are the same as the live services in section 3, except: sandbox-server
`DATABASE_URL` points at `bowron_sandbox`
(`postgresql://${{Postgres.PGUSER}}:${{Postgres.PGPASSWORD}}@${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:${{Postgres.PGPORT}}/bowron_sandbox`),
`EMAIL_FROM_NAME=Bowron Sandbox`, `APP_URL`/`CORS_ORIGINS` are the sandbox app address, and
sandbox-web `NEXT_PUBLIC_API_URL` is the sandbox API address.

**The Postgres service's original database (`railway`)** still holds data from before the live
site moved to Supabase. The sandbox doesn't use it, and it was left untouched on purpose
(Railway backups need the Pro plan). Delete it only after deciding the old data isn't needed.

**To switch the sandbox off:** Railway › sandbox-server and sandbox-web › Settings › Danger ›
remove the services, or just pause them. The live site doesn't depend on them.

**To start it over empty:** change sandbox-server `DATABASE_URL` to a new database name (for
example `bowron_sandbox2`) and deploy; the migration step creates the database. Then drop the old
one when convenient.

## 11. Known gaps

- Data lives in the US (Supabase us-east-1, Railway US West), not Canada as GO-LIVE intended.
  Moving means a new Supabase project in ca-central-1 and a database copy.
- No staging environment yet (GO-LIVE section 4, step 8).
- `exceljs` is unmaintained and accounts for three of the four remaining audit findings
  (see docs/BACKLOG.md item 8).
- The GitHub `production` environment has no `DATABASE_URL` secret; migrations run from
  Railway's pre-deploy command instead.

## 12. Fail-safe for the 14 December 2026 changes

Three changes went live on 14 December 2026: PO numbers (PR #26), look-and-feel fixes (PR #27), and
the repository, PM view and rejection letters (PR #28).

- **Code before them:** branch `safe-2026-12-14` (commit `6f9caea`). To go back, open a pull request
  that reverts the merge commits (newest first), let CI pass, and merge. Railway then deploys the
  older code:
  ```
  git revert -m 1 03265a4   # PR #28
  git revert -m 1 31dfb61   # PR #27
  git revert -m 1 59e826b   # PR #26
  ```
- **Database:** the two migrations from that day only add things (nullable columns on
  `PurchaseOrder` and `CostCode`, and one index). The older code ignores them, so they can stay.
- **Settings:** PO numbering stays "company prefix" until an admin changes it under Admin ›
  Access & menu › PO numbers. Switching it back undoes the new numbers for future POs.
- **Data:** Supabase keeps nightly backups (Supabase › Database › Backups). Point-in-time recovery
  is off, so a restore goes back to the last nightly backup.
