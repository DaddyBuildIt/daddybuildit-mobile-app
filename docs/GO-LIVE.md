# Go-live list

For the owner. Written 2026-12-05. This is everything that must happen before
real shops can use Benchbook, in the order it should happen.

Today the app runs only on this machine, with made-up data, and nothing is
paid for. Your call on 2026-12-05 was "no cash spent for now", so every item
that costs money or opens an account waits for your yes.

How to read it:

- **You** means a person has to do it: open an account, type a password or a
  card number, give an approval, talk to a lawyer.
- **Claude** means a tool can do it once the thing above it exists.
- Every dollar figure is **from the plan, check before paying**. It comes from
  `docs/ENGINEERING-PLAN.txt`. A figure the plan does not give is marked
  "to be checked".
- Nothing here is done unless the repository shows it as done.

## The order at a glance

| Step | What                           | Starts after                       | Unlocks                                       |
| ---- | ------------------------------ | ---------------------------------- | --------------------------------------------- |
| 1    | The lawyer's questions         | Nothing. Start now, runs alongside | Terms and privacy policy, the first paid shop |
| 2    | Hosting                        | Your yes to spend                  | A real site to open on a phone                |
| 3    | The hosted database            | Step 2                             | Real data, backups, the first real-server run |
| 4    | A web address                  | Step 2                             | Real email, links customers can trust         |
| 5    | A real email sender            | Steps 3 and 4                      | Real sign-in codes, quote emails              |
| 6    | The iPhone checks              | Steps 2 to 5 (a staging copy)      | Pass test 5 on a real phone                   |
| 7    | Backups on the hosted database | Step 3                             | Pass test 9                                   |
| 8    | Stripe for subscriptions       | Steps 2 and 4, lawyer's tax answer | Charging after the free jobs, pass test 10    |
| 9    | The outside security review    | Steps 2 to 5                       | Public release                                |
| 10   | The first pilot shops          | Steps 1 to 8                       | Everything the plan measures                  |

Already done: the private repository (created 2026-12-05), the app on this
machine, and a database that passes its tests on a real Postgres 16 server on
this machine.

Build work that is still open and is not on your list, from
`docs/BUILD-PLAN.md`: "jobs like this" in the quote builder and a warning
before a job runs over (the rest of slice 13b), the new facts collected with
one tap (slice 13c), an accessibility pass and one browser run of the whole
core loop at phone size (slice 11c), paying in Stripe test mode (slice 14b,
after your yes), and the senior review with the final owner list (slice 12).
Claude does these.

Built since this list was first written, all on 2026-12-05: change orders and
suggestions that hold (slice 9b), the security hardening (slice 11a), the
phone housekeeping (slice 11b), the shop's numbers where the work happens
(most of slice 13b), and the free limit, switched off (slice 14a).

## 1. The lawyer's questions

- **What it is:** Questions about the law, sent to a lawyer and an accountant,
  with a written privacy policy and terms of use at the end.
- **Why it is needed:** The plan requires a privacy policy and terms written or
  reviewed by a lawyer before the first paid customer, and the terms, privacy
  policy and sales tax in place before public release. The quote approval
  also has to count as a valid electronic signature.
- **Who:** You choose and hire the lawyer and the accountant, and talk to them.
  Claude sends them the list below, writes plain drafts of the policy and
  terms for them to fix, and puts their answers into the app (wording, how
  long records are kept).
- **Cost:** Not in the plan. To be checked.
- **Order:** Start now. It takes the longest and does not need anything built.
  It unblocks the terms and privacy policy, the first paid shop (step 10), and
  the sales tax answer for Stripe (step 8).

The questions, as the plan lists them:

1. Does building and installing cabinets or built-ins fall under
   Pennsylvania's home improvement law, and what must a quote and an approval
   contain there and in other states?
2. Is the approval flow a valid electronic signature for consumers, and how
   long must the record be kept?
3. Terms of use: that the tool is not legal advice, a cap on liability, and
   who answers for the wording in a maker's own contract.
4. Does a maker using their own payment link leave us clear of money handling
   rules?
5. Sales tax on our subscription in Pennsylvania and elsewhere, and whether
   Stripe Tax is enough.
6. A separate company for the software, who owns the code, and insurance.
7. A privacy policy, and which state privacy laws apply.
8. A trademark opinion on the new name (Benchbook is a working name; your
   decision log says a trademark lawyer checks it before money goes into it).
