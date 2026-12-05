-- 0002: shops, people, memberships, and the sign-in tables.
set local role bb_owner;

-- ---------------------------------------------------------------------------
-- organizations: one row per shop.
-- ---------------------------------------------------------------------------
create table app.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 120),
  time_zone text not null default 'America/New_York' check (length(time_zone) between 1 and 64),
  default_margin_percent numeric(5, 2) not null default 30
    check (default_margin_percent >= 0 and default_margin_percent < 100),
  default_deposit_percent numeric(5, 2) not null default 0
    check (default_deposit_percent >= 0 and default_deposit_percent <= 100),
  quote_valid_days integer not null default 30 check (quote_valid_days between 1 and 365),
  payment_link text check (payment_link ~ '^https://[^\s]+$' and length(payment_link) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table app.organizations is
  'A shop. Every shop-owned row elsewhere points here through org_id. Personal data: no.';
comment on column app.organizations.id is 'The shop''s id (the org_id of every row the shop owns). Personal data: no.';
comment on column app.organizations.name is 'The shop''s trading name, shown on its quotes. Personal data: no.';
comment on column app.organizations.time_zone is
  'IANA time zone the shop works in, for showing times (times are stored in UTC). Personal data: no.';
comment on column app.organizations.default_margin_percent is
  'Margin percent a new quote starts with (0 or more, under 100). Personal data: no.';
comment on column app.organizations.default_deposit_percent is
  'Deposit percent of the price a new quote starts with (0 to 100). Personal data: no.';
comment on column app.organizations.quote_valid_days is
  'How many days a sent quote link stays valid by default. Personal data: no.';
comment on column app.organizations.payment_link is
  'The maker''s own payment link (https) shown to customers for the deposit. Benchbook never handles the money. Personal data: no.';
comment on column app.organizations.created_at is 'When the shop was created. Personal data: no.';
comment on column app.organizations.updated_at is 'When the shop''s settings last changed. Personal data: no.';

create function app.check_time_zone() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  -- Raises "time zone ... not recognized" for an unknown zone.
  perform now() at time zone new.time_zone;
  return new;
end
$$;
revoke execute on function app.check_time_zone() from public;
comment on function app.check_time_zone() is 'Trigger: refuses a time zone Postgres does not know.';

create trigger organizations_time_zone before insert or update of time_zone on app.organizations
  for each row execute function app.check_time_zone();
create trigger organizations_touch before update on app.organizations
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- users: a person who can sign in. Not owned by a shop.
-- ---------------------------------------------------------------------------
create table app.users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique
    check (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+$' and length(email) <= 254),
  name text check (length(btrim(name)) between 1 and 120),
  created_at timestamptz not null default now(),
  last_sign_in_at timestamptz
);
comment on table app.users is
  'A person who signs in with an emailed code. Not owned by a shop; joined to shops through memberships. Personal data: yes.';
comment on column app.users.id is 'The person''s id. Personal data: no.';
comment on column app.users.email is 'The person''s email address, stored lower-case. Unique. Personal data: yes.';
comment on column app.users.name is 'The name the person goes by, if given. Personal data: yes.';
comment on column app.users.created_at is 'When the person first signed in. Personal data: no.';
comment on column app.users.last_sign_in_at is 'When the person last signed in with a code. Personal data: no.';

-- ---------------------------------------------------------------------------
-- memberships: who belongs to which shop, and as what.
-- ---------------------------------------------------------------------------
create table app.memberships (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  user_id uuid not null references app.users (id) on delete cascade,
  role text not null check (role in ('owner', 'member')),
  created_at timestamptz not null default now(),
  unique (org_id, user_id)
);
create index memberships_user_idx on app.memberships (user_id);
comment on table app.memberships is
  'A person''s place in a shop: owner or member. Row security on every shop table is decided from here. Personal data: no.';
comment on column app.memberships.id is 'The membership''s id. Personal data: no.';
comment on column app.memberships.org_id is 'The shop. Personal data: no.';
comment on column app.memberships.user_id is 'The person. Personal data: no.';
comment on column app.memberships.role is 'owner (can change shop settings and delete the shop) or member. Personal data: no.';
comment on column app.memberships.created_at is 'When the person joined the shop. Personal data: no.';

-- The membership check every policy uses. SECURITY DEFINER so policies on
-- memberships itself do not recurse; it only ever reads the signed-in user's
-- own memberships.
create function app.member_org_ids() returns setof uuid
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select m.org_id from app.memberships m where m.user_id = app.current_user_id()
$$;
revoke execute on function app.member_org_ids() from public;
grant execute on function app.member_org_ids() to bb_app;
comment on function app.member_org_ids() is
  'The ids of the shops the signed-in user belongs to. Used by every row security policy.';

create function app.is_shop_owner(p_org_id uuid) returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1 from app.memberships m
    where m.org_id = p_org_id and m.user_id = app.current_user_id() and m.role = 'owner'
  )
$$;
revoke execute on function app.is_shop_owner(uuid) from public;
grant execute on function app.is_shop_owner(uuid) to bb_app;
comment on function app.is_shop_owner(uuid) is 'True when the signed-in user is an owner of the given shop.';

-- ---------------------------------------------------------------------------
-- login_codes and sessions: reached only through the auth_* functions.
-- ---------------------------------------------------------------------------
create table app.login_codes (
  id uuid primary key default gen_random_uuid(),
  email text not null check (email = lower(email) and length(email) <= 254),
  code_hash text not null check (app.is_sha256_hex(code_hash)),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  attempts integer not null default 0 check (attempts >= 0),
  consumed_at timestamptz
);
create index login_codes_email_idx on app.login_codes (email, created_at desc);
comment on table app.login_codes is
  'One-time sign-in codes sent by email. Only a keyed hash of each code is kept. Reached only through the auth_* functions. Personal data: yes.';
