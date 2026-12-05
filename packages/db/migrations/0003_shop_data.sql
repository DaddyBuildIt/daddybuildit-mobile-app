-- 0003: everything a shop owns.
--
-- Rules every table here follows:
--   * org_id uuid not null, references organizations on delete cascade
--     (events is the one exception: its org_id is cleared when a shop is deleted).
--   * Links to other shop tables are composite foreign keys that include org_id.
--   * Row security enabled and forced; bb_app sees a row only when the signed-in
--     user is a member of the row's shop (the policies are made at the end).
--   * Money is bigint cents.
set local role bb_owner;

-- ---------------------------------------------------------------------------
-- Checks shared by several tables.
-- ---------------------------------------------------------------------------

-- An event's fields: a flat object of at most 16 plain values. Strings are
-- short codes with no spaces and no @, so a name, an email or free text cannot
-- be stored.
create function app.event_props_ok(p jsonb) returns boolean
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select jsonb_typeof(p) = 'object'
    and (select count(*) from jsonb_object_keys(p)) <= 16
    and not exists (
      select 1 from jsonb_each(p) e
      where e.key !~ '^[a-z][a-z0-9_]{0,39}$'
        or jsonb_typeof(e.value) not in ('number', 'boolean', 'null', 'string')
        or (jsonb_typeof(e.value) = 'string' and (e.value #>> '{}') !~ '^[A-Za-z0-9_.:-]{0,64}$')
    )
$$;
revoke execute on function app.event_props_ok(jsonb) from public;
grant execute on function app.event_props_ok(jsonb) to bb_app; -- used by a check constraint
comment on function app.event_props_ok(jsonb) is
  'True when p is a flat object of at most 16 plain values (numbers, booleans, null, or short codes with no spaces or @).';

-- The lines a customer may see: an array of objects holding only
-- description, and optionally quantity, unit and amount_cents (a price to
-- show, in whole cents). No cost, hours or margin can
-- be stored in the customer's copy.
create function app.public_lines_ok(p jsonb) returns boolean
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select jsonb_typeof(p) = 'array'
    and not exists (
      select 1 from jsonb_array_elements(p) l
      where jsonb_typeof(l) <> 'object'
        or exists (
          select 1 from jsonb_object_keys(l) k
          where k not in ('description', 'quantity', 'unit', 'amount_cents')
        )
        or jsonb_typeof(l -> 'description') is distinct from 'string'
        or (l ? 'amount_cents' and (jsonb_typeof(l -> 'amount_cents') <> 'number' or (l ->> 'amount_cents') !~ '^[0-9]+$'))
        or coalesce(jsonb_typeof(l -> 'quantity'), 'null') not in ('number', 'string', 'null')
        or coalesce(jsonb_typeof(l -> 'unit'), 'null') not in ('string', 'null')
    )
$$;
revoke execute on function app.public_lines_ok(jsonb) from public;
grant execute on function app.public_lines_ok(jsonb) to bb_app; -- used by a check constraint
comment on function app.public_lines_ok(jsonb) is
  'True when p is an array of line objects with a description and only quantity, unit and amount_cents (whole cents) besides.';

-- ---------------------------------------------------------------------------
-- Setup
-- ---------------------------------------------------------------------------
create table app.rate_settings (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  version integer not null check (version > 0),
  is_current boolean not null default true,
  inputs jsonb not null check (jsonb_typeof(inputs) = 'object'),
  rate_cents bigint not null check (rate_cents >= 0),
  engine_version text not null check (length(engine_version) between 1 and 40),
  created_at timestamptz not null default now(),
  created_by uuid references app.users (id) on delete set null,
  unique (org_id, version),
  unique (org_id, id)
);
create unique index rate_settings_one_current on app.rate_settings (org_id) where is_current;
comment on table app.rate_settings is
  'The shop-rate inputs, kept by version, with the hourly rate the engine worked out. One current version per shop. Personal data: no.';
comment on column app.rate_settings.id is 'The version''s id. Personal data: no.';
comment on column app.rate_settings.org_id is 'The shop. Personal data: no.';
comment on column app.rate_settings.version is
  'Version number within the shop, from 1. Filled with the next number when left out. Personal data: no.';
comment on column app.rate_settings.is_current is
  'True for the version in use. Adding a current version clears the flag on the old one. Personal data: no.';
comment on column app.rate_settings.inputs is
  'The exact shop-rate input given to the engine (overhead, pay wanted, helper wages, hours, in cents and hours). Personal data: no.';
comment on column app.rate_settings.rate_cents is 'The resulting shop rate in cents per hour. Personal data: no.';
comment on column app.rate_settings.engine_version is 'ENGINE_VERSION of the engine that worked out the rate. Personal data: no.';
comment on column app.rate_settings.created_at is 'When this version was saved. Personal data: no.';
comment on column app.rate_settings.created_by is 'Who saved it (set by the database to the signed-in user). Personal data: no.';

create function app.rate_settings_before_insert() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.version is null then
    select coalesce(max(r.version), 0) + 1 into new.version
    from app.rate_settings r where r.org_id = new.org_id;
  end if;
  if new.is_current then
    update app.rate_settings set is_current = false
    where org_id = new.org_id and is_current;
  end if;
  return new;
end
$$;
revoke execute on function app.rate_settings_before_insert() from public;
comment on function app.rate_settings_before_insert() is
  'Trigger: numbers a new rate version and makes it the only current one.';
create trigger rate_settings_before_insert before insert on app.rate_settings
  for each row execute function app.rate_settings_before_insert();
create trigger rate_settings_stamp before insert on app.rate_settings
  for each row execute function app.stamp_user('created_by');

create table app.job_types (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 80),
  stages jsonb not null default '[]'
    check (jsonb_typeof(stages) = 'array' and jsonb_array_length(stages) <= 30),
  stage_multipliers jsonb not null default '{}' check (jsonb_typeof(stage_multipliers) = 'object'),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, id)
);
comment on table app.job_types is
  'A kind of work the shop does (for example a built-in bookcase), with its stages and accepted stage multipliers. Personal data: no.';
comment on column app.job_types.id is 'The kind of work''s id. Personal data: no.';
comment on column app.job_types.org_id is 'The shop. Personal data: no.';
comment on column app.job_types.name is 'The name the shop gives this kind of work. Personal data: no.';
comment on column app.job_types.stages is
  'Ordered JSON array of stage keys chosen by the shop, for example ["design","milling","finish"]. Personal data: no.';
comment on column app.job_types.stage_multipliers is
  'JSON object of accepted multipliers by stage key, for example {"finish": 1.2}. Personal data: no.';
