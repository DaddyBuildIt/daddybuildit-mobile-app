# Build plan and status

The owner said on 2026-12-05: no test first, build the app, and do not stop
until it exists. This file is the checklist. Tick a slice only when its checks
pass from the repository root.

## Finish line for this build

The core loop in `docs/ARCHITECTURE.md` works end to end on this machine with
made-up data, proven by tests at phone size, and the owner has a working
version on his phone. Going live (hosting, a hosted database, real email, a
web address, Stripe) needs his yes, because each costs money or an account.

## Slices

- [x] 0. Foundation: workspace, rules, design
- [x] 1. `packages/engine`: the pricing engine and its worked examples
- [x] 2. `packages/db`: migrations, row security, access layer, tests
- [x] 3. `apps/web` shell: Next.js, look and feel, checks, phone-size browser tests
- [x] 4. Phone prototype: the core loop for one shop, published as a private artifact
- [x] 5. Sign-in (emailed one-time code), shops and members, request context
- [x] 6. Shop rate, kinds of job, customers
- [x] 7. Quotes: builder, versions, send, the customer's page, approval
- [x] 8. Jobs: timer with no signal, time entries, expenses, deposit marked
      (change orders moved to slice 9b)
  - [x] 8a. On the phone: the outbox that saves with no signal and sends once,
        the running timer, the "waiting to send" note, receipt file storage
        (`apps/web/src/lib/offline/README.md` holds the contract for the routes)
  - [x] 8b. The job routes and screens that use them: start a job from an
        approved quote, the timer and time by hand, fixing an entry, expenses
        with receipt photos, the deposit marked by hand, and the job's state
  - [x] 8c. A timer page that opens with no signal (service worker)
- [x] 9. Close-out, suggestions and change orders
  - [x] 9a. Close out a job (quoted against actual, what each hour really
        paid) and the suggestions it gives for the next quote
  - [x] 9b. Change orders: a change to a running job, priced as a new version
        of the job's own quote. And suggestions that hold: a lesson is judged
        against the maker's own estimate before any lesson was applied, so a
        lesson in use is not offered for removal
- [x] 10. Export, delete account, events, audit log
- [x] 11. Hardening: security headers, rate limits, accessibility, full phone-size run of the core loop
  - [x] 11a. Security: a fresh nonce on every page and nothing inline, one
        answer for a sign-in code that does not work, a rate-limit store that
        can be swapped, no sign-in code kept on a real database
  - [x] 11b. Phone housekeeping: sign-out with unsent time, fresher kept
        jobs, a cap on receipt photos, old idempotency keys removed
  - [x] 11c. Accessibility pass over the newest screens and one browser run
        of the whole core loop at phone size, from a new shop to a closed job.
        Done on Chromium. Still owed: the WebKit run and a person using a
        screen reader on a real phone (docs/GO-LIVE.md test 8)
- [x] 12. Final check by a senior reviewer, and the list of what waits for the owner.
      Done 2026-12-05. Everything it asked for is fixed (migrations 0009 to
      0012, the shared phone and the timer); the owner's list is
      docs/GO-LIVE.md
- [ ] 13. What the numbers tell the maker. The owner said on 2026-12-05 that
      the app must be "much more complete and excellent" in how data is
      collected, processed and made valuable. Plain arithmetic over the shop's
      own records, worked in `packages/engine`. No AI, nothing pooled across shops
  - [x] 13a. Shop numbers: what an hour really paid over time and by kind of
        work, the stage that runs over, how quotes end (won, lost, waiting),
        work booked ahead, and the shop rate checked against the hours really
        logged. Read only, from data the app already holds
  - [x] 13b. The same facts where the work happens: this week on Today,
        quotes to follow up, a customer's history, the numbers screen in the
        phone version, "jobs like this" in the quote builder, a warning when
        a stage reaches 80 percent of its quoted time, and a nudge for a
        change to a job that has waited more than 5 days
  - [x] 13c. A few new facts collected with one tap (migration 0008): when a
        customer opened a quote, why a quote was lost, why a job ran over,
        where a customer came from. The database, the API, the numbers that
        come from them, the screens that ask for and show them in the app,
        and the phone version (all but "opened", which needs a server)
- [ ] 14. Plans and paying for the app. Proposed, not decided: free until a
      shop has closed 3 jobs, then one monthly plan. Waits for the owner's
      price and his yes to Stripe
  - [x] 14a. The free limit, built as settings and switched off: the Plan
        screen, where a shop stands against the free jobs, and the refusal a
        shop would get at the limit. Nothing is limited and nothing is
        charged until the owner turns it on
  - [ ] 14b. Paying, in Stripe test mode first. Waits for the owner's price
        and his yes