comment on column app.login_codes.id is 'The code''s id. Personal data: no.';
comment on column app.login_codes.email is 'The address the code was sent to, lower-case. Personal data: yes.';
comment on column app.login_codes.code_hash is
  'Keyed SHA-256 (hex) of the code, made by the server. The code itself is never stored. Personal data: no.';
comment on column app.login_codes.created_at is 'When the code was requested. Personal data: no.';
comment on column app.login_codes.expires_at is 'When the code stops working (10 minutes after it was made). Personal data: no.';
comment on column app.login_codes.attempts is 'Wrong tries against this code. At 5 the code is locked. Personal data: no.';
comment on column app.login_codes.consumed_at is
  'When the code was used, or replaced by a newer code. A used code never works again. Personal data: no.';

create table app.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.users (id) on delete cascade,
  token_hash text not null unique check (app.is_sha256_hex(token_hash)),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  user_agent text check (length(user_agent) <= 500)
);
create index sessions_user_idx on app.sessions (user_id);
comment on table app.sessions is
  'Signed-in sessions. Only a keyed hash of the cookie token is kept. Reached only through the auth_* functions. Personal data: yes.';
comment on column app.sessions.id is 'The session''s id. Personal data: no.';
comment on column app.sessions.user_id is 'Who is signed in. Personal data: no.';
comment on column app.sessions.token_hash is
  'Keyed SHA-256 (hex) of the session cookie token. The token itself is never stored. Personal data: no.';
comment on column app.sessions.created_at is 'When the session was opened. Personal data: no.';
comment on column app.sessions.last_seen_at is 'When the session was last used (updated at most once a minute). Personal data: no.';
comment on column app.sessions.expires_at is 'When the session ends (30 days after it was opened). Personal data: no.';
comment on column app.sessions.user_agent is 'The browser''s description of itself when signing in. Personal data: yes.';

-- ---------------------------------------------------------------------------
-- email_outbox: the development and test mail sink. Not owned by a shop.
-- ---------------------------------------------------------------------------
create table app.email_outbox (
  id uuid primary key default gen_random_uuid(),
  to_email text not null check (length(to_email) between 3 and 254),
  subject text not null check (length(subject) between 1 and 200),
  body text not null check (length(body) <= 20000),
  kind text not null check (kind ~ '^[a-z][a-z0-9_]{1,40}$'),
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index email_outbox_to_idx on app.email_outbox (to_email, created_at desc);
comment on table app.email_outbox is
  'Mail written by the development and test mail adapter instead of sending it. Written only through app.outbox_add. Personal data: yes.';
comment on column app.email_outbox.id is 'The message''s id. Personal data: no.';
comment on column app.email_outbox.to_email is 'Who the message is for. Personal data: yes.';
comment on column app.email_outbox.subject is 'The subject line. Personal data: yes.';
comment on column app.email_outbox.body is 'The plain-text body, which may hold a sign-in code. Personal data: yes.';
comment on column app.email_outbox.kind is 'What the message is, for example sign_in_code or quote_approved. Personal data: no.';
comment on column app.email_outbox.created_at is 'When the message was written. Personal data: no.';
comment on column app.email_outbox.sent_at is 'When a real sender sent it; always null for the test sink. Personal data: no.';

-- ---------------------------------------------------------------------------
-- Row security for these tables.
-- bb_owner (the owner, used only by migrations and SECURITY DEFINER functions)
-- gets an unconditional policy on every table, because row security is forced
-- on the owner too. No application role has an unconditional policy anywhere.
-- ---------------------------------------------------------------------------
alter table app.organizations enable row level security;
alter table app.organizations force row level security;
create policy owner_all on app.organizations to bb_owner using (true) with check (true);
create policy member_select on app.organizations for select to bb_app
  using (id in (select app.member_org_ids()));
create policy owner_update on app.organizations for update to bb_app
  using (app.is_shop_owner(id)) with check (app.is_shop_owner(id));
grant select on app.organizations to bb_app;
grant update (name, time_zone, default_margin_percent, default_deposit_percent, quote_valid_days, payment_link)
  on app.organizations to bb_app;

alter table app.users enable row level security;
alter table app.users force row level security;
create policy owner_all on app.users to bb_owner using (true) with check (true);
-- A person sees themself and the people who share a shop with them.
create policy self_and_shopmates on app.users for select to bb_app
  using (
    id = app.current_user_id()
    or id in (select m.user_id from app.memberships m where m.org_id in (select app.member_org_ids()))
  );
create policy self_update on app.users for update to bb_app
  using (id = app.current_user_id()) with check (id = app.current_user_id());
grant select (id, email, name, created_at, last_sign_in_at) on app.users to bb_app;
grant update (name) on app.users to bb_app;

alter table app.memberships enable row level security;
alter table app.memberships force row level security;
create policy owner_all on app.memberships to bb_owner using (true) with check (true);
create policy member_select on app.memberships for select to bb_app
  using (org_id in (select app.member_org_ids()));
grant select on app.memberships to bb_app;

alter table app.login_codes enable row level security;
alter table app.login_codes force row level security;
create policy owner_all on app.login_codes to bb_owner using (true) with check (true);

alter table app.sessions enable row level security;
alter table app.sessions force row level security;
create policy owner_all on app.sessions to bb_owner using (true) with check (true);

alter table app.email_outbox enable row level security;
alter table app.email_outbox force row level security;
create policy owner_all on app.email_outbox to bb_owner using (true) with check (true);