comment on column app.job_types.archived_at is 'When the shop stopped offering this kind of work, if it has. Personal data: no.';
comment on column app.job_types.created_at is 'When it was added. Personal data: no.';
comment on column app.job_types.updated_at is 'When it last changed. Personal data: no.';
create trigger job_types_touch before update on app.job_types
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Customers
-- ---------------------------------------------------------------------------
create table app.customers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  email text check (length(email) <= 254),
  phone text check (length(phone) <= 40),
  note text check (length(note) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, id)
);
comment on table app.customers is
  'The maker''s own customers. Only what is needed to quote and reach them. Personal data: yes.';
comment on column app.customers.id is 'The customer''s id. Personal data: no.';
comment on column app.customers.org_id is 'The shop whose customer this is. Personal data: no.';
comment on column app.customers.name is 'The customer''s name. Personal data: yes.';
comment on column app.customers.email is 'The customer''s email address, if the maker has it. Personal data: yes.';
comment on column app.customers.phone is 'The customer''s phone number, if the maker has it. Personal data: yes.';
comment on column app.customers.note is 'The maker''s own note about the customer. Personal data: yes.';
comment on column app.customers.created_at is 'When the customer was added. Personal data: no.';
comment on column app.customers.updated_at is 'When the customer last changed. Personal data: no.';
create trigger customers_touch before update on app.customers
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Quotes
-- ---------------------------------------------------------------------------
create table app.quotes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  customer_id uuid,
  job_type_id uuid,
  title text not null check (length(btrim(title)) between 1 and 200),
  status text not null default 'draft'
    check (status in ('draft', 'sent', 'approved', 'declined', 'expired', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, customer_id) references app.customers (org_id, id) on delete set null (customer_id),
  foreign key (org_id, job_type_id) references app.job_types (org_id, id) on delete set null (job_type_id)
);
create index quotes_customer_idx on app.quotes (org_id, customer_id);
create index quotes_job_type_idx on app.quotes (org_id, job_type_id);
comment on table app.quotes is
  'A quote for one piece of work. Its prices live in quote_versions. Personal data: no.';
comment on column app.quotes.id is 'The quote''s id. Personal data: no.';
comment on column app.quotes.org_id is 'The shop. Personal data: no.';
comment on column app.quotes.customer_id is 'The customer the quote is for, if any. Cleared if the customer is deleted. Personal data: no.';
comment on column app.quotes.job_type_id is 'The kind of work, if any. Personal data: no.';
comment on column app.quotes.title is 'A short title the customer sees, for example "Walnut bookcase". Personal data: no.';
comment on column app.quotes.status is
  'draft, sent, approved, declined, expired or cancelled. Set to approved by app.approve_public_quote. Personal data: no.';
comment on column app.quotes.created_at is 'When the quote was started. Personal data: no.';
comment on column app.quotes.updated_at is 'When the quote last changed. Personal data: no.';
create trigger quotes_touch before update on app.quotes
  for each row execute function app.touch_updated_at();

create table app.quote_versions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  quote_id uuid not null,
  version_no integer not null check (version_no > 0),
  engine_input jsonb not null check (jsonb_typeof(engine_input) = 'object'),
  engine_result jsonb not null check (jsonb_typeof(engine_result) = 'object'),
  engine_version text not null check (length(engine_version) between 1 and 40),
  materials_cents bigint not null check (materials_cents >= 0),
  labour_cents bigint not null check (labour_cents >= 0),
  extras_cents bigint not null check (extras_cents >= 0),
  cost_cents bigint not null check (cost_cents >= 0),
  price_cents bigint not null check (price_cents >= 0),
  deposit_cents bigint not null default 0 check (deposit_cents >= 0 and deposit_cents <= price_cents),
  fingerprint text not null check (app.is_sha256_hex(fingerprint)),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid references app.users (id) on delete set null,
  unique (org_id, quote_id, version_no),
  unique (org_id, id),
  unique (org_id, quote_id, id),
  foreign key (org_id, quote_id) references app.quotes (org_id, id) on delete cascade
);
comment on table app.quote_versions is
  'One priced version of a quote: the exact engine input and result. Frozen once sent_at is set: the database refuses any change or delete. Personal data: no.';
comment on column app.quote_versions.id is 'The version''s id. Personal data: no.';
comment on column app.quote_versions.org_id is 'The shop. Personal data: no.';
comment on column app.quote_versions.quote_id is 'The quote this is a version of. Personal data: no.';
comment on column app.quote_versions.version_no is
  'Version number within the quote, from 1. Filled with the next number when left out. Personal data: no.';
comment on column app.quote_versions.engine_input is 'The exact input given to the pricing engine. Personal data: no.';
comment on column app.quote_versions.engine_result is 'The engine''s full result, with its working. Personal data: no.';
comment on column app.quote_versions.engine_version is 'ENGINE_VERSION of the engine that priced it. Personal data: no.';
comment on column app.quote_versions.materials_cents is 'Materials total in cents (waste included). Personal data: no.';
comment on column app.quote_versions.labour_cents is 'Labour total in cents. Personal data: no.';
comment on column app.quote_versions.extras_cents is 'Extras total in cents. Personal data: no.';
comment on column app.quote_versions.cost_cents is 'Job cost in cents (materials + labour + extras). Personal data: no.';
comment on column app.quote_versions.price_cents is 'The price the customer pays, in cents. Personal data: no.';
comment on column app.quote_versions.deposit_cents is 'The deposit asked for, in cents (not more than the price). Personal data: no.';
comment on column app.quote_versions.fingerprint is
  'SHA-256 (hex) of the version''s contents, made by the server. The customer approves this exact fingerprint. Personal data: no.';
comment on column app.quote_versions.sent_at is
  'When the version was sent. Once set, the version and its lines can never change. Personal data: no.';
comment on column app.quote_versions.created_at is 'When the version was made. Personal data: no.';
comment on column app.quote_versions.created_by is 'Who made it (set by the database to the signed-in user). Personal data: no.';

create function app.quote_versions_before_insert() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.version_no is null then
    select coalesce(max(v.version_no), 0) + 1 into new.version_no
    from app.quote_versions v where v.org_id = new.org_id and v.quote_id = new.quote_id;
  end if;
  return new;
end
$$;
revoke execute on function app.quote_versions_before_insert() from public;
comment on function app.quote_versions_before_insert() is 'Trigger: numbers a new quote version.';
create trigger quote_versions_before_insert before insert on app.quote_versions
  for each row execute function app.quote_versions_before_insert();
create trigger quote_versions_stamp before insert on app.quote_versions
  for each row execute function app.stamp_user('created_by');