- [ ] 15. PARKED by the owner on 2026-12-05 ("NO keep the mobile app"): the
      website front door. Not started, and not to be started unless he asks.
      The mobile app is the product. The idea, kept for the record: the app
      stays the back of the shop (hours and receipts are logged in the
      workshop, which a website cannot see), and a quote request on the
      maker's own site could feed it
  - [ ] 15a. Quote requests: a request page for each shop and a button any
        website can embed with one line. A request lands in the app and
        becomes a draft quote. Needs a migration and a public route, so it
        follows the change-order database work
  - [ ] 15b. A price range on the request page, worked from the shop's own
        closed jobs of that kind, switched on by the maker for each kind of
        work
  - [ ] 15c. The API written down for other software (a description of
        `/api/v1`), and access keys a maker can make and revoke
  - [ ] 15d. A connector (MCP) so a maker's own AI assistant can read their
        numbers and draft a quote, at the maker's choice. Not an AI feature
        inside the product
  - Store listings (Shopify, WordPress and the like) need accounts and a
    review by each store, so they wait for the owner's yes

## Notes

- Checks run on this machine. GitHub Actions minutes are kept for the shop.
- Each slice lands after the main chat has merged it and run every check again
  on this machine.
- Browser tests: run `npm run test:e2e` from the root (trace is already off in
  the configs; `-- --trace off` from the root is swallowed by npm). If port
  3200 is taken, set `BB_E2E_PORT`.

## Still to settle before going live (found while building)

