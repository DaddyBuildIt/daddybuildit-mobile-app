# @benchbook/db

The Benchbook database: SQL migrations for plain Postgres 16, a small access
layer that runs every request with row security on, demo data, and tests that
prove one shop can never read, change, delete or link to another shop's data.

Local development and tests run on PGlite (Postgres in-process: no server, no
Docker, no network). Staging and production use the `pg` driver. Both give the
same `Db` interface.

```ts
import { createPgliteDb, migrate, seedDemo, withUser } from "@benchbook/db";

const db = await createPgliteDb(); // in memory; or createPgliteDb({ dataDir: ".data/db" })
await migrate(db);
const demo = await seedDemo(db);

const quotes = await withUser(db, demo.shopA.ownerId, (tx) =>
  tx.query<{ id: string; title: string }>("select id, title from app.quotes order by created_at"),
);
// quotes.rows holds shop A's quotes only. Row security decides; the query has no shop filter.
```

Contents: [Roles](#roles) · [How a request runs](#how-a-request-runs) ·
[TypeScript API](#typescript-api) · [Values in and out](#values-in-and-out) ·
[SQL functions](#sql-functions) · [Rules the database enforces](#rules-the-database-enforces) ·
[What bb_app may do on each table](#what-bb_app-may-do-on-each-table) · [Tables](#tables) ·
[Adding a migration](#adding-a-migration) · [Tests](#tests) · [Demo data](#demo-data) ·
[Notes for other builders](#notes-for-other-builders)

## Roles

All four roles are created by `0001_roles_schema_helpers.sql` when missing. All
are `NOLOGIN`, none is a superuser, none has `BYPASSRLS`, `CREATEROLE` or
`CREATEDB`, and none of the three application roles is a member of any other
role. If a role already exists with one of those attributes, the migration
stops.

| Role        | Used for                                             | What it may do                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bb_owner`  | Owning every object in `app`. Never used by the app. | Migrations run as it (`set local role bb_owner`). Every `SECURITY DEFINER` function runs as it. Row security is forced on it too, so every table has a policy `owner_all` for `bb_owner` (unconditional). It is the only role with an unconditional policy anywhere.                                                                                                                                             |
| `bb_app`    | Signed-in requests, through `withUser`.              | Uses the tables listed in [What bb_app may do](#what-bb_app-may-do-on-each-table), and sees only rows of shops the current user belongs to. Calls `app.delete_shop` (owners only), and the helpers row security and check constraints need (`current_user_id`, `member_org_ids`, `is_shop_owner`, `is_sha256_hex`, `event_props_ok`, `public_lines_ok`). No access to `login_codes`, `sessions`, `email_outbox`. |
| `bb_public` | The customer's quote page, through `withPublic`.     | Exactly two functions: `app.public_quote_by_token_hash` and `app.approve_public_quote`. No privilege on any table.                                                                                                                                                                                                                                                                                               |
| `bb_auth`   | Sign-in before a session exists, through `withAuth`. | Exactly the `app.auth_*` functions and `app.outbox_add`. No privilege on any table.                                                                                                                                                                                                                                                                                                                              |

No function in `app` is executable by `PUBLIC`; each grant is made by name
(the default privileges for `bb_owner` also revoke it), and a test checks the
exact list per role.

## How a request runs

`withUser(db, userId, fn)` opens one transaction (or a savepoint, when `db` is
already a transaction handle) and runs, in order:

```sql
select set_config('app.user_id', $1, true);  -- transaction-local
set local role bb_app;
-- ... fn(tx) runs here: every query is checked by row security ...
select set_config('role', <previous role>, true), set_config('app.user_id', <previous>, true);
```

then commits (or rolls back if `fn` throws). Because both settings are local,
the connection is back to its own role and no user when the transaction ends,
and the explicit restore makes this true for a nested call too (tested).

Every policy for `bb_app` lets a row through only when its `org_id` is in
`app.member_org_ids()`: the shops where `app.memberships` has a row for
`app.current_user_id()`. That helper is `STABLE SECURITY DEFINER`, so the
policy on `memberships` itself does not recurse. With no `app.user_id`, or a
value that is not a uuid, `app.current_user_id()` is null and `bb_app` sees
nothing.

Where the user id comes from: the cookie token is hashed by the server and
passed to `app.auth_session_by_token_hash` (as `bb_auth`), which returns the
`user_id`. Never take a user id or a shop id from the client.

`withPublic(db, fn)` and `withAuth(db, fn)` do the same with `bb_public` and
`bb_auth`, and set `app.user_id` to empty.

Inside `fn`, use the `tx` handle it is given. On PGlite, calling the outer
connection from inside its own transaction throws (rather than waiting
forever). On `pg`, the outer pool would hand out another connection that is
outside the transaction and not in the role.

### Connecting in production

Create one login for the web app, as a database administrator, outside the
migrations (the password never goes in code):

```sql
create role bb_web login noinherit password '...';
grant bb_app, bb_public, bb_auth to bb_web;
```

`bb_web` has no table privileges of its own, so a query outside `withUser`,
`withPublic` or `withAuth` is refused. Migrations run with a separate
administrator login, through `migrate()`. That login does not have to be a
superuser (a hosted database does not give you one): it needs `CREATEROLE`
and to own the database, or have `CREATE` on it. On Postgres 16 and newer
such a login may not act as a role it has just created unless it asks to, so
`migrate()` sets `createrole_self_grant` to `set, inherit` inside its own
transactions; the administrator ends up a member of the four `bb_` roles.
Run the SQL files by hand and you must set that yourself first.

## TypeScript API

Everything is exported from the package root (`"@benchbook/db"`).

```ts
interface QueryResult<T> {
  rows: T[];
  rowCount: number;
}

interface Db {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>; // several statements, no parameters
  tx<T>(fn: (tx: Db) => Promise<T>): Promise<T>; // transaction, or a savepoint when nested
}
interface DbConnection extends Db {
  readonly driver: "pglite" | "pg";
  close(): Promise<void>;
}

function createPgliteDb(options?: { dataDir?: string }): Promise<DbConnection>;
function createPgDb(connectionString: string, options?: { max?: number }): DbConnection;

function migrate(
  db: Db,
  options?: { dir?: string },
): Promise<{ applied: string[]; skipped: string[] }>;
function listMigrations(dir?: string): { name: string; sql: string; checksum: string }[];
const MIGRATIONS_DIR: string; // absolute path of packages/db/migrations
const MIGRATION_NAME: RegExp; // /^\d{4}_[a-z0-9_]+\.sql$/

function withUser<T>(db: Db, userId: string, fn: (tx: Db) => Promise<T>): Promise<T>; // throws TypeError if userId is not a uuid
function withPublic<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T>;
function withAuth<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T>;
const ROLES: { owner: "bb_owner"; app: "bb_app"; public: "bb_public"; auth: "bb_auth" };
type AppRole = "bb_app" | "bb_public" | "bb_auth";

function seedDemo(db: Db): Promise<DemoSeed>; // see "Demo data"
function demoFingerprint(v: {
  engineVersion: string;
  engineInput: unknown;
  engineResult: unknown;
}): string;
const DEMO_ENGINE_VERSION: "demo-0";

function sha256Hex(text: string): string; // 64 lower-case hex characters
function randomToken(): string; // 32 random bytes, base64url (for links and session cookies)
function canonicalJson(value: unknown): string; // JSON with keys sorted at every level, no spaces
function parseInt8(value: string): number; // the bigint reader both drivers use
```

Transactions: `tx` commits when `fn` resolves and rolls back when it throws.
If a statement failed inside `fn` and `fn` caught the error and carried on,
`tx` rolls back and throws instead of committing (Postgres would otherwise turn
the `COMMIT` into a silent rollback). A failed nested `tx` (savepoint) is
rolled back to its savepoint and the outer transaction carries on. A handle
used after its transaction ended throws.

PGlite is one connection: every `query`, `exec` and `tx` on it runs one at a
time, in the order called. `createPgDb` uses a pool; each `tx` holds one
pooled connection for its whole life.

`migrate` creates `bb_meta.applied_migrations (name, checksum, applied_at)`,
applies each file not yet recorded, in name order, each in its own transaction
under an advisory lock, and records its SHA-256. A second run applies nothing.
If a recorded file's checksum no longer matches, it throws: never edit an
applied migration.

## Values in and out

Both drivers read values the same way:

| Postgres type                                 | JavaScript                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------------- |
| `bigint` (all money, in cents)                | `number`. A value beyond `Number.MAX_SAFE_INTEGER` throws `RangeError`, never rounds. |
| `numeric` (quantities, percents, multipliers) | `string`, exactly as stored (for example `"60.000"`)                                  |
| `integer`                                     | `number`                                                                              |
| `date`                                        | `string` (`"2026-12-05"`)                                                             |
| `timestamptz`                                 | `Date`                                                                                |
| `jsonb`                                       | parsed value                                                                          |
| `uuid`, `text`, `inet`                        | `string`                                                                              |
| `uuid[]`, `text[]`                            | `string[]`                                                                            |

Parameters: pass `jsonb` as `JSON.stringify(value)` with a `::jsonb` cast
(`pg` would turn a JavaScript array into a Postgres array). `rowCount` is the
number of rows read for a `SELECT` and the number of rows changed otherwise.

## SQL functions

All are `SECURITY DEFINER`, owned by `bb_owner`, with
`search_path = pg_catalog, pg_temp`, and every name inside is schema-qualified.
Hashes are always 64 lower-case hex characters; a malformed hash given to a
sign-in function raises SQLSTATE `22023`.

### Sign-in (`bb_auth`, through `withAuth`)

The server makes the code and the session token, keeps them out of the
database, and passes only their keyed hashes (HMAC-SHA-256 with
`SESSION_SECRET`, in hex).

```sql
app.auth_request_code(p_email text, p_code_hash text) returns text
```

Stores a new code for `lower(trim(p_email))`, valid 10 minutes, and marks any
earlier unused code for that address used. Returns `'sent'`, `'too_many'`
(already 5 codes for that address in the last hour, or, since 0011, 20 or more
wrong tries on codes asked for by that address in the last 24 hours; nothing
stored) or `'invalid_email'`. It does not send mail: the server sends the code
(in development, through `app.outbox_add`).

The daily cap counts wrong tries, not codes, so asking again and again or
mistyping a few times never shuts a person out for the day; only four codes'
worth of wrong guesses does. Only one code is open at a time, so at most
20 + 4 = 24 wrong tries fit in any 24 hours: about 8,760 a year, against a
6-number code a chance of at most 8,760 in 1,000,000 (under 0.9%) a year of
guessing one, against roughly 600 tries a day (about 20% a year) before.
Someone who knows an address can still ask for codes in its name (5 an hour,
mail the person did not want, as before) and, by also typing 20 wrong codes,
stop new codes to it for 24 hours; a person already signed in stays signed
in (sessions last 30 days).

```sql
app.auth_verify_code(p_email text, p_code_hash text, p_session_token_hash text, p_user_agent text)
  returns table (status text, user_id uuid, session_id uuid, session_expires_at timestamptz,
                 has_shop boolean, attempts_left integer)
```

Always one row. Checks the newest unused code for the address. Since 0008 it
takes the same steps whether or not a live code exists (one locked look-up of
the newest unused code, one comparison, one update by id, which matches no row
when there is none), so the time it takes does not tell whether an address
has a code waiting. The answers are the same as before.

| status      | Meaning                                                                                                   | Filled                                         |
| ----------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `'ok'`      | Right code. The code is used up; the user is made if new; a 30-day session is opened.                     | all columns; `has_shop` false for a new person |
| `'invalid'` | No live code for the address, or a wrong code (its try is counted). `attempts_left` says how many remain. | `attempts_left`                                |
| `'expired'` | The code is older than 10 minutes.                                                                        | `attempts_left` = 0                            |
| `'locked'`  | 5 wrong tries on this code (the fifth wrong try already answers `'locked'`). Even the right code fails.   | `attempts_left` = 0                            |

```sql
app.auth_session_by_token_hash(p_token_hash text)
  returns table (session_id uuid, user_id uuid, email text, name text, expires_at timestamptz)
```

One row for a live session, no row for a missing or expired one. Updates
`last_seen_at` at most once a minute. Sessions last 30 days from sign-in
(no sliding renewal).

```sql
app.auth_sign_out(p_token_hash text) returns boolean      -- deletes the session; true if there was one
app.auth_create_first_shop(p_token_hash text, p_shop_name text, p_time_zone text, p_user_name text) returns uuid
app.auth_purge_expired() returns integer                  -- deletes codes a day past expiry and expired sessions
app.outbox_add(p_to_email text, p_subject text, p_body text, p_kind text) returns uuid
```

`auth_create_first_shop` needs a live session (else SQLSTATE `28000`). It sets
the person's name if `p_user_name` is not blank, makes the shop
(`p_time_zone` blank means `America/New_York`; an unknown zone raises an
error), makes the person its `owner`, and records a `signed_up` event. If the
person already belongs to a shop it returns that shop's id and makes nothing,
so a retry is harmless.

`outbox_add` is the mail sink (the only mail mode so far): the mail adapter writes
each message to `app.email_outbox` instead of sending it. `p_kind` is a short
code such as `sign_in_code` (`^[a-z][a-z0-9_]{1,40}$`). Tests and the
development server read the outbox with the connection's own role (PGlite runs
as a superuser); no application role can read it. Since 0012 each call first
deletes every message, to anyone, that is more than 30 days old (index
`email_outbox_created_idx`), so the outbox keeps 30 days of mail for as long as
any mail is written. There is no job runner; if no mail at all is written for a
while, old mail waits for the next message.

### The customer's quote page (`bb_public`, through `withPublic`)

The link holds a long random token (`randomToken()`); the page hashes it with
`sha256Hex(token)` (plain SHA-256, no key) and passes the hash.

```sql
app.public_quote_by_token_hash(p_token_hash text)
  returns table (shop_name text, quote_title text, version_no integer, lines jsonb,
                 total_cents bigint, deposit_cents bigint, payment_link text,
                 consent_wording text, fingerprint text, link_expires_at timestamptz,
                 approved_at timestamptz, shop_time_zone text, change_reason text,
                 earlier_total_cents bigint, can_approve boolean, approved_by_shop boolean)
```

One row when the link exists, is not revoked and has not expired; no row, in
exactly the same way, for a wrong, expired or revoked link (or a malformed
hash). Everything comes from `app.public_quotes` (the cleaned copy), plus the
link's expiry, once approved the approval time, and the shop's time zone (an
IANA name such as `America/Chicago`, for showing those times the way the shop
would). For a change to a job (migration 0007), `change_reason` is the maker's
reason and `earlier_total_cents` the total of the version the job had when the
change started; both are null for a first quote. `lines` is an array of
`{ description, quantity?, unit?, amount_cents? }`. Reading records a
`quote_viewed` event for the shop with `{ "version_no": n }`, and (since 0008)
marks the link opened: `first_opened_at` once, `last_opened_at` and
`times_opened` every time. A wrong, expired or revoked link marks nothing. The
answer itself did not change, and the marking writes no audit row.

Since 0013 the row also holds two yes or no facts, so the page shows the Approve
form only when it can work. `can_approve` is true when `app.approve_public_quote`
would take an approval through this link now, by the same rule: this version has
no approval yet, it is not a dropped change, the quote is `sent` or `approved`,
and no newer version counts (the version of a dropped change does not).
`approved_by_shop` is true when this version has no approval of its own but the
shop settled it by hand: the quote is marked approved, or a job already stands
on this version. Nothing else about the shop's private data is added.

```sql
app.approve_public_quote(p_token_hash text, p_fingerprint text, p_typed_name text,
                         p_ip_address inet, p_device text)
  returns table (status text, approval_id uuid, approved_at timestamptz)
```

Always one row. Checked in this order:

| status                   | Meaning                                                                                                                                                                                                                                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `'not_found'`            | Wrong, expired or revoked link, or no customer's copy for it; or, for a version not approved before, the quote is not open (its status is not `sent` or `approved`) or a newer version exists (the version of a dropped change does not count). Always for the version of a dropped change to a job. Nothing written. |
| `'fingerprint_mismatch'` | `p_fingerprint` is not the fingerprint the customer was shown. Nothing written.                                                                                                                                                                                                                                       |
| `'invalid_name'`         | The typed name is blank or over 200 characters. Nothing written.                                                                                                                                                                                                                                                      |
| `'already_approved'`     | This version was approved before: the earlier `approval_id` and `approved_at` are returned, nothing new.                                                                                                                                                                                                              |
| `'approved'`             | Recorded now.                                                                                                                                                                                                                                                                                                         |

A new approval stores the trimmed typed name, the time, `p_ip_address`,
`p_device` (first 500 characters), the consent wording and fingerprint from the
customer's copy (not from the caller), and the link used; sets the quote's
status to `approved` when it was `sent`; and records a `quote_approved`
event. Concurrent approvals of one version produce one record (unique key).
It sends no email: emailing both sides is the web layer's job.

Approving takes turns with the shop. Before it decides anything the function
takes the quote's row lock (`select ... for update` on `app.quotes`), then
reads the link again. Every change the web app makes to a sent quote (send,
start a new version, turn links off, close by hand) takes the same lock first,
so the two never run at the same moment: whichever came second sees what the
first one did. A customer whose approval lands just after the shop started a
new version gets `not_found`; a shop whose change lands just after an approval
sees the quote `approved`. A quote the shop marked approved by hand can still
take the customer's own approval of its newest version. A version that was
approved keeps answering `already_approved` whatever happens to the quote
later.

When the version approved is that of an open change to a job (migration 0007),
the same transaction marks the change `approved`, moves the job to the version
(`jobs.quote_version_id`) and records a `change_order_approved` event with
`{ "version_no": n, "by_customer": true }`. Only an open change moves, so a
second approval, or the maker's by-hand approval, never moves the job twice.

## Changes to a job

Migration 0007. A change to a job is a `change_orders` row plus a new version of
the job's own quote. The job is measured against `jobs.quote_version_id` until the
change is approved; time and expenses are logged as usual meanwhile.

- `change_orders.status` is `open` (a draft, or sent to the customer), `approved`
  or `dropped`; `decided_at` is set by the database when it leaves `open`;
  `previous_version_id` is the version the job had when the change started.
- A change starts `open`, from the job's own version, on a job that is not closed
  or cancelled. One open change per job (unique index `change_orders_one_open`).
- The only update is `open` to `approved` (a sent version only) or `open` to
  `dropped`, once. `bb_app` may update `status` and nothing else (BB006).
- The job's version moves only to the version of its own approved change that
  started from the version it had; a job with an open change cannot be closed or
  cancelled (BB007).
- A dropped change's version gets no link (BB005), is never approved, and is not
  "a newer version" when an earlier one is approved.
- A draft change is dropped by deleting its version: its change order goes with it
  (on delete cascade).
- The customer's copy of a change carries the change's reason and the earlier total,
  checked against the change order; no other copy carries them (BB003).
- Lock order: the web app takes the quote's row lock, then the job's, for every
  change (start, drop, close-out, cancel, by-hand approval), the order the approve
  function takes them, so the two always take turns.

### Deleting a shop (`bb_app`, through `withUser`, owners only)

```sql
app.delete_shop(p_org_id uuid) returns void
```

Raises SQLSTATE `42501` unless the current user is an `owner` of that shop. In
one transaction it: clears `org_id` on the shop's events (setting
`shop_deleted_at`, and dropping any field whose value looks like a uuid), so
the counts stay and the link to the shop goes; records one `account_deleted`
event with no shop; deletes the shop row, which removes every row of every
shop-owned table (every `org_id` references `organizations` with
`on delete cascade`); then deletes the people who belonged only to this shop,
with their sessions, the sign-in codes sent to their addresses and the mail
written to them in `email_outbox` (migration 0009). Sent quote
versions and time entries are removed too: their guards allow a delete only
once the shop row is gone. No audit rows are written for the deleted shop.

### Helpers (used by policies and checks)

| Function                           | Returns                                                                          | Executable by |
| ---------------------------------- | -------------------------------------------------------------------------------- | ------------- |
| `app.current_user_id()`            | `uuid`: `app.user_id` of this transaction, or null when unset or not a uuid      | `bb_app`      |
| `app.member_org_ids()`             | `setof uuid`: shops the current user belongs to (`STABLE SECURITY DEFINER`)      | `bb_app`      |
| `app.is_shop_owner(p_org_id uuid)` | `boolean`: the current user is an owner of that shop (`STABLE SECURITY DEFINER`) | `bb_app`      |
| `app.is_sha256_hex(v text)`        | `boolean`: 64 lower-case hex characters                                          | `bb_app`      |
| `app.event_props_ok(p jsonb)`      | `boolean`: see `events.props`                                                    | `bb_app`      |
| `app.public_lines_ok(p jsonb)`     | `boolean`: see `public_quotes.lines`                                             | `bb_app`      |

Trigger functions (`touch_updated_at`, `stamp_user`, `check_time_zone`,
`rate_settings_before_insert`, `quote_versions_before_insert`,
`quote_versions_frozen`, `quote_lines_frozen`, `require_sent_version`,
`public_quotes_check`, `time_entries_guard`, `audit_row`,
`share_links_start_unopened`, `public_quotes_frozen`, `share_links_guard`) are executable by
no application role; triggers fire without that privilege.

## Rules the database enforces

These hold for every role, whatever the app does.

| Rule                                                                                                                                                                                                                                                                                                                                                                                                          | Where                                                                | Error                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------- |
| A sent quote version (`sent_at` set) can never be updated or deleted, including `sent_at` itself. Deleting its quote fails too.                                                                                                                                                                                                                                                                               | trigger `quote_versions_frozen`                                      | `BB001`                                                             |
| Lines of a sent version cannot be added, changed or deleted.                                                                                                                                                                                                                                                                                                                                                  | trigger `quote_lines_frozen`                                         | `BB001`                                                             |
| A job and a share link can only point at a sent version.                                                                                                                                                                                                                                                                                                                                                      | trigger `require_sent_version`                                       | `BB002`                                                             |
| The customer's copy of a change to a job carries that change's reason and the total of the version it started from; no other copy carries them.                                                                                                                                                                                                                                                               | trigger `public_quotes_check`                                        | `BB003`                                                             |
| A change to a job starts open, from the job's own version, on a job that is not closed or cancelled; one open change per job; the only update is open to approved (a sent version only) or open to dropped, once.                                                                                                                                                                                             | trigger `change_orders_guard`, unique index `change_orders_one_open` | `BB006`, `23505`                                                    |
| A link can never point at the version of a dropped change.                                                                                                                                                                                                                                                                                                                                                    | trigger `share_links_not_dropped`                                    | `BB005`                                                             |
| A job's version changes only to the version of its own approved change that started from the version it had; a job with an open change cannot be closed or cancelled.                                                                                                                                                                                                                                         | trigger `jobs_change_guard`                                          | `BB007`                                                             |
| The customer's copy can only point at a sent version and must equal its fingerprint, price (`total_cents`) and deposit.                                                                                                                                                                                                                                                                                       | trigger `public_quotes_check`                                        | `BB002`, `BB003`                                                    |
| The customer's copy can never be updated or deleted once written, except with the whole shop.                                                                                                                                                                                                                                                                                                                 | trigger `public_quotes_frozen`                                       | `BB001`                                                             |
| A link that was turned off stays off (`revoked_at` never changes once set), and a link never ends later than it did (`expires_at` only moves sooner).                                                                                                                                                                                                                                                         | trigger `share_links_guard`                                          | `BB008`                                                             |
| Time entries are never deleted. The only update is setting `replaced_by_id`, once, to another entry on the same job; `replaced_at` is then set by the database.                                                                                                                                                                                                                                               | trigger `time_entries_guard` (+ grants)                              | `BB004` (`42501` for `bb_app`: no grant)                            |
| One time entry per phone-made `client_id` per shop.                                                                                                                                                                                                                                                                                                                                                           | unique `(org_id, client_id)`                                         | `23505`                                                             |
| A row can only point at rows of its own shop.                                                                                                                                                                                                                                                                                                                                                                 | composite foreign keys with `org_id`                                 | `23503`                                                             |
| The customer's copy holds only `description`, `quantity`, `unit`, `amount_cents` per line.                                                                                                                                                                                                                                                                                                                    | check `public_lines_ok(lines)`                                       | `23514`                                                             |
| Events hold only a flat object of at most 16 values: numbers, booleans, null, or strings matching `^[A-Za-z0-9_.:-]{0,64}$` (no spaces, no `@`: no names, emails or free text). Keys `^[a-z][a-z0-9_]{0,39}$`.                                                                                                                                                                                                | check `event_props_ok(props)`                                        | `23514`                                                             |
| Who-did-it columns (`created_by`, `logged_by`, `uploaded_by`, `requested_by`, `closed_by`, and `decided_by` on update) are set to the signed-in user, whatever the request sends.                                                                                                                                                                                                                             | trigger `stamp_user`                                                 |                                                                     |
| `rate_settings.version` and `quote_versions.version_no` are filled with the next number when left null. Inserting a current rate version clears `is_current` on the old one.                                                                                                                                                                                                                                  | `*_before_insert` triggers                                           |                                                                     |
| A shop's time zone must be one Postgres knows.                                                                                                                                                                                                                                                                                                                                                                | trigger `check_time_zone`                                            | `22023`                                                             |
| `updated_at` is set on every update (organizations, job_types, customers, quotes, jobs, subscriptions).                                                                                                                                                                                                                                                                                                       | trigger `touch_updated_at`                                           |                                                                     |
| Changes to organizations, memberships, rate_settings, customers, quotes, quote_versions, share_links, public_quotes, approvals, jobs, expenses, change_orders, closeouts, suggestions, subscriptions, privacy_requests, exports and files are written to `audit_log` (who, which row, which columns; never values). A change to share_links that touches only the three opened columns is not written (0008). | trigger `audit_row` (`SECURITY DEFINER`)                             |                                                                     |
| Row security refused the row.                                                                                                                                                                                                                                                                                                                                                                                 | policies                                                             | `42501` ("new row violates row-level security policy") or zero rows |

## What bb_app may do on each table

Privileges are granted per table (or per column, shown in brackets). Row
security then limits every allowed command to rows of the user's shops:
`member_rows` is `org_id in (select app.member_org_ids())` for both `USING`
and `WITH CHECK`.

| Table            | bb_app privileges                                                                                                 | bb_app policies                                   |
| ---------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| approvals        | SELECT                                                                                                            | member_rows (all)                                 |
| audit_log        | SELECT                                                                                                            | member_rows (all)                                 |
| change_orders    | INSERT, SELECT, UPDATE (status)                                                                                   | member_rows (all)                                 |
| closeouts        | INSERT, SELECT                                                                                                    | member_rows (all)                                 |
| customers        | DELETE, INSERT, SELECT, UPDATE                                                                                    | member_rows (all)                                 |
| email_outbox     |                                                                                                                   |                                                   |
| events           | INSERT, SELECT                                                                                                    | member_rows (all)                                 |
| expenses         | DELETE, INSERT, SELECT, UPDATE                                                                                    | member_rows (all)                                 |
| exports          | INSERT, SELECT; UPDATE (completed_at, expires_at, file_id, status)                                                | member_rows (all)                                 |
| files            | DELETE, INSERT, SELECT                                                                                            | member_rows (all)                                 |
| idempotency_keys | DELETE, INSERT, SELECT                                                                                            | member_rows (all)                                 |
| job_types        | DELETE, INSERT, SELECT, UPDATE                                                                                    | member_rows (all)                                 |
| jobs             | INSERT, SELECT, UPDATE                                                                                            | member_rows (all)                                 |
| login_codes      |                                                                                                                   |                                                   |
| memberships      | SELECT                                                                                                            | member_select (select)                            |
| organizations    | SELECT; UPDATE (default_deposit_percent, default_margin_percent, name, payment_link, quote_valid_days, time_zone) | member_select (select), owner_update (update)     |
| privacy_requests | INSERT, SELECT, UPDATE                                                                                            | member_rows (all)                                 |
| public_quotes    | INSERT, SELECT                                                                                                    | member_rows (all)                                 |
| quote_lines      | DELETE, INSERT, SELECT, UPDATE                                                                                    | member_rows (all)                                 |
| quote_versions   | DELETE, INSERT, SELECT, UPDATE                                                                                    | member_rows (all)                                 |
| quotes           | DELETE, INSERT, SELECT, UPDATE                                                                                    | member_rows (all)                                 |
| rate_settings    | INSERT, SELECT; UPDATE (is_current)                                                                               | member_rows (all)                                 |
| sessions         |                                                                                                                   |                                                   |
| share_links      | INSERT, SELECT; UPDATE (revoked_at)                                                                               | member_rows (all)                                 |
| subscriptions    | SELECT                                                                                                            | member_rows (all)                                 |
| suggestion_jobs  | INSERT, SELECT                                                                                                    | member_rows (all)                                 |
| suggestions      | INSERT, SELECT; UPDATE (accepted_multiplier, decided_at, status)                                                  | member_rows (all)                                 |
| time_entries     | INSERT, SELECT; UPDATE (replaced_by_id)                                                                           | member_rows (all)                                 |
| users            | SELECT (created_at, email, id, last_sign_in_at, name); UPDATE (name)                                              | self_and_shopmates (select), self_update (update) |

Notes: `organizations` rows are visible to members, changeable by owners
(`owner_update` uses `app.is_shop_owner(id)`); no one creates or deletes a shop
except through `auth_create_first_shop` and `delete_shop`. `users` rows are
visible for the person and people who share a shop with them; a person may
change only their own name. `memberships` is read-only for now: inviting and
removing people will come as functions in a later migration.
`approvals`, `subscriptions` and `audit_log` are read-only for the app.

## Tables

Every table is in schema `app`, has row security enabled and forced, and has
a comment on the table and on every column ending in `Personal data: yes.` or
`Personal data: no.` Ids are `uuid default gen_random_uuid()`. Money is
`bigint` cents. Times are `timestamptz` (UTC; the shop's zone is in
`organizations.time_zone`).

Shop-owned tables: every table except `organizations` (the shop itself),
`users`, `login_codes`, `sessions` and `email_outbox`. Each has `org_id uuid
not null references organizations(id) on delete cascade`, except `events`,
whose `org_id` is cleared when its shop is deleted (`on delete set null`, and
a check requires `shop_deleted_at` whenever `org_id` is null). Links between
shop-owned tables are composite foreign keys starting with `org_id`, against a
`unique (org_id, id)` (or wider) key on the target.

The sections below are generated from the catalogue of the migrated schema
(column comments verbatim).

### organizations

A shop. Every shop-owned row elsewhere points here through org_id. Personal data: no.

| Column                  | Type                                     | Null | What it holds                                                                                                                  |
| ----------------------- | ---------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------ |
| id                      | uuid (default gen_random_uuid())         | no   | The shop's id (the org_id of every row the shop owns). Personal data: no.                                                      |
| name                    | text                                     | no   | The shop's trading name, shown on its quotes. Personal data: no.                                                               |
| time_zone               | text (default 'America/New_York')        | no   | IANA time zone the shop works in, for showing times (times are stored in UTC). Personal data: no.                              |
| default_margin_percent  | numeric(5,2) (default 30)                | no   | Margin percent a new quote starts with (0 or more, under 100). Personal data: no.                                              |
| default_deposit_percent | numeric(5,2) (default 0)                 | no   | Deposit percent of the price a new quote starts with (0 to 100). Personal data: no.                                            |
| quote_valid_days        | integer (default 30)                     | no   | How many days a sent quote link stays valid by default. Personal data: no.                                                     |
| payment_link            | text                                     | yes  | The maker's own payment link (https) shown to customers for the deposit. Benchbook never handles the money. Personal data: no. |
| created_at              | timestamp with time zone (default now()) | no   | When the shop was created. Personal data: no.                                                                                  |
| updated_at              | timestamp with time zone (default now()) | no   | When the shop's settings last changed. Personal data: no.                                                                      |

Checks:

- `CHECK (((default_deposit_percent >= (0)::numeric) AND (default_deposit_percent <= (100)::numeric)))`
- `CHECK (((default_margin_percent >= (0)::numeric) AND (default_margin_percent < (100)::numeric)))`
- `CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 120)))`
- `CHECK (((payment_link ~ '^https://[^\s]+$'::text) AND (length(payment_link) <= 500)))`
- `CHECK (((quote_valid_days >= 1) AND (quote_valid_days <= 365)))`
- `CHECK (((length(time_zone) >= 1) AND (length(time_zone) <= 64)))`

### users

A person who signs in with an emailed code. Not owned by a shop; joined to shops through memberships. Personal data: yes.

| Column          | Type                                     | Null | What it holds                                                              |
| --------------- | ---------------------------------------- | ---- | -------------------------------------------------------------------------- |
| id              | uuid (default gen_random_uuid())         | no   | The person's id. Personal data: no.                                        |
| email           | text                                     | no   | The person's email address, stored lower-case. Unique. Personal data: yes. |
| name            | text                                     | yes  | The name the person goes by, if given. Personal data: yes.                 |
| created_at      | timestamp with time zone (default now()) | no   | When the person first signed in. Personal data: no.                        |
| last_sign_in_at | timestamp with time zone                 | yes  | When the person last signed in with a code. Personal data: no.             |

Keys:

- UNIQUE (email)

Checks:

- `CHECK (((email = lower(email)) AND (email ~ '^[^@\s]+@[^@\s]+$'::text) AND (length(email) <= 254)))`
- `CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 120)))`

### memberships

A person's place in a shop: owner or member. Row security on every shop table is decided from here. Personal data: no.

| Column     | Type                                     | Null | What it holds                                                                      |
| ---------- | ---------------------------------------- | ---- | ---------------------------------------------------------------------------------- |
| id         | uuid (default gen_random_uuid())         | no   | The membership's id. Personal data: no.                                            |
| org_id     | uuid                                     | no   | The shop. Personal data: no.                                                       |
| user_id    | uuid                                     | no   | The person. Personal data: no.                                                     |
| role       | text                                     | no   | owner (can change shop settings and delete the shop) or member. Personal data: no. |
| created_at | timestamp with time zone (default now()) | no   | When the person joined the shop. Personal data: no.                                |

Keys:

- UNIQUE (org_id, user_id)
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE

Checks:

- `CHECK ((role = ANY (ARRAY['owner'::text, 'member'::text])))`

### login_codes

One-time sign-in codes sent by email. Only a keyed hash of each code is kept. Reached only through the auth_* functions. Personal data: yes.

| Column      | Type                                     | Null | What it holds                                                                                            |
| ----------- | ---------------------------------------- | ---- | -------------------------------------------------------------------------------------------------------- |
| id          | uuid (default gen_random_uuid())         | no   | The code's id. Personal data: no.                                                                        |
| email       | text                                     | no   | The address the code was sent to, lower-case. Personal data: yes.                                        |
| code_hash   | text                                     | no   | Keyed SHA-256 (hex) of the code, made by the server. The code itself is never stored. Personal data: no. |
| created_at  | timestamp with time zone (default now()) | no   | When the code was requested. Personal data: no.                                                          |
| expires_at  | timestamp with time zone                 | no   | When the code stops working (10 minutes after it was made). Personal data: no.                           |
| attempts    | integer (default 0)                      | no   | Wrong tries against this code. At 5 the code is locked. Personal data: no.                               |
| consumed_at | timestamp with time zone                 | yes  | When the code was used, or replaced by a newer code. A used code never works again. Personal data: no.   |

Checks:

- `CHECK ((attempts >= 0))`
- `CHECK (is_sha256_hex(code_hash))`
- `CHECK (((email = lower(email)) AND (length(email) <= 254)))`

### sessions

Signed-in sessions. Only a keyed hash of the cookie token is kept. Reached only through the auth_* functions. Personal data: yes.

| Column       | Type                                     | Null | What it holds                                                                                         |
| ------------ | ---------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------- |
| id           | uuid (default gen_random_uuid())         | no   | The session's id. Personal data: no.                                                                  |
| user_id      | uuid                                     | no   | Who is signed in. Personal data: no.                                                                  |
| token_hash   | text                                     | no   | Keyed SHA-256 (hex) of the session cookie token. The token itself is never stored. Personal data: no. |
| created_at   | timestamp with time zone (default now()) | no   | When the session was opened. Personal data: no.                                                       |
| last_seen_at | timestamp with time zone (default now()) | no   | When the session was last used (updated at most once a minute). Personal data: no.                    |
| expires_at   | timestamp with time zone                 | no   | When the session ends (30 days after it was opened). Personal data: no.                               |
| user_agent   | text                                     | yes  | The browser's description of itself when signing in. Personal data: yes.                              |

Keys:

- UNIQUE (token_hash)
- FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE

Checks:

- `CHECK (is_sha256_hex(token_hash))`
- `CHECK ((length(user_agent) <= 500))`

### rate_settings

The shop-rate inputs, kept by version, with the hourly rate the engine worked out. One current version per shop. Personal data: no.

| Column         | Type                                     | Null | What it holds                                                                                                                     |
| -------------- | ---------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------- |
| id             | uuid (default gen_random_uuid())         | no   | The version's id. Personal data: no.                                                                                              |
| org_id         | uuid                                     | no   | The shop. Personal data: no.                                                                                                      |
| version        | integer                                  | no   | Version number within the shop, from 1. Filled with the next number when left out. Personal data: no.                             |
| is_current     | boolean (default true)                   | no   | True for the version in use. Adding a current version clears the flag on the old one. Personal data: no.                          |
| inputs         | jsonb                                    | no   | The exact shop-rate input given to the engine (overhead, pay wanted, helper wages, hours, in cents and hours). Personal data: no. |
| rate_cents     | bigint                                   | no   | The resulting shop rate in cents per hour. Personal data: no.                                                                     |
| engine_version | text                                     | no   | ENGINE_VERSION of the engine that worked out the rate. Personal data: no.                                                         |
| created_at     | timestamp with time zone (default now()) | no   | When this version was saved. Personal data: no.                                                                                   |
| created_by     | uuid                                     | yes  | Who saved it (set by the database to the signed-in user). Personal data: no.                                                      |

Keys:

- UNIQUE (org_id, id)
- UNIQUE (org_id, version)
- FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- unique index on rate_settings (org_id) WHERE is_current

Checks:

- `CHECK (((length(engine_version) >= 1) AND (length(engine_version) <= 40)))`
- `CHECK ((jsonb_typeof(inputs) = 'object'::text))`
- `CHECK ((rate_cents >= 0))`
- `CHECK ((version > 0))`

### job_types

A kind of work the shop does (for example a built-in bookcase), with its stages and accepted stage multipliers. Personal data: no.

| Column            | Type                                     | Null | What it holds                                                                                                      |
| ----------------- | ---------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------ |
| id                | uuid (default gen_random_uuid())         | no   | The kind of work's id. Personal data: no.                                                                          |
| org_id            | uuid                                     | no   | The shop. Personal data: no.                                                                                       |
| name              | text                                     | no   | The name the shop gives this kind of work. Personal data: no.                                                      |
| stages            | jsonb (default '[]')                     | no   | Ordered JSON array of stage keys chosen by the shop, for example ["design","milling","finish"]. Personal data: no. |
| stage_multipliers | jsonb (default '{}')                     | no   | JSON object of accepted multipliers by stage key, for example {"finish": 1.2}. Personal data: no.                  |
| archived_at       | timestamp with time zone                 | yes  | When the shop stopped offering this kind of work, if it has. Personal data: no.                                    |
| created_at        | timestamp with time zone (default now()) | no   | When it was added. Personal data: no.                                                                              |
| updated_at        | timestamp with time zone (default now()) | no   | When it last changed. Personal data: no.                                                                           |

Keys:

- UNIQUE (org_id, id)
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE

Checks:

- `CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 80)))`
- `CHECK ((jsonb_typeof(stage_multipliers) = 'object'::text))`
- `CHECK (((jsonb_typeof(stages) = 'array'::text) AND (jsonb_array_length(stages) <= 30)))`

### customers

The maker's own customers. Only what is needed to quote and reach them. Personal data: yes.

| Column     | Type                                     | Null | What it holds                                                                                                                                     |
| ---------- | ---------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| id         | uuid (default gen_random_uuid())         | no   | The customer's id. Personal data: no.                                                                                                             |
| org_id     | uuid                                     | no   | The shop whose customer this is. Personal data: no.                                                                                               |
| name       | text                                     | no   | The customer's name. Personal data: yes.                                                                                                          |
| email      | text                                     | yes  | The customer's email address, if the maker has it. Personal data: yes.                                                                            |
| phone      | text                                     | yes  | The customer's phone number, if the maker has it. Personal data: yes.                                                                             |
| note       | text                                     | yes  | The maker's own note about the customer. Personal data: yes.                                                                                      |
| created_at | timestamp with time zone (default now()) | no   | When the customer was added. Personal data: no.                                                                                                   |
| source     | text                                     | yes  | Where the customer came from, if the maker said: word_of_mouth, repeat, website, social, marketplace, show_or_market or other. Personal data: no. |
| updated_at | timestamp with time zone (default now()) | no   | When the customer last changed. Personal data: no.                                                                                                |

Keys:

- UNIQUE (org_id, id)
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE

Checks:

- `CHECK ((length(email) <= 254))`
- `CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 120)))`
- `CHECK ((length(note) <= 2000))`
- `CHECK ((length(phone) <= 40))`
- `CHECK ((source = ANY (ARRAY['word_of_mouth'::text, 'repeat'::text, 'website'::text, 'social'::text, 'marketplace'::text, 'show_or_market'::text, 'other'::text])))`

### quotes

A quote for one piece of work. Its prices live in quote_versions. Personal data: no.

| Column      | Type                                     | Null | What it holds                                                                                                                                              |
| ----------- | ---------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id          | uuid (default gen_random_uuid())         | no   | The quote's id. Personal data: no.                                                                                                                         |
| org_id      | uuid                                     | no   | The shop. Personal data: no.                                                                                                                               |
| customer_id | uuid                                     | yes  | The customer the quote is for, if any. Cleared if the customer is deleted. Personal data: no.                                                              |
| job_type_id | uuid                                     | yes  | The kind of work, if any. Personal data: no.                                                                                                               |
| title       | text                                     | no   | A short title the customer sees, for example "Walnut bookcase". Personal data: no.                                                                         |
| status      | text (default 'draft')                   | no   | draft, sent, approved, declined, expired or cancelled. Set to approved by app.approve_public_quote. Personal data: no.                                     |
| created_at  | timestamp with time zone (default now()) | no   | When the quote was started. Personal data: no.                                                                                                             |
| updated_at  | timestamp with time zone (default now()) | no   | When the quote last changed. Personal data: no.                                                                                                            |
| lost_reason | text                                     | yes  | Why the customer said no, if the maker said: price, timing, went_elsewhere, no_answer, changed_mind or other. Only on a declined quote. Personal data: no. |

Keys:

- UNIQUE (org_id, id)
- FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, id) ON DELETE SET NULL (customer_id)
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- FOREIGN KEY (org_id, job_type_id) REFERENCES job_types(org_id, id) ON DELETE SET NULL (job_type_id)

Checks:

- `CHECK ((status = ANY (ARRAY['draft'::text, 'sent'::text, 'approved'::text, 'declined'::text, 'expired'::text, 'cancelled'::text])))`
- `CHECK (((length(btrim(title)) >= 1) AND (length(btrim(title)) <= 200)))`
- `CHECK ((lost_reason = ANY (ARRAY['price'::text, 'timing'::text, 'went_elsewhere'::text, 'no_answer'::text, 'changed_mind'::text, 'other'::text])))`
- `quotes_lost_reason_declined`: `CHECK (((lost_reason IS NULL) OR (status = 'declined'::text)))` (0008: a reason goes only with declined, so it is cleared when the quote leaves declined)

### quote_versions

One priced version of a quote: the exact engine input and result. Frozen once sent_at is set: the database refuses any change or delete. Personal data: no.

| Column          | Type                                     | Null | What it holds                                                                                                                                                                                                                                    |
| --------------- | ---------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| id              | uuid (default gen_random_uuid())         | no   | The version's id. Personal data: no.                                                                                                                                                                                                             |
| org_id          | uuid                                     | no   | The shop. Personal data: no.                                                                                                                                                                                                                     |
| quote_id        | uuid                                     | no   | The quote this is a version of. Personal data: no.                                                                                                                                                                                               |
| version_no      | integer                                  | no   | Version number within the quote, from 1. Filled with the next number when left out. Personal data: no.                                                                                                                                           |
| engine_input    | jsonb                                    | no   | The exact input given to the pricing engine. Personal data: no.                                                                                                                                                                                  |
| engine_result   | jsonb                                    | no   | The engine's full result, with its working. Personal data: no.                                                                                                                                                                                   |
| engine_version  | text                                     | no   | ENGINE_VERSION of the engine that priced it. Personal data: no.                                                                                                                                                                                  |
| materials_cents | bigint                                   | no   | Materials total in cents (waste included). Personal data: no.                                                                                                                                                                                    |
| labour_cents    | bigint                                   | no   | Labour total in cents. Personal data: no.                                                                                                                                                                                                        |
| extras_cents    | bigint                                   | no   | Extras total in cents. Personal data: no.                                                                                                                                                                                                        |
| cost_cents      | bigint                                   | no   | Job cost in cents (materials + labour + extras). Personal data: no.                                                                                                                                                                              |
| price_cents     | bigint                                   | no   | The price the customer pays, in cents. Personal data: no.                                                                                                                                                                                        |
| deposit_cents   | bigint (default 0)                       | no   | The deposit asked for, in cents (not more than the price). Personal data: no.                                                                                                                                                                    |
| fingerprint     | text                                     | no   | SHA-256 (hex) of the version's contents, made by the server. The customer approves this exact fingerprint. Personal data: no.                                                                                                                    |
| sent_at         | timestamp with time zone                 | yes  | When the version was sent. Once set, the version and its lines can never change. Personal data: no.                                                                                                                                              |
| created_at      | timestamp with time zone (default now()) | no   | When the version was made. Personal data: no.                                                                                                                                                                                                    |
| created_by      | uuid                                     | yes  | Who made it (set by the database to the signed-in user). Personal data: no.                                                                                                                                                                      |
| customer_lines  | jsonb (default '[]')                     | no   | JSON array of the lines the customer will see, written by the maker: each has a description and may have quantity, unit and amount_cents, nothing else. At most 50. Copied into the customer's copy when the version is sent. Personal data: no. |

Keys:

- UNIQUE (org_id, id)
- UNIQUE (org_id, quote_id, id)
- UNIQUE (org_id, quote_id, version_no)
- FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- FOREIGN KEY (org_id, quote_id) REFERENCES quotes(org_id, id) ON DELETE CASCADE

Checks:

- `CHECK (((deposit_cents >= 0) AND (deposit_cents <= price_cents)))`
- `CHECK ((cost_cents >= 0))`
- `CHECK (public_lines_ok(customer_lines))`
- `CHECK (CASE WHEN (jsonb_typeof(customer_lines) = 'array'::text) THEN (jsonb_array_length(customer_lines) <= 50) ELSE false END)`
- `CHECK ((jsonb_typeof(engine_input) = 'object'::text))`
- `CHECK ((jsonb_typeof(engine_result) = 'object'::text))`
- `CHECK (((length(engine_version) >= 1) AND (length(engine_version) <= 40)))`
- `CHECK ((extras_cents >= 0))`
- `CHECK (is_sha256_hex(fingerprint))`
- `CHECK ((labour_cents >= 0))`
- `CHECK ((materials_cents >= 0))`
- `CHECK ((price_cents >= 0))`
- `CHECK ((version_no > 0))`

### quote_lines

The lines of a quote version as rows, for reports. Frozen with their version. Personal data: no.

| Column           | Type                                     | Null | What it holds                                                                                      |
| ---------------- | ---------------------------------------- | ---- | -------------------------------------------------------------------------------------------------- |
| id               | uuid (default gen_random_uuid())         | no   | The line's id. Personal data: no.                                                                  |
| org_id           | uuid                                     | no   | The shop. Personal data: no.                                                                       |
| quote_version_id | uuid                                     | no   | The version the line belongs to. Personal data: no.                                                |
| position         | integer                                  | no   | Order of the line within the version, from 0. Personal data: no.                                   |
| kind             | text                                     | no   | material, labour or extra. Personal data: no.                                                      |
| name             | text                                     | no   | What the line is, for example "Walnut, 4/4". Personal data: no.                                    |
| quantity         | numeric(12,3)                            | yes  | How many units (3 decimal places), for materials. Personal data: no.                               |
| unit             | text                                     | yes  | The unit, for example each, board_foot, square_foot, linear_foot, hour, minute. Personal data: no. |
| unit_cost_cents  | bigint                                   | yes  | Cost of one unit in cents, for materials and extras. Personal data: no.                            |
| waste_percent    | numeric(6,2)                             | yes  | Waste allowance percent (2 decimal places, 0 to 1000), for materials. Personal data: no.           |
| stage            | text                                     | yes  | The stage key, for labour lines. Personal data: no.                                                |
| minutes          | integer                                  | yes  | Minutes of work, for labour lines. Personal data: no.                                              |
| total_cents      | bigint                                   | no   | The line total in cents, rounded once by the engine. Personal data: no.                            |
| created_at       | timestamp with time zone (default now()) | no   | When the line was made. Personal data: no.                                                         |

Keys:

- UNIQUE (org_id, id)
- UNIQUE (org_id, quote_version_id, "position")
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- FOREIGN KEY (org_id, quote_version_id) REFERENCES quote_versions(org_id, id) ON DELETE CASCADE

Checks:

- `CHECK (((kind <> 'material'::text) OR ((quantity IS NOT NULL) AND (unit_cost_cents IS NOT NULL))))`
- `CHECK (((kind <> 'labour'::text) OR (minutes IS NOT NULL)))`
- `CHECK ((kind = ANY (ARRAY['material'::text, 'labour'::text, 'extra'::text])))`
- `CHECK ((minutes >= 0))`
- `CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 200)))`
- `CHECK (("position" >= 0))`
- `CHECK ((quantity >= (0)::numeric))`
- `CHECK (((length(stage) >= 1) AND (length(stage) <= 40)))`
- `CHECK ((total_cents >= 0))`
- `CHECK (((length(unit) >= 1) AND (length(unit) <= 30)))`
- `CHECK ((unit_cost_cents >= 0))`
- `CHECK ((waste_percent >= (0)::numeric))`
- `CHECK ((waste_percent <= (1000)::numeric))`

### approvals

A customer's approval of one exact quote version. Written only by app.approve_public_quote. One per version. Personal data: yes.

| Column           | Type                                     | Null | What it holds                                                         |
| ---------------- | ---------------------------------------- | ---- | --------------------------------------------------------------------- |
| id               | uuid (default gen_random_uuid())         | no   | The approval's id. Personal data: no.                                 |
| org_id           | uuid                                     | no   | The shop. Personal data: no.                                          |
| quote_version_id | uuid                                     | no   | The version approved. Personal data: no.                              |
| share_link_id    | uuid                                     | yes  | The link the customer approved through. Personal data: no.            |
| typed_name       | text                                     | no   | The name the customer typed to approve. Personal data: yes.           |
| approved_at      | timestamp with time zone (default now()) | no   | When they approved. Personal data: no.                                |
| ip_address       | inet                                     | yes  | The internet address the approval came from. Personal data: yes.      |
| device           | text                                     | yes  | The browser's description of itself (user agent). Personal data: yes. |
| consent_wording  | text                                     | no   | The exact approval wording the customer was shown. Personal data: no. |
| fingerprint      | text                                     | no   | The fingerprint of the version approved. Personal data: no.           |

Keys:

- UNIQUE (org_id, id)
- UNIQUE (org_id, quote_version_id)
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- FOREIGN KEY (org_id, quote_version_id) REFERENCES quote_versions(org_id, id) ON DELETE CASCADE
- FOREIGN KEY (org_id, share_link_id) REFERENCES share_links(org_id, id) ON DELETE SET NULL (share_link_id)

Checks:

- `CHECK (((length(btrim(consent_wording)) >= 1) AND (length(btrim(consent_wording)) <= 4000)))`
- `CHECK ((length(device) <= 500))`
- `CHECK (is_sha256_hex(fingerprint))`
- `CHECK (((length(btrim(typed_name)) >= 1) AND (length(btrim(typed_name)) <= 200)))`

### jobs

Work the customer said yes to: made from a sent (approved) quote version. One job per quote. Personal data: yes (the deposit note).

`quote_version_id` is the version the job is measured against. Since 0007 it moves to the version of an approved change to the job, and only that way (BB007).

| Column              | Type                                     | Null | What it holds                                                                                        |
| ------------------- | ---------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------- |
| id                  | uuid (default gen_random_uuid())         | no   | The job's id. Personal data: no.                                                                     |
| org_id              | uuid                                     | no   | The shop. Personal data: no.                                                                         |
| quote_id            | uuid                                     | no   | The quote the job came from. Personal data: no.                                                      |
| quote_version_id    | uuid                                     | no   | The sent version the customer approved. Personal data: no.                                           |
| status              | text (default 'open')                    | no   | open, in_progress, done, closed or cancelled. Personal data: no.                                     |
| deposit_cents       | bigint (default 0)                       | no   | The deposit amount in cents. Personal data: no.                                                      |
| deposit_received_at | timestamp with time zone                 | yes  | When the maker marked the deposit received (paid through their own payment link). Personal data: no. |
| deposit_note        | text                                     | yes  | The maker's note about the deposit. Personal data: yes.                                              |
| created_at          | timestamp with time zone (default now()) | no   | When the job was made. Personal data: no.                                                            |
| updated_at          | timestamp with time zone (default now()) | no   | When the job last changed. Personal data: no.                                                        |

Keys:

- UNIQUE (org_id, id)
- UNIQUE (org_id, id, quote_id)
- UNIQUE (org_id, quote_id)
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- FOREIGN KEY (org_id, quote_id, quote_version_id) REFERENCES quote_versions(org_id, quote_id, id) ON DELETE CASCADE

Checks:

- `CHECK ((deposit_cents >= 0))`
- `CHECK ((length(deposit_note) <= 500))`
- `CHECK ((status = ANY (ARRAY['open'::text, 'in_progress'::text, 'done'::text, 'closed'::text, 'cancelled'::text])))`

### time_entries

Time logged against a job by stage. Only ever added: a correction is a new row, and the old row is marked replaced. Never deleted. Personal data: yes (the note).

| Column         | Type                                     | Null | What it holds                                                                                                                |
| -------------- | ---------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------- |
| id             | uuid (default gen_random_uuid())         | no   | The entry's id. Personal data: no.                                                                                           |
| org_id         | uuid                                     | no   | The shop. Personal data: no.                                                                                                 |
| job_id         | uuid                                     | no   | The job. Personal data: no.                                                                                                  |
| stage          | text                                     | no   | The stage key the time was spent on. Personal data: no.                                                                      |
| started_at     | timestamp with time zone                 | yes  | When the timer started, if a timer was used. Personal data: no.                                                              |
| ended_at       | timestamp with time zone                 | yes  | When the timer stopped, if a timer was used. Personal data: no.                                                              |
| minutes        | integer                                  | no   | Minutes of work (0 to 10080). Personal data: no.                                                                             |
| note           | text                                     | yes  | The maker's note on the entry. Personal data: yes.                                                                           |
| client_id      | uuid (default gen_random_uuid())         | no   | The id the phone made for the entry while offline. Unique per shop, so a resend never makes a second row. Personal data: no. |
| logged_by      | uuid                                     | yes  | Who logged it (set by the database to the signed-in user). Personal data: no.                                                |
| created_at     | timestamp with time zone (default now()) | no   | When the server received the entry. Personal data: no.                                                                       |
| replaced_by_id | uuid                                     | yes  | The correcting entry (on the same job) that replaces this one, if any. Personal data: no.                                    |
| replaced_at    | timestamp with time zone                 | yes  | When this entry was replaced (set by the database). Personal data: no.                                                       |

Keys:

- UNIQUE (org_id, client_id)
- UNIQUE (org_id, id)
- FOREIGN KEY (logged_by) REFERENCES users(id) ON DELETE SET NULL
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- FOREIGN KEY (org_id, job_id) REFERENCES jobs(org_id, id) ON DELETE CASCADE
- FOREIGN KEY (org_id, replaced_by_id) REFERENCES time_entries(org_id, id) ON DELETE CASCADE

Checks:

- `CHECK (((ended_at IS NULL) OR (started_at IS NULL) OR (ended_at >= started_at)))`
- `CHECK (((replaced_by_id IS NULL) = (replaced_at IS NULL)))`
- `CHECK ((replaced_by_id IS DISTINCT FROM id))`
- `CHECK (((minutes >= 0) AND (minutes <= 10080)))`
- `CHECK ((length(note) <= 1000))`
- `CHECK (((length(stage) >= 1) AND (length(stage) <= 40)))`

### expenses

Money really spent on a job: materials and extras. Personal data: no.

| Column          | Type                                     | Null | What it holds                                                                |
| --------------- | ---------------------------------------- | ---- | ---------------------------------------------------------------------------- |
| id              | uuid (default gen_random_uuid())         | no   | The expense's id. Personal data: no.                                         |
| org_id          | uuid                                     | no   | The shop. Personal data: no.                                                 |
| job_id          | uuid                                     | no   | The job. Personal data: no.                                                  |
| kind            | text                                     | no   | material or extra. Personal data: no.                                        |
| name            | text                                     | no   | What was bought. Personal data: no.                                          |
| amount_cents    | bigint                                   | no   | What it cost, in cents. Personal data: no.                                   |
| spent_on        | date (default CURRENT_DATE)              | no   | The day it was bought. Personal data: no.                                    |
| receipt_file_id | uuid                                     | yes  | The receipt photo in files, if any. Personal data: no.                       |
| created_at      | timestamp with time zone (default now()) | no   | When it was added. Personal data: no.                                        |
| created_by      | uuid                                     | yes  | Who added it (set by the database to the signed-in user). Personal data: no. |

Keys:

- UNIQUE (org_id, id)
- FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- FOREIGN KEY (org_id, job_id) REFERENCES jobs(org_id, id) ON DELETE CASCADE
- FOREIGN KEY (org_id, receipt_file_id) REFERENCES files(org_id, id) ON DELETE SET NULL (receipt_file_id)

Checks:

- `CHECK ((amount_cents >= 0))`
- `CHECK ((kind = ANY (ARRAY['material'::text, 'extra'::text])))`
- `CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 200)))`

### change_orders

A change to a job, priced as a new version of the job's own quote. The job keeps its version until the change is approved. One open change per job. Personal data: yes (the reason).

| Column              | Type                                     | Null | What it holds                                                                                                                                                                           |
| ------------------- | ---------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id                  | uuid (default gen_random_uuid())         | no   | The change order's id. Personal data: no.                                                                                                                                               |
| org_id              | uuid                                     | no   | The shop. Personal data: no.                                                                                                                                                            |
| job_id              | uuid                                     | no   | The job that changed. Personal data: no.                                                                                                                                                |
| quote_id            | uuid                                     | no   | The job's quote (the new version belongs to it). Personal data: no.                                                                                                                     |
| quote_version_id    | uuid                                     | no   | The new quote version with the change. Personal data: no.                                                                                                                               |
| reason              | text                                     | no   | Why the job changed, in the maker's words. Personal data: yes.                                                                                                                          |
| created_at          | timestamp with time zone (default now()) | no   | When it was added. Personal data: no.                                                                                                                                                   |
| created_by          | uuid                                     | yes  | Who added it (set by the database to the signed-in user). Personal data: no.                                                                                                            |
| status              | text (default 'open')                    | no   | open (waiting: a draft or sent to the customer), approved (the job moved to its version) or dropped (never counts; its version can never be approved or get a link). Personal data: no. |
| decided_at          | timestamp with time zone                 | yes  | When it was approved or dropped (set by the database). Empty while open. Personal data: no.                                                                                             |
| previous_version_id | uuid                                     | no   | The version the job was measured against when the change started; the customer sees its total as the earlier total. Personal data: no.                                                  |

Keys:

- UNIQUE (org_id, id)
- UNIQUE (org_id, quote_version_id)
- UNIQUE (org_id, job_id) WHERE status = 'open' (index `change_orders_one_open`)
- FOREIGN KEY (org_id, quote_id, previous_version_id) REFERENCES quote_versions(org_id, quote_id, id) ON DELETE CASCADE
- FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- FOREIGN KEY (org_id, job_id, quote_id) REFERENCES jobs(org_id, id, quote_id) ON DELETE CASCADE
- FOREIGN KEY (org_id, quote_id, quote_version_id) REFERENCES quote_versions(org_id, quote_id, id) ON DELETE CASCADE

Checks:

- `CHECK (((length(btrim(reason)) >= 1) AND (length(btrim(reason)) <= 1000)))`
- `CHECK ((status = ANY (ARRAY['open'::text, 'approved'::text, 'dropped'::text])))`
- `CHECK ((previous_version_id <> quote_version_id))`
- `CHECK (((status = 'open'::text) = (decided_at IS NULL)))`

### closeouts

A finished job's quoted against actual result, frozen at close. One per job. Personal data: no.

| Column                | Type                                     | Null | What it holds                                                                                                                                                                           |
| --------------------- | ---------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id                    | uuid (default gen_random_uuid())         | no   | The close-out's id. Personal data: no.                                                                                                                                                  |
| org_id                | uuid                                     | no   | The shop. Personal data: no.                                                                                                                                                            |
| job_id                | uuid                                     | no   | The job closed. Personal data: no.                                                                                                                                                      |
| snapshot              | jsonb                                    | no   | The engine's quoted and actual numbers by stage (minutes and cents) with its working. Personal data: no.                                                                                |
| price_cents           | bigint                                   | no   | The price the job was sold for, in cents. Personal data: no.                                                                                                                            |
| actual_cost_cents     | bigint                                   | no   | Actual materials and extras spent, in cents. Personal data: no.                                                                                                                         |
| profit_per_hour_cents | bigint                                   | no   | What each hour really paid, in cents (negative when the job lost money). Personal data: no.                                                                                             |
| engine_version        | text                                     | no   | ENGINE_VERSION of the engine that worked it out. Personal data: no.                                                                                                                     |
| closed_at             | timestamp with time zone (default now()) | no   | When the job was closed. Personal data: no.                                                                                                                                             |
| closed_by             | uuid                                     | yes  | Who closed it (set by the database to the signed-in user). Personal data: no.                                                                                                           |
| over_reason           | text                                     | yes  | Why the job ran over, if the maker said: underestimated, customer_changes, materials, rework, interruptions or other. Written with the close-out and frozen with it. Personal data: no. |

Keys:

- UNIQUE (org_id, id)
- UNIQUE (org_id, job_id)
- FOREIGN KEY (closed_by) REFERENCES users(id) ON DELETE SET NULL
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- FOREIGN KEY (org_id, job_id) REFERENCES jobs(org_id, id) ON DELETE CASCADE

Checks:

- `CHECK ((actual_cost_cents >= 0))`
- `CHECK (((length(engine_version) >= 1) AND (length(engine_version) <= 40)))`
- `CHECK ((price_cents >= 0))`
- `CHECK ((jsonb_typeof(snapshot) = 'object'::text))`
- `CHECK ((over_reason = ANY (ARRAY['underestimated'::text, 'customer_changes'::text, 'materials'::text, 'rework'::text, 'interruptions'::text, 'other'::text])))`

### suggestions

A proposed stage multiplier for a kind of work, worked out from closed jobs. Never changes a price by itself. Personal data: no.

| Column              | Type                                     | Null | What it holds                                                                         |
| ------------------- | ---------------------------------------- | ---- | ------------------------------------------------------------------------------------- |
| id                  | uuid (default gen_random_uuid())         | no   | The suggestion's id. Personal data: no.                                               |
| org_id              | uuid                                     | no   | The shop. Personal data: no.                                                          |
| job_type_id         | uuid                                     | no   | The kind of work. Personal data: no.                                                  |
| stage               | text                                     | no   | The stage key. Personal data: no.                                                     |
| multiplier          | numeric(6,3)                             | no   | The suggested multiplier (3 decimal places). Personal data: no.                       |
| status              | text (default 'offered')                 | no   | offered, accepted, edited or dismissed. Personal data: no.                            |
| accepted_multiplier | numeric(6,3)                             | yes  | The multiplier the maker accepted (the suggestion, or their edit). Personal data: no. |
| engine_version      | text                                     | no   | ENGINE_VERSION of the engine that suggested it. Personal data: no.                    |
| created_at          | timestamp with time zone (default now()) | no   | When it was offered. Personal data: no.                                               |
| decided_at          | timestamp with time zone                 | yes  | When the maker decided. Personal data: no.                                            |
| decided_by          | uuid                                     | yes  | Who decided (set by the database to the signed-in user). Personal data: no.           |

Keys:

- UNIQUE (org_id, id)
- FOREIGN KEY (decided_by) REFERENCES users(id) ON DELETE SET NULL
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- FOREIGN KEY (org_id, job_type_id) REFERENCES job_types(org_id, id) ON DELETE CASCADE

Checks:

- `CHECK ((accepted_multiplier > (0)::numeric))`
- `CHECK (((status = 'offered'::text) = (decided_at IS NULL)))`
- `CHECK (((status <> ALL (ARRAY['accepted'::text, 'edited'::text])) OR (accepted_multiplier IS NOT NULL)))`
- `CHECK (((length(engine_version) >= 1) AND (length(engine_version) <= 40)))`
- `CHECK ((multiplier > (0)::numeric))`
- `CHECK (((length(stage) >= 1) AND (length(stage) <= 40)))`
- `CHECK ((status = ANY (ARRAY['offered'::text, 'accepted'::text, 'edited'::text, 'dismissed'::text])))`

### suggestion_jobs

The closed jobs behind each suggestion (the job ids it came from). Personal data: no.

| Column        | Type                             | Null | What it holds                                |
| ------------- | -------------------------------- | ---- | -------------------------------------------- |
| id            | uuid (default gen_random_uuid()) | no   | The link's id. Personal data: no.            |
| org_id        | uuid                             | no   | The shop. Personal data: no.                 |
| suggestion_id | uuid                             | no   | The suggestion. Personal data: no.           |
| job_id        | uuid                             | no   | One closed job behind it. Personal data: no. |

Keys:

- UNIQUE (org_id, id)
- UNIQUE (org_id, suggestion_id, job_id)
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- FOREIGN KEY (org_id, job_id) REFERENCES jobs(org_id, id) ON DELETE CASCADE
- FOREIGN KEY (org_id, suggestion_id) REFERENCES suggestions(org_id, id) ON DELETE CASCADE

### share_links

A private link to one sent quote version. Only the SHA-256 of the long random token is kept. Personal data: no.

| Column           | Type                                     | Null | What it holds                                                                                                                         |
| ---------------- | ---------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------- |
| id               | uuid (default gen_random_uuid())         | no   | The link's id. Never shown in a web address. Personal data: no.                                                                       |
| org_id           | uuid                                     | no   | The shop. Personal data: no.                                                                                                          |
| quote_version_id | uuid                                     | no   | The sent version the link shows. Personal data: no.                                                                                   |
| token_hash       | text                                     | no   | SHA-256 (hex) of the random token in the link. The token itself is never stored. Personal data: no.                                   |
| expires_at       | timestamp with time zone                 | no   | When the link stops working. It can only ever move sooner, never later. Personal data: no.                                            |
| revoked_at       | timestamp with time zone                 | yes  | When the maker turned the link off, if they did. Once set it never changes, so a turned-off link stays off. Personal data: no.        |
| created_at       | timestamp with time zone (default now()) | no   | When the link was made. Personal data: no.                                                                                            |
| created_by       | uuid                                     | yes  | Who made it (set by the database to the signed-in user). Personal data: no.                                                           |
| first_opened_at  | timestamp with time zone                 | yes  | When the customer first opened the link (set by the database when the customer's page reads it). Empty until then. Personal data: no. |
| last_opened_at   | timestamp with time zone                 | yes  | When the customer last opened the link (set by the database). Empty until the first time. Personal data: no.                          |
| times_opened     | integer (default 0)                      | no   | How many times the customer's page was opened through this link (set by the database). 0 means not opened yet. Personal data: no.     |

Keys:

- UNIQUE (org_id, id)
- UNIQUE (token_hash)
- FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- FOREIGN KEY (org_id, quote_version_id) REFERENCES quote_versions(org_id, id) ON DELETE CASCADE

Checks:

- `CHECK (is_sha256_hex(token_hash))`
- `CHECK ((times_opened >= 0))`
- `share_links_opened`: `CHECK ((((times_opened = 0) = (first_opened_at IS NULL)) AND ((first_opened_at IS NULL) = (last_opened_at IS NULL)) AND ((first_opened_at IS NULL) OR (first_opened_at <= last_opened_at))))`

Since 0008 the three opened columns are written only by `app.public_quote_by_token_hash`: `bb_app` has no update on them, the trigger `share_links_start_unopened` resets them on every insert, and the audit log skips a change that touches only them.

Since 0010 the trigger `share_links_guard` keeps, for every role, a link that
was turned off off (`revoked_at` never changes once set) and a link's end from
moving later (`expires_at` may only move sooner), SQLSTATE `BB008`. `bb_app`
may update `revoked_at` only; no route changes `expires_at`.

### public_quotes

The cleaned copy of a sent version that the customer may see. Never holds costs, hours, margin or the customer list. Never changed or deleted once written, except with the whole shop. Personal data: yes (the reason for a change to a job, in the maker's words).

| Column              | Type                                     | Null | What it holds                                                                                                                                        |
| ------------------- | ---------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| id                  | uuid (default gen_random_uuid())         | no   | The copy's id. Personal data: no.                                                                                                                    |
| org_id              | uuid                                     | no   | The shop. Personal data: no.                                                                                                                         |
| quote_version_id    | uuid                                     | no   | The sent version this is a copy of (one copy per version). Personal data: no.                                                                        |
| shop_name           | text                                     | no   | The shop name to show. Personal data: no.                                                                                                            |
| quote_title         | text                                     | no   | The quote title to show. Personal data: no.                                                                                                          |
| lines               | jsonb                                    | no   | JSON array of lines to show: each has a description and may have quantity, unit and amount_cents (a price to show), nothing else. Personal data: no. |
| total_cents         | bigint                                   | no   | The price to show, in cents. Equals the version's price. Personal data: no.                                                                          |
| deposit_cents       | bigint (default 0)                       | no   | The deposit to show, in cents. Equals the version's deposit. Personal data: no.                                                                      |
| payment_link        | text                                     | yes  | The maker's payment link to show, if any. Personal data: no.                                                                                         |
| consent_wording     | text                                     | no   | The exact approval wording shown to the customer. Copied into the approval. Personal data: no.                                                       |
| fingerprint         | text                                     | no   | The version's fingerprint, which the customer approves. Personal data: no.                                                                           |
| created_at          | timestamp with time zone (default now()) | no   | When the copy was made. Personal data: no.                                                                                                           |
| change_reason       | text                                     | yes  | For a change to a job: why it changed, in the maker's words, as on the change order. Empty for a first quote. Personal data: yes.                    |
| earlier_total_cents | bigint                                   | yes  | For a change to a job: the total of the version the job had when the change started, in cents. Empty for a first quote. Personal data: no.           |

Keys:

- UNIQUE (org_id, id)
- UNIQUE (org_id, quote_version_id)
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- FOREIGN KEY (org_id, quote_version_id) REFERENCES quote_versions(org_id, id) ON DELETE CASCADE

Checks:

- `CHECK (((deposit_cents >= 0) AND (deposit_cents <= total_cents)))`
- `CHECK (((length(btrim(consent_wording)) >= 1) AND (length(btrim(consent_wording)) <= 4000)))`
- `CHECK (is_sha256_hex(fingerprint))`
- `CHECK (public_lines_ok(lines))`
- `CHECK (((payment_link ~ '^https://[^\s]+$'::text) AND (length(payment_link) <= 500)))`
- `CHECK (((length(btrim(quote_title)) >= 1) AND (length(btrim(quote_title)) <= 200)))`
- `CHECK (((length(btrim(shop_name)) >= 1) AND (length(btrim(shop_name)) <= 120)))`
- `CHECK ((total_cents >= 0))`
- `CHECK (((length(btrim(change_reason)) >= 1) AND (length(btrim(change_reason)) <= 1000)))`
- `CHECK ((earlier_total_cents >= 0))`
- `CHECK (((change_reason IS NULL) = (earlier_total_cents IS NULL)))`

Since 0010 the trigger `public_quotes_frozen` refuses every update and delete
of a copy, for every role (SQLSTATE `BB001`), except the delete that comes from
deleting the whole shop. `bb_app` may only read and insert: sending writes the
copy once, in the same transaction that freezes the version.

### subscriptions

A copy of the shop's subscription as the billing provider holds it. The provider stays the source of truth. Personal data: no.

| Column                   | Type                                     | Null | What it holds                                                                               |
| ------------------------ | ---------------------------------------- | ---- | ------------------------------------------------------------------------------------------- |
| id                       | uuid (default gen_random_uuid())         | no   | The row's id. Personal data: no.                                                            |
| org_id                   | uuid                                     | no   | The shop (one subscription per shop). Personal data: no.                                    |
| provider                 | text (default 'stripe')                  | no   | The billing provider: stripe. Personal data: no.                                            |
| provider_customer_id     | text                                     | yes  | The provider's customer id for the shop. Personal data: no.                                 |
| provider_subscription_id | text                                     | yes  | The provider's subscription id. Personal data: no.                                          |
| plan                     | text                                     | no   | The plan name. Personal data: no.                                                           |
| status                   | text                                     | no   | The provider's status, for example trialing, active, past_due, canceled. Personal data: no. |
| current_period_end       | timestamp with time zone                 | yes  | When the paid period ends. Personal data: no.                                               |
| cancel_at_period_end     | boolean (default false)                  | no   | True when it will stop at the end of the period. Personal data: no.                         |
| created_at               | timestamp with time zone (default now()) | no   | When the row was made. Personal data: no.                                                   |
| updated_at               | timestamp with time zone (default now()) | no   | When the row last changed. Personal data: no.                                               |

Keys:

- UNIQUE (org_id)
- UNIQUE (provider_subscription_id)
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE

Checks:

- `CHECK (((length(plan) >= 1) AND (length(plan) <= 60)))`
- `CHECK ((provider = 'stripe'::text))`
- `CHECK (((length(provider_customer_id) >= 1) AND (length(provider_customer_id) <= 100)))`
- `CHECK (((length(provider_subscription_id) >= 1) AND (length(provider_subscription_id) <= 100)))`
- `CHECK ((status = ANY (ARRAY['trialing'::text, 'active'::text, 'past_due'::text, 'canceled'::text, 'incomplete'::text, 'incomplete_expired'::text, 'unpaid'::text, 'paused'::text])))`

### events

Usage counts: a name, the shop, a time and a few plain fields. Never a customer's name, an email or free text. When a shop is deleted its events lose the shop's id. Personal data: no.

| Column          | Type                                     | Null | What it holds                                                                                             |
| --------------- | ---------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------- |
| id              | uuid (default gen_random_uuid())         | no   | The event's id. Personal data: no.                                                                        |
| org_id          | uuid                                     | yes  | The shop. Null only after the shop was deleted (then shop_deleted_at is set). Personal data: no.          |
| name            | text                                     | no   | What happened, for example quote_sent or time_logged. Personal data: no.                                  |
| occurred_at     | timestamp with time zone (default now()) | no   | When it happened. Personal data: no.                                                                      |
| props           | jsonb (default '{}')                     | no   | A flat JSON object of at most 16 plain values (numbers, booleans, short codes). Personal data: no.        |
| shop_deleted_at | timestamp with time zone                 | yes  | When the shop was deleted and this event lost its shop id; null while the shop exists. Personal data: no. |

Keys:

- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE SET NULL

Checks:

- `CHECK (((org_id IS NOT NULL) OR (shop_deleted_at IS NOT NULL)))`
- `CHECK ((name ~ '^[a-z][a-z0-9_]{1,62}$'::text))`
- `CHECK (event_props_ok(props))`

### audit_log

Who did what to which row, and when. Written only by the database (app.audit_row); the app can read it. Values are never copied here. Personal data: no.

| Column          | Type                                     | Null | What it holds                                                                                          |
| --------------- | ---------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------ |
| id              | uuid (default gen_random_uuid())         | no   | The entry's id. Personal data: no.                                                                     |
| org_id          | uuid                                     | no   | The shop. Personal data: no.                                                                           |
| actor_user_id   | uuid                                     | yes  | The signed-in user who did it; null for the customer's approval and for the system. Personal data: no. |
| action          | text                                     | no   | insert, update or delete. Personal data: no.                                                           |
| table_name      | text                                     | no   | The table changed. Personal data: no.                                                                  |
| row_id          | uuid                                     | no   | The id of the row changed. Personal data: no.                                                          |
| changed_columns | text[] (default '{}')                    | no   | For an update, the names of the columns that changed. Personal data: no.                               |
| at              | timestamp with time zone (default now()) | no   | When it happened. Personal data: no.                                                                   |

Keys:

- FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE

Checks:

- `CHECK ((action = ANY (ARRAY['insert'::text, 'update'::text, 'delete'::text])))`
- `CHECK (((length(table_name) >= 1) AND (length(table_name) <= 63)))`

### privacy_requests

A person's request to see, correct or delete the data a shop holds about them, and what was done. Personal data: yes.

| Column        | Type                                                   | Null | What it holds                                                        |
| ------------- | ------------------------------------------------------ | ---- | -------------------------------------------------------------------- |
| id            | uuid (default gen_random_uuid())                       | no   | The request's id. Personal data: no.                                 |
| org_id        | uuid                                                   | no   | The shop asked. Personal data: no.                                   |
| kind          | text                                                   | no   | access, deletion or correction. Personal data: no.                   |
| subject_name  | text                                                   | no   | Who the request is about. Personal data: yes.                        |
| subject_email | text                                                   | yes  | How to reach them, if given. Personal data: yes.                     |
| details       | text                                                   | yes  | What they asked for, in their words. Personal data: yes.             |
| status        | text (default 'received')                              | no   | received, in_progress, done or refused. Personal data: no.           |
| received_at   | timestamp with time zone (default now())               | no   | When it was received. Personal data: no.                             |
| due_at        | timestamp with time zone (default (now() + '30 days')) | no   | When it must be answered by (30 days by default). Personal data: no. |
| completed_at  | timestamp with time zone                               | yes  | When it was answered. Personal data: no.                             |

Keys:

- UNIQUE (org_id, id)
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE

Checks:

- `CHECK ((length(details) <= 2000))`
- `CHECK ((kind = ANY (ARRAY['access'::text, 'deletion'::text, 'correction'::text])))`
- `CHECK ((status = ANY (ARRAY['received'::text, 'in_progress'::text, 'done'::text, 'refused'::text])))`
- `CHECK ((length(subject_email) <= 254))`
- `CHECK (((length(btrim(subject_name)) >= 1) AND (length(btrim(subject_name)) <= 120)))`

### exports

A request to export everything the shop has entered, and the file it produced. Personal data: no.

| Column       | Type                                     | Null | What it holds                                                                 |
| ------------ | ---------------------------------------- | ---- | ----------------------------------------------------------------------------- |
| id           | uuid (default gen_random_uuid())         | no   | The export's id. Personal data: no.                                           |
| org_id       | uuid                                     | no   | The shop. Personal data: no.                                                  |
| format       | text                                     | no   | csv_zip (spreadsheet files) or json (one structured file). Personal data: no. |
| status       | text (default 'requested')               | no   | requested, ready, failed or expired. Personal data: no.                       |
| file_id      | uuid                                     | yes  | The export file in files, once ready. Personal data: no.                      |
| requested_by | uuid                                     | yes  | Who asked (set by the database to the signed-in user). Personal data: no.     |
| requested_at | timestamp with time zone (default now()) | no   | When it was asked for. Personal data: no.                                     |
| completed_at | timestamp with time zone                 | yes  | When it was ready or failed. Personal data: no.                               |
| expires_at   | timestamp with time zone                 | yes  | When the file is removed. Personal data: no.                                  |

Keys:

- UNIQUE (org_id, id)
- FOREIGN KEY (org_id, file_id) REFERENCES files(org_id, id) ON DELETE SET NULL (file_id)
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE SET NULL

Checks:

- `CHECK ((format = ANY (ARRAY['csv_zip'::text, 'json'::text])))`
- `CHECK ((status = ANY (ARRAY['requested'::text, 'ready'::text, 'failed'::text, 'expired'::text])))`

### idempotency_keys

One-time keys of create calls, per shop, with the stored response, so a retry never creates twice. Personal data: yes (the stored response).

| Column              | Type                                     | Null | What it holds                                                                                         |
| ------------------- | ---------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------- |
| id                  | uuid (default gen_random_uuid())         | no   | The row's id. Personal data: no.                                                                      |
| org_id              | uuid                                     | no   | The shop. Personal data: no.                                                                          |
| key                 | text                                     | no   | The Idempotency-Key the client sent. Unique per shop. Personal data: no.                              |
| request_fingerprint | text                                     | no   | SHA-256 (hex) of the request, so the same key with a different request is refused. Personal data: no. |
| response_status     | integer                                  | no   | The HTTP status first returned. Personal data: no.                                                    |
| response_body       | jsonb                                    | no   | The response body first returned, sent again on a retry. Personal data: yes.                          |
| created_at          | timestamp with time zone (default now()) | no   | When the key was first used. Personal data: no.                                                       |

Keys:

- UNIQUE (org_id, key)
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE

Checks:

- `CHECK (((length(key) >= 1) AND (length(key) <= 200)))`
- `CHECK (is_sha256_hex(request_fingerprint))`
- `CHECK (((response_status >= 100) AND (response_status <= 599)))`

Indexes (0008): `idempotency_keys_org_created_idx` on `(org_id, created_at)`, for clearing a shop's old keys by age.

### email_outbox

Mail written by the mail adapter instead of sending it (the only mail mode so far). Written only through app.outbox_add, which deletes each message once it is 30 days old. Personal data: yes.

| Column     | Type                                     | Null | What it holds                                                                                     |
| ---------- | ---------------------------------------- | ---- | ------------------------------------------------------------------------------------------------- |
| id         | uuid (default gen_random_uuid())         | no   | The message's id. Personal data: no.                                                              |
| to_email   | text                                     | no   | Who the message is for. Personal data: yes.                                                       |
| subject    | text                                     | no   | The subject line. Personal data: yes.                                                             |
| body       | text                                     | no   | The plain-text body, which may hold a sign-in code. Personal data: yes.                           |
| kind       | text                                     | no   | What the message is, for example sign_in_code or quote_approved. Personal data: no.               |
| created_at | timestamp with time zone (default now()) | no   | When the message was written. The message is deleted once this is 30 days old. Personal data: no. |
| sent_at    | timestamp with time zone                 | yes  | When a real sender sent it; always null for the test sink. Personal data: no.                     |

Checks:

- `CHECK ((length(body) <= 20000))`
- `CHECK ((kind ~ '^[a-z][a-z0-9_]{1,40}$'::text))`
- `CHECK (((length(subject) >= 1) AND (length(subject) <= 200)))`
- `CHECK (((length(to_email) >= 3) AND (length(to_email) <= 254)))`

Indexes (0012): `email_outbox_created_idx` on `(created_at)`, for deleting mail once it is 30 days old.

### files

A stored file (receipt photo, export). The bytes live in the storage adapter at storage_path. Personal data: yes.

| Column       | Type                                     | Null | What it holds                                                                                                                      |
| ------------ | ---------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------- |
| id           | uuid (default gen_random_uuid())         | no   | The file's id. Personal data: no.                                                                                                  |
| org_id       | uuid                                     | no   | The shop. Personal data: no.                                                                                                       |
| kind         | text                                     | no   | receipt, export, photo or other. Personal data: no.                                                                                |
| storage_path | text                                     | no   | Where the storage adapter keeps the bytes: a relative path with no "..". Unique. Personal data: no.                                |
| content_type | text                                     | no   | The file's media type, for example image/jpeg. Personal data: no.                                                                  |
| size_bytes   | bigint                                   | no   | Size in bytes. Personal data: no.                                                                                                  |
| uploaded_by  | uuid                                     | yes  | Who added it (set by the database to the signed-in user). Personal data: no.                                                       |
| created_at   | timestamp with time zone (default now()) | no   | When it was added. Personal data: no.                                                                                              |
| job_id       | uuid                                     | yes  | For a receipt photo: the job it was added to. Empty for other files and for photos added before migration 0008. Personal data: no. |

Keys:

- UNIQUE (org_id, id)
- UNIQUE (storage_path)
- FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE
- FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL
- FOREIGN KEY (org_id, job_id) REFERENCES jobs(org_id, id) ON DELETE SET NULL (job_id)

Checks:

- `CHECK ((content_type ~ '^[a-z]+/[a-zA-Z0-9.+-]+$'::text))`
- `CHECK ((kind = ANY (ARRAY['receipt'::text, 'export'::text, 'photo'::text, 'other'::text])))`
- `CHECK ((size_bytes >= 0))`
- `CHECK ((((length(storage_path) >= 1) AND (length(storage_path) <= 500)) AND (storage_path !~ '(^/|\.\.)'::text)))`
- `files_job_receipt`: `CHECK (((job_id IS NULL) OR (kind = 'receipt'::text)))`

Indexes (0008): `files_job_idx` on `(org_id, job_id) where job_id is not null`. A job's 30-photo cap counts its receipt files by `job_id`, plus any file attached to one of its expenses (so a photo from before 0008 still counts once attached).

## Adding a migration

1. Add `packages/db/migrations/NNNN_what_it_does.sql`, numbered one past the
   last file (four digits, lower-case words). Never edit a file that has been
   merged: `migrate` refuses to run when an applied file's checksum changed.
2. Start it with `set local role bb_owner;` (a test checks this), so
   `bb_owner` owns everything it makes. Fully qualify names (`app.table`).
3. For a new shop-owned table:
   - `id uuid primary key default gen_random_uuid()`,
     `org_id uuid not null references app.organizations (id) on delete cascade`,
     and `unique (org_id, id)` if anything will point at it;
   - links to other shop tables as `foreign key (org_id, x_id) references app.x (org_id, id)`,
     with `on delete cascade` or `on delete set null (x_id)`;
   - money as `bigint` with `check (... >= 0)` where a negative makes no
     sense, times as `timestamptz`;
   - `alter table ... enable row level security; ... force row level security;`
     then `create policy owner_all on app.t to bb_owner using (true) with check (true);`
     and `create policy member_rows on app.t to bb_app using (org_id in (select app.member_org_ids())) with check (org_id in (select app.member_org_ids()));`
   - grant `bb_app` only the commands it needs (column lists for updates where
     only some columns may change); never grant anything to `bb_public` or
     `bb_auth`;
   - a comment on the table and on every column, each ending in
     `Personal data: yes.` or `Personal data: no.` (a table may say
     `Personal data: yes (the note).`; a table that says no may have no
     column that says yes);
   - rows for it in both shops in `seedDemo`, or the isolation tests fail.
4. For a new function: `security definer` only when it must pass row security,
   always `set search_path = pg_catalog, pg_temp`, then
   `revoke execute ... from public` and grant it to exactly the roles that need
   it, and add it to the expected list in `test/schema.test.ts`. A function
   used by a check constraint or a policy must be executable by `bb_app`.
5. Use only Postgres 16 features. PGlite here is a newer Postgres (19), so a
   newer feature would pass the tests and then fail on a Postgres 16 server.
   No extensions are used (`gen_random_uuid()` and `sha256()` are built in).
6. Change in two safe steps when data exists: add the new shape and move the
   data over in one migration, remove the old shape in a later one.
7. Update this README: the table sections are generated from the catalogue
   (column comments verbatim), so keep comments exact.
8. Run `npm test` and `npm run typecheck` in `packages/db`, then
   `npx prettier --check .` from the repository root.

## Tests

`npm test` (vitest, PGlite in memory, no network; about 10 seconds). Each file
builds its own database from nothing.

### Running the tests on a real Postgres server

PGlite is a newer Postgres than the version 16 the design names, and it is
one connection, so it cannot show two things: that nothing newer than
Postgres 16 crept into the SQL, and that many requests at once on pooled
connections stay apart. The same tests run on a real server when
`BB_TEST_PG_URL` is set:

```bash
BB_TEST_PG_URL="postgres://postgres@127.0.0.1:54329/postgres" npm run test:pg
```

Run from the repository root, that runs this package's tests and then the
web app's route tests (`apps/web/tests/unit/server`), whose routes then go
through a login that is only a member of the three app roles.

- Point it only at a throwaway server on this machine, never at one that
  holds real data. The login must be able to create databases and roles.
- Each test file creates its own database named `bb_test_...` (or
  `bb_webtest_...` for the web app) and drops it when it closes. The four
  `bb_` roles and the test login `bb_web_test` are created once for the
  server and stay.
- `test:pg` runs the files one after another, because roles belong to the
  whole server and two files creating them at the same moment would collide.
- `test/real-server.test.ts` runs only here. It signs in the way production
  will (a login that is only a member of `bb_app`, `bb_public` and `bb_auth`)
  and runs 90 requests at once.

Run it two ways before trusting a change to the roles or the first
migration: as a superuser (above), and on a server that has never seen the
`bb_` roles, as a login like a hosted database's administrator:

```sql
create role hosted_admin login createrole createdb nosuperuser nobypassrls;
```

```bash
BB_TEST_PG_URL="postgres://hosted_admin@127.0.0.1:54330/postgres" npm run test:pg
```

Both ways gave the same result. The second way is what found that the first
migration could not run without a superuser, which `migrate()` now handles
(see "Connecting in production").

Last run: 2026-12-05, PostgreSQL 16.15 on this machine, with migrations up to 0013.
As a superuser: this package 155 passed and 2 not applicable (a check that
only makes sense on PGlite, and the check that a login without the right to
back up is refused, which a superuser is not); the web app's routes 481
passed and 1 not applicable (the browser-test hook, which only PGlite can
serve; on the real server its place is taken by a test that the database
refuses it). As the hosted-style admin: the web app's routes gave the same
counts; this package 147 passed and 10 not applicable, because for that admin
the restore check proves instead that `pg_dump` refuses outright (it is
neither a superuser nor allowed to bypass row security; see "A backup that
restores").

| File                          | Proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/schema.test.ts`         | The schema builds from nothing and a second `migrate` changes nothing; a changed applied migration is refused; file naming, `set local role bb_owner`, no secrets or email addresses in migrations. From the catalogue: row security enabled and forced on every table; a `bb_app` policy on every shop table and no open policy for any application role; every table and column commented with its personal-data flag; role attributes and memberships; `bb_public` and `bb_auth` hold no table or column privilege; `bb_owner` owns everything; the exact EXECUTE list per function and role, nothing for `PUBLIC`, a fixed `search_path` everywhere; `org_id not null` on every shop table; every foreign key between shop tables includes `org_id`; every shop table points at `organizations` with cascade.                                                                                                                                                                                                                                                                                                                     |
| `test/isolation.test.ts`      | For every shop-owned table the catalogue lists (so a new table is covered automatically), as a member of shop A on `bb_app`: sees exactly shop A's rows and none of shop B's; cannot update, move or delete a row of shop B (zero rows or refused, and the row is unchanged); cannot move its own row into shop B; cannot insert a row carrying shop B's id; for every foreign key between shop tables, cannot insert a row in shop A that points at a row of shop B (refused by that key, `23503`; where `bb_app` may not insert at all, refused with `42501` and the key is also proven as `bb_owner`), nor update a row to point there. Shop rows and people: the same for `organizations` and `users`. A user with no shop sees nothing but themself; `bb_app` with no or a malformed `app.user_id` sees nothing.                                                                                                                                                                                                                                                                                                                 |
| `test/public.test.ts`         | `bb_public` reads one cleaned quote by its link's hash, with exactly the listed fields and no cost, hours, margin, labour, waste or customer contact anywhere; the same empty answer for a wrong, expired, revoked or malformed link; viewing is counted; it cannot select from any table or call any other function; approving records the exact fingerprint, consent wording, name, address and device, sets the quote approved, and a second approval returns the first; a wrong fingerprint, blank name or dead link writes nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `test/frozen.test.ts`         | A sent version and its lines cannot be changed, deleted or added to, by the shop, `bb_owner` or a superuser, and its fingerprint still matches; an unsent one can be edited and deleted, can be sent, and is then frozen; jobs and links need a sent version. Time entries cannot be edited or deleted (by anyone), only replaced once by another entry on the same job; a resent phone entry is refused; `logged_by` is always the signed-in user. The customer's copy (0010) cannot be changed or deleted by the shop (no privilege), `bb_owner` or a superuser, nor deleted and written again, and goes only with its whole shop; a turned-off link stays off and a link's end only moves sooner, for every role, while turning a link off and the customer's page marking it opened still work.                                                                                                                                                                                                                                                                                                                                   |
| `test/auth.test.ts`           | A code works once, for its address only; expires; locks after five wrong tries; a new code replaces the old; five codes an hour; no new code for a day after 20 wrong tries, while asking often or mistyping a few times is never capped; a session is found by its token hash and gone after sign-out or expiry; purge; the first shop is made once and owned; none of the sign-in tables or functions is reachable by `bb_app` or `bb_public`, and `bb_auth` cannot touch the tables directly. Mail more than 30 days old, to anyone, is deleted when new mail is written (0012).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `test/delete-shop.test.ts`    | Only an owner can delete a shop; deleting shop A leaves no row of A in any shop-owned table, leaves every row of shop B byte-for-byte the same, keeps A's events with no shop id and no ids in their fields, and removes the people who were only in A with their sessions and codes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `test/records.test.ts`        | The audit log records who changed which columns (not values) and cannot be written by the shop; events refuse names, emails, free text, nesting and another shop's id.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `test/context.test.ts`        | `withUser`, `withPublic` and `withAuth` run as the restricted role (not a superuser) with the right user, and the connection is back to `postgres` with no user afterwards, also after a throw and when nested; invalid user ids are refused; the PGlite connection refuses re-entry; either connection rolls back a transaction whose error was swallowed, keeps the outer transaction when a savepoint fails, and reads values as documented.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `test/approval-turns.test.ts` | A live link cannot approve a quote that is no longer open (draft, declined, expired, cancelled) or a version that has been replaced, and writes nothing; it works again once the newer version is gone; a quote approved by hand still takes the customer's own approval; an approved version keeps answering `already_approved`; the customer's page is told the shop's time zone; waste takes 0 to 1000 percent and no more.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `test/change-orders.test.ts`  | Changes to a job (0007): the demo job's change starts from the job's version and the quote is a draft; one open change per job; a change starts open, from the job's version, on a job still going (BB006); the only update is open to approved (sent only) or dropped, once, and nothing else changes, even for the table's owner; a dropped change's version gets no link (BB005) and is never approved, even through a link left on; a job's version moves only to its own approved change and never back, and a job with a change waiting cannot be closed or cancelled (BB007); deleting a draft change deletes its change order and leaves the job and its time as they were; the customer's copy of a change must carry its reason and earlier total, and a first quote's must not (BB003); the customer's page reads both; approving a change moves the job once, keeps its time, records one plain event, and an approved change cannot be dropped; with the 0006 rule, an open change (even a draft) replaces the job's version until it is gone, a dropped change does not count as newer, and a new change after it does. |
| `test/facts.test.ts`          | The one-tap facts (0008): a link starts unopened and each read through the customer's page marks it opened (first time once, last time and count every time); a wrong, expired, revoked or malformed link marks nothing; opening writes a `quote_viewed` event and no audit row, while turning a link off still writes one; `bb_app` cannot set the opened columns and a link it inserts starts unopened; the three columns must agree; shop B never sees shop A's openings. A lost reason only on a declined quote and only from the list, cleared before the quote leaves declined; an over reason from the list, frozen with the close-out; a customer source from the list; none of them visible or settable across shops. `files.job_id` only on a receipt and only a job of the same shop. Both new indexes exist. `auth_verify_code` reads the tables the same number of times with no live code as with a wrong one, and its answers are unchanged.                                                                                                                                                                           |
| `test/real-server.test.ts`    | Only with `BB_TEST_PG_URL`. With the web app's own kind of login (no superuser, no inherit, a member of the three roles only): outside `withUser`, `withPublic` and `withAuth` it can read no table and call no function, cannot create a table and cannot become `bb_owner`; the three doors work; 90 requests at once on pooled connections each see only their own shop and every connection is clean afterwards; a request that throws leaves its connection clean for the next one. An approval and a shop's change to the same quote, on two connections at the same moment, take turns: the approval waits and then refuses the replaced version; the other way round, the shop waits and then sees the quote approved. A change to a job dropped while the customer approves it: the approval waits, then is refused, and the job keeps its version. Two approvals of one change at the same moment: one approves and moves the job, the other waits and answers `already_approved`; the job moved once, with one event.                                                                                                      |