-- A sent version never changes. The only delete allowed is the one that comes
-- from deleting the whole shop (the shop row is already gone by then).
create function app.quote_versions_frozen() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if old.sent_at is not null then
    if tg_op = 'DELETE' and not exists (select 1 from app.organizations o where o.id = old.org_id) then
      return old;
    end if;
    raise exception 'quote version % was sent and can never be changed', old.id
      using errcode = 'BB001', hint = 'Make a new version instead.';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end
$$;
revoke execute on function app.quote_versions_frozen() from public;
comment on function app.quote_versions_frozen() is 'Trigger: refuses any update or delete of a sent quote version (SQLSTATE BB001).';
create trigger quote_versions_frozen before update or delete on app.quote_versions
  for each row execute function app.quote_versions_frozen();

create table app.quote_lines (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  quote_version_id uuid not null,
  position integer not null check (position >= 0),
  kind text not null check (kind in ('material', 'labour', 'extra')),
  name text not null check (length(btrim(name)) between 1 and 200),
  quantity numeric(12, 3) check (quantity >= 0),
  unit text check (length(unit) between 1 and 30),
  unit_cost_cents bigint check (unit_cost_cents >= 0),
  waste_percent numeric(5, 2) check (waste_percent >= 0),
  stage text check (length(stage) between 1 and 40),
  minutes integer check (minutes >= 0),
  total_cents bigint not null check (total_cents >= 0),
  created_at timestamptz not null default now(),
  unique (org_id, quote_version_id, position),
  unique (org_id, id),
  check (kind <> 'material' or (quantity is not null and unit_cost_cents is not null)),
  check (kind <> 'labour' or minutes is not null),
  foreign key (org_id, quote_version_id) references app.quote_versions (org_id, id) on delete cascade
);
comment on table app.quote_lines is
  'The lines of a quote version as rows, for reports. Frozen with their version. Personal data: no.';
comment on column app.quote_lines.id is 'The line''s id. Personal data: no.';
comment on column app.quote_lines.org_id is 'The shop. Personal data: no.';
comment on column app.quote_lines.quote_version_id is 'The version the line belongs to. Personal data: no.';
comment on column app.quote_lines.position is 'Order of the line within the version, from 0. Personal data: no.';
comment on column app.quote_lines.kind is 'material, labour or extra. Personal data: no.';
comment on column app.quote_lines.name is 'What the line is, for example "Walnut, 4/4". Personal data: no.';
comment on column app.quote_lines.quantity is 'How many units (3 decimal places), for materials. Personal data: no.';
comment on column app.quote_lines.unit is 'The unit, for example each, board_foot, square_foot, linear_foot, hour, minute. Personal data: no.';
comment on column app.quote_lines.unit_cost_cents is 'Cost of one unit in cents, for materials and extras. Personal data: no.';
comment on column app.quote_lines.waste_percent is 'Waste allowance percent (2 decimal places), for materials. Personal data: no.';
comment on column app.quote_lines.stage is 'The stage key, for labour lines. Personal data: no.';
comment on column app.quote_lines.minutes is 'Minutes of work, for labour lines. Personal data: no.';
comment on column app.quote_lines.total_cents is 'The line total in cents, rounded once by the engine. Personal data: no.';
comment on column app.quote_lines.created_at is 'When the line was made. Personal data: no.';

create function app.quote_lines_frozen() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') and exists (
    select 1 from app.quote_versions v
    where v.org_id = old.org_id and v.id = old.quote_version_id and v.sent_at is not null
  ) then
    if tg_op = 'DELETE' and not exists (select 1 from app.organizations o where o.id = old.org_id) then
      return old;
    end if;
    raise exception 'quote line % belongs to a sent version and can never be changed', old.id
      using errcode = 'BB001';
  end if;
  if tg_op in ('INSERT', 'UPDATE') and exists (
    select 1 from app.quote_versions v
    where v.org_id = new.org_id and v.id = new.quote_version_id and v.sent_at is not null
  ) then
    raise exception 'a sent quote version can never get new or changed lines'
      using errcode = 'BB001';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end
$$;
revoke execute on function app.quote_lines_frozen() from public;
comment on function app.quote_lines_frozen() is
  'Trigger: refuses adding, changing or deleting a line of a sent quote version (SQLSTATE BB001).';
create trigger quote_lines_frozen before insert or update or delete on app.quote_lines
  for each row execute function app.quote_lines_frozen();

-- Jobs, links and the customer's copy can only come from a sent version.
-- A version of another shop is invisible here, so the foreign key refuses it.
create function app.require_sent_version() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if exists (
    select 1 from app.quote_versions v
    where v.org_id = new.org_id and v.id = new.quote_version_id and v.sent_at is null
  ) then
    raise exception 'quote version % has not been sent', new.quote_version_id
      using errcode = 'BB002';
  end if;
  return new;
end
$$;
revoke execute on function app.require_sent_version() from public;
comment on function app.require_sent_version() is
  'Trigger: refuses a row that points at a quote version that has not been sent (SQLSTATE BB002).';

-- ---------------------------------------------------------------------------
-- Files (receipt photos, exports)
-- ---------------------------------------------------------------------------
create table app.files (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  kind text not null check (kind in ('receipt', 'export', 'photo', 'other')),
  storage_path text not null unique
    check (length(storage_path) between 1 and 500 and storage_path !~ '(^/|\.\.)'),
  content_type text not null check (content_type ~ '^[a-z]+/[a-zA-Z0-9.+-]+$'),
  size_bytes bigint not null check (size_bytes >= 0),
  uploaded_by uuid references app.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (org_id, id)
);
comment on table app.files is
  'A stored file (receipt photo, export). The bytes live in the storage adapter at storage_path. Personal data: yes.';
comment on column app.files.id is 'The file''s id. Personal data: no.';
comment on column app.files.org_id is 'The shop. Personal data: no.';
comment on column app.files.kind is 'receipt, export, photo or other. Personal data: no.';
comment on column app.files.storage_path is
  'Where the storage adapter keeps the bytes: a relative path with no "..". Unique. Personal data: no.';
comment on column app.files.content_type is 'The file''s media type, for example image/jpeg. Personal data: no.';
comment on column app.files.size_bytes is 'Size in bytes. Personal data: no.';
comment on column app.files.uploaded_by is 'Who added it (set by the database to the signed-in user). Personal data: no.';
comment on column app.files.created_at is 'When it was added. Personal data: no.';
create trigger files_stamp before insert on app.files
  for each row execute function app.stamp_user('uploaded_by');

-- ---------------------------------------------------------------------------
-- Sharing
-- ---------------------------------------------------------------------------
create table app.share_links (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  quote_version_id uuid not null,
  token_hash text not null unique check (app.is_sha256_hex(token_hash)),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid references app.users (id) on delete set null,
  unique (org_id, id),
  foreign key (org_id, quote_version_id) references app.quote_versions (org_id, id) on delete cascade
);
create index share_links_version_idx on app.share_links (org_id, quote_version_id);
comment on table app.share_links is
  'A private link to one sent quote version. Only the SHA-256 of the long random token is kept. Personal data: no.';
