-- 0008: a few facts collected with one tap, and three small follow-ups.
--
-- Every new fact is optional and is a short code from a fixed list the
-- database checks. None is free text, so none can hold a name or a note.
--
-- 1. When a customer opened a quote: each link keeps when it was first and
--    last opened and how many times. Only the customer's own page writes them,
--    through app.public_quote_by_token_hash, which keeps its name, arguments,
--    result and grant. A customer opening a link is not a change by anyone,
--    so it writes no row to the audit log.
-- 2. Why a quote was lost (quotes.lost_reason), only on a declined quote.
-- 3. Why a job ran over (closeouts.over_reason), written with the close-out
--    and frozen with it (bb_app has no update on closeouts).
-- 4. Where a customer came from (customers.source).
-- 5. A receipt photo records the job it was added to (files.job_id), so the
--    photo limit per job counts that job's photos only.
-- 6. An index for removing a shop's old idempotency keys.
-- 7. app.auth_verify_code takes the same steps whether or not a live code
--    exists for the address. Its answers do not change.

set local role bb_owner;

-- ---------------------------------------------------------------------------
-- 1. When a customer opened a quote
-- ---------------------------------------------------------------------------

alter table app.share_links
  add column first_opened_at timestamptz,
  add column last_opened_at timestamptz,
  add column times_opened integer not null default 0 check (times_opened >= 0),
  add constraint share_links_opened check (
    (times_opened = 0) = (first_opened_at is null)
    and (first_opened_at is null) = (last_opened_at is null)
    and (first_opened_at is null or first_opened_at <= last_opened_at)
  );
comment on column app.share_links.first_opened_at is
  'When the customer first opened the link (set by the database when the customer''s page reads it). Empty until then. Personal data: no.';
comment on column app.share_links.last_opened_at is
  'When the customer last opened the link (set by the database). Empty until the first time. Personal data: no.';
comment on column app.share_links.times_opened is
  'How many times the customer''s page was opened through this link (set by the database). 0 means not opened yet. Personal data: no.';

-- A new link always starts unopened, whatever the insert says. Only the
-- customer's page moves these columns on, and bb_app may not update them.
create function app.share_links_start_unopened() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  new.first_opened_at := null;
  new.last_opened_at := null;
  new.times_opened := 0;
  return new;
end
$$;
revoke execute on function app.share_links_start_unopened() from public;
comment on function app.share_links_start_unopened() is
  'Trigger: a new link starts unopened (no first or last opening, opened 0 times), whatever the insert says.';
create trigger share_links_start_unopened before insert on app.share_links
  for each row execute function app.share_links_start_unopened();

-- Same name, arguments and result as 0007, so only bb_public may still call
-- it. The one change: a link that answers is marked opened, once per read.
create or replace function app.public_quote_by_token_hash(p_token_hash text) returns table (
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
  approved_at timestamptz,
  shop_time_zone text,
  change_reason text,
  earlier_total_cents bigint
)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare
  v_link uuid;
  v_org uuid;
  v_version uuid;
  v_no integer;
begin
  select l.id, l.org_id, l.quote_version_id into v_link, v_org, v_version
  from app.share_links l
  where l.token_hash = p_token_hash and l.revoked_at is null and l.expires_at > now();
  if not found then
    return;
  end if;
  select qv.version_no into v_no from app.quote_versions qv where qv.org_id = v_org and qv.id = v_version;

  return query
    select pq.shop_name, pq.quote_title, v_no, pq.lines, pq.total_cents, pq.deposit_cents,
      pq.payment_link, pq.consent_wording, pq.fingerprint, l.expires_at, a.approved_at, o.time_zone,
      pq.change_reason, pq.earlier_total_cents
    from app.public_quotes pq
    join app.share_links l on l.token_hash = p_token_hash
    join app.organizations o on o.id = pq.org_id
    left join app.approvals a on a.org_id = pq.org_id and a.quote_version_id = pq.quote_version_id
    where pq.org_id = v_org and pq.quote_version_id = v_version;

  if found then
    insert into app.events (org_id, name, props) values (v_org, 'quote_viewed', jsonb_build_object('version_no', v_no));
    update app.share_links l
       set first_opened_at = coalesce(l.first_opened_at, now()),
           last_opened_at = now(),
           times_opened = l.times_opened + 1
     where l.org_id = v_org and l.id = v_link;
  end if;
end
$$;
comment on function app.public_quote_by_token_hash(text) is
  'bb_public. The cleaned quote for a link''s token hash, with the shop''s time zone for showing times and, for a change to a job, the reason and the earlier total; no row for a wrong, expired or revoked link. A link that answers is marked opened (first and last time, and how many times).';

