-- 0004: the narrow functions that are the only way in to sign-in data, the
-- customer's quote page, the test mail sink and shop deletion.
--
-- Every function here is SECURITY DEFINER, owned by bb_owner, with a fixed
-- search_path, and executable only by the role named in its grant.
set local role bb_owner;

-- ---------------------------------------------------------------------------
-- Sign-in (bb_auth)
-- ---------------------------------------------------------------------------

-- Ask for a sign-in code. The server makes the code, emails it, and passes
-- only its keyed hash here. Returns 'sent', 'too_many' (5 codes an hour per
-- address) or 'invalid_email'. A new code replaces any earlier unused code.
create function app.auth_request_code(p_email text, p_code_hash text) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
begin
  if v_email !~ '^[^@\s]+@[^@\s]+$' or length(v_email) > 254 then
    return 'invalid_email';
  end if;
  if not app.is_sha256_hex(p_code_hash) then
    raise exception 'code hash must be 64 lower-case hex characters' using errcode = '22023';
  end if;
  if (
    select count(*) from app.login_codes c
    where c.email = v_email and c.created_at > now() - interval '1 hour'
  ) >= 5 then
    return 'too_many';
  end if;
  update app.login_codes set consumed_at = now() where email = v_email and consumed_at is null;
  insert into app.login_codes (email, code_hash, expires_at)
  values (v_email, p_code_hash, now() + interval '10 minutes');
  return 'sent';
end
$$;

-- Check a code and, when it is right, open a session.
-- status: 'ok', 'invalid' (no live code, or a wrong code), 'expired' or
-- 'locked' (5 wrong tries). Only 'ok' fills user_id, session_id and
-- session_expires_at. A code works once.
create function app.auth_verify_code(
  p_email text,
  p_code_hash text,
  p_session_token_hash text,
  p_user_agent text
) returns table (
  status text,
  user_id uuid,
  session_id uuid,
  session_expires_at timestamptz,
  has_shop boolean,
  attempts_left integer
)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_max constant integer := 5;
  c app.login_codes;
  v_user uuid;
  v_session uuid;
  v_expires timestamptz;
begin
  if not app.is_sha256_hex(p_code_hash) or not app.is_sha256_hex(p_session_token_hash) then
    raise exception 'code hash and session token hash must be 64 lower-case hex characters' using errcode = '22023';
  end if;

  select * into c from app.login_codes lc
  where lc.email = v_email and lc.consumed_at is null
  order by lc.created_at desc
  limit 1
  for update;

  if not found then
    return query select 'invalid'::text, null::uuid, null::uuid, null::timestamptz, null::boolean, 0;
    return;
  end if;
  if c.attempts >= v_max then
    return query select 'locked'::text, null::uuid, null::uuid, null::timestamptz, null::boolean, 0;
    return;
  end if;
  if c.expires_at <= now() then
    return query select 'expired'::text, null::uuid, null::uuid, null::timestamptz, null::boolean, 0;
    return;
  end if;
  if c.code_hash <> p_code_hash then
    update app.login_codes set attempts = attempts + 1 where id = c.id;
    return query select
      case when c.attempts + 1 >= v_max then 'locked' else 'invalid' end,
      null::uuid, null::uuid, null::timestamptz, null::boolean, greatest(v_max - c.attempts - 1, 0);
    return;
  end if;

  update app.login_codes set consumed_at = now() where id = c.id;

  insert into app.users as u (email, last_sign_in_at) values (v_email, now())
  on conflict (email) do update set last_sign_in_at = now()
  returning u.id into v_user;

  insert into app.sessions as s (user_id, token_hash, user_agent, expires_at)
  values (v_user, p_session_token_hash, left(p_user_agent, 500), now() + interval '30 days')
  returning s.id, s.expires_at into v_session, v_expires;

  return query select
    'ok'::text, v_user, v_session, v_expires,
    exists (select 1 from app.memberships m where m.user_id = v_user),
    v_max - c.attempts;
end
$$;