comment on column app.share_links.id is 'The link''s id. Never shown in a web address. Personal data: no.';
comment on column app.share_links.org_id is 'The shop. Personal data: no.';
comment on column app.share_links.quote_version_id is 'The sent version the link shows. Personal data: no.';
comment on column app.share_links.token_hash is
  'SHA-256 (hex) of the random token in the link. The token itself is never stored. Personal data: no.';
comment on column app.share_links.expires_at is 'When the link stops working. Personal data: no.';
comment on column app.share_links.revoked_at is 'When the maker turned the link off, if they did. Personal data: no.';
comment on column app.share_links.created_at is 'When the link was made. Personal data: no.';
comment on column app.share_links.created_by is 'Who made it (set by the database to the signed-in user). Personal data: no.';
create trigger share_links_sent before insert or update of quote_version_id on app.share_links
  for each row execute function app.require_sent_version();
create trigger share_links_stamp before insert on app.share_links
  for each row execute function app.stamp_user('created_by');

create table app.public_quotes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  quote_version_id uuid not null,
  shop_name text not null check (length(btrim(shop_name)) between 1 and 120),
  quote_title text not null check (length(btrim(quote_title)) between 1 and 200),
  lines jsonb not null check (app.public_lines_ok(lines)),
  total_cents bigint not null check (total_cents >= 0),
  deposit_cents bigint not null default 0 check (deposit_cents >= 0 and deposit_cents <= total_cents),
  payment_link text check (payment_link ~ '^https://[^\s]+$' and length(payment_link) <= 500),
  consent_wording text not null check (length(btrim(consent_wording)) between 1 and 4000),
  fingerprint text not null check (app.is_sha256_hex(fingerprint)),
  created_at timestamptz not null default now(),
  unique (org_id, quote_version_id),
  unique (org_id, id),
  foreign key (org_id, quote_version_id) references app.quote_versions (org_id, id) on delete cascade
);
comment on table app.public_quotes is
  'The cleaned copy of a sent version that the customer may see. Never holds costs, hours, margin or the customer list. Personal data: no.';
comment on column app.public_quotes.id is 'The copy''s id. Personal data: no.';
comment on column app.public_quotes.org_id is 'The shop. Personal data: no.';
comment on column app.public_quotes.quote_version_id is 'The sent version this is a copy of (one copy per version). Personal data: no.';
comment on column app.public_quotes.shop_name is 'The shop name to show. Personal data: no.';
comment on column app.public_quotes.quote_title is 'The quote title to show. Personal data: no.';
comment on column app.public_quotes.lines is
  'JSON array of lines to show: each has a description and may have quantity, unit and amount_cents (a price to show), nothing else. Personal data: no.';
comment on column app.public_quotes.total_cents is 'The price to show, in cents. Equals the version''s price. Personal data: no.';
comment on column app.public_quotes.deposit_cents is 'The deposit to show, in cents. Equals the version''s deposit. Personal data: no.';
comment on column app.public_quotes.payment_link is 'The maker''s payment link to show, if any. Personal data: no.';
comment on column app.public_quotes.consent_wording is
  'The exact approval wording shown to the customer. Copied into the approval. Personal data: no.';
comment on column app.public_quotes.fingerprint is 'The version''s fingerprint, which the customer approves. Personal data: no.';
comment on column app.public_quotes.created_at is 'When the copy was made. Personal data: no.';

create function app.public_quotes_check() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
  v record;
begin
  select qv.sent_at, qv.fingerprint, qv.price_cents, qv.deposit_cents into v
  from app.quote_versions qv where qv.org_id = new.org_id and qv.id = new.quote_version_id;
  if not found then
    return new; -- the foreign key refuses it
  end if;
  if v.sent_at is null then
    raise exception 'quote version % has not been sent', new.quote_version_id using errcode = 'BB002';
  end if;
  if v.fingerprint <> new.fingerprint or v.price_cents <> new.total_cents or v.deposit_cents <> new.deposit_cents then
    raise exception 'the customer''s copy must match its version (fingerprint, total and deposit)'
      using errcode = 'BB003';
  end if;
  return new;
end
$$;
revoke execute on function app.public_quotes_check() from public;
comment on function app.public_quotes_check() is
  'Trigger: the customer''s copy must come from a sent version and match its fingerprint, total and deposit.';
create trigger public_quotes_check before insert on app.public_quotes
  for each row execute function app.public_quotes_check();

-- ---------------------------------------------------------------------------
-- Approval
-- ---------------------------------------------------------------------------
create table app.approvals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  quote_version_id uuid not null,
  share_link_id uuid,
  typed_name text not null check (length(btrim(typed_name)) between 1 and 200),
  approved_at timestamptz not null default now(),
  ip_address inet,
  device text check (length(device) <= 500),
  consent_wording text not null check (length(btrim(consent_wording)) between 1 and 4000),
  fingerprint text not null check (app.is_sha256_hex(fingerprint)),
  unique (org_id, quote_version_id),
  unique (org_id, id),
  foreign key (org_id, quote_version_id) references app.quote_versions (org_id, id) on delete cascade,
  foreign key (org_id, share_link_id) references app.share_links (org_id, id) on delete set null (share_link_id)
);
comment on table app.approvals is
  'A customer''s approval of one exact quote version. Written only by app.approve_public_quote. One per version. Personal data: yes.';
comment on column app.approvals.id is 'The approval''s id. Personal data: no.';
comment on column app.approvals.org_id is 'The shop. Personal data: no.';
comment on column app.approvals.quote_version_id is 'The version approved. Personal data: no.';
comment on column app.approvals.share_link_id is 'The link the customer approved through. Personal data: no.';
comment on column app.approvals.typed_name is 'The name the customer typed to approve. Personal data: yes.';
comment on column app.approvals.approved_at is 'When they approved. Personal data: no.';
comment on column app.approvals.ip_address is 'The internet address the approval came from. Personal data: yes.';
comment on column app.approvals.device is 'The browser''s description of itself (user agent). Personal data: yes.';
comment on column app.approvals.consent_wording is 'The exact approval wording the customer was shown. Personal data: no.';
comment on column app.approvals.fingerprint is 'The fingerprint of the version approved. Personal data: no.';

