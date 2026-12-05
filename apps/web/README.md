# @benchbook/web

The Next.js app: maker screens under `/app`, the API under `/api/v1`, sign-in,
and the customer's quote page (`/q/<token>`). Run everything from the repository
root (`npm run dev -w @benchbook/web` for a local server on port 3200).

This page is for builders. Follow it as written.

## Where things are

| Path                       | What it is                                                                       |
| -------------------------- | -------------------------------------------------------------------------------- |
| `src/server/api.ts`        | `api.get/post/put/patch/delete`, `ApiError`, `Reply`, `created`. Every route.    |
| `src/server/context.ts`    | `getSession`, `requireUser`, `requireShop` (pages); `resolveUser`, `resolveShop` |
| `src/server/auth.ts`       | Sign-in by emailed code (the auth routes use it; you should not need it)         |
| `src/server/config.ts`     | `getConfig()`: the settings, checked at start. Names are in `/.env.example`      |
| `src/server/db.ts`         | `getDb()`: one connection per process. Do not query it from a route              |
| `src/server/email.ts`      | `sendEmail({ to, subject, text, kind })`                                         |
| `src/server/rate-limit.ts` | The limits (`RULES`) and the limiter. Routes never pick their own                |
| `src/lib/api-client.ts`    | `apiGet`, `apiPost` for screens: JSON in, `{ ok, data }` or `{ ok, error }` out  |
| `src/lib/safe-next.ts`     | `safeNext(path)`: the only way to turn a client value into a redirect            |
| `src/ui`                   | The UI kit, imported as `@/ui`                                                   |

Everything in `src/server` starts with `import "server-only"`, so a screen
that imports it by mistake fails the build.

## Adding an API route

A route is a schema and a function. The folder is the address:
`src/app/api/v1/customers/route.ts` is `/api/v1/customers`.

```ts
import { z } from "zod";
import { api, created } from "@/server/api";

export const dynamic = "force-dynamic";

const NewCustomer = z.object({
  name: z.string().trim().min(1, { error: "Type the customer's name." }).max(120),
  email: z.email({ error: "That does not look like an email address." }).optional(),
});

/** POST /api/v1/customers { name, email? } */
export const POST = api.post({
  auth: "shop", // signed in, with a shop
  body: NewCustomer, // parsed before the handler runs
  idempotency: "optional", // anything that creates something takes an Idempotency-Key
  handler: async ({ body, shop, run }) => {
    const customer = await run(async (tx) => {
      const r = await tx.query<{ id: string; name: string }>(
        "insert into app.customers (org_id, name, email) values ($1, $2, $3) returning id, name",
        [shop.id, body.name, body.email ?? null],
      );
      return r.rows[0]!;
    });
    return created({ customer }); // 201; return a plain object for 200
  },
});

/** GET /api/v1/customers?limit=20 */
export const GET = api.get({
  auth: "shop",
  query: z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }),
  handler: async ({ query, shop, run }) => {
    const r = await run((tx) =>
      tx.query("select id, name from app.customers where org_id = $1 order by name limit $2", [
        shop.id,
        query.limit,
      ]),
    );
    return { customers: r.rows };
  },
});
```

For a folder such as `customers/[id]/route.ts`, add
`params: z.object({ id: z.uuid() })` and read `params.id`.

What the wrapper has already done when your handler runs:

1. Checked the method (a mismatch is 405).
2. For POST, PUT, PATCH and DELETE: refused cross-site requests (403) and
   anything that is not JSON (415). Screens use `apiPost`, which sends JSON.
3. Found the signed-in person and their shop (401 signed out, 409 no shop).
4. Applied the rate limits (429 with Retry-After).
   A call that says whose it is (`X-Benchbook-Person`, `X-Benchbook-Shop`,
   from `src/lib/written-by.ts`; the phone's outbox and the kept-jobs refresh
   send them) and names someone other than the signed-in person, or another
   shop, is refused here with 409 `other_person`, before the body is read and
   before an Idempotency-Key is replayed. A call without them is not checked.
5. Read the body within 16 KB (413 if larger; `maxBodyBytes` to change it)
   and parsed body, query and params with your schemas (400 with a plain
   message per field).
6. With `idempotency`, made sure the call runs once per `Idempotency-Key`:
   a repeat gets the first answer back, the same key with another body gets 409. `"required"` refuses a call with no key: use it for anything the
   phone resends after losing signal. Each time a new key is stored, up to
   `IDEMPOTENCY_KEYS_PER_SWEEP` (25) of the shop's keys older than
   `IDEMPOTENCY_KEEP_DAYS` (5) are deleted in the same transaction.

Every answer is JSON with `Cache-Control: no-store`, except a file to save
(next section).

### An answer that holds a secret shown once

Return `new Reply(status, body, headers, replayBody)`. On an idempotent route
the wrapper answers with `body` the first time but stores `replayBody`, so a
repeat with the same Idempotency-Key gets `replayBody` and the secret never
reaches the database. Sending a quote and making a link use it: the repeat
gets `link.url: null`.

### Answering with a file

Return a `FileReply(filename, contentType, text)` instead of an object and the
wrapper answers with the text as a download: `Content-Disposition: attachment`,
`Cache-Control: no-store`, and the same checks as any route (signed in, same
site, JSON in, rate limits). The file name may hold only letters, digits and
`. _ -` (anything else throws), so it can never break the header. Do not use
`idempotency` with it: a file is never stored as a replayed answer. Screens
call it with `apiPostFile` and `saveBlob` from `src/lib/api-client.ts`. The
export (`src/app/api/v1/export/route.ts`) is the example.

`auth` is one of:

| `auth`   | Handler gets                                             | Use for                             |
| -------- | -------------------------------------------------------- | ----------------------------------- |
| `"shop"` | `user`, `shop` (`id`, `name`, `timeZone`), `role`, `run` | Almost everything                   |
| `"user"` | `user`, `token`                                          | Before a shop exists (`/shops`)     |
| `"none"` | `sessionToken`, `clientAddress`                          | Sign-in and the customer's approval |

## The shop and the database

- **The shop comes from the server.** Use `shop.id`. Never read a shop id,
  user id or role from the body, the query, a header or a cookie.
- **All database work goes through `run`.** `run(fn)` is one transaction as
  the signed-in person (role `bb_app`), so row security only shows their
  shop's rows. Use only the `tx` it gives you. Never call `getDb()` in a
  route.
- **Write `org_id = shop.id` on every insert, and filter reads by
  `org_id = shop.id`.** Row security already stops other shops; the filter
  keeps a route right when a person can belong to more than one shop.
- **Money math only from `@benchbook/engine`.** No route or screen adds,
  multiplies or rounds money itself. Money is whole cents everywhere.
- Sending a quote, making a job, time entries and suggestions: follow
  "Notes for other builders" in `packages/db/README.md`.

