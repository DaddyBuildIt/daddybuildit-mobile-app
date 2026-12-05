# Architecture

The full reasoning is in `docs/ENGINEERING-PLAN.txt` (a copy of the Engineering
plan tab of the master plan). This file is the short, binding version for
builders. Where the two differ, this file wins and `docs/DECISIONS.md` says why.

## What the product does (version one)

"Tell me, before I say yes, what this job has to cost. Tell me, when it is
done, what it really paid. Then fix my next quote."

The core loop, in order:

1. **Shop rate.** The maker enters overhead, the pay they want and their
   billable hours. The app shows their true hourly shop rate.
2. **Quote.** Materials (with waste), hours by stage, extras and a margin give
   a price. Every number can show its working. Margin and markup are both
   shown.
3. **Send and approve.** The quote is frozen as a version and shared by a
   private link. The customer sees a cleaned copy (no costs, hours or margin)
   and approves by typing their name.
4. **Job.** An approved quote becomes a job. The maker logs time by stage with
   a phone timer that works with no signal, adds expenses and receipts, and
   marks the deposit received (paid through the maker's own payment link).
5. **Close-out.** Quoted against actual, by stage, to the cent. Profit per
   hour.
6. **Fix the next quote.** For a kind of job with at least three closed jobs,
   the app suggests a multiplier per stage. The maker accepts, edits or
   dismisses it. A suggestion never changes a price by itself.
7. **Your data is yours.** Export everything. Delete the account.

Not in version one: payment processing, a marketplace, AI features, QuickBooks
or other outside links, the App Store app.

## Layout

```
package.json            npm workspaces root (packages/*, apps/*)
packages/engine         the pricing engine: pure TypeScript, no dependencies
packages/db             SQL migrations, the database access layer, row-security tests
apps/web                the Next.js app: maker screens, /api/v1, the customer quote page
prototype               the phone prototype published as a private artifact
docs                    this file, DECISIONS.md, BUILD-PLAN.md, the engineering plan
```

Node 22. TypeScript strict everywhere. ESM. Vitest for unit tests, Playwright
for browser tests at phone size. Prettier and ESLint from the root.

## packages/engine (the money math)

One small library does all the math. It reads no database, calls no service and
has no dependencies, so the same inputs always give the same cents. The screens
use it for live numbers; the server recomputes every quote with the same code
and rejects a total that does not match.

Rules:

- Money is integer cents. Never a float amount of money in or out.
- Rounding happens once, at each line total, half up. Rounding a final price to
  the nearest dollar or five dollars is a separate, visible last step.
- Formulas:
  - shop rate = (yearly overhead + pay wanted + helper wages) / billable hours a year
  - material line = quantity x unit cost x (1 + waste percent / 100)
  - labour line = minutes / 60 x shop rate
  - job cost = materials + labour + extras
  - price = job cost / (1 - margin percent / 100); margin is at least 0 and under 100
  - markup percent = profit / cost; margin percent = profit / price
  - gap = actual minus quoted, by stage, for minutes and for materials
  - profit per hour = (price - actual materials - actual extras) / actual hours
  - suggestion: for one kind of job with at least three closed jobs, the median
    of (actual minutes / quoted minutes) per stage, clamped to set limits,
    returned with the ids of the jobs behind it. A job counts toward a stage
    only when it quoted that stage and logged time on it; a job with no time
    logged on a stage is left out of that stage and listed as left out
- Units are explicit (each, board foot, square foot, linear foot, hour,
  minute). Conversions live in one table.
- Every result carries its working: an ordered list of plain steps
  (label, formula in words and numbers, value) so any number can be explained.
- `ENGINE_VERSION` is exported and stored with every quote version.
- Stages are plain string keys chosen by the shop (for example design, milling,
  joinery, sanding, finish, install). The engine never hard-codes them.
- Worked examples that must hold (from the owner's preview):
  - Overhead $1,100 a month, pay $55,000 a year, no helper wages, 48 weeks x 40
    hours x 50% billable = 960 hours: shop rate $71.04 an hour (overhead $13.75,
    pay $57.29).
  - Cost $600 at 30% markup: price $780.00, profit $180.00, margin 23.1%.
  - A finished job: price $1,850, materials $420, other costs $90, card fee 3%,
    28 hours: $32.13 an hour left over.

The engine's public API is documented in `packages/engine/README.md`. Other
packages import only from the package root.

## packages/db (Postgres, with the rules in the database)

Plain Postgres 16, so it can run on Supabase later or anywhere else. Local
development and tests use PGlite (Postgres compiled to run in-process: no
server, no Docker, no network). Production uses the `pg` driver. Both sit
behind one small interface (`Db`: `query`, `tx`).

- All tables live in the `app` schema. Tables change only through numbered SQL
  files in `packages/db/migrations`. Never edit a migration that has been
  merged; add a new one.
- **Every table carries `org_id` (the shop) and has row security enabled and
  forced.** Links between tables include `org_id` (composite foreign keys), so
  a row can never point at another shop's row.
- The app never connects with a role that can bypass row security. Each
  signed-in request runs in one transaction that sets the current user
  (`set_config('app.user_id', ..., true)`) and switches to the restricted role
  (`set local role bb_app`). Policies decide by membership of the row's shop.
- The customer's quote page uses its own role (`bb_public`) that can do only
  two things, both through functions: read one cleaned quote by the
  fingerprint of its link, and approve it.
- Sign-in data (users, one-time codes, sessions) is reached only through narrow
  functions, never by open table access.
- Money columns are `bigint` cents. Times are `timestamptz`; each shop stores
  its time zone. Ids are UUIDs. No internal id ever appears in a public link.
- A quote version cannot be changed once sent: the database refuses the update.
  Each version stores a fingerprint (SHA-256) of its contents and the engine
  version that produced it.
- Every table and column has a comment saying what it holds and whether it is
  personal data.
- Creating things is idempotent: calls carry a one-time key stored per shop.

Tests that must pass on every change: the schema builds from nothing; no table
in `app` is without row security; for every table, shop A cannot read, change,
delete or link to a row of shop B; the public role can read one cleaned quote
by its link and nothing else; a sent quote version cannot be altered and its
fingerprint still matches.

The final table list and columns are in `packages/db/README.md`.

## apps/web (Next.js, App Router)

- Maker screens under `/app/...` are phone-first client screens that talk to
  `/api/v1/...`. The customer's quote page is `/q/[token]`, rendered on the
  server so it loads fast on a phone.
- **Sign-in is an emailed one-time code.** No passwords. Codes and session
  tokens are stored only as hashes. Sessions are httpOnly, Secure, SameSite=Lax
  cookies. Email goes through an adapter: in development and tests it writes to
  an outbox the tests can read; a real sender is wired later, on the owner's
  word.
- **API rules.** Every request is checked for who is asking; the shop comes
  from that person's membership on the server, never from what the client
  claims. Every input is parsed with a Zod schema before use. Calls that create
  something accept an `Idempotency-Key`. Requests are rate limited per person
  and per shop. Errors return `{ error: { code, message } }` with plain
  messages. The API is versioned (`/api/v1`).
- **The server is the judge of money.** It recomputes every quote with
  `packages/engine` and refuses a total that does not match.
- **Working with no signal.** Starting or stopping a timer and adding a time
  entry are saved on the phone (IndexedDB) with their own id and sent once when
  the signal returns; the idempotency key stops duplicates. Time entries are
  only ever added, never merged. Building or sending a quote needs the server.
  Opening the app with no signal lands on `/timer`, a page with no personal
  data that a small hand-written service worker keeps on the phone, with the
  running timer, the waiting entries and the short list of jobs saved on the
  phone for the signed-in person. The worker keeps only that page, its hashed
  files, the manifest and the icons, and never an API answer, an `/app` page or
  a customer's page.
- **Files** (receipt photos) go through a storage adapter: local disk in
  development, private object storage later.
- **Events.** Usage is recorded in the app's own `events` table: a name, the
  shop, a time and a few plain fields. Never a customer's name, an email or
  free text. No outside tracker.
- Security headers and a strict content policy are on from the start.

## Look and feel

Phone first. Large touch targets (48px), big readable numbers, one main action
per screen, a bottom tab bar (Today, Quotes, Jobs, More). Warm, plain and calm:
the palette, type and components of the owner's approved calculator preview
(`prototype/reference/preview-template.html`). Works at twice the text size,
in light and dark, and passes automated accessibility checks. Every screen
holds up at 320px wide with no sideways scroll.

## Testing

- `packages/engine`: worked examples with known answers, plus checks that hold
  for any input (lines add up to the total, same input gives same output, price
  is never below cost at a positive margin).
- `packages/db`: the row-security and schema tests above, on PGlite.
- `apps/web`: unit tests for server logic; Playwright at phone size for the
  core loop end to end, against a throwaway PGlite database with made-up data.
- No test talks to a real outside service.

## Shop numbers (slice 13a)

Shop numbers turn the records a shop already keeps (close-outs, quotes, jobs and time entries) into answers: what an hour really paid, where the hours go, how quotes end, what is booked, and whether the shop rate fits the hours really logged. They are read only. There is no new table, column or migration.

The math lives in `packages/engine`: `insights.ts` (closed jobs), `insights-quotes.ts`, `insights-booked.ts`, `insights-rate.ts` and `insights-bars.ts` (bar widths). They are pure, take the figures the server read, and round the way `computeCloseout` does, so a single job agrees with its close-out screen to the cent. Totals over many jobs are sums first, then one division. `ENGINE_VERSION` and the older functions did not change.

The server reads rows in `apps/web/src/server/numbers/`, inside the signed-in shop's own transaction, so row security keeps one shop's numbers from another's. `GET /api/v1/numbers?period=90d|year|all` sends the four sections. The screen is `/app/more/numbers`, reached from More and Today. Screens only compare numbers the engine gave and name them. The choices are in `docs/DECISIONS.md`.

Slice 13b, first half, puts the numbers where the work happens, still read only with no migration: a "This week" strip on Today (`GET /api/v1/numbers/today`, `computeThisWeek` in `insights-today.ts`), a list of quotes to follow up (`computeFollowUps`, sent more than 5 whole days ago with no answer) under "How quotes end", a customer's history (`/app/more/customers/[id]`, `GET /api/v1/customers/[id]/history`, `computeCustomerHistory` in `insights-customer.ts`) and a separate line for the money still to come on jobs that are done but not closed out (`computeWorkBooked`).

Slice 13c adds four optional one-tap facts in migration 0008, each a short code from a fixed list the database checks: when the customer opened a quote (kept on the link by the customer's page function, so `bb_public` gains no reach), why a quote was lost (declined only), why a job ran over (frozen with the close-out) and where a customer came from. `insights-reasons.ts` counts them (`computeLostReasons`, `computeOverReasons`, `computeWinsBySource`) and `GET /api/v1/numbers` sends the three breakdowns. The same migration gives receipt photos a `job_id` for the 30-photo cap, indexes `idempotency_keys` by shop and time, and makes `auth_verify_code` take the same steps whether or not a code is waiting. Server side only; no screen shows them yet.

## What waits for the owner

A separate repository, hosting, a hosted database, a real email sender, a web
address, Stripe for subscriptions, and the lawyer's questions in the
engineering plan. Code for these sits behind adapters so turning each on is a
setting, not a rewrite.