-- ---------------------------------------------------------------------------
-- Work
-- ---------------------------------------------------------------------------
create table app.jobs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  quote_id uuid not null,
  quote_version_id uuid not null,
  status text not null default 'open' check (status in ('open', 'in_progress', 'done', 'closed', 'cancelled')),
  deposit_cents bigint not null default 0 check (deposit_cents >= 0),
  deposit_received_at timestamptz,
  deposit_note text check (length(deposit_note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, quote_id),
  unique (org_id, id),
  unique (org_id, id, quote_id),
  foreign key (org_id, quote_id, quote_version_id)
    references app.quote_versions (org_id, quote_id, id) on delete cascade
);
comment on table app.jobs is
  'Work the customer said yes to: made from a sent (approved) quote version. One job per quote. Personal data: yes (the deposit note).';
comment on column app.jobs.id is 'The job''s id. Personal data: no.';
comment on column app.jobs.org_id is 'The shop. Personal data: no.';
comment on column app.jobs.quote_id is 'The quote the job came from. Personal data: no.';
comment on column app.jobs.quote_version_id is 'The sent version the customer approved. Personal data: no.';
comment on column app.jobs.status is 'open, in_progress, done, closed or cancelled. Personal data: no.';
comment on column app.jobs.deposit_cents is 'The deposit amount in cents. Personal data: no.';
comment on column app.jobs.deposit_received_at is
  'When the maker marked the deposit received (paid through their own payment link). Personal data: no.';
comment on column app.jobs.deposit_note is 'The maker''s note about the deposit. Personal data: yes.';
comment on column app.jobs.created_at is 'When the job was made. Personal data: no.';
comment on column app.jobs.updated_at is 'When the job last changed. Personal data: no.';
create trigger jobs_sent before insert or update of quote_version_id on app.jobs
  for each row execute function app.require_sent_version();
create trigger jobs_touch before update on app.jobs
  for each row execute function app.touch_updated_at();

create table app.time_entries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  job_id uuid not null,
  stage text not null check (length(stage) between 1 and 40),
  started_at timestamptz,
  ended_at timestamptz,
  minutes integer not null check (minutes >= 0 and minutes <= 10080),
  note text check (length(note) <= 1000),
  client_id uuid not null default gen_random_uuid(),
  logged_by uuid references app.users (id) on delete set null,
  created_at timestamptz not null default now(),
  replaced_by_id uuid,
  replaced_at timestamptz,
  unique (org_id, client_id),
  unique (org_id, id),
  check (ended_at is null or started_at is null or ended_at >= started_at),
  check ((replaced_by_id is null) = (replaced_at is null)),
  check (replaced_by_id is distinct from id),
  foreign key (org_id, job_id) references app.jobs (org_id, id) on delete cascade,
  foreign key (org_id, replaced_by_id) references app.time_entries (org_id, id) on delete cascade
);
create index time_entries_job_idx on app.time_entries (org_id, job_id);
comment on table app.time_entries is
  'Time logged against a job by stage. Only ever added: a correction is a new row, and the old row is marked replaced. Never deleted. Personal data: yes (the note).';
comment on column app.time_entries.id is 'The entry''s id. Personal data: no.';
comment on column app.time_entries.org_id is 'The shop. Personal data: no.';
comment on column app.time_entries.job_id is 'The job. Personal data: no.';
comment on column app.time_entries.stage is 'The stage key the time was spent on. Personal data: no.';
comment on column app.time_entries.started_at is 'When the timer started, if a timer was used. Personal data: no.';
comment on column app.time_entries.ended_at is 'When the timer stopped, if a timer was used. Personal data: no.';
comment on column app.time_entries.minutes is 'Minutes of work (0 to 10080). Personal data: no.';
comment on column app.time_entries.note is 'The maker''s note on the entry. Personal data: yes.';
comment on column app.time_entries.client_id is
  'The id the phone made for the entry while offline. Unique per shop, so a resend never makes a second row. Personal data: no.';
comment on column app.time_entries.logged_by is 'Who logged it (set by the database to the signed-in user). Personal data: no.';
comment on column app.time_entries.created_at is 'When the server received the entry. Personal data: no.';
comment on column app.time_entries.replaced_by_id is
  'The correcting entry (on the same job) that replaces this one, if any. Personal data: no.';
comment on column app.time_entries.replaced_at is 'When this entry was replaced (set by the database). Personal data: no.';

create function app.time_entries_guard() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from app.organizations o where o.id = old.org_id) then
      return old; -- the whole shop is being deleted
    end if;
    raise exception 'time entries are never deleted; add a correcting entry instead'
      using errcode = 'BB004';
  end if;
  -- UPDATE: the only change allowed is marking the row replaced, once.
  if old.replaced_by_id is not null or new.replaced_by_id is null
     or (to_jsonb(new) - 'replaced_by_id' - 'replaced_at') <> (to_jsonb(old) - 'replaced_by_id' - 'replaced_at') then
    raise exception 'a time entry can only be marked replaced, once; add a correcting entry instead'
      using errcode = 'BB004';
  end if;
  if not exists (
    select 1 from app.time_entries t
    where t.org_id = new.org_id and t.id = new.replaced_by_id and t.job_id = new.job_id and t.id <> new.id
  ) then
    raise exception 'the replacing entry must be another entry on the same job' using errcode = 'BB004';
  end if;
  new.replaced_at := now();
  return new;
end
$$;
revoke execute on function app.time_entries_guard() from public;
comment on function app.time_entries_guard() is
  'Trigger: time entries are never deleted, and the only update is marking one replaced by another entry on the same job (SQLSTATE BB004).';
create trigger time_entries_guard before update or delete on app.time_entries
  for each row execute function app.time_entries_guard();
create trigger time_entries_stamp before insert on app.time_entries
  for each row execute function app.stamp_user('logged_by');

create table app.expenses (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  job_id uuid not null,
  kind text not null check (kind in ('material', 'extra')),
  name text not null check (length(btrim(name)) between 1 and 200),
  amount_cents bigint not null check (amount_cents >= 0),
  spent_on date not null default current_date,
  receipt_file_id uuid,
  created_at timestamptz not null default now(),
  created_by uuid references app.users (id) on delete set null,
  unique (org_id, id),
  foreign key (org_id, job_id) references app.jobs (org_id, id) on delete cascade,
  foreign key (org_id, receipt_file_id) references app.files (org_id, id) on delete set null (receipt_file_id)
);
create index expenses_job_idx on app.expenses (org_id, job_id);
comment on table app.expenses is 'Money really spent on a job: materials and extras. Personal data: no.';
comment on column app.expenses.id is 'The expense''s id. Personal data: no.';
comment on column app.expenses.org_id is 'The shop. Personal data: no.';
comment on column app.expenses.job_id is 'The job. Personal data: no.';
comment on column app.expenses.kind is 'material or extra. Personal data: no.';
comment on column app.expenses.name is 'What was bought. Personal data: no.';
comment on column app.expenses.amount_cents is 'What it cost, in cents. Personal data: no.';
comment on column app.expenses.spent_on is 'The day it was bought. Personal data: no.';
comment on column app.expenses.receipt_file_id is 'The receipt photo in files, if any. Personal data: no.';
comment on column app.expenses.created_at is 'When it was added. Personal data: no.';
comment on column app.expenses.created_by is 'Who added it (set by the database to the signed-in user). Personal data: no.';
create trigger expenses_stamp before insert on app.expenses
  for each row execute function app.stamp_user('created_by');