### A backup that restores

Plan test 9 asks that a restore from backup into a scratch database succeeds.
This check proves it on this machine, with the same throwaway server as above
and the backup tools that come with Postgres 16:

```bash
BB_TEST_PG_URL="postgres://postgres@127.0.0.1:54329/postgres" npm run test:restore
```

It runs `test/restore.test.ts` alone (`test:pg` and `npm test` also pick the
file up: `npm test` skips it without `BB_TEST_PG_URL`).

The login must be one that row security does not apply to: a superuser, or a
role with `BYPASSRLS`. Every table forces row security on its owner too, so
for any other login `pg_dump` stops at the first table ("query would be
affected by row-level security policy"). It refuses outright and writes no
backup with rows missing. Run as such a login (the limited administrator on
port 54330 above), the file proves exactly that refusal with one test and
skips the rest. To be checked on a hosted database: whether its administrator
login may take a `pg_dump` backup; the host's own backups are not affected. The tools are looked
for in `/usr/lib/postgresql/16/bin`; set `BB_PG_BIN_DIR` if they are elsewhere.

What it does, in order:

1. Makes a fresh database, applies every migration and the demo seed (two
   invented shops).
2. Takes a backup with `pg_dump` (custom format) and restores it with
   `pg_restore --exit-on-error` into a second, empty database. Owners and
   grants are kept; nothing is stripped.
3. Reads both databases the same way and compares them: the tables, columns
   and their notes (the "Personal data" comments), keys, checks, indexes,
   triggers and functions; the number of rows in every table and a fingerprint
   of every row; row security enabled and forced on every table; every policy;
   every grant on tables, columns, schemas and functions, and the default
   grants; and the record of applied migrations (every file, its checksum and
   the time it was applied). One test changes the copy inside a transaction to
   show the comparison notices a difference, then rolls it back.
4. Signs in to the restored copy the way the web app does (a login that is only
   a member of `bb_app`, `bb_public` and `bb_auth`). A person of shop A sees
   only shop A, a person of shop B only shop B, a change aimed at the other
   shop touches nothing, a person in no shop sees nothing, the customer's link
   still opens one cleaned quote, and the login itself still reads no table.
5. Drops both scratch databases, the login and the backup file afterwards,
   also when a step fails, and fails the run if any is still there.

Two small things the comparison allows for, because they are the same thing
written another way: a rule's text with its brackets taken out (a restore may
group the AND and OR of a check differently), and a schema whose grants are
just its owner's, which the backup leaves out because it is what a new schema
has anyway.

