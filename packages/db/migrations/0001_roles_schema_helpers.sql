-- 0001: roles, the app schema and the helpers every policy uses.
--
-- This is the only migration that runs any statement as the connecting role:
-- it creates the roles and the schema. Everything after `set local role
-- bb_owner` (and every later migration, which starts with that line) runs as
-- bb_owner, so bb_owner owns every object in schema app.

-- Roles. Created when missing. If one already exists with a dangerous
-- attribute, stop rather than quietly carry on.
do $$
declare
  r text;
  bad record;
begin
  foreach r in array array['bb_owner', 'bb_app', 'bb_public', 'bb_auth'] loop
    if not exists (select 1 from pg_catalog.pg_roles where rolname = r) then
      execute format(
        'create role %I nologin nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls',
        r
      );
    end if;
  end loop;

  select rolname into bad
  from pg_catalog.pg_roles
  where rolname in ('bb_owner', 'bb_app', 'bb_public', 'bb_auth')
    and (rolsuper or rolbypassrls or rolcanlogin or rolcreaterole or rolcreatedb or rolreplication)
  limit 1;
  if found then
    raise exception 'role % exists with an unsafe attribute (login, superuser, bypassrls, createrole, createdb or replication)', bad.rolname;
  end if;

  -- The connecting role must be able to become bb_owner to run migrations.
  if not pg_catalog.pg_has_role(current_user, 'bb_owner', 'MEMBER') then
    execute format('grant bb_owner to %I', current_user);
  end if;
end
$$;

create schema if not exists app authorization bb_owner;
revoke all on schema app from public;
comment on schema app is 'Benchbook: every table of the app. Row security is on and forced for every table.';

set local role bb_owner;

-- New functions are not executable by everyone. Each grant is made by name.
alter default privileges for role bb_owner revoke execute on functions from public;
alter default privileges for role bb_owner in schema app revoke all on tables from public;

grant usage on schema app to bb_app, bb_public, bb_auth;

-- The signed-in user of this transaction, from set_config('app.user_id', ..., true).
-- Anything that is not a well formed id counts as nobody.
create function app.current_user_id() returns uuid
language sql
stable
set search_path = pg_catalog, pg_temp
as $$
  select case
    when current_setting('app.user_id', true) ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      then current_setting('app.user_id', true)::uuid
  end
$$;
revoke execute on function app.current_user_id() from public;
grant execute on function app.current_user_id() to bb_app;
comment on function app.current_user_id() is
  'The id of the signed-in user for this transaction (app.user_id), or null when none or malformed.';

-- A small check used by every table that holds a hash or fingerprint.
create function app.is_sha256_hex(v text) returns boolean
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$ select v ~ '^[0-9a-f]{64}$' $$;
revoke execute on function app.is_sha256_hex(text) from public;
-- Check constraints run with the writer's rights, so the app role may call it.
grant execute on function app.is_sha256_hex(text) to bb_app;
comment on function app.is_sha256_hex(text) is 'True when v is 64 lower-case hex characters (a SHA-256 in hex).';

-- Keeps updated_at current on tables that have it.
create function app.touch_updated_at() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end
$$;
revoke execute on function app.touch_updated_at() from public;
comment on function app.touch_updated_at() is 'Trigger: sets updated_at to now() on every update.';

-- Fills a "who did it" column (named by the trigger argument) with the
-- signed-in user, so a request can never write someone else's id there.
create function app.stamp_user() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
  uid uuid := app.current_user_id();
begin
  if uid is not null then
    new := pg_catalog.jsonb_populate_record(new, pg_catalog.jsonb_build_object(tg_argv[0], uid));
  end if;
  return new;
end
$$;
revoke execute on function app.stamp_user() from public;
comment on function app.stamp_user() is
  'Trigger: sets the column named by the first trigger argument to the signed-in user, when there is one.';
