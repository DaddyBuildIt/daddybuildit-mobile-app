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
- [ ] 9. Close-out, suggestions and change orders
  - [x] 9a. Close out a job (quoted against actual, what each hour really
        paid) and the suggestions it gives for the next quote
  - [ ] 9b. Change orders: a change to a running job, priced as a new version
        of the job's own quote. And suggestions that hold: a lesson is judged
        against the maker's own estimate before any lesson was applied, so a
        lesson in use is not offered for removal
- [x] 10. Export, delete account, events, audit log
- [ ] 11. Hardening: security headers, rate limits, accessibility, full phone-size run of the core loop
- [ ] 12. Final check by a senior reviewer, and the list of what waits for the owner
- [ ] 13. What the numbers tell the maker. The owner said on 2026-12-05 that
      the app must be "much more complete and excellent" in how data is
      collected, processed and made valuable. Plain arithmetic over the shop's
      own records, worked in `packages/engine`. No AI, nothing pooled across shops
  - [x] 13a. Shop numbers: what an hour really paid over time and by kind of
        work, the stage that runs over, how quotes end (won, lost, waiting),
        work booked ahead, and the shop rate checked against the hours really
        logged. Read only, from data the app already holds
  - [ ] 13b. The same facts where the work happens: "jobs like this" in the
        quote builder, quotes to follow up, a customer's history, this week
        on Today
  - [ ] 13c. A few new facts collected with one tap (a new migration): when a
        customer opened a quote, why a quote was lost, why a job ran over,
        where a customer came from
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
- The sign-in code sits in plain text in the mail outbox. That must change
  when a real email sender is wired.
- Rate limits are counted in memory, per server process. They need a shared
  store before the app runs on more than one server.
- Old idempotency keys are never removed.
- A wrong sign-in code says how many tries are left only when a live code
  exists, which reveals that a code was asked for in the last 10 minutes.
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
  Still open from that work: a person's unsent time entries stay on the phone
  under their own id after they sign out (removing them would lose unsent
  work), and the jobs kept for the timer page refresh only on load, when the
  signal returns or when the app comes to the front.
- Suggestions can undo themselves. A suggestion is the middle value of
  actual time over quoted time across the closed jobs of a kind of work. Once
  a lesson is in use, later quotes already include it, so those jobs come out
  near 1.0 and in time the app would offer to take the lesson away again. The
  comparison has to be against the maker's own estimate before the lesson
  (each quote records which lessons were applied). To fix with change orders,
  in slice 9b, with a senior check because it steers prices.
- A closed job that had no time logged stores 0 for what each hour paid,
  because the column cannot be empty; the screens say "No time was logged".
- Receipt photos: nothing limits how many photos a signed-in person can add
  (each up to 8 MB), and a photo added but never attached to an expense stays
  until someone removes it. Before going live: a cap for each shop and a
  clean-up of photos no expense uses.
- The content policy still allows inline scripts.
- `packages/db/src/migrate.ts` finds its folder in a way the web build cannot
  bundle; a small build-time loader in `apps/web/scripts` works around it.