What a restore onto a brand new server needs first. The backup holds one
database. It does not hold roles, role memberships or passwords, because those
belong to the whole server. Before `pg_restore`, as an administrator on the
new server:

- Create the four roles exactly as migration 0001 does, each with
  `nologin nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls`:
  `bb_owner`, `bb_app`, `bb_public`, `bb_auth`. Without them the restore stops
  at the first object that names one.
- Make sure the administrator doing the restore may act as `bb_owner`
  (`grant bb_owner to <administrator>`), because the restore hands each object
  to `bb_owner`. A superuser needs nothing more. On a hosted database whose
  administrator is not a superuser this is to be checked.
- After the restore, create the web app's login again and grant it the three
  roles (see "Connecting in production"). Its password is set there and never
  goes in the backup, the code or a document.
- Restore into an empty database on the same major version (16). The extra roles and settings a host adds on its own are not part of this.

What it does not prove:

- A restore on the hosted database. That is still owed, and waits for the
  owner to pick and open one. The host's own backup service, its schedule and
  its way of restoring are different tools, and are to be checked there.
- That a backup is taken every day, or that point-in-time recovery works.
- Anything about data of real size: the demo shops are tiny, so how long a
  restore takes is not measured.
- Files kept outside the database (receipt photos on disk or in object
  storage): the `files` table is restored, the photos it points at are not part
  of a database backup.