9. Apple's rules once a phone app sells subscriptions.
10. For the later marketplace only: who collects sales tax, seller identity
    rules and tax forms. Not needed for go-live.

## 2. Hosting

- **What it is:** The place the web app runs, so it has an address on the
  internet. The plan picks Netlify, as a separate site with its own budget.
- **Why it is needed:** Nothing can be shown to a shop, or opened on an
  iPhone over a real connection, until the app is hosted. It also gives the
  release switch and the automatic roll back (pass test 11).
- **Who:** You open the account or approve it, and say yes to the spend.
  Claude connects the repository, sets the settings (names are in the list
  near the end), builds the release steps and tests them.
- **Cost:** Counted at $10 to $20 a month, not verified (from the plan, check
  before paying).
- **Order:** First thing after your yes to spend. It unblocks steps 3, 4, 6, 8
  and 9.
- **To be checked:**
  - The plan names the pipeline as "the same one the shop uses, in a new
    private repository", with a release switch you flip and a roll back if a
    smoke test fails. This repository has only a pull request check
    (`.github/workflows/ci.yml`). The release steps are not built.
  - `docs/DECISIONS.md` says the visitor's address is the last entry of
    `X-Forwarded-For`. Confirm the host's front door puts the real address
    last.
  - Whether the host keeps the customer's quote links (`/q/...`) out of its
    request logs, or those logs must be treated as private.
  - Where receipt photos live. Today they go to a folder on disk. A hosted
    site has no safe disk of its own, so the photo store must move to private
    storage first (see step 3).

## 3. The hosted database (and the first run of the tests on it)

- **What it is:** The Postgres database where shops, quotes, jobs and time are
  kept. The plan picks Supabase, in its own organisation with its own
  projects, one for staging and one for live. The app already works on plain
  Postgres 16.
- **Why it is needed:** The app keeps nothing between visits on a hosted site
  without it, and it is where the shop-to-shop walls (row security) live.
- **Who:** You open the Supabase organisation, create the two projects and
  approve the spend. You type the database passwords yourself into the host's
  settings; they never go in chat, code or a document. Claude runs the
  migrations on staging first, creates the web login's roles, runs the tests,
  and moves receipt photos to private storage.
- **Cost:** $25 a month for the plan, plus about $10 for each extra project. A
  staging and a live project come to about $35 to $45 a month (from the plan,
  check before paying). The plan notes the shop's two Supabase projects use
  both free slots, so this database starts on the paid plan. Storage for
  photos: not priced in the plan, to be checked.
- **Order:** After hosting. It unblocks real data, backups (step 7), real
  email storage (step 5) and Stripe records (step 8).
- **The first run of the database tests on it:** The tests have passed on a
  real Postgres 16.15 server on this machine, including as a limited
  administrator like the one a hosted database gives (see `packages/db/README.md`,
  "Running the tests on a real Postgres server"). A first run on the hosted
  database itself is still owed. Claude runs `npm run test:pg` against the
  staging project only, never the live one. To be checked: those tests make
  and drop their own databases and roles, which a hosted project may not
  allow. If it does not, a changed way of running them is needed.
- **Also to be checked:** Which kind of connection address the host's pooled
  connections need, and whether the three app roles work through it.

## 4. A web address

- **What it is:** A name such as the one customers type or tap.
- **Why it is needed:** Quote links, sign-in emails and the app's `APP_URL`
  setting all need a fixed `https` address. A real email sender needs a
  separate sending domain too (step 5).
- **Who:** You pick the name and buy it with your card. Claude sets the records
  and the setting once the account exists.
- **Cost:** About $20 a year (from the plan, check before paying).
- **Order:** After hosting, before email. It unblocks step 5 and the real
  links customers will open. Check the name is clear first: that is lawyer
  question 8.

## 5. A real email sender

- **What it is:** The service that sends sign-in codes and, later, quote
  emails. The plan picks Resend, on a separate sending domain and its own key.
- **Why it is needed:** Today every email is only written to a table on this
  machine (`EMAIL_MODE=outbox`). No shop can sign in without an email that
  really arrives. The code for a real sender is not written yet.
- **Who:** You open the Resend account and approve it, and add the domain
  records or give Claude a way to. You type the key into the host's settings.
  Claude writes the sender, tests it against made-up addresses, and changes how
  the sign-in code is kept.