create table app.change_orders (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  job_id uuid not null,
  quote_id uuid not null,
  quote_version_id uuid not null,
  reason text not null check (length(btrim(reason)) between 1 and 1000),
  created_at timestamptz not null default now(),
  created_by uuid references app.users (id) on delete set null,
  unique (org_id, quote_version_id),
  unique (org_id, id),
  foreign key (org_id, job_id, quote_id) references app.jobs (org_id, id, quote_id) on delete cascade,
  foreign key (org_id, quote_id, quote_version_id)
    references app.quote_versions (org_id, quote_id, id) on delete cascade
);
comment on table app.change_orders is
  'A change to a job, priced as a new version of the job''s own quote. Personal data: yes (the reason).';
comment on column app.change_orders.id is 'The change order''s id. Personal data: no.';
comment on column app.change_orders.org_id is 'The shop. Personal data: no.';
comment on column app.change_orders.job_id is 'The job that changed. Personal data: no.';
comment on column app.change_orders.quote_id is 'The job''s quote (the new version belongs to it). Personal data: no.';
comment on column app.change_orders.quote_version_id is 'The new quote version with the change. Personal data: no.';
comment on column app.change_orders.reason is 'Why the job changed, in the maker''s words. Personal data: yes.';
comment on column app.change_orders.created_at is 'When it was added. Personal data: no.';
comment on column app.change_orders.created_by is 'Who added it (set by the database to the signed-in user). Personal data: no.';
create trigger change_orders_stamp before insert on app.change_orders
  for each row execute function app.stamp_user('created_by');

-- ---------------------------------------------------------------------------
-- Learning
-- ---------------------------------------------------------------------------
create table app.closeouts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  job_id uuid not null,
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  price_cents bigint not null check (price_cents >= 0),
  actual_cost_cents bigint not null check (actual_cost_cents >= 0),
  profit_per_hour_cents bigint not null,
  engine_version text not null check (length(engine_version) between 1 and 40),
  closed_at timestamptz not null default now(),
  closed_by uuid references app.users (id) on delete set null,
  unique (org_id, job_id),
  unique (org_id, id),
  foreign key (org_id, job_id) references app.jobs (org_id, id) on delete cascade
);
comment on table app.closeouts is
  'A finished job''s quoted against actual result, frozen at close. One per job. Personal data: no.';
comment on column app.closeouts.id is 'The close-out''s id. Personal data: no.';
comment on column app.closeouts.org_id is 'The shop. Personal data: no.';
comment on column app.closeouts.job_id is 'The job closed. Personal data: no.';
comment on column app.closeouts.snapshot is
  'The engine''s quoted and actual numbers by stage (minutes and cents) with its working. Personal data: no.';
comment on column app.closeouts.price_cents is 'The price the job was sold for, in cents. Personal data: no.';
comment on column app.closeouts.actual_cost_cents is 'Actual materials and extras spent, in cents. Personal data: no.';
comment on column app.closeouts.profit_per_hour_cents is
  'What each hour really paid, in cents (negative when the job lost money). Personal data: no.';
comment on column app.closeouts.engine_version is 'ENGINE_VERSION of the engine that worked it out. Personal data: no.';
comment on column app.closeouts.closed_at is 'When the job was closed. Personal data: no.';
comment on column app.closeouts.closed_by is 'Who closed it (set by the database to the signed-in user). Personal data: no.';
create trigger closeouts_stamp before insert on app.closeouts
  for each row execute function app.stamp_user('closed_by');

create table app.suggestions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  job_type_id uuid not null,
  stage text not null check (length(stage) between 1 and 40),
  multiplier numeric(6, 3) not null check (multiplier > 0),
  status text not null default 'offered' check (status in ('offered', 'accepted', 'edited', 'dismissed')),
  accepted_multiplier numeric(6, 3) check (accepted_multiplier > 0),
  engine_version text not null check (length(engine_version) between 1 and 40),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references app.users (id) on delete set null,
  unique (org_id, id),
  check ((status = 'offered') = (decided_at is null)),
  check (status not in ('accepted', 'edited') or accepted_multiplier is not null),
  foreign key (org_id, job_type_id) references app.job_types (org_id, id) on delete cascade
);
comment on table app.suggestions is
  'A proposed stage multiplier for a kind of work, worked out from closed jobs. Never changes a price by itself. Personal data: no.';
comment on column app.suggestions.id is 'The suggestion''s id. Personal data: no.';
comment on column app.suggestions.org_id is 'The shop. Personal data: no.';
comment on column app.suggestions.job_type_id is 'The kind of work. Personal data: no.';
comment on column app.suggestions.stage is 'The stage key. Personal data: no.';
comment on column app.suggestions.multiplier is 'The suggested multiplier (3 decimal places). Personal data: no.';
comment on column app.suggestions.status is 'offered, accepted, edited or dismissed. Personal data: no.';
comment on column app.suggestions.accepted_multiplier is
  'The multiplier the maker accepted (the suggestion, or their edit). Personal data: no.';
comment on column app.suggestions.engine_version is 'ENGINE_VERSION of the engine that suggested it. Personal data: no.';
comment on column app.suggestions.created_at is 'When it was offered. Personal data: no.';
comment on column app.suggestions.decided_at is 'When the maker decided. Personal data: no.';
comment on column app.suggestions.decided_by is 'Who decided (set by the database to the signed-in user). Personal data: no.';
create trigger suggestions_stamp before update on app.suggestions
  for each row execute function app.stamp_user('decided_by');

create table app.suggestion_jobs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  suggestion_id uuid not null,
  job_id uuid not null,
  unique (org_id, suggestion_id, job_id),
  unique (org_id, id),
  foreign key (org_id, suggestion_id) references app.suggestions (org_id, id) on delete cascade,
  foreign key (org_id, job_id) references app.jobs (org_id, id) on delete cascade
);
comment on table app.suggestion_jobs is 'The closed jobs behind each suggestion (the job ids it came from). Personal data: no.';
comment on column app.suggestion_jobs.id is 'The link''s id. Personal data: no.';
comment on column app.suggestion_jobs.org_id is 'The shop. Personal data: no.';
comment on column app.suggestion_jobs.suggestion_id is 'The suggestion. Personal data: no.';
comment on column app.suggestion_jobs.job_id is 'One closed job behind it. Personal data: no.';