- That a restore onto a server with no roles at all works: the check uses a
  server that already has the roles, as the other real-server tests do. The
  steps above are written down, not run.

Last run: 2026-12-05, PostgreSQL 16.15 on this machine: 9 tests passed in about
3 seconds.

## Demo data

`seedDemo(db)` fills an empty, migrated database with two invented shops
(example.com addresses, 555-01xx phone numbers, documentation-only internet
addresses). Shops, people, memberships and subscriptions are written as
`bb_owner`; everything else through `withUser` as the shop's owner, and
approvals through `withPublic`, so the seed uses the same doors as the app.
Prices are simple demo sums, not the engine's.

| Shop                                   | People                                                            | Data                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A: Birchbrook Demo Joinery (New York)  | Avery Demo (owner, `avery.demo@example.com`), Riley Demo (member) | 3 customers, 2 rate versions, 2 kinds of work, a draft quote, a sent quote with a live, an expired and a revoked link, **5 closed "Built-in bookcase" jobs** (finish always ran long) with time, expenses and close-outs (3 of them with the over reason `underestimated`), a job in progress (deposit in, time logged, one entry corrected, a receipt photo with its `job_id`, an open change order not sent yet, so its quote is a draft), a suggestion for the finish stage linked to the closed jobs, files, an export, a privacy request, an idempotency key, events, audit rows. |
| B: Oak Lantern Demo Woodshop (Chicago) | Jordan Sample (owner, `jordan.sample@example.org`)                | The same shape with 2 customers and 3 closed jobs (2 with an over reason).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| (none)                                 | Noel Nomember (`noel.nomember@example.net`), in no shop           |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Customer sources (0008): the first customer of each shop came by
`word_of_mouth`, shop A's second from the `website`, and each shop's last
customer has none. No quote is declined in the seed, so there is no lost
reason in it; `test/facts.test.ts` sets one where it needs it.