- **Cost:** Counted as free at pilot volume, not verified (from the plan, check
  before paying).
- **Order:** After the database and the web address. It unblocks real sign-in
  for pilot shops and is part of the approval record (see pass test 4).
- **What changes in how the sign-in code is kept:** Today the code sits in
  plain text in the outbox table, in the subject and the body. With a real
  sender, Claude sends the email directly and does not keep the code. The
  message is stored without it, or its body is cleared once sent. You decide
  whether the code stays in the subject line, since the subject shows on a
  locked phone. This is written in `docs/DECISIONS.md` and in the "still to
  settle" list.

## 6. The iPhone checks

- **What it is:** Two checks on Apple's own browser engine. First, the timer
  run in airplane mode on a real iPhone, which is pass test 5. Second, a run of
  the whole browser test suite on Safari's engine (WebKit).
- **Why it is needed:** The browser tests so far run only on Chromium. The
  plan and the build plan both say an iPhone run is still owed, and an iPhone
  keeps a web app in its own way.
- **Who:** The airplane mode check needs you and your own iPhone: you start a
  timer with the phone offline, reconnect and read the times. Claude writes
  the steps in plain words and reads the result. The Safari engine run is
  Claude's: the tests already use an iPhone-sized screen. To be checked: whether
  a WebKit browser can be installed and run on this machine, or whether it
  needs another machine.
- **Cost:** Nothing is listed in the plan for these checks. The $99 a year
  Apple membership in the plan is only for a later phone app and is not needed
  here.
- **Order:** After a staging copy exists on `https` (steps 2 to 5), since a real
  phone cannot open this machine. It unblocks pass test 5 and the "iPhone
  (WebKit) run" item in the open list.

## 7. Backups on the hosted database

- **What it is:** Daily backups, a monthly restore drill (restore a backup into
  a scratch project and check it), and later point-in-time recovery.
- **Why it is needed:** If the database is lost or damaged, shops lose their
  quotes and their time. A backup nobody has restored is only a hope. Pass
  test 9 asks that a restore into a scratch project succeeds.