-- The audit log records changes made by people. A customer opening a link
-- changes only the three opened columns, and that is not written there (it
-- is on the link itself and in events as quote_viewed). Everything else is
-- exactly as in 0003.
create or replace function app.audit_row() returns trigger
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
    if tg_table_name = 'share_links'
       and v_changed <@ array['first_opened_at', 'last_opened_at', 'times_opened'] then
      return null;
    end if;
  end if;
  insert into app.audit_log (org_id, actor_user_id, action, table_name, row_id, changed_columns)
  values (v_org, app.current_user_id(), lower(tg_op), tg_table_name, (v_row ->> 'id')::uuid, v_changed);
  return null;
end
$$;
comment on function app.audit_row() is
  'Trigger: writes who changed which row (never the values) to audit_log. Skipped while the shop is being deleted, and for a customer opening a link (only the link''s opened columns changed).';

-- ---------------------------------------------------------------------------
-- 2. Why a quote was lost
-- ---------------------------------------------------------------------------

alter table app.quotes
  add column lost_reason text
    check (lost_reason in ('price', 'timing', 'went_elsewhere', 'no_answer', 'changed_mind', 'other')),
  add constraint quotes_lost_reason_declined check (lost_reason is null or status = 'declined');
comment on column app.quotes.lost_reason is
  'Why the customer said no, if the maker said: price, timing, went_elsewhere, no_answer, changed_mind or other. Only on a declined quote. Personal data: no.';

-- ---------------------------------------------------------------------------
-- 3. Why a job ran over
-- ---------------------------------------------------------------------------

alter table app.closeouts
  add column over_reason text
    check (over_reason in ('underestimated', 'customer_changes', 'materials', 'rework', 'interruptions', 'other'));
comment on column app.closeouts.over_reason is
  'Why the job ran over, if the maker said: underestimated, customer_changes, materials, rework, interruptions or other. Written with the close-out and frozen with it. Personal data: no.';

-- ---------------------------------------------------------------------------
-- 4. Where a customer came from
-- ---------------------------------------------------------------------------

alter table app.customers
  add column source text
    check (source in ('word_of_mouth', 'repeat', 'website', 'social', 'marketplace', 'show_or_market', 'other'));
comment on column app.customers.source is
  'Where the customer came from, if the maker said: word_of_mouth, repeat, website, social, marketplace, show_or_market or other. Personal data: no.';

-- ---------------------------------------------------------------------------
-- 5. A receipt photo records its job
-- ---------------------------------------------------------------------------

alter table app.files
  add column job_id uuid,
  add constraint files_job_fk foreign key (org_id, job_id)
    references app.jobs (org_id, id) on delete set null (job_id),
  add constraint files_job_receipt check (job_id is null or kind = 'receipt');
create index files_job_idx on app.files (org_id, job_id) where job_id is not null;
comment on column app.files.job_id is
  'For a receipt photo: the job it was added to. Empty for other files and for photos added before migration 0008. Personal data: no.';

-- ---------------------------------------------------------------------------
-- 6. Removing old idempotency keys
-- ---------------------------------------------------------------------------

create index idempotency_keys_org_created_idx on app.idempotency_keys (org_id, created_at);

-- ---------------------------------------------------------------------------
-- 7. Checking a sign-in code takes the same steps either way
-- ---------------------------------------------------------------------------

-- Same name, arguments, result and answers as 0004, so only bb_auth may still
-- call it. Every answer but 'ok' now runs the same statements in the same
-- order: one look-up of the newest unused code, one comparison of hashes, and
-- one update by id. When there is no live code the update looks for an id that
-- cannot exist; when the try does not count (locked, expired) it adds 0.
create or replace function app.auth_verify_code(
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
  v_none constant uuid := '00000000-0000-0000-0000-000000000000';
  c app.login_codes;
  v_found boolean;
  v_right boolean;
  v_status text;
  v_left integer := 0;
  v_add integer := 0;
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
  v_found := found;
  -- Always compared, against a hash no code can have when there is no code.
  v_right := coalesce(c.code_hash, '') = p_code_hash;

  if not v_found then
    v_status := 'invalid';
  elsif c.attempts >= v_max then
    v_status := 'locked';
  elsif c.expires_at <= now() then
    v_status := 'expired';
  elsif not v_right then
    v_add := 1;
    v_status := case when c.attempts + 1 >= v_max then 'locked' else 'invalid' end;
    v_left := greatest(v_max - c.attempts - 1, 0);
  else
    v_status := 'ok';
  end if;

  if v_status <> 'ok' then
    update app.login_codes lc set attempts = lc.attempts + v_add
    where lc.id = coalesce(c.id, v_none);
    return query select v_status, null::uuid, null::uuid, null::timestamptz, null::boolean, v_left;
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
comment on function app.auth_verify_code(text, text, text, text) is
  'bb_auth. Check a sign-in code; open a session when it is right. Status ok, invalid (no live code, or wrong), expired or locked. Every answer but ok takes the same steps, whether or not a live code exists for the address.';