It returns:

```ts
interface DemoSeed {
  shopA: DemoShop;
  shopB: DemoShop;
  outsider: { userId: string; email: string };
}
interface DemoShop {
  orgId: string;
  name: string;
  ownerId: string;
  ownerEmail: string;
  memberId: string | null;
  customerIds: string[];
  jobTypeId: string; // "Built-in bookcase"
  draft: { quoteId: string; versionId: string }; // unsent
  sent: {
    quoteId: string;
    versionId: string;
    fingerprint: string;
    token: string;
    expiredToken: string;
    revokedToken: string;
  };
  openJob: {
    jobId: string;
    quoteId: string;
    versionId: string;
    timeEntryIds: string[];
    replacedEntryId: string;
    changeOrderVersionId: string;
  };
  closedJobIds: string[];
  suggestionId: string;
}
```

`token`, `expiredToken` and `revokedToken` are raw link tokens (only their
SHA-256 is in the database). The demo fingerprint is
`sha256Hex(canonicalJson({ engine_version, input, result }))`
(`demoFingerprint`).

## Notes for other builders

- **The fingerprint is defined by the server, not the database.** The
  database stores it, checks it is 64 hex characters, copies it into the
  customer's copy and the approval, and refuses a copy whose fingerprint
  differs from its version. `demoFingerprint` is only how the demo data makes
  one; the web layer should define its own (with the engine) and use it
  everywhere.