- **Who:** You approve the scratch project. Claude runs the restore drill and
  writes down the result. What Claude can already do: prove on this machine that
  a backup restores whole (see `packages/db/README.md`, "A backup that
  restores"). What is still owed is the same on the hosted database, using the
  host's own backups.
- **Cost:** An extra scratch project is about $10 a month while it exists (from
  the plan, check before paying). Point-in-time recovery is about $100 a month,
  and the plan says to turn it on at 50 paying shops. Whether daily backups are
  included in the $25 plan: not stated in the plan, to be checked.
- **Found on 2026-12-05:** every table keeps shops apart even from the
  database's own owner, so the ordinary backup tool (`pg_dump`) refuses to run
  for a login that this applies to. It stops outright; it does not write a
  backup with rows missing (a test proves it). The host's own backups are
  taken another way and are not affected. To be checked on the hosted
  database: whether the administrator login there is allowed to read every row
  for a backup we take ourselves. If it is not, the host's backups are the
  only backups, and the restore drill uses those.
- **Order:** After the hosted database. It unblocks pass test 9 and the plan's
  "after" stage (a nightly backup and a monthly drill).

## 8. Stripe for subscriptions

- **What it is:** The way shops pay for the app. The proposed plan, which you
  have not decided: free until a shop has closed 3 jobs, then one monthly plan,
  shown today as $39 a month.
- **Why it is needed:** Without it nothing can be charged. The limit already
  exists in the app but is switched off (`BB_PLAN_LIMIT_ENFORCED` is 0), so it
  refuses no one and charges nobody. The Plan screen says paying is not open.
  Nothing in the app writes a subscription yet.
- **Who:** You open a Stripe account for this product (not the shop's), decide
  the price and the number of free jobs, type the keys into the host's
  settings, and approve the day the limit is switched on. Claude builds the
  billing in Stripe's test mode: start, renew, fail, cancel and refund, a check
  of each message's signature, each message stored once so repeats do nothing.
  It also keeps the app's record in step with Stripe.
- **Cost:** No monthly fee. About 2.9% plus 30 cents a payment, 0.7% for
  billing and 0.5% for tax (from the plan, check before paying). The plan's
  model uses 4.1% plus 30 cents together.
- **Order:** After hosting and the web address, and after the lawyer answers on
  sales tax (question 5). It unblocks pass test 10 and any paid pilot.

## 9. The outside security review

- **What it is:** An independent human review of the app's security, with an
  outside look at the customer quote links.
- **Why it is needed:** The plan requires it before public release, and the
  release gate G4 says no serious finding may be open.
- **Who:** You choose and hire the reviewer. Claude prepares the code, the list
  of every package shipped and the test results for them, and fixes findings.
- **Cost:** Not in the plan. To be checked.
- **Order:** After hosting, database and email are in place on staging. It
  unblocks public release. It is not needed for the closed pilot.

## 10. The first pilot shops

- **What it is:** A closed paid pilot of 10 to 25 shops. Gate G2 first asks
  that five pilot shops complete a quote in the prototype without help.
- **Why it is needed:** It is the proof. Release gate G4 asks, after 60 days:
  60% of pilot shops close at least one job with time logged, 70% still paying
  at day 60, support under 2 hours a week, no serious security finding open,
  and terms, privacy policy and sales tax in place.
- **Who:** You find and talk to the shops, and decide who joins. Claude writes
  the welcome note and the plain how-to, drafts replies to support questions
  for you to send, and reads the usage numbers from the app's own events table.
- **Cost:** About $60 a month to run at the start, before AI use, from the plan
  (check before paying). AI use for building and upkeep is assumed at $1,000 a
  month while building and $300 after. That is an assumption, not a measurement.
- **Order:** Last. A paid pilot needs steps 1 to 8. It unblocks the plan's
  numbers: first job closed, quotes approved, shops lost each month.

## The eleven pass tests

From the last section of `docs/ENGINEERING-PLAN.txt`. All commands run from the
repository root. "Proven" means it passes on this machine with made-up data.

| #   | Test                 | Status                    | What proves it, or what is missing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --- | -------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | First value          | Waiting on something real | Needs five pilot shops timed from sign-up to a sent quote in under 10 minutes. The screens exist and their browser tests pass (`npm run test:e2e`), but one browser run of the whole core loop at phone size is slice 11c, not done.                                                                                                                                                                                                                                                                                                                                                                                           |
| 2   | The math             | Proven on this machine    | `npm test` (the engine's worked examples and the server's refusal of a changed total, in `packages/engine/test/worked-examples.test.ts` and `apps/web/tests/unit/server/quotes.test.ts`).                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 3   | Shops kept apart     | Proven on this machine    | `npm test` (every table, `packages/db/test/isolation.test.ts` and `schema.test.ts`) and the same on a real Postgres 16 server with `BB_TEST_PG_URL=... npm run test:pg`. Not yet run on the hosted database.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 4   | Approval record      | Partly proven             | `npm test` proves a sent version cannot be changed and its fingerprint is stored with the approval (`packages/db/test/frozen.test.ts`, `public.test.ts`). Missing: the copy emailed to both sides, which needs the real email sender (step 5) and the code that sends it. Fixed after the senior check (2026-12-05): the customer's own copy (`app.public_quotes`) is now frozen in the database too, and a turned-off link stays off (migration 0010, `frozen.test.ts`).                                                                                                                                                      |
| 5   | No signal            | Partly proven             | `npm run test:e2e` runs the timer with the network switched off in Chromium (`apps/web/tests/e2e/offline.spec.ts`, `jobs.spec.ts`, `service-worker.spec.ts`). Missing: the real iPhone in airplane mode (step 6).                                                                                                                                                                                                                                                                                                                                                                                                              |
| 6   | Close-out            | Proven on this machine    | `npm test` (the engine's worked examples, including the $32.13 an hour job, and `apps/web/tests/unit/server/closeout.test.ts`) and `npm run test:e2e` (`closeout.spec.ts`).                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 7   | Your data is yours   | Proven on this machine    | `npm test` (`apps/web/tests/unit/server/your-data.test.ts`, `packages/db/test/delete-shop.test.ts`) and `npm run test:e2e` (`your-data.spec.ts`). Deleting a shop removes its rows at once, so no moved clock is needed. Fixed in the senior check (2026-12-05): before it, deleting a shop left the deleted people's mail (address, subject, body) in the outbox and every receipt photo's bytes in the file store. Migration 0009 and the delete route now remove both, and the two tests above fail without them. How long the hosted database's own backups keep an old copy is to be checked (step 7, lawyer question 2). |
| 8   | Readable by everyone | Partly proven             | `npm run test:e2e` runs automatic accessibility checks and 200% text size in light and dark (`a11y.spec.ts`, `text-size.spec.ts`), on Chromium only. Missing: the WebKit run (step 6) and the accessibility pass over the newest screens (slice 11c).                                                                                                                                                                                                                                                                                                                                                                          |
| 9   | Recovery             | Partly proven             | `BB_TEST_PG_URL=... npm run test:restore` proves a backup restores whole into a second scratch database and still keeps shops apart, on a Postgres 16 server on this machine. Missing: a restore from the hosted database's backup into a scratch project (steps 3 and 7).                                                                                                                                                                                                                                                                                                                                                     |
| 10  | Billing              | Waiting on something real | Needs a Stripe account in test mode and the billing code, which is not written. Only the free limit exists, switched off (`apps/web/tests/unit/server/plan.test.ts` covers that part).                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 11  | Release safety       | Waiting on something real | Needs hosting and the release steps with a smoke test that rolls back on failure. Only the pull request check exists today.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Count: 4 proven on this machine (2, 3, 6, 7), 4 partly proven (4, 5, 8, 9), 3
waiting on something real (1, 10, 11).

## The settings the app needs when hosted

Names only. Never a value, in code, chat or a document. You type each secret
into the host's settings yourself. The list matches `.env.example` and
`apps/web/src/server/config.ts`.

| Name                     | What it is for                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`               | Set to `production` by the host. It turns on the checks below.                                                                  |
| `DATABASE_URL`           | How the app reaches the hosted Postgres, as the web login that is only a member of the three app roles. A secret.               |
| `SESSION_SECRET`         | A long random value (32 characters or more) that keys the sign-in code and session hashes. A secret. Not the development value. |
| `APP_URL`                | The public `https` address. Quote links are built from it.                                                                      |
| `EMAIL_MODE`             | How mail goes out. Only `outbox` exists today. A real mode is added in step 5.                                                  |
| `EMAIL_FROM`             | The address sign-in codes are sent from.                                                                                        |
| `RESEND_API_KEY`         | The key for the real email sender. A secret.                                                                                    |
| `BB_FILES_DIR`           | The folder for receipt photos on local disk. Not right for a hosted site; replaced by private storage in step 3.                |
| `BB_DATA_DIR`            | The folder for the local database. Not used once `DATABASE_URL` is set.                                                         |
| `BB_PLAN_PRICE_CENTS`    | The monthly price in whole cents. Shown on the Plan screen only. Default 3900.                                                  |
| `BB_FREE_CLOSED_JOBS`    | How many closed jobs are free. Default 3.                                                                                       |
| `BB_PLAN_LIMIT_ENFORCED` | `1` refuses new jobs and new quotes at the limit with no subscription. `0`, the default, refuses nothing.                       |

Stripe's own settings (a key and a signing key for messages) do not exist yet.
Their names will be added when the billing is built.

Never set on a hosted site: `BB_TEST_HOOKS` and `RATE_LIMIT_SCALE` (browser tests
only; the app refuses them with a real database, and unless `APP_URL` is
127.0.0.1 or localhost), and `BB_TEST_PG_URL` and
`BB_PG_BIN_DIR` (the database tests only; `BB_TEST_PG_URL` must never point at
a server that holds real data).

## Open items from "Still to settle before going live"

From `docs/BUILD-PLAN.md`, as it stood at the end of 2026-12-05. The first
table is what is still open. The second is what was closed that day, so you
can see it was not dropped. The last open row, and the last eight closed rows,
come from the senior check on 2026-12-05 and the fixes made after it the same
day (`docs/DECISIONS.md`, its last rows).

| Still open                                                                                                                                                       | What closes it                                                                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A first run of the database tests on the hosted database itself                                                                                                  | Step 3. Claude runs the tests on the staging project after you open it. To be checked: a hosted project may not allow the tests' own databases.                              |
| A real email sender. Until then a sign-in code is kept only by the in-process database on this machine; a real database stores `[not kept]` in its place         | Step 5. Claude sends mail directly and stores no code. You decide about the subject line.                                                                                    |
| Rate limits are counted in memory, per server process. The store can now be swapped by a setting, and only the memory store exists                               | A shared store, before the app runs on more than one server. Claude builds it once hosting is chosen. To be checked: which store the host offers.                            |
| The browser tests run in Chromium only. An iPhone (WebKit) run is still owed                                                                                     | Step 6. Claude runs the suite on WebKit, and you do the real iPhone check.                                                                                                   |
| The customer's link has its token in the web address, so the host's request logs will hold it                                                                    | When hosting is chosen (step 2), keep `/q/` paths out of logs or treat those logs as private. Claude sets it if the host allows; you approve the host choice. To be checked. |
| Every page is now made for each request, because each gets its own nonce                                                                                         | A hosting cost to watch when a host is chosen (step 2). To be checked against the host's prices.                                                                             |
| A closed job with no time logged stores 0 for what each hour paid, because the column cannot be empty; the screens say "No time was logged"                      | A later migration that lets the column be empty, or keeping the screens' wording. Claude's choice with your say.                                                             |
| One browser test of the offline timer fails about 1 run in 15 on a busy machine                                                                                  | Claude finds the timing race and fixes it. The test is not loosened.                                                                                                         |
| `packages/db/src/migrate.ts` finds its folder in a way the web build cannot bundle; a small build-time loader in `apps/web/scripts` works around it              | Claude changes `migrate.ts` so no workaround is needed, then removes the loader. Low risk and not blocking.                                                                  |
| The timer page can send one person's waiting entries with the next person's sign-in, if the first person's session ran out without signing out on a shared phone | The timer page waits for the sign-in check before it sends anything, and keeps entries of anyone else for that person. Claude fixes it.                                      |

| Closed on 2026-12-05                                                                                                         | How                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Old idempotency keys were never removed                                                                                      | Keys older than 5 days are removed, 25 at a time, as requests come in.                                                                                                                                              |
| A wrong sign-in code revealed whether a code had been asked for                                                              | One answer for every code that does not work, with no tries-left count.                                                                                                                                             |
| Unsent time entries stayed on the phone after sign-out with no word                                                          | Signing out with unsent time now asks first: stay signed in, or delete them and sign out.                                                                                                                           |
| The jobs kept for the timer page refreshed only on load                                                                      | They refresh after any change to a job.                                                                                                                                                                             |
| Suggestions could undo themselves                                                                                            | Slice 9b: a lesson is judged against the maker's own estimate from before any lesson.                                                                                                                               |
| No cap on receipt photos, and unused photos stayed                                                                           | 30 photos for each job; a photo no expense uses is removed once it is 24 hours old.                                                                                                                                 |
| The content policy allowed inline scripts                                                                                    | Nothing inline is allowed; every page gets a fresh nonce.                                                                                                                                                           |
| Small database follow-ups: idempotency key age index, same work for every wrong code, receipt photo records its job          | Migration 0008 (`idempotency_keys_org_created_idx`, `auth_verify_code`, `files.job_id`).                                                                                                                            |
| A change waiting on the customer more than 5 days got no nudge                                                               | It is a follow-up of its own kind on Today and Your numbers (`computeChangeFollowUps`).                                                                                                                             |
| Deleting a shop left its people's mail and its receipt photos' bytes behind                                                  | Senior check: migration 0009 removes the mail; the delete route removes the files after the deletion commits.                                                                                                       |
| The customer's copy of a quote could be deleted and written again, and a turned-off link turned back on or made to end later | Migration 0010: no role may change or delete the copy except with the whole shop, the app's role lost delete on it, and a link stays off and its end only moves sooner.                                             |
| Sign-in codes had no daily cap per address                                                                                   | Migration 0011: an address with 20 wrong tries in the last 24 hours gets no new code until a day after them, about 24 guesses a day at most in place of 600. Asking often or mistyping a few times is never capped. |
| The mail outbox was never emptied, and the export said it did not exist for a real shop                                      | Migration 0012: writing any mail first deletes every message more than 30 days old. The export now says the mail belongs to each person and is kept 30 days. The 30 days are yours to change.                       |
| The settings accepted the test hooks with `NODE_ENV=production` on the in-process database, with no secret or address        | The app now refuses to start with `BB_TEST_HOOKS=1` or `RATE_LIMIT_SCALE` above 1 unless `APP_URL` is 127.0.0.1 or localhost, and production always needs `SESSION_SECRET` and `APP_URL`.                           |
| A quote whose job was later cancelled still counted as won, at full price, on Your numbers                                   | Such a quote now counts as cancelled (not won, not lost, outside the win rate) on Your numbers, the sources, the lost reasons and the customer's history, from one rule in the code.                                |
