# What's new on the live site

Notes for updating the main site (bowron.net). Newest first. Each entry says what changed,
where to find it, and any setting you need to choose.

## 14 December 2026

### Voice remembers how each person talks
- **What:** voice can't be trained on someone's voice, but it now learns each person's **words**:
  their shorthand, trade names, job and supplier names, and the fixes they make. When voice fills in an
  order list and the person fixes a mis-heard description or unit and the list is saved, Bowron
  remembers "when they say X they mean Y" and uses it in their next voice fills. Only fixes count: a
  change of mind (a different item), a different size (25M → 20M) or another unit code (M → ROLL) is
  never learned, and a learned word whose meaning the person then changes is dropped. Server
  speech-to-text (OpenAI) is also given their usual words and the job and supplier names.
- **Where:** Account › **My voice words** (also a small "Teach a word" form in the voice panel, which
  stays on the page so nothing typed is lost): see what was learned,
  change or delete a word, delete them all, add one ("When I say … I mean …"), and switch off
  "Learn from my corrections".
- **Privacy:** only words are kept, never recordings. Each list is private to its person (admins don't
  see it). Words go with the person's account and with the organization.
- **Default:** learning is on for everyone. Nothing to set up.

### Sign-in logging and "Sign-in emails" (live and sandbox)
- **What:** the server log now has one line per sign-in code request and per code check, for example
  `[auth] code request c***@gmail.com -> sent` or `[auth] code check c***@gmail.com -> wrong-code`.
  A right code is logged as `ok` only once the person is signed in; if the sign-in is still refused
  (trial ended, free trials full, no access) it says `refused-...` instead. Addresses are shortened;
  codes are never logged.
- **Where:** Platform › **Sign-in emails** (platform owner only): the latest 100 sign-in emails across
  all organizations, with time, shortened address, status (sent / failed / held / not sent) and the
  provider's error when one failed. Codes and email text are never shown. Above the list, the counts of
  each outcome for the last 24 hours on that server (they restart when the server restarts).
- **Settings:** none. Nothing changes for people signing in on the live site.

### PO numbers in the Sage format (PR #26)
- **What:** PO numbers can follow Sage's pattern: job number + `-PO` + 4 digits, no spaces
  (for example `26-BC265-PO0123`). The 4-digit count is **one climbing count shared by every company
  in the organization**; only the job number in front changes.
- **Equipment POs** use the unit number in front (for example `VE460-PO0124`). A PO with no job and no
  unit gets `EQ-PO0125`.
- **Hold numbers until emailed (optional):** a new PO gets no number until it is emailed to the
  supplier, so every PO copy goes to the supplier by email. Admins can still number a PO without
  emailing it ("Issue without email"), with a reason that is recorded on the PO.
- **Where:** Admin › Access & menu › **PO numbers**. Choose the style (company prefix as before,
  or the job style), the next count, and whether numbers are held until emailed.
- **Default:** unchanged (company prefix) until you switch it.

### Look and feel fixes (PR #27)
- Grouped **More** menu, "+ New order list" button, clearer form errors that jump to the first
  problem, better link contrast, page titles, a proper "Page not found" page.
- Exports are filed under `{company}\Exports\{year}`.
- Suspending an organization now asks you to type its name to confirm.
- Company details (legal name, support email, mailing address) live in `core/src/branding.ts`.
  Blank ones are hidden. **To do:** fill these in.

### Order & invoice repository (PR #28)
- **What:** one running list of every PO, for the whole company or one job. For each PO you see
  its invoices (approved, in approval, rejected; several per PO), bills of lading, yard receipts,
  vendor, contacts, ETA, ship-to and order list number. PO, invoice and BOL copies open in one click.
- **Filters and columns:** company, vendor, status, invoice state, cost code, category, dates,
  search. Choose which columns show. Sort by date, total, cost code or category.
- **Missing invoice button:** emails the vendor's accounts contact asking for the invoice, at most once
  a day per PO. If no email is on file, it waits in Emails to review.
- **Links:** "Invoices & paperwork" on a PO page, and "PO … in the repository" on an AP invoice.
- **Where:** side menu › **Order & invoice repository**. For one job: the job page › **Orders & invoices (repository)**.
- **Cost code categories:** the Cost codes screen now has a Category field (used for sorting and filtering).

### Project manager view (PR #28)
- **What:** for each job: what's on order, shipped and outstanding; costs by cost code; commitments,
  and how much of them invoices have relieved.
- **Where:** a job page › **Job costs & materials**, and side menu › **My jobs** (shows for anyone
  set as a job's project manager).

### Invoice rejection letters (PR #28)
- **What:** rejecting a vendor invoice sends the supplier a rejection letter (PDF attached)
  automatically. It goes to the vendor's accounts contact, then the PO's "ordered with" contact, then
  the vendor's contact. It never goes to the contacts of a PO from a different vendor. If the vendor isn't
  certain, the letter waits in Emails to review.
- **Setting:** Emails to review › Email wording › the invoice rejection template is now
  **Send automatically** by default. Switch it to "Wait for someone to review it" if you'd rather
  check each letter.
- **Tip:** tick "Send invoice rejections to this person" on each supplier's accounts contact.

### PO and BOL screens (PR #28)
- Typed-in items (not from inventory) have their own section on a BOL, separate from the milk run.
- The PO list has tabs with counts and a sortable table on PCs. The "Drafts" tab is now "Pending".
- Shipped loads say "On the way".

## Fail-safe for 14 December 2026

If anything from today needs to be undone, see docs/OPERATIONS.md section 12.