- Done 2026-12-05: the database tests and the web app's route tests pass on a
  real Postgres 16.15 server on this machine (84 and 184, all that apply),
  with a production-style login and 90 requests at once
  (`npm run test:pg`; `packages/db/README.md`, "Running the tests on a real
  Postgres server"). The same run as a limited administrator, the kind a
  hosted database gives, found that the first migration needed a superuser;
  the migration runner now handles that and both ways pass. Still owed: a
  first run on the hosted database itself once the owner picks one.
- Done in part 2026-12-05: on a real database the mail outbox stores
  `[not kept]` in place of the sign-in code; only the in-process database on
  this machine keeps it (the browser tests read it there). Still owed: a real
  email sender, so no code is stored anywhere.
- Rate limits are counted in memory, per server process. The store is now
  picked by `RATE_LIMIT_STORE` and any new store must pass the same contract
  tests; only `memory` exists. A shared store is still owed before the app
  runs on more than one server.
- Done 2026-12-05: idempotency keys older than 5 days are removed, 25 at a
  time, as requests come in. Still owed: an index on their age (the next
  migration).
- Done 2026-12-05: a sign-in code that does not work gets one answer (400
  `wrong_code`, one message, no tries-left count) whether it is wrong, run
  out, locked or never asked for. Still owed: the database does a little less
  work when no code exists, which a careful stopwatch could tell apart (the
  next migration makes the work the same).
- The browser tests run in Chromium only. An iPhone (WebKit) run is still owed.
- Done 2026-12-05 (migration 0006): a customer approving at the same moment
  the maker changes the quote. The database's approve function now takes the
  same lock on the quote that the maker's changes take, and refuses a version
  that has been replaced or a quote that is no longer open. Proven with two
  connections at the same moment on a real Postgres server.
- Done 2026-12-05 (migration 0006 and the customer's page): times on the
  customer's page are shown in the shop's own time zone, with the zone named,
  wherever the customer is.
- Done 2026-12-05 (migration 0006 and the quote form): waste is 0 to 1000
  percent in the pricing engine, the quote form, the API and the database.
- The customer's link has its token in the web address, so the host's request
  logs will hold it. When hosting is chosen, keep `/q/` paths out of logs or
  treat those logs as private.
- Done 2026-12-05 (slice 8c): the app opens with no signal on a small timer
  page, kept on the phone by a service worker that keeps nothing personal.
  Done 2026-12-05 from that work: signing out with unsent time entries now
  asks first (stay signed in, or delete them and sign out), and the jobs kept
  for the timer page refresh after any change to a job, not only on load.
- Done 2026-12-05 (slice 9b): suggestions hold. A lesson is judged against
  the maker's own estimate from before any lesson (each quote now keeps the
  minutes as typed), so a lesson in use is not offered for removal. Known
  gap: an undecided older suggestion stays listed when that stage is later
  judged close enough.
- A closed job that had no time logged stores 0 for what each hour paid,
  because the column cannot be empty; the screens say "No time was logged".
- Done 2026-12-05: a job holds at most 30 receipt photos, and a photo no
  expense uses is removed once it is 24 hours old. Still owed: the count is
  worked from the job's expenses plus the shop's unused photos, because a
  photo does not record its job until it is attached (the next migration adds
  that).
- Done 2026-12-05: the content policy allows no inline script or style.
  Every page gets a fresh nonce, so every page is now made for each request
  (nothing is served from a ready-made copy). That is a hosting cost to watch
  when a host is chosen.
- `packages/db/src/migrate.ts` finds its folder in a way the web build cannot
  bundle; a small build-time loader in `apps/web/scripts` works around it.
- Done 2026-12-05: after sign-out the timer page was now and then not kept on
  the phone again until the next visit (one failure in a full browser run).
  The worker now takes a forget and a refresh in turn, and the page no longer
  deletes the copies beside it.
- One browser test of the offline timer ("sends exactly once when the signal
  returns") failed about 1 run in 15 on a busy machine: one saved entry was
  sent and the other still showed as waiting after 10 seconds. A fault that
  fits was found and fixed on 2026-12-05: a page told "another page is
  sending" gave up instead of looking again, and now looks again after 1
  second. The browser failure itself was never reproduced, so watch this
  test; if it fails again, look at the other page's send.
- One unit test of the offline hooks ("sends what is waiting when the screen
  opens") checks that sending has ended right after the waiting count drops
  to 0, which can be a moment early on a busy machine. To fix in the test's
  wait, not by loosening what it proves.
- Done 2026-12-05: a change to a job that has waited on the customer for
  more than 5 days is now a follow-up of its own, on Today and the numbers
  screen.
- The maker opening their own quote link counts as the customer opening it.
- The "opened" note shows per quote on the numbers screen only. Today's
  strip shows counts and lists no quote, so it has no such note.
- The "opened" line on a quote still shows when every link has been turned
  off.
- A receipt photo from before migration 0008 has no job on it, so it counts
  toward a job's photo limit only once it is attached to an expense.
- Done 2026-12-05: the phone version can mark a quote lost, so its numbers
  screen shows the lost count and the win rate.
- The phone version has no customer list, only the customer written on each
  quote, so "where did they come from" is kept on the quote there.
- `server/jobs/store.ts` and `server/jobs/change-orders.ts` import each
  other. It works; untangle it when either next changes.
- Every error under a field is now read out the moment it shows. A form with
  several errors at once reads each one. If that is too much on a real screen
  reader, read out only the errors that appear after a press of the button.
- Focus moves and announcements on the newest screens are proven by tests
  only. Nobody has used them with a real screen reader yet.
- "Clear my choice" does not say what it clears. Fine while a screen has one;
  if two ever share a screen, give each a longer name and update its tests.
- Owner's call, default chosen 2026-12-05: a quote whose job was cancelled
  counts as cancelled on the numbers (not won, not lost, outside the win
  rate). Counting it as won or as lost is a one-line change
  (`quoteOutcomeSql`).
- Owner's call, default chosen 2026-12-05: mail records are kept 30 days.
  They are cleared when the next mail is written, so a copy nobody uses keeps
  its old mail until then.
- The daily cap on wrong sign-in tries (20 for an address in 24 hours) means
  someone who knows an address and keeps guessing can keep it from getting a
  new code, with about 24 calls a day. That was possible before with about 120. Before a public release, weigh a check that a person is asking.
- The quote list still shows a quote whose job was cancelled as approved,
  which is true of the quote. The numbers no longer count it as won.
- Done 2026-12-05 (migration 0013): the customer's page shows the Approve
  form only when approving would work, by the database's own rule, and says
  "The shop marked this quote as approved" when the maker approved it by
  hand. A hand-approved quote that can still be approved keeps the form, so
  the customer's own approval can be added.
- The timer page now waits for the server to say who is signed in before it
  sends anything: 4 seconds with no answer counts as no signal, and it asks
  again every 30 seconds. With no signal it trusts the last person signed in
  on the phone for showing and saving, and sends only as that person. Watch
  how the wait feels on a real phone with a weak signal.
- Seen once on 2026-12-05 in a full run (phone-small): the browser test "send,
  copy the link ..." (`sending.spec.ts`) failed because the browser cancelled
  its own icon download when the test left a page. The test now waits for each
  page to finish loading before the maker leaves it; what counts as a problem
  is unchanged. Watch it.