-- ---------------------------------------------------------------------------
-- Billing (a mirror of the billing provider; nothing uses it yet)
-- ---------------------------------------------------------------------------
create table app.subscriptions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null unique references app.organizations (id) on delete cascade,
  provider text not null default 'stripe' check (provider in ('stripe')),
  provider_customer_id text check (length(provider_customer_id) between 1 and 100),
  provider_subscription_id text unique check (length(provider_subscription_id) between 1 and 100),
  plan text not null check (length(plan) between 1 and 60),
  status text not null
    check (status in ('trialing', 'active', 'past_due', 'canceled', 'incomplete', 'incomplete_expired', 'unpaid', 'paused')),
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table app.subscriptions is
  'A copy of the shop''s subscription as the billing provider holds it. The provider stays the source of truth. Personal data: no.';
comment on column app.subscriptions.id is 'The row''s id. Personal data: no.';
comment on column app.subscriptions.org_id is 'The shop (one subscription per shop). Personal data: no.';
comment on column app.subscriptions.provider is 'The billing provider: stripe. Personal data: no.';
comment on column app.subscriptions.provider_customer_id is 'The provider''s customer id for the shop. Personal data: no.';
comment on column app.subscriptions.provider_subscription_id is 'The provider''s subscription id. Personal data: no.';
comment on column app.subscriptions.plan is 'The plan name. Personal data: no.';
comment on column app.subscriptions.status is 'The provider''s status, for example trialing, active, past_due, canceled. Personal data: no.';
comment on column app.subscriptions.current_period_end is 'When the paid period ends. Personal data: no.';
comment on column app.subscriptions.cancel_at_period_end is 'True when it will stop at the end of the period. Personal data: no.';
comment on column app.subscriptions.created_at is 'When the row was made. Personal data: no.';
comment on column app.subscriptions.updated_at is 'When the row last changed. Personal data: no.';
create trigger subscriptions_touch before update on app.subscriptions
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Records
-- ---------------------------------------------------------------------------
create table app.events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references app.organizations (id) on delete set null,
  name text not null check (name ~ '^[a-z][a-z0-9_]{1,62}$'),
  occurred_at timestamptz not null default now(),
  props jsonb not null default '{}' check (app.event_props_ok(props)),
  shop_deleted_at timestamptz,
  check (org_id is not null or shop_deleted_at is not null)
);
create index events_org_idx on app.events (org_id, occurred_at);
create index events_name_idx on app.events (name, occurred_at);
comment on table app.events is
  'Usage counts: a name, the shop, a time and a few plain fields. Never a customer''s name, an email or free text. When a shop is deleted its events lose the shop''s id. Personal data: no.';
comment on column app.events.id is 'The event''s id. Personal data: no.';
comment on column app.events.org_id is
  'The shop. Null only after the shop was deleted (then shop_deleted_at is set). Personal data: no.';
comment on column app.events.name is 'What happened, for example quote_sent or time_logged. Personal data: no.';
comment on column app.events.occurred_at is 'When it happened. Personal data: no.';
comment on column app.events.props is
  'A flat JSON object of at most 16 plain values (numbers, booleans, short codes). Personal data: no.';
comment on column app.events.shop_deleted_at is
  'When the shop was deleted and this event lost its shop id; null while the shop exists. Personal data: no.';

create table app.audit_log (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  actor_user_id uuid references app.users (id) on delete set null,
  action text not null check (action in ('insert', 'update', 'delete')),
  table_name text not null check (length(table_name) between 1 and 63),
  row_id uuid not null,
  changed_columns text[] not null default '{}',
  at timestamptz not null default now()
);
create index audit_log_org_idx on app.audit_log (org_id, at);
comment on table app.audit_log is
  'Who did what to which row, and when. Written only by the database (app.audit_row); the app can read it. Values are never copied here. Personal data: no.';
comment on column app.audit_log.id is 'The entry''s id. Personal data: no.';
comment on column app.audit_log.org_id is 'The shop. Personal data: no.';
comment on column app.audit_log.actor_user_id is
  'The signed-in user who did it; null for the customer''s approval and for the system. Personal data: no.';
comment on column app.audit_log.action is 'insert, update or delete. Personal data: no.';
comment on column app.audit_log.table_name is 'The table changed. Personal data: no.';
comment on column app.audit_log.row_id is 'The id of the row changed. Personal data: no.';
comment on column app.audit_log.changed_columns is 'For an update, the names of the columns that changed. Personal data: no.';
comment on column app.audit_log.at is 'When it happened. Personal data: no.';

create table app.privacy_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  kind text not null check (kind in ('access', 'deletion', 'correction')),
  subject_name text not null check (length(btrim(subject_name)) between 1 and 120),
  subject_email text check (length(subject_email) <= 254),
  details text check (length(details) <= 2000),
  status text not null default 'received' check (status in ('received', 'in_progress', 'done', 'refused')),
  received_at timestamptz not null default now(),
  due_at timestamptz not null default (now() + interval '30 days'),
  completed_at timestamptz,
  unique (org_id, id)
);
comment on table app.privacy_requests is
  'A person''s request to see, correct or delete the data a shop holds about them, and what was done. Personal data: yes.';
comment on column app.privacy_requests.id is 'The request''s id. Personal data: no.';
comment on column app.privacy_requests.org_id is 'The shop asked. Personal data: no.';
comment on column app.privacy_requests.kind is 'access, deletion or correction. Personal data: no.';
comment on column app.privacy_requests.subject_name is 'Who the request is about. Personal data: yes.';
comment on column app.privacy_requests.subject_email is 'How to reach them, if given. Personal data: yes.';
comment on column app.privacy_requests.details is 'What they asked for, in their words. Personal data: yes.';
comment on column app.privacy_requests.status is 'received, in_progress, done or refused. Personal data: no.';
comment on column app.privacy_requests.received_at is 'When it was received. Personal data: no.';
comment on column app.privacy_requests.due_at is 'When it must be answered by (30 days by default). Personal data: no.';
comment on column app.privacy_requests.completed_at is 'When it was answered. Personal data: no.';