-- Find the signed-in person for a session cookie. Returns one row for a live
-- session and nothing for a missing or expired one. Updates last_seen_at at
-- most once a minute.
create function app.auth_session_by_token_hash(p_token_hash text) returns table (
  session_id uuid,
  user_id uuid,
  email text,
  name text,
  expires_at timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare
  v app.sessions;
begin
  select * into v from app.sessions s where s.token_hash = p_token_hash and s.expires_at > now();
  if not found then
    return;
  end if;
  if v.last_seen_at < now() - interval '1 minute' then
    update app.sessions set last_seen_at = now() where id = v.id;
  end if;
  return query
    select v.id, v.user_id, u.email, u.name, v.expires_at
    from app.users u where u.id = v.user_id;
end
$$;

-- End a session. True when there was one.
create function app.auth_sign_out(p_token_hash text) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  delete from app.sessions where token_hash = p_token_hash;
  return found;
end
$$;

-- Make the first shop for a newly signed-in person, who becomes its owner.
-- Needs a live session. If the person already belongs to a shop, returns
-- that shop's id and makes nothing (so a retry is harmless).
create function app.auth_create_first_shop(
  p_token_hash text,
  p_shop_name text,
  p_time_zone text,
  p_user_name text
) returns uuid
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_user uuid;
  v_org uuid;
begin
  select s.user_id into v_user from app.sessions s
  where s.token_hash = p_token_hash and s.expires_at > now();
  if not found then
    raise exception 'no live session' using errcode = '28000';
  end if;

  perform 1 from app.users u where u.id = v_user for update;

  select m.org_id into v_org from app.memberships m
  where m.user_id = v_user order by m.created_at limit 1;
  if found then
    return v_org;
  end if;

  if nullif(btrim(coalesce(p_user_name, '')), '') is not null then
    update app.users set name = btrim(p_user_name) where id = v_user;
  end if;

  insert into app.organizations (name, time_zone)
  values (btrim(p_shop_name), coalesce(nullif(btrim(coalesce(p_time_zone, '')), ''), 'America/New_York'))
  returning id into v_org;
  insert into app.memberships (org_id, user_id, role) values (v_org, v_user, 'owner');
  insert into app.events (org_id, name) values (v_org, 'signed_up');
  return v_org;
end
$$;

-- Remove expired codes (a day after expiry) and expired sessions. Returns how
-- many rows went.
create function app.auth_purge_expired() returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  a integer;
  b integer;
begin
  delete from app.login_codes where expires_at < now() - interval '1 day';
  get diagnostics a = row_count;
  delete from app.sessions where expires_at < now();
  get diagnostics b = row_count;
  return a + b;
end
$$;

-- The development and test mail sink: the mail adapter writes here instead of
-- sending. Returns the message id.
create function app.outbox_add(p_to_email text, p_subject text, p_body text, p_kind text) returns uuid
language sql
security definer
set search_path = pg_catalog, pg_temp
as $$
  insert into app.email_outbox (to_email, subject, body, kind)
  values (p_to_email, p_subject, p_body, p_kind)
  returning id
$$;

-- ---------------------------------------------------------------------------
-- The customer's quote page (bb_public)
-- ---------------------------------------------------------------------------

-- One cleaned quote for the SHA-256 (hex) of a link's token. A wrong, expired
-- or revoked link returns no row, all the same way. Records a quote_viewed
-- event for the shop.
create function app.public_quote_by_token_hash(p_token_hash text) returns table (
  shop_name text,
  quote_title text,
  version_no integer,
  lines jsonb,
  total_cents bigint,
  deposit_cents bigint,
  payment_link text,
  consent_wording text,
  fingerprint text,
  link_expires_at timestamptz,
  approved_at timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare
  v_org uuid;
  v_version uuid;
  v_no integer;
begin
  select l.org_id, l.quote_version_id into v_org, v_version
  from app.share_links l
  where l.token_hash = p_token_hash and l.revoked_at is null and l.expires_at > now();
  if not found then
    return;
  end if;
  select qv.version_no into v_no from app.quote_versions qv where qv.org_id = v_org and qv.id = v_version;

  return query
    select pq.shop_name, pq.quote_title, v_no, pq.lines, pq.total_cents, pq.deposit_cents,
      pq.payment_link, pq.consent_wording, pq.fingerprint, l.expires_at, a.approved_at
    from app.public_quotes pq
    join app.share_links l on l.token_hash = p_token_hash
    left join app.approvals a on a.org_id = pq.org_id and a.quote_version_id = pq.quote_version_id
    where pq.org_id = v_org and pq.quote_version_id = v_version;

  if found then
    insert into app.events (org_id, name, props) values (v_org, 'quote_viewed', jsonb_build_object('version_no', v_no));
  end if;
end
$$;

-- Approve the quote behind a link. The customer must approve the exact
-- fingerprint they were shown. status: 'approved' (recorded now),
-- 'already_approved' (the earlier approval is returned, nothing new is
-- written), 'not_found' (wrong, expired or revoked link),
-- 'fingerprint_mismatch' or 'invalid_name'.
create function app.approve_public_quote(
  p_token_hash text,
  p_fingerprint text,
  p_typed_name text,
  p_ip_address inet,
  p_device text
) returns table (
  status text,
  approval_id uuid,
  approved_at timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare
  l app.share_links;
  pq app.public_quotes;
  v_quote uuid;
  v_name text := btrim(coalesce(p_typed_name, ''));
  v_id uuid;
  v_at timestamptz;
begin
  select * into l from app.share_links sl
  where sl.token_hash = p_token_hash and sl.revoked_at is null and sl.expires_at > now();
  if not found then
    return query select 'not_found'::text, null::uuid, null::timestamptz;
    return;
  end if;
  select * into pq from app.public_quotes p where p.org_id = l.org_id and p.quote_version_id = l.quote_version_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if p_fingerprint is distinct from pq.fingerprint then
    return query select 'fingerprint_mismatch'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if length(v_name) not between 1 and 200 then
    return query select 'invalid_name'::text, null::uuid, null::timestamptz;
    return;
  end if;

  insert into app.approvals as a (
    org_id, quote_version_id, share_link_id, typed_name, ip_address, device, consent_wording, fingerprint
  )
  values (
    l.org_id, l.quote_version_id, l.id, v_name, p_ip_address, left(p_device, 500), pq.consent_wording, pq.fingerprint
  )
  on conflict (org_id, quote_version_id) do nothing
  returning a.id, a.approved_at into v_id, v_at;

  if v_id is null then
    select a.id, a.approved_at into v_id, v_at from app.approvals a
    where a.org_id = l.org_id and a.quote_version_id = l.quote_version_id;
    return query select 'already_approved'::text, v_id, v_at;
    return;
  end if;

  select qv.quote_id into v_quote from app.quote_versions qv where qv.org_id = l.org_id and qv.id = l.quote_version_id;
  update app.quotes q set status = 'approved'
  where q.org_id = l.org_id and q.id = v_quote and q.status in ('draft', 'sent');
  insert into app.events (org_id, name) values (l.org_id, 'quote_approved');
  return query select 'approved'::text, v_id, v_at;
end
$$;

-- ---------------------------------------------------------------------------
-- Deleting a shop (bb_app, owners only)
-- ---------------------------------------------------------------------------

-- Deletes every row the shop owns. Its events stay as counts but lose the
-- shop's id (and any ids in their fields). People who belonged only to this
-- shop are deleted with their sessions and codes. Only an owner of the shop
-- may call it.
create function app.delete_shop(p_org_id uuid) returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_only_here uuid[];
  v_emails text[];
begin
  if p_org_id is null or not app.is_shop_owner(p_org_id) then
    raise exception 'only an owner of the shop can delete it' using errcode = '42501';
  end if;

  select coalesce(array_agg(m.user_id), '{}') into v_only_here
  from app.memberships m
  where m.org_id = p_org_id
    and not exists (select 1 from app.memberships o where o.user_id = m.user_id and o.org_id <> p_org_id);
  select coalesce(array_agg(u.email), '{}') into v_emails from app.users u where u.id = any (v_only_here);

  update app.events e
  set org_id = null,
      shop_deleted_at = now(),
      props = coalesce((
        select jsonb_object_agg(p.key, p.value)
        from jsonb_each(e.props) p
        where not (
          jsonb_typeof(p.value) = 'string'
          and (p.value #>> '{}') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        )
      ), '{}'::jsonb)
  where e.org_id = p_org_id;

  insert into app.events (org_id, name, shop_deleted_at) values (null, 'account_deleted', now());

  -- Every shop table references organizations on delete cascade.
  delete from app.organizations where id = p_org_id;

  delete from app.users where id = any (v_only_here);
  delete from app.login_codes where email = any (v_emails);
end
$$;

-- ---------------------------------------------------------------------------
-- Who may call what. Nothing here is executable by PUBLIC.
-- ---------------------------------------------------------------------------
revoke execute on function app.auth_request_code(text, text) from public;
revoke execute on function app.auth_verify_code(text, text, text, text) from public;
revoke execute on function app.auth_session_by_token_hash(text) from public;
revoke execute on function app.auth_sign_out(text) from public;
revoke execute on function app.auth_create_first_shop(text, text, text, text) from public;
revoke execute on function app.auth_purge_expired() from public;
revoke execute on function app.outbox_add(text, text, text, text) from public;
revoke execute on function app.public_quote_by_token_hash(text) from public;
revoke execute on function app.approve_public_quote(text, text, text, inet, text) from public;
revoke execute on function app.delete_shop(uuid) from public;

grant execute on function app.auth_request_code(text, text) to bb_auth;
grant execute on function app.auth_verify_code(text, text, text, text) to bb_auth;
grant execute on function app.auth_session_by_token_hash(text) to bb_auth;
grant execute on function app.auth_sign_out(text) to bb_auth;
grant execute on function app.auth_create_first_shop(text, text, text, text) to bb_auth;
grant execute on function app.auth_purge_expired() to bb_auth;
grant execute on function app.outbox_add(text, text, text, text) to bb_auth;
grant execute on function app.public_quote_by_token_hash(text) to bb_public;
grant execute on function app.approve_public_quote(text, text, text, inet, text) to bb_public;
grant execute on function app.delete_shop(uuid) to bb_app;

comment on function app.auth_request_code(text, text) is
  'bb_auth. Store a new sign-in code''s keyed hash for an email. Returns sent, too_many or invalid_email.';
comment on function app.auth_verify_code(text, text, text, text) is
  'bb_auth. Check a code; on success make the user if new and open a 30-day session. Returns status ok, invalid, expired or locked.';
comment on function app.auth_session_by_token_hash(text) is
  'bb_auth. The live session and person for a session token hash, or no row.';
comment on function app.auth_sign_out(text) is 'bb_auth. Delete the session with this token hash. True when one existed.';
comment on function app.auth_create_first_shop(text, text, text, text) is
  'bb_auth. Make the first shop for the session''s person, as its owner. Returns the shop id; idempotent.';
comment on function app.auth_purge_expired() is 'bb_auth. Remove expired codes and sessions. Returns the number removed.';
comment on function app.outbox_add(text, text, text, text) is
  'bb_auth. Development and test mail sink: write one message to email_outbox. Returns its id.';
comment on function app.public_quote_by_token_hash(text) is
  'bb_public. The cleaned quote for a link''s token hash; no row for a wrong, expired or revoked link.';
comment on function app.approve_public_quote(text, text, text, inet, text) is
  'bb_public. Record the customer''s approval of the exact version and fingerprint behind a link. Idempotent.';
comment on function app.delete_shop(uuid) is
  'bb_app, owners only. Delete every row of the shop; its events lose the shop id.';