- **Sending a quote**, in one `withUser` transaction: set
  `quote_versions.sent_at`, set `quotes.status = 'sent'`, insert the
  `public_quotes` row (its `lines` are the version's `customer_lines`, the
  maker's own "what you get" list; never built from cost or labour lines),
  insert a `share_links` row with `sha256Hex(token)` and an expiry, then put
  `token` in the link `/q/<token>`. No id ever goes in a web address.
- **Making a job**: insert into `jobs` with the quote and its sent, approved
  version. The database requires the version to be sent; checking that an
  approval exists (or that the maker accepted another way) is the server's
  choice.
- **A time entry from the phone** carries its own `client_id`; resending it
  hits the unique key (`23505`), which the server treats as already saved.
  A correction is a new entry plus
  `update app.time_entries set replaced_by_id = <new id> where id = <old id>`.
- **Deciding a suggestion**: update `status`, `accepted_multiplier` (for
  accepted or edited) and `decided_at` together (a check ties `decided_at` to
  the status); `decided_by` is set by the database.
- **Idempotency**: insert `(org_id, key, request_fingerprint, response_status,
response_body)` after a create succeeds, in the same transaction; on a retry
  with the same key, compare `request_fingerprint` and return the stored
  response.
- **`createPgDb` has not been run against a real Postgres server** here (there
  is none on this machine and no network use is allowed). It shares the
  transaction code with PGlite, which the tests cover, and passes the type
  check. Try it against a throwaway Postgres 16 before staging.
- **Superuser in development.** PGlite connects as the superuser `postgres`,
  which is why tests and the development server can read the mail outbox
  directly. Application code must only use `withUser`, `withPublic` and
  `withAuth`.