create table app.exports (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  format text not null check (format in ('csv_zip', 'json')),
  status text not null default 'requested' check (status in ('requested', 'ready', 'failed', 'expired')),
  file_id uuid,
  requested_by uuid references app.users (id) on delete set null,
  requested_at timestamptz not null default now(),
  completed_at timestamptz,
  expires_at timestamptz,
  unique (org_id, id),
  foreign key (org_id, file_id) references app.files (org_id, id) on delete set null (file_id)
);
comment on table app.exports is 'A request to export everything the shop has entered, and the file it produced. Personal data: no.';
comment on column app.exports.id is 'The export''s id. Personal data: no.';
comment on column app.exports.org_id is 'The shop. Personal data: no.';
comment on column app.exports.format is 'csv_zip (spreadsheet files) or json (one structured file). Personal data: no.';
comment on column app.exports.status is 'requested, ready, failed or expired. Personal data: no.';
comment on column app.exports.file_id is 'The export file in files, once ready. Personal data: no.';
comment on column app.exports.requested_by is 'Who asked (set by the database to the signed-in user). Personal data: no.';
comment on column app.exports.requested_at is 'When it was asked for. Personal data: no.';
comment on column app.exports.completed_at is 'When it was ready or failed. Personal data: no.';
comment on column app.exports.expires_at is 'When the file is removed. Personal data: no.';
create trigger exports_stamp before insert on app.exports
  for each row execute function app.stamp_user('requested_by');

create table app.idempotency_keys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  key text not null check (length(key) between 1 and 200),
  request_fingerprint text not null check (app.is_sha256_hex(request_fingerprint)),
  response_status integer not null check (response_status between 100 and 599),
  response_body jsonb not null,
  created_at timestamptz not null default now(),
  unique (org_id, key)
);
comment on table app.idempotency_keys is
  'One-time keys of create calls, per shop, with the stored response, so a retry never creates twice. Personal data: yes (the stored response).';
comment on column app.idempotency_keys.id is 'The row''s id. Personal data: no.';
comment on column app.idempotency_keys.org_id is 'The shop. Personal data: no.';
comment on column app.idempotency_keys.key is 'The Idempotency-Key the client sent. Unique per shop. Personal data: no.';
comment on column app.idempotency_keys.request_fingerprint is
  'SHA-256 (hex) of the request, so the same key with a different request is refused. Personal data: no.';
comment on column app.idempotency_keys.response_status is 'The HTTP status first returned. Personal data: no.';
comment on column app.idempotency_keys.response_body is
  'The response body first returned, sent again on a retry. Personal data: yes.';
comment on column app.idempotency_keys.created_at is 'When the key was first used. Personal data: no.';

-- ---------------------------------------------------------------------------
-- The audit trigger. SECURITY DEFINER: the app can read audit_log but never
-- write it. When the shop itself is being deleted nothing is written.
-- ---------------------------------------------------------------------------
create function app.audit_row() returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_row jsonb;
  v_org uuid;
  v_changed text[] := '{}';
begin
  if tg_op = 'DELETE' then
    v_row := to_jsonb(old);
  else
    v_row := to_jsonb(new);
  end if;
  if tg_table_name = 'organizations' then
    v_org := (v_row ->> 'id')::uuid;
  else
    v_org := (v_row ->> 'org_id')::uuid;
  end if;
  if v_org is null or not exists (select 1 from app.organizations o where o.id = v_org) then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    select coalesce(array_agg(n.key order by n.key), '{}') into v_changed
    from jsonb_each(to_jsonb(new)) n
    where n.value is distinct from (to_jsonb(old) -> n.key);
    if cardinality(v_changed) = 0 then
      return null;
    end if;
  end if;
  insert into app.audit_log (org_id, actor_user_id, action, table_name, row_id, changed_columns)
  values (v_org, app.current_user_id(), lower(tg_op), tg_table_name, (v_row ->> 'id')::uuid, v_changed);
  return null;
end
$$;
revoke execute on function app.audit_row() from public;
comment on function app.audit_row() is
  'Trigger: writes who changed which row (never the values) to audit_log. Skipped while the shop is being deleted.';

do $$
declare
  t text;
begin
  foreach t in array array[
    'organizations', 'memberships', 'rate_settings', 'customers', 'quotes', 'quote_versions',
    'share_links', 'public_quotes', 'approvals', 'jobs', 'expenses', 'change_orders', 'closeouts',
    'suggestions', 'subscriptions', 'privacy_requests', 'exports', 'files'
  ] loop
    execute format(
      'create trigger %I after insert or update or delete on app.%I for each row execute function app.audit_row()',
      t || '_audit', t
    );
  end loop;
end
$$;

-- ---------------------------------------------------------------------------
-- Row security for every shop table: enabled and forced, the owner policy,
-- and the membership policy for bb_app. What bb_app may do on each table is
-- then set by the grants below.
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'rate_settings', 'job_types', 'customers', 'quotes', 'quote_versions', 'quote_lines', 'files',
    'share_links', 'public_quotes', 'approvals', 'jobs', 'time_entries', 'expenses', 'change_orders',
    'closeouts', 'suggestions', 'suggestion_jobs', 'subscriptions', 'events', 'audit_log',
    'privacy_requests', 'exports', 'idempotency_keys'
  ] loop
    execute format('alter table app.%I enable row level security', t);
    execute format('alter table app.%I force row level security', t);
    execute format('create policy owner_all on app.%I to bb_owner using (true) with check (true)', t);
    execute format(
      'create policy member_rows on app.%I to bb_app using (org_id in (select app.member_org_ids())) with check (org_id in (select app.member_org_ids()))',
      t
    );
  end loop;
end
$$;

grant select, insert on app.rate_settings to bb_app;
grant update (is_current) on app.rate_settings to bb_app;
grant select, insert, update, delete on app.job_types to bb_app;
grant select, insert, update, delete on app.customers to bb_app;
grant select, insert, update, delete on app.quotes to bb_app;
grant select, insert, update, delete on app.quote_versions to bb_app;
grant select, insert, update, delete on app.quote_lines to bb_app;
grant select, insert, delete on app.files to bb_app;
grant select, insert on app.share_links to bb_app;
grant update (revoked_at, expires_at) on app.share_links to bb_app;
grant select, insert, delete on app.public_quotes to bb_app;
grant select on app.approvals to bb_app;
grant select, insert, update on app.jobs to bb_app;
grant select, insert on app.time_entries to bb_app;
grant update (replaced_by_id) on app.time_entries to bb_app;
grant select, insert, update, delete on app.expenses to bb_app;
grant select, insert on app.change_orders to bb_app;
grant select, insert on app.closeouts to bb_app;
grant select, insert on app.suggestions to bb_app;
grant update (status, accepted_multiplier, decided_at) on app.suggestions to bb_app;
grant select, insert on app.suggestion_jobs to bb_app;
grant select on app.subscriptions to bb_app;
grant select, insert on app.events to bb_app;
grant select on app.audit_log to bb_app;
grant select, insert, update on app.privacy_requests to bb_app;
grant select, insert on app.exports to bb_app;
grant update (status, file_id, completed_at, expires_at) on app.exports to bb_app;
grant select, insert, delete on app.idempotency_keys to bb_app;