In pages and layouts (server components):

```ts
import { requireShop } from "@/server/context";

export default async function QuotesPage() {
  const { shop, run } = await requireShop(); // redirects to /sign-in or /welcome
  // ...
}
```

Every page under `/app` calls `requireShop()` itself, even if the layout
does too: a layout does not run again on every move between tabs.

## Errors

Throw `ApiError(status, code, message, fields?)`. The message is shown to the
maker, so write it in plain words, with no em or en dashes:

```ts
throw new ApiError(404, "not_found", "We could not find that quote.");
throw new ApiError(400, "invalid", "Pick a date in the future.", {
  startsOn: "Pick a date in the future.",
});
```

The answer is `{ "error": { "code", "message", "fields"? } }`. Database
errors are turned into plain messages for you (a sent quote is 409
`quote_sent`, another shop's row is 404 or 403, and so on). Anything
unexpected is a 500 with a calm message; only its name and database code
are logged. **Never log a sign-in code, a token or an email address**, and
never log a database error's message (it can hold values).

On a screen, show `error.fields[name]` next to its field (the `error` prop
of the UI kit's inputs) and `error.message` in a `Notice` otherwise.

## Recording an event

Usage counts (what people do, never who they are) go in `app.events` through
one helper, inside the same transaction as the change:

```ts
import { recordEvent } from "@/server/events";

await run(async (tx) => {
  // ...the insert or update...
  await recordEvent(tx, shop.id, "job_type_created", { stage_count: body.stages.length });
});
```

- Event names are a fixed list, `EVENT_NAMES` in `src/server/events.ts`. Add
  yours there (lower case, words joined by `_`). Today:
  `shop_rate_saved`, `job_type_created`, `job_type_archived`, `customer_created`,
  `quote_created`, `quote_deleted`, `export_made`.
- Props are a few plain values: numbers, true or false, or short codes such as
  `"1.0.1"` (letters, digits and `_ . : -` only, at most 64 characters, at most
  16 props, keys like `stage_count`). **Never a name, an email, a note or any
  text a person typed.** The database refuses what does not fit, and the helper
  checks the same rules first so a mistake fails in a test.
- Because it uses the caller's `tx`, a failed change writes no event, and a
  repeat answered from an Idempotency-Key writes none either.

## Browser tests that need a signed-in person

Import `test` and `expect` from `tests/e2e/support.ts`, not from
`@playwright/test`. Each worker signs in once, through the real emailed-code
flow, as a `member` (with a shop) and a `newcomer` (no shop):

```ts
import { expect, test } from "./support";

test("the quotes list loads", async ({ page, as }) => {
  await as("member"); // or "newcomer", or "visitor" for signed out
  await page.goto("/app/quotes");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quotes");
});
```

- A test that signs out, or needs a fresh person, signs in on its own:
  `await signIn(page.request, uniqueEmail("label"), { shopName: "Demo Shop" })`.
- Posts from `page.request` need `headers: SAME_ORIGIN` (a browser adds
  Origin itself; Playwright's request does not).
- Add every new page to `ROUTES` with who can see it; the route, layout,
  text-size and accessibility checks then cover it.
- The server for the tests runs with `BB_TEST_HOOKS=1` (so codes can be read
  from the outbox), an empty database for each run, and rate limits raised
  for 127.0.0.1. If port 3200 is taken, set `BB_E2E_PORT`.

## The content policy and the other security headers

All of them are in `src/lib/security-headers.ts`.

- **Every page gets a fresh nonce.** `src/proxy.ts` runs before every page,
  makes a nonce, and puts the policy with it on the request (Next reads it
  there and marks its own scripts and styles) and on the answer (the browser
  enforces it). Scripts: `'self' 'nonce-...' 'strict-dynamic'`, so only marked
  scripts run, and the app's own files they load. Styles: `'self'
'nonce-...'`. No `'unsafe-inline'` anywhere in production.
- **So every page is rendered per request.** The root layout calls
  `connection()`. A page built ahead of time would have no nonce and its
  scripts would not run. Do not add `dynamic = "force-static"` or
  `generateStaticParams` to a page.
- **Answers that are not pages** (the API, `/_next/` files, `/sw.js`, the
  manifest and icons) get the policy from `next.config.ts`: no inline script
  or style at all.
- **Development** (`npm run dev`) adds `'unsafe-eval'` for scripts and
  `'unsafe-inline'` for styles, which the dev server needs. Scripts still need
  the nonce. Open the dev server at `http://localhost:3200`: Next refuses its
  own reload channel to `127.0.0.1` unless `allowedDevOrigins` says so.
- **What this means when you write a screen:** no inline `<script>`, no
  `onclick="..."`, no `<style>` of your own, and no `style` prop on anything
  the server renders (React writes it into the markup as `style="..."`, which
  the policy refuses). Use `globals.css` and class names. Changing
  `element.style` from code in the browser is fine.
- **Other headers on every answer:** `X-Frame-Options: DENY` with
  `frame-ancestors 'none'` (no site may frame the app), `X-Content-Type-Options:
nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, a
  `Permissions-Policy` that turns off camera, microphone, location, payment and
  other device features the app does not use (a receipt photo is a plain file
  picker, which still works), `Cross-Origin-Opener-Policy: same-origin`, and
  `Strict-Transport-Security: max-age=31536000; includeSubDomains`. Browsers
  ignore that last one over plain http, so it is harmless on this machine and
  in force once the app is on https. It has no `preload`: that is a promise to
  browser makers only the owner can make. Before hosting, check that the
  host's own domain setup does not need plain http on a subdomain.
- **The customer's page** (`/q/...`) and the public approve call also send
  `Referrer-Policy: no-referrer` (the page says it again in a meta tag),
  `X-Robots-Tag: noindex, nofollow` and `Cache-Control: no-store`.
- Tests: `tests/unit/security-headers.test.ts` (the policy, and that a
  production `next.config.ts` has no `unsafe-`), `tests/unit/server/proxy.test.ts`
  (a fresh nonce per page), and `tests/e2e/headers.spec.ts` against the
  production build (every header on the routes it matters for, every script
  marked with the answer's nonce, nothing refused on real pages, injected
  markup does not run, no Referer from a customer's page).

## Sign-in answers

A code that does not work gets one answer, whatever the reason: wrong, run
out, locked after 5 wrong tries, or an address that never asked for a code.
Same status (400), same body (`wrong_code` and `WRONG_CODE_MESSAGE` in
`src/server/auth.ts`), same headers, and one database call either way. The
lockout itself is unchanged: the database counts wrong tries and a locked code
fails even when it is right. Asking for a code already answered the same for
every address.

Timing: each answer is one call to the database function, with the same
hashing before it. A wrong code against a live code also updates the try
count in that call, so it does a little more work than a code for an address
with none. Making the two do exactly the same work needs a change to
`app.auth_verify_code`, which is a migration.

## Rate limits on more than one server

Limits are counted through `RateLimiter` in `src/server/rate-limit.ts`. The
store is picked by the setting `RATE_LIMIT_STORE`; today it can only be
`memory` (the default): counts kept in the server process. With one server
that is exact. With more than one, each server counts on its own, so a caller
gets up to the limit on every server, and a restart forgets every count.

Before the app runs on more than one server (or on a host that starts a fresh
process per request):

1. Write a shared store: a class that implements `RateLimiter` and keeps the
   counts where every server sees them. Postgres needs a new table and one
   function that adds one and reads the count in a single statement (a
   migration); Redis needs no table but is an outside service and a new
   dependency, which needs the owner's yes.
2. Add it to `STORES` in `rate-limit.ts` and its name to `RATE_LIMIT_STORE` in
   `src/server/config.ts`, and run `tests/unit/rate-limiter-contract.ts`
   against it (the in-memory store runs it in `rate-limit.test.ts`).
3. Decide what happens when the store cannot be reached. Suggested: refuse
   sign-in and the customer's approve call (fail closed), let signed-in calls
   through (fail open), and log that the store is down.
4. Set `RATE_LIMIT_STORE` on every server.

The proxy counts openings of the customer's page with the same limiter, so it
moves with it. Rate limits do not replace the database's own limits (5 codes
an hour per address, 5 tries per code, and since migration 0011 no new code
for an address with 20 wrong tries in the last 24 hours), which already hold
across servers.

## The mail outbox and sign-in codes

There is no real email sender yet. `src/server/email.ts` writes each message to
`app.email_outbox` through `app.outbox_add`, and nothing leaves the machine.

- A message may name a `secret` (the sign-in email names its code). The outbox
  keeps it only on this machine's in-process database (PGlite, no
  `DATABASE_URL`), where the outbox is how a developer or a browser test reads
  the code, and the code is dead after 10 minutes anyway. With a real
  database the outbox stores the message with `[not kept]` in place of the
  code, in the subject and the body. A code that is stored nowhere cannot leak
  from a backup or an export.
- The browser-test route `/api/v1/test/outbox` still reads codes, because it
  only ever works on the in-process database. The route tests read codes from
  the mail the sender was handed (`tests/unit/server/harness.ts`), which works
  on PGlite and on a real Postgres server alike.
- Outbox rows are kept 30 days. Since migration 0012 `app.outbox_add` deletes
  every message more than 30 days old each time it writes one, so nothing needs
  a job runner. Mail is left out of the data export (it belongs to each person,
  not the shop), and deleting a shop deletes the mail to the people it deletes
  (migration 0009).

When a real sender is wired (on the owner's word):

1. Send the message straight from the sender. Do not write the code to the
   outbox first; if the outbox stays as a record of what was sent, keep
   `outboxCopy(email, false)` there, never the code.
2. Do not log the message body or subject, and turn off any "store message
   content" setting of the email service.
3. Decide whether the code stays in the subject line, which shows on a locked
   phone's screen.
4. Keep `BB_TEST_HOOKS` off everywhere but this machine (the settings already
   refuse it with `DATABASE_URL`, and refuse it and `RATE_LIMIT_SCALE` above 1
   unless `APP_URL` is 127.0.0.1 or localhost; in production `APP_URL` and
   `SESSION_SECRET` are required even for the browser tests).

## Rules a route must never break

1. The shop, the person and their role come from the server, never from
   the request.
2. Parse every input with a Zod schema before using it (`body`, `query`,
   `params`). Never read `req` directly for input.
3. Database work only inside `run`, writing and filtering by `shop.id`.
4. Money math only from `@benchbook/engine`, in whole cents.
5. Creating something takes `idempotency`.
6. Messages in plain words. No codes, tokens or email addresses in logs.
7. Redirect targets from the client go through `safeNext`.

## Your data: export, delete, activity

- `POST /api/v1/export` builds one JSON file from `src/server/export-tables.ts`,
  the one list of what is exported (`INCLUDED`) and what is left out on purpose
  with its reason (`LEFT_OUT`, and `omit` for single columns). A unit test reads
  the database catalogue and fails when a table is in neither list, so **a new
  table needs a line in that file in the same change.** Columns are read from
  the catalogue at run time, so a new column is exported unless it is listed
  in `omit`.
- `POST /api/v1/shop/delete` (owners only) calls `app.delete_shop`. It uses
  `auth: "user"` because it must end the session with the raw token, then
  reads the shop and role itself with `resolveShop`. It reads the shop's
  `files.storage_path` values in the same transaction, and once the deletion
  has committed removes those files' bytes from the file store.
- `GET /api/v1/activity` pages `audit_log`. The app cannot write to that table
  (the database does, by trigger), so there is no helper for it.

## Sending a quote and the customer's page

The server side is `src/server/quotes/sending.ts` (send, links, new version,
settle by hand) and `src/server/public-quote.ts` (the customer's read and
approval, through `withPublic`).

| Route                                                 | Body                                                        | Answer                                                                                       |
| ----------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `POST /api/v1/quotes/[id]/send` (key required)        | `{ fingerprint }` (the one previewed)                       | 201 `{ quote, link: { url, expiresAt, shownNow } }`                                          |
| `GET /api/v1/quotes/[id]/links`                       |                                                             | `{ links: [{ versionNo, createdAt, expiresAt, revokedAt, state }] }`                         |
| `POST /api/v1/quotes/[id]/links` (key required)       | `{}`                                                        | 201 `{ link, links }`                                                                        |
| `DELETE /api/v1/quotes/[id]/links`                    | `{}`                                                        | `{ turnedOff, links }`                                                                       |
| `POST /api/v1/quotes/[id]/versions` (key required)    | `{}`                                                        | 201 `{ quote, linksTurnedOff }`                                                              |
| `POST /api/v1/quotes/[id]/close`                      | `{ outcome: approved, declined or cancelled, lostReason? }` | `{ quote, sent }`; 422 `lost_reason_not_declined` for a reason with any outcome but declined |
| `GET`, `PUT /api/v1/shop/quote-settings`              | `{ paymentLink, quoteValidDays }` (owners)                  | `{ settings }`                                                                               |
| `POST /api/v1/public/quotes/approve` (`auth: "none"`) | `{ token, fingerprint, typedName }`                         | 200 `{ status, approvedAt }`, 404 `link_not_active`, 409 `quote_changed`, 400 `invalid_name` |

Rules that must hold:

- **A link's token is never stored, logged, put in an event or in an error
  message.** Only `sha256Hex(token)` goes to the database. The full link is
  built from APP_URL with `linkUrl`, never from a request header.
- **Every link that does not work looks the same** to the customer: one page,
  status 404, one title. Check the shape with `isTokenShape` before any
  database call.
- The customer's page never looks at the session, so it is the same for
  anyone who opens it.
- A customer can never approve a replaced version: starting a new version,
  declining and cancelling turn the links off, and the database's approve
  function takes the same lock on the quote that `lockQuote` takes, then
  refuses a replaced version or a quote that is not open. Keep every change to
  a sent quote behind `lockQuote`, or that turn-taking is lost.
- The version of a dropped change to a job never counts: every "newest version"
  query uses `notDropped` (`src/server/quotes/live.ts`). A quote with a job is
  changed only through the job ("Changes to a job" above): `versions` and
  closing it as declined or cancelled answer 409 `has_job`.
- Times on the customer's page are in the shop's own time zone with the zone
  named (`shopTimeZone` from `readPublicQuote`), on the server and in the
  approve form alike, never the viewer's.
- Making a job (the next slice): an approved quote has status `approved`.
  If the customer approved, `approvals` has the row for the approved version
  (`quote_version_id`, typed name, time). If the maker marked it approved by
  hand, there is no approval row: use the newest sent version. Either way the
  job points at a sent version, which the database requires.

## Route tests on a real Postgres server

`tests/unit/server/harness.ts` uses PGlite by default. With `BB_TEST_PG_URL`
set (see `packages/db/README.md`, "Running the tests on a real Postgres
server"), `npm run test:pg` gives each test file its own database on that
server, and the routes run through a login that is only a member of the three
app roles, the way production will. The connection `startServer()` returns is
the administrator's, so tests can still set up and look at rows. Write route
tests so they pass both ways: reach the database through the routes, or
through that returned connection, never by assuming the app's own connection
may read tables.

## Files

Receipt photos go through a store, not straight to the disk. Nothing uses it
yet: the upload route and the `files` rows come with the job screens.

- `src/server/storage/file-store.ts`: the `FileStore` interface
  (`put(path, bytes, contentType)`, `get(path)`, `delete(path)`) and
  `getFileStore()`, which today returns the local-disk store. Tests swap it with
  `setFileStoreForTests`.
- `src/server/storage/local-disk.ts`: keeps files under `filesDir`, a folder next
  to the database folder (`.data/files` by default; `BB_FILES_DIR` sets another).
  Build paths only with `receiptPath(shopId, fileId, ext)`, which gives
  `shops/<shopId>/receipts/<fileId>.<ext>`. Every call refuses an absolute path,
  `..`, a backslash, a NUL, an empty part, or anything that resolves outside the
  root (`BadFilePath`). Writes go to a temporary name and are renamed into
  place. `delete` of a missing file is not an error. The content type is kept in
  a small `<file>.type` note beside the file.
- `src/server/storage/images.ts`: `sniffImage(bytes)` names a JPEG, PNG or WebP
  from the file's first bytes, or gives null. Never trust the type or name the
  phone sends. `MAX_RECEIPT_BYTES` is 8 MB; the upload route checks size first.
- The route that uploads must: check the size, call `sniffImage`, store with
  the sniffed `contentType` and `ext`, write the `files` row (`storage_path` is
  the relative path), and serve photos back only through a signed-in route that
  checks the shop, never from a public folder.

## Jobs

A job is made from an approved quote and holds the time, expenses, deposit and
state of the work. Closing out and changes to a job are below.

Routes (all need a signed-in shop member; another shop's job or file is 404):

- `POST /api/v1/jobs` `{quoteId}`, `GET /api/v1/jobs`, `GET /api/v1/jobs/[id]`.
- `POST /api/v1/jobs/[id]/time-entries`, the route the outbox sends to (see
  `src/lib/offline/README.md`), and `.../time-entries/[entryId]/replace` to fix
  one.
- `POST /api/v1/jobs/[id]/expenses`, `PATCH` and `DELETE .../expenses/[expenseId]`.
- `POST /api/v1/jobs/[id]/receipts` takes the raw image bytes (the `raw` option
  of `api`); `GET /api/v1/files/[id]` gives a photo back. A job holds at most
  `MAX_RECEIPT_PHOTOS_PER_JOB` (30) photos (409 `receipt_limit`), counted as the
  receipt files with this job's `job_id` plus any file attached to one of its
  expenses (a photo from before migration 0008 has no `job_id` and counts once
  attached). Each time a
  photo is added, photos no expense uses that are over 24 hours old are removed
  (row and bytes, up to 25), even when the answer is that the job is full. Both
  live in `src/server/storage/receipt-limits.ts`.
- `POST /api/v1/jobs/[id]/deposit` and `POST /api/v1/jobs/[id]/status`.
- `POST /api/v1/jobs/[id]/close-out`: see "Close-out and suggestions".
- `GET`, `POST /api/v1/jobs/[id]/change-orders` and
  `POST .../change-orders/[changeId]/drop`: see "Changes to a job".

Rules: money is whole cents and time whole minutes, added up in
`@benchbook/engine`, never in a route or screen. Time entries are never
changed; a fix adds a new entry and marks the old one replaced. Server code is
in `src/server/jobs/`, shared types and wording in `src/lib/jobs.ts`.

Screens: the Jobs tab (`/app/jobs`), the job screen (`/app/jobs/[id]`), and on
Today a running-timer card, "Start the job" buttons and an "In progress" list.

How the offline pieces are wired: the job screen's timer card uses `useTimer`
and the add-by-hand card uses `addManualEntry`, both writing to the outbox with
`timeEntriesPath(jobId)`. `useOutbox` sends them, and `SyncNote` says what is
waiting. `useWaitingEntries` lists the waiting items for this job so they show
in the entries and the stage totals, marked "waiting to send", and the screen
reloads the job when the outbox finishes. The timer card on Today (`TodayTimer`)
reads the same stored timer. The entry's `clientId` is its outbox item id and
its Idempotency-Key, so a resend never saves it twice.

## Changes to a job

The customer asked for more (or less) after saying yes. A change is a
`change_orders` row plus a new version of the job's own quote. Server code is in
`src/server/jobs/change-orders.ts`; shared types and wording in
`src/lib/change-orders.ts`; the database's side is migration 0007 (see "Changes to
a job" in packages/db/README.md).

| Route                                                                 | Body         | Answer                                                                                                                            |
| --------------------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/jobs/[id]/change-orders`                                 |              | `{ changeOrders: [{ id, state, versionNo, previousVersionNo, reason, earlierTotalCents, newTotalCents, differenceCents, ... }] }` |
| `POST /api/v1/jobs/[id]/change-orders` (key required)                 | `{ reason }` | 201 `{ job, changeOrder, quoteId }`; 409 `change_open`, `job_closed`, `job_cancelled`, `no_shop_rate`; 400 no reason; 404         |
| `POST /api/v1/jobs/[id]/change-orders/[changeId]/drop` (key required) | `{}`         | `{ job, dropped: { wasSent } }`; the same again for one already dropped; 409 `change_approved`; 404                               |

How it goes: "Start a change" on the job (the "Change this job" card) makes a
draft version copied from the job's version, repriced at today's shop rate,
and sets the quote to draft. The maker edits it in the quote builder (which
says it is a change, and why) and sends it with the usual preview and send
step; the customer's copy carries the reason and the total before. The
customer approves on their page, or the maker presses "They said yes in person".

Rules that must hold:

- **The job is measured against `jobs.quote_version_id`, and it moves only when
  the change is approved.** The database's approve function moves it in the same
  transaction as the customer's approval; `moveJobToChange` in `sending.ts` does
  the same for a by-hand approval. Only an open change moves, so it happens once.
  Time and expenses are logged as usual the whole time.
- **Quote first, then job.** Starting, dropping, close-out and cancelling take
  `lockQuote` and then `lockJob`, the order the approve function takes them.
- **One open change per job** (409 `change_open`), and none on a closed or
  cancelled job. Close-out and cancelling are refused while one is open: 409
  `change_open` (a draft) or `change_waiting` (sent). The database refuses both too
  (BB007).
- **Dropping.** A draft is deleted with its version. A sent one has its links
  turned off and stays on record as dropped. Either way the quote is approved
  again, on the job's version. A dropped version is never "the newest version"
  (`notDropped` in `src/server/quotes/live.ts`) and can never get a link (BB005) or
  be approved.
- **The deposit stays as it was.** The customer's page for a change shows the
  whole new quote, then what changed (`ChangeSummary` in `@/ui`), and no deposit.
- **A quote with a job is not declined, cancelled or changed from the quote**:
  409 `has_job`, with a message that points to Change this job.
- **Learning uses the version the job closes on.** Close-out reads the job's
  version, so its quoted minutes and the maker's own estimate are the changed ones.
- Events added (numbers and short codes, never the reason):
  `change_order_started` (`version_no`, `repriced`, `job_status`),
  `change_order_dropped` (`version_no`, `was_sent`), `change_order_approved`
  (`version_no`, `by_customer`; written by the database for the customer's approval).
  `quote_sent` gains `is_change`.

## The timer page and the service worker (no signal)

A maker with no signal can already keep a running timer and saved entries on
the phone. Since slice 8c the app also **opens** with no signal: `/timer` is a
page that works from what the phone already holds, and a small service worker
(`public/sw.js`, written by hand, no library) keeps that page.

### The timer page (`/timer`)

- `src/app/timer/page.tsx` is the same HTML for everyone (apart from its
  script nonce), with nothing personal in it (it never reads a cookie or the session). The marker
  `data-bb-page="timer"` is how the worker knows it fetched this page.
- `TimerPage.tsx` reads, in the browser only, what this phone keeps for the
  signed-in person: the running timer, the entries waiting to send, and a short
  list of "jobs I can time". It reuses `useTimer`, `useOutbox`, `SyncNote` and
  the UI kit. It can show and stop the timer, start one on a job and stage, add
  time by hand and show what waits. With signal it sends as usual and links back
  to the full app. With nothing kept (never signed in here, or signed out) it
  says so and offers the sign-in link.
- The jobs list: `RememberJobs` (mounted once in `src/app/app/layout.tsx`)
  reads `GET /api/v1/jobs` on load, when the signal returns, when the app
  comes to the front, right after a job is started or changes state, and every
  5 minutes while the app is open and in front (`kept-refresh.ts`), and saves id, title and stages of every job that is not
  closed or cancelled (`src/lib/offline/kept-jobs.ts`, `kept-sync.ts`). The
  list answer carries `stages` for this. It also starts the worker.
- Who it belongs to: the phone's `profile` store holds one row (user id, shop
  id, email, the jobs). `/timer` shows only that person. It is replaced when
  another person opens the app and removed on Sign out, on the sign-in and
  goodbye pages, and when the server says 401 or that someone else is signed in.
- With signal, `/timer` shows nothing kept and sends nothing until the server
  has said who is signed in: it asks for the job list as the kept person
  (`refreshKeptJobs`, which sends `X-Benchbook-Person` and `X-Benchbook-Shop`).
  The same person: their timer, and their entries are sent. Someone else
  (409 `other_person`) or nobody (401): the kept profile is forgotten and the
  page says so, and that person's waiting entries and timer stay on the phone
  under their own id until they sign in again. No answer within 4 seconds
  counts as no signal. With no signal the page shows the last signed-in
  person's timer as before and saves under their id, but sends nothing until
  the server has said that person is signed in (`useOutbox({ canSend })`).
- Every outbox send says whose entry it is, so even a page that gets it wrong
  (for example an `/app` tab left open from before) cannot have one person's
  time logged under another person's sign-in: the API answers 409
  `other_person` and the entry stays on the phone, waiting, for its owner.
  Signing out with entries still waiting asks first: stay signed in, or sign out
  and delete them from this phone (their entries, timer, profile, kept jobs and
  the worker's kept copies).
  Entries and the timer were already kept per person and shop; they are not
  shown or sent for anyone else.
- Wording for no signal lives in `src/lib/offline/NoSignalCard.tsx`: what works
  (timing a job you have already opened on this phone) and what needs signal
  (quotes, new jobs, photos). Use it, do not write a second version.

### The worker (`/sw.js`)

It is registered from the signed-in app (`RememberJobs`) and from `/timer`,
never from the customer's page `/q/...`.

**It keeps**, and only this: the `/timer` page, the files that page names under
`/_next/static/` (scripts, styles, fonts; their names carry a hash of their
content) and the manifest and app icons. `mayKeep()` in `sw.js` is the whole
list and `tests/unit/service-worker.test.ts` runs that very file.

**It must never keep or answer**: any `/api/` call, any `/app/` page (made for
one signed-in person), any `/q/` page (a customer's private link), the sign-in
pages, or anything else. For those it does not call `respondWith`, so the
browser does exactly what it did before the worker. Do not add a path to the
list without a decision row in `docs/DECISIONS.md` and a test.

**What it does**

- A visit to `/timer`: network first; with no network, the kept page. With
  signal it also refreshes the kept page in the background.
- A visit to `/app` or `/app/...`: network first; with no network, a redirect to
  `/timer` (so the home screen icon lands on the timer).
- A kept file: hashed `/_next/static/` files come from the phone first; the
  manifest and icons from the network first.
- A `{ type: "forget" }` message (sent on a confirmed sign-out): it deletes
  every kept generation and answers `{ type: "forgotten", ok }` on the port it
  was given. A refresh and a forget take turns, in the order asked: a forget
  waits for a refresh asked for before it, and a refresh asked for after it
  makes its own generation (it never shares one from before the sign-out). The
  page waits up to 4 seconds for the answer (`forgetWorkerCopies` in
  `register-worker.ts`) and deletes nothing itself while a worker is in charge,
  because a delete from the page could remove a copy the worker is making for
  the next visit. With no worker, or one that says it could not, the page
  deletes the copies itself.

**How a release replaces it**

- Files are kept in generations, `benchbook-timer-v<VERSION>-<number>`. A
  refresh fetches the page and every file it names (and the fonts the style
  files name), writes the files first and the page last, and only then deletes
  old generations. A generation without the page is half made and never used.
  The page and the files it points at therefore always match.
- The newest complete generation answers; the one before it stays too, so a
  page opened just before a refresh can still load its files. A file is looked
  up in both.
- A refresh that fails (the signal dropped) deletes what it made and leaves the
  old generation whole. The number only rises, even if the phone's clock is put
  back.
- Refreshes run when the worker installs, whenever `/timer` is opened with
  signal, and when the app asks: on load (at most every 5 minutes), and always
  when the signal returns.
- `/sw.js` is sent with `Cache-Control: no-cache`, so the browser asks for it
  again. When its bytes change, the new worker installs, takes over at once
  (`skipWaiting`, `clients.claim`) and deletes the caches of every other
  `VERSION`. Change `VERSION` in `sw.js` whenever its rules change.
- `/timer` is also sent with `no-cache`, so the browser never shows an old page
  while online.
- `/timer` is rendered for each request like every page, so each answer
  carries its own script nonce and its own content policy. The worker keeps
  the two together (the kept answer keeps its headers), so the kept page runs
  under the policy it came with and nowhere else. The nonce in a kept copy is
  reused each time that copy opens with no signal; that is safe because the
  page holds nothing anyone typed (see "The content policy and the other
  security headers"). `tests/e2e/service-worker.spec.ts` proves the kept page
  runs with no signal and nothing refused.

**What does not work with no signal:** quotes (making, sending, the customer's
page), starting a new job, photos and receipts, the job screens, settings.
Timing a job that was kept on the phone works.

Browser tests: `tests/e2e/service-worker.spec.ts` (and the timer page in the
accessibility, 320px and 200% text sweeps).

## Close-out and suggestions

A job marked done is closed out: the engine works quoted against actual, the
result is stored once and frozen, and what the closed jobs of a kind of work
taught can become a suggested multiplier per stage. Server code is in
`src/server/jobs/closeout.ts`, `src/server/jobs/progress.ts` (the one place the
numbers are made, for the screen and for the close-out) and
`src/server/suggestions.ts`. Shared types and wording are in `src/lib/closeout.ts`.

| Route                                                     | Body                                                                              | Answer                                                                                                                                            |
| --------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/jobs/[id]/close-out` (key required)         | `{ overReason? }`                                                                 | 201 `{ job, closeout, lessons }`; 200 with the first one if already closed. 409 `not_done`, `job_cancelled`, `change_open`, `change_waiting`; 404 |
| `GET /api/v1/suggestions`                                 |                                                                                   | `{ kinds: [{ kind, offers, notes, multipliers }] }`                                                                                               |
| `POST /api/v1/suggestions/[id]/decide`                    | `{ action: "accept" }`, `{ action: "edit", multiplier }`, `{ action: "dismiss" }` | `{ suggestion, lessons }`; repeat of the same decision 200; 409 `already_decided`, `replaced`; 400 on a bad number; 404                           |
| `DELETE /api/v1/job-types/[id]/multipliers?stage=Milling` |                                                                                   | `{ removed, lessons }`; `removed: false` when that stage had none; 404                                                                            |

`GET /api/v1/jobs/[id]` now also carries `progress` (the engine's numbers so
far; null once closed or cancelled) and `closeout` (the frozen close-out of a
closed job, else null). Screens: the job screen (How the job is going, the
review and confirm step, the frozen close-out, what this job taught you) and
More, "What your jobs taught you" (`/app/more/lessons`).

Rules that must hold:

- **Only a job marked done is closed out.** Open and in progress are 409
  `not_done`; cancelled is 409 `job_cancelled`; a job with a change waiting is 409
  `change_open` or `change_waiting`; another shop's job is a plain 404.
  Everything runs under `lockQuote` and then `lockJob`, in one transaction: one
  `closeouts` row, the job set to `closed`, one event with numbers and short codes,
  then the suggestions.
  A second close-out answers with the first and never writes a second row.
- **Every number is the engine's.** `workNumbers` in `progress.ts` calls
  `computeCloseout` and `computeJobCheck`; the review, the live card and the stored
  snapshot are the same call. The snapshot (`CloseoutSnapshot`, version 2, which adds
  `rawMinutesByStage`, the maker's own estimate; version 1 still reads) is what a
  closed job shows. Never recompute it. The column `profit_per_hour_cents` holds 0
  when no time was logged; the snapshot holds the truth (null).
- **A suggestion never changes a price or a quote.** Accept and edit write
  `job_types.stage_multipliers` for that stage, and only `suggestions.ts` writes that
  column. The quote builder uses a multiplier only when the maker presses "Use what
  your past jobs taught you".
- **What is offered.** After a close-out, the engine runs over this shop's closed
  jobs of the quote's kind of work (read from their snapshots), with its own defaults.
  Each job is judged by actual minutes over the maker's own estimate (the minutes
  before any lesson: `rawMinutesByStage`, or worked back for a version 1 snapshot by
  `estimateOf`), never over the quoted minutes, so the number is what a raw estimate
  should be multiplied by. A stage within 5 percent of the multiplier in use is
  "close enough" and not offered (`worthOffering` from the engine).
  No offer for the number already in use or one the maker already decided on for that
  stage; the same undecided number stays; a different one is a new row, and only the
  newest row of a stage is listed or can be decided. A quote with no kind of work
  gets none. Rows are never deleted.
- **Members.** Any member of the shop may close a job, decide a suggestion and
  remove a multiplier, as any member may log time or change a kind of job.
- **Lessons are used once per labour line.** The draft keeps `lessonsApplied`
  (labour line id to the multiplier used) inside the engine input it saves. The engine
  ignores it and it is not part of the fingerprint. `lessonsFor` and `applyLessons` in
  `src/lib/quote-form.ts` skip a line that has a mark, so pressing twice, or reopening
  a saved draft, never multiplies twice. Next to it the draft keeps `rawMinutes`
  (labour line id to the minutes typed just before the lesson), which the server keeps
  only for marked lines; neither is part of the price.
- Events added: `job_closed`, `suggestion_decided`, `multiplier_removed`.

## Shop numbers

`GET /api/v1/numbers?period=90d|year|all` (default 90d) answers for the signed-in shop only, read only, any member:
`{ period, shopRateCents, closedJobs, quotes, workBooked, shopRateCheck, weeks, lostReasons, overReasons, sources }` (the last three since slice 13c, see "One-tap facts").

- `closedJobs` is read from the stored close-out snapshots (`readSnapshot`), with the month a job was closed in worked out in the shop's time zone: jobs, price, cost, hours, what an hour paid, hours against quoted, and the same by kind of work (ranked, marked above or below the shop rate), by stage (with the stage that ran over most) and by month.
- `quotes` counts waiting, won, lost and cancelled, the win rate, the middle days to a yes, and the value waiting, in total and by kind of work.
- `workBooked` is hours still booked, the pace over the last 4 weeks, weeks booked and money still to come on open and in-progress jobs. `finishedJobs` and `finishedMoneyToComeCents` are jobs that are done but not closed out, price less any deposit marked received, never below zero per job; the screen shows them as their own line, "Finished, waiting to be closed out", and they add no booked hours.
- `followUps` is `{ count, valueCents, quotes }`: quotes still waiting whose newest sent version was sent more than 5 whole days ago (`FOLLOW_UP_AFTER_DAYS`), oldest first, each with its title, customer name, price, `daysWaiting`, and whether the customer opened it: `opened`, `timesOpened` and `daysSinceOpened` (whole days since the latest opening, null when never opened), over every link of the newest sent version. It is always as of now, whatever the period. The screen lists it under "How quotes end", each row linked to its quote. `followUps.changes` and `followUps.changesDifferenceCents` list the changes to a job that have waited more than 5 whole days (oldest first, each with the job's title, customer name, `daysWaiting` and `differenceCents`), under the quotes, each row labelled "Change to a job" and linked to the job. A change's money is never in `count` or `valueCents`.
- `shopRateCheck` is `no_rate`, `not_enough` (fewer than 4 of the last 8 weeks have time) or `ok` with the paid hours a week assumed and logged and the rate at the logged hours. It never changes the stored rate.

`GET /api/v1/numbers/today` is the small route behind the "This week" strip on Today (any member, read only): `{ minutesLogged, hoursLogged, waiting, followUps, finished, hourPaid }`.

- `hoursLogged` is time logged in the last 7 days (corrected entries left out).
- `waiting` counts every sent quote with no answer and adds up their prices; `followUps` is the part of that sent more than 5 whole days ago.
- `finished` counts jobs that are done but not closed out and names the one waiting longest, which the Today line opens.
- `hourPaid` is what an hour paid over the jobs closed in the last 90 days, worked as the numbers screen works it, with `versusShopRate` (`above`, `below`, `same`, or null with no rate). It is null until a job has been closed in those 90 days.

- `nearQuoted` is `{ count, firstJobId }`: open and in-progress jobs with a stage at 80 percent or more of its quoted minutes and not past them (`NEAR_QUOTED_PERCENT`, the version the job is on). The strip shows the line only when the count is above zero, and it opens the first job.
- `changeFollowUps` is `{ count, differenceCents, firstJobId }`: changes to a job out with the customer for more than 5 whole days (`FOLLOW_UP_AFTER_DAYS`). `differenceCents` is the new price less the price the job is on. It is never added to `waiting` or `followUps`.

A shop with nothing yet gets zeros and a calm line on Today. The reads are in `src/server/numbers/today.ts`; the engine function is `computeThisWeek`.

`GET /api/v1/numbers/kind/[id]` is "Jobs like this" in the quote builder (any member, read only): `{ kind, shopRateCents, jobs, jobsWithTime, hourPaidCents, versusShopRate, worstStage }`, over every closed job of that kind (all time), read from the close-out snapshots like the numbers screen. `hourPaidCents` is sums first, then one division. `worstStage` is `{ stage, differenceMinutes, percentOver }` for the stage that lost the most minutes, or null. With `jobs` at 0 the builder shows nothing. Another shop's kind, or a bad id, is a plain 404. The card only informs: it changes no number in the quote. The reads are in `src/server/numbers/kind.ts`; the engine function is `computeClosedJobInsights` over the jobs of that kind.

On a job's page, while the job is open or in progress, "How the job is going" says when a stage has used 80 percent of its quoted time ("Milling is at 85% of its quoted time (2 h 8 min of 2 h 30 min)."). The percent has its part dropped, exactly 100 percent is still close, and past it the existing over wording stands. The logic is `jobStanding` in `src/lib/closeout.ts` (a `close` state) over the engine's `stageUse`.

`GET /api/v1/customers/[id]/history` is a customer's history: `{ customer: { id, name }, history }`, where `history` has their sent quotes newest first (drafts are never shown) each with its outcome (`won`, `lost` for declined or expired, `waiting`, `cancelled`), the counts of each, their closed jobs (each with the price billed and what an hour paid), `totalBilledCents`, `totalHours`, and `hourPaidCents` across all their closed jobs from sums, the same definition as the numbers screen. Another shop's customer is a plain 404. The screen is `/app/more/customers/[id]`, reached from "See their history" in the customer's sheet. The reads are in `src/server/numbers/customer-history.ts`; the engine function is `computeCustomerHistory`.

The tests: `packages/engine/test/insights-today.test.ts`, `packages/engine/test/insights-watch.test.ts`, `tests/unit/server/numbers-watch.test.ts`, `tests/e2e/jobs-like-this.spec.ts`, `tests/unit/server/numbers-today.test.ts`, `tests/unit/numbers-screens.test.tsx` and the phone spec `tests/e2e/numbers-flow.spec.ts`. A browser cannot make a quote older than 5 days (a sent quote never changes), so the follow-up rule is proved by the engine and route tests, which step the freezing trigger aside as the administrator.

How a quote ended has one rule, `quoteOutcomeSql` in `src/server/numbers/quotes.ts`, read by Your numbers (how quotes end, the sources and the lost reasons) and by a customer's history: a quote with no job keeps its own status; a quote whose job was cancelled counts as `cancelled` (not won money, not lost, outside the win rate); a quote with any other job is won, at the price of the version the job is on. Work booked, Today and the follow-ups already leave a cancelled job out, and a cancelled job can have no change to send, so the plan limit's exemption for sending a change never applies to it.

`period` limits closed jobs and finished quotes only; a quote still waiting, work booked, quotes to follow up and the rate check always look at now. The queries are in `src/server/numbers/`, the shapes and wording in `src/lib/numbers.ts`, the screen in `src/app/app/more/numbers/`. The route tests are `tests/unit/server/numbers.test.ts` and the phone tests are `tests/e2e/numbers.spec.ts`. The math is in `packages/engine/src/insights*.ts`.

## One-tap facts

Slice 13c, migration 0008. Four optional facts, each a short code from a fixed
list the database checks (the lists are in `@benchbook/engine`,
`insights-reasons.ts`). No free text, and none is personal data.

- **When the customer opened a quote.** The customer's page marks the link
  opened through the function it already calls; the page itself did not change,
  and `bb_public` can do nothing new. `GET /api/v1/quotes/[id]` adds `opened`:
  `{ linkCreatedAt, firstOpenedAt, lastOpenedAt, timesOpened }` for the newest
  link of a version that counts (null when the quote was never sent). The maker
  opening their own link counts too. The follow-ups (numbers and Today) say
  whether each waiting quote was opened.
- **Why a quote was lost.** `lostReason` on `POST /api/v1/quotes/[id]/close`:
  `price`, `timing`, `went_elsewhere`, `no_answer`, `changed_mind` or `other`.
  Optional, and only with `outcome: "declined"` (422 `lost_reason_not_declined`
  otherwise; 400 for a code not on the list). It is cleared when the quote
  leaves declined. `GET /api/v1/quotes/[id]` returns it as `lostReason`.
- **Why a job ran over.** `overReason` on `POST /api/v1/jobs/[id]/close-out`:
  `underestimated`, `customer_changes`, `materials`, `rework`, `interruptions`
  or `other`. Optional, frozen with the close-out (a second close-out changes
  nothing). `GET /api/v1/jobs/[id]` returns it in `closeout.overReason`.
- **Where a customer came from.** `source` on `POST /api/v1/customers` and
  `PATCH /api/v1/customers/[id]`: `word_of_mouth`, `repeat`, `website`,
  `social`, `marketplace`, `show_or_market` or `other`. Left out keeps it, null
  clears it. The customer list and `GET /api/v1/customers/[id]` return it.

`GET /api/v1/numbers` adds three breakdowns, worked by the engine
(`computeLostReasons`, `computeOverReasons`, `computeWinsBySource`), each with
every code in its fixed order, zeros included:

- `lostReasons`: `{ lost, lostValueCents, byReason: [{ reason, quotes, valueCents }], noReason }`.
  Lost is declined or expired, the same count as `quotes.lost`; an expired quote
  goes under `noReason`. A quote with a job is won (or cancelled, when the job
  was cancelled), so its reason never counts.
- `overReasons`: `{ jobs, ranOver, minutesOver, byReason: [{ reason, jobs, minutesOver }], noReason }`.
  A job ran over when its actual minutes over every stage are more than its
  quoted minutes; minutes over are summed exactly, then rounded once.
- `sources`: `{ bySource: [{ source, won, lost, wonValueCents, winRatePercent }], noSource }`.
  Win rate is won over won plus lost, whole percent, null with neither.

**The screens** (slice 13c, screens). The words for every code are in
`src/lib/facts.ts` (`LOST_LABELS`, `OVER_LABELS`, `SOURCE_LABELS`), and
`tests/unit/facts.test.ts` proves each engine list and its labels match. Each
question is the optional `FactPick` (`src/app/app/FactPick.tsx`): one row of
choices, nothing chosen, a "Clear my choice" button, never required.

- Quote page (`SentQuote.tsx`): "They said no" asks "Why did they say no?" and
  sends `lostReason` only with the declined outcome; the saved reason shows under
  "Marked declined". The Links card adds one line from `opened` ("Opened 3
  times. Last opened Dec 3, 2026, 4:10 PM." or "Not opened yet."), only when the
  quote has a link.
- Close-out (`CloseOutCard.tsx`, `ClosedCard.tsx`): "Why did it run over?" is
  asked only when logged minutes over all stages are more than the quoted ones,
  and sent as `overReason`; a closed job shows the saved reason.
- Customers (`CustomerEditor.tsx`, the customer page): "Where did they come
  from?" is sent as `source` (null when cleared); the customer's page shows it.
- Your numbers (`more/numbers/FactsSections.tsx`): "Why quotes were lost", "Why
  jobs ran over" and "Where your work comes from", after "How quotes end" and
  before "Work booked", all following the period picker. "Quotes to follow up"
  adds a note per quote from `opened` and `daysSinceOpened` ("Opened 2 days ago,
  no answer yet", "Opened today", "Not opened yet"). The Today strip shows counts
  only, so it carries no per-quote note.

The screen tests are `tests/unit/facts.test.ts`, `tests/unit/facts-screens.test.tsx`
and the browser spec `tests/e2e/facts.spec.ts`.

The export carries the new columns. Deleting a shop removes them with its rows.
The route tests are `tests/unit/server/facts.test.ts`; the database's are
`packages/db/test/facts.test.ts`; the engine's worked examples are
`packages/engine/test/insights-reasons.test.ts`.

## The plan and the free limit

The proposed plan: free until a shop has closed 3 jobs, then a paid plan at $39
a month. Nothing is charged and there is no Stripe yet: paying is not open, and no
screen has a button that pretends it is. The owner has not decided the price or
the limit, so they are settings, all in `src/server/config.ts`:

| Setting                  | Default   | What it does                                                                                                                |
| ------------------------ | --------- | --------------------------------------------------------------------------------------------------------------------------- |
| `BB_PLAN_PRICE_CENTS`    | `3900`    | The proposed monthly price in whole cents (100 to 1000000). Only shown on the Plan screen.                                  |
| `BB_FREE_CLOSED_JOBS`    | `3`       | How many closed jobs are free (0 to 1000).                                                                                  |
| `BB_PLAN_LIMIT_ENFORCED` | `0` (off) | `1` refuses new jobs and new quotes at the limit. Off, nothing is ever refused, and the screen shows where the shop stands. |

`src/server/plan.ts` is the only place a shop's plan is worked out:

- `free`: fewer closed jobs than the limit.
- `limit_reached`: the limit is reached and there is no live subscription.
- `subscribed`: a row in `app.subscriptions` whose status is `trialing`, `active` or
  `past_due`. Nothing in the app writes that row yet (the app can only read it).

Closed jobs are counted from close-outs, which the app can only add to.

**The limit.** A route opts in with one line, `plan: "start_job"` or `plan: "send_quote"`,
and only `POST /api/v1/jobs` and `POST /api/v1/quotes/[id]/send` do. When the limit is
enforced and the shop is at `limit_reached`, the wrapper answers `402` with the code
`plan_limit_reached`, one plain message and `action` next to `error`, before the handler
runs. A repeat of a call that already worked still gets its stored answer. Never add the
option to reading, time, expenses, close-out, the customer's approval link, export or
deleting the account: a shop's data is its own on any plan (`tests/unit/server/plan.test.ts`
checks this).

| Route              | Answer                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------- |
| `GET /api/v1/plan` | `{ plan: { state, closedJobs, freeLimit, priceCents, enforced } }`, for this shop only |

**The screen** is More, "Plan" (`/app/more/plan`). `src/lib/api-client.ts` sends a maker
whose action was refused to `/app/more/plan?refused=start_job` (or `send_quote`), and the
screen says which action it was.

**In browser tests** the server runs with the limit off. One browser turns it on for itself
with the cookie `bb_test_plan=enforce.<free jobs>`, honoured only with `BB_TEST_HOOKS=1` on the
in-process database. A subscribed shop needs a row only the table's owner can write, so it is
covered by the route tests (which insert the row as the owner) and the screen's unit tests.
