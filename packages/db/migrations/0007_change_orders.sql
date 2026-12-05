-- 0007: changes to a job, approved before they count.
--
-- A change to a job is a change order row plus a new version of the job's own
-- quote. Until the change is approved the job is measured against the version
-- it already had. Once the customer approves the new version (or the maker
-- marks it approved by hand), the job moves to it, in the same transaction and
-- under the quote's lock, exactly once.
--
-- 1. change_orders learns where it stands (open, approved or dropped), when
--    that was decided, and which version the job had when it started. One
--    open change per job, and only on a job that is still going.
-- 2. A dropped change's version can never get a new link and can never be
--    approved. A dropped version does not count as "a newer version" when an
--    earlier one is approved.
-- 3. A job's version moves only to the version of an approved change of that
--    job, and a job cannot be closed or cancelled while a change is open.
-- 4. The customer's copy of a change says why it changed and what the earlier
--    total was, checked against the change order.
-- 5. Approving moves the job: app.approve_public_quote is made again with the
--    same name, arguments, result, lock order and grants.

set local role bb_owner;

-- ---------------------------------------------------------------------------
-- 1. Where a change stands
-- ---------------------------------------------------------------------------

alter table app.change_orders
  add column status text not null default 'open' check (status in ('open', 'approved', 'dropped')),
  add column decided_at timestamptz,
  add column previous_version_id uuid;

-- Before this, nothing in the app made change orders (only the demo data), and
-- no job ever moved, so the version each job has now is the one it started from.
update app.change_orders co set previous_version_id = j.quote_version_id
  from app.jobs j where j.org_id = co.org_id and j.id = co.job_id;

alter table app.change_orders
  alter column previous_version_id set not null,
  add constraint change_orders_previous_version_fk foreign key (org_id, quote_id, previous_version_id)
    references app.quote_versions (org_id, quote_id, id) on delete cascade,
  add constraint change_orders_new_version check (previous_version_id <> quote_version_id),
  add constraint change_orders_decided check ((status = 'open') = (decided_at is null));

create unique index change_orders_one_open on app.change_orders (org_id, job_id) where status = 'open';
create index change_orders_job_idx on app.change_orders (org_id, job_id);

comment on column app.change_orders.status is
  'open (waiting: a draft or sent to the customer), approved (the job moved to its version) or dropped (never counts; its version can never be approved or get a link). Personal data: no.';
comment on column app.change_orders.decided_at is
  'When it was approved or dropped (set by the database). Empty while open. Personal data: no.';
comment on column app.change_orders.previous_version_id is
  'The version the job was measured against when the change started; the customer sees its total as the earlier total. Personal data: no.';
comment on table app.change_orders is
  'A change to a job, priced as a new version of the job''s own quote. The job keeps its version until the change is approved. One open change per job. Personal data: yes (the reason).';

create function app.change_orders_guard() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
  v_job record;
  v_sent timestamptz;
begin
  if tg_op = 'INSERT' then
    select j.status, j.quote_version_id into v_job
    from app.jobs j where j.org_id = new.org_id and j.id = new.job_id and j.quote_id = new.quote_id;
    if not found or not exists (
      select 1 from app.quote_versions v
      where v.org_id = new.org_id and v.quote_id = new.quote_id and v.id = new.previous_version_id
    ) or not exists (
      select 1 from app.quote_versions v
      where v.org_id = new.org_id and v.quote_id = new.quote_id and v.id = new.quote_version_id
    ) then
      return new; -- a foreign key refuses it
    end if;
    if new.status <> 'open' or new.decided_at is not null then
      raise exception 'a change starts open' using errcode = 'BB006';
    end if;
    if v_job.status in ('closed', 'cancelled') then
      raise exception 'a % job takes no changes', v_job.status using errcode = 'BB006';
    end if;
    if new.previous_version_id is distinct from v_job.quote_version_id then
      raise exception 'a change starts from the version the job has now' using errcode = 'BB006';
    end if;
    return new;
  end if;

  -- UPDATE: an open change is approved or dropped, once, and nothing else changes.
  if old.status <> 'open' or new.status not in ('approved', 'dropped')
     or (to_jsonb(new) - 'status' - 'decided_at') <> (to_jsonb(old) - 'status' - 'decided_at') then
    raise exception 'a change can only be approved or dropped, once, while it is open'
      using errcode = 'BB006';
  end if;
  if new.status = 'approved' then
    select v.sent_at into v_sent from app.quote_versions v
    where v.org_id = new.org_id and v.id = new.quote_version_id;
    if v_sent is null then
      raise exception 'a change that was never sent cannot be approved' using errcode = 'BB006';
    end if;
  end if;
  new.decided_at := now();
  return new;
end
$$;
revoke execute on function app.change_orders_guard() from public;
comment on function app.change_orders_guard() is
  'Trigger: a change starts open, from the job''s own version, on a job that is not closed or cancelled; the only update is open to approved (a sent version only) or open to dropped, once (SQLSTATE BB006).';
create trigger change_orders_guard before insert or update on app.change_orders
  for each row execute function app.change_orders_guard();

-- bb_app may approve or drop a change; decided_at is set by the database.
grant update (status) on app.change_orders to bb_app;

-- ---------------------------------------------------------------------------
-- 2. A dropped version gets no link
-- ---------------------------------------------------------------------------

create function app.share_links_not_dropped() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if exists (
    select 1 from app.change_orders co
    where co.org_id = new.org_id and co.quote_version_id = new.quote_version_id and co.status = 'dropped'
  ) then
    raise exception 'quote version % belongs to a dropped change', new.quote_version_id
      using errcode = 'BB005';
  end if;
  return new;
end
$$;
revoke execute on function app.share_links_not_dropped() from public;
comment on function app.share_links_not_dropped() is
  'Trigger: refuses a link to the version of a dropped change (SQLSTATE BB005).';
create trigger share_links_not_dropped before insert or update of quote_version_id on app.share_links
  for each row execute function app.share_links_not_dropped();

-- ---------------------------------------------------------------------------
-- 3. A job moves only to an approved change, and waits for an open one
-- ---------------------------------------------------------------------------

create function app.jobs_change_guard() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.quote_version_id is distinct from old.quote_version_id and not exists (
    select 1 from app.change_orders co
    where co.org_id = new.org_id and co.job_id = new.id and co.quote_version_id = new.quote_version_id
      and co.previous_version_id = old.quote_version_id and co.status = 'approved'
  ) then
    raise exception 'a job moves only to the version of its own approved change'
      using errcode = 'BB007';
  end if;
  if new.status is distinct from old.status and new.status in ('closed', 'cancelled') and exists (
    select 1 from app.change_orders co
    where co.org_id = new.org_id and co.job_id = new.id and co.status = 'open'
  ) then
    raise exception 'a job with a change waiting cannot be %', new.status using errcode = 'BB007';
  end if;
  return new;
end
$$;
revoke execute on function app.jobs_change_guard() from public;
comment on function app.jobs_change_guard() is
  'Trigger: a job''s version changes only to the version of its own approved change that started from the version it had, and a job with an open change cannot be closed or cancelled (SQLSTATE BB007).';
create trigger jobs_change_guard before update of quote_version_id, status on app.jobs
  for each row execute function app.jobs_change_guard();

-- ---------------------------------------------------------------------------
-- 4. The customer's copy of a change
-- ---------------------------------------------------------------------------

alter table app.public_quotes
  add column change_reason text check (length(btrim(change_reason)) between 1 and 1000),
  add column earlier_total_cents bigint check (earlier_total_cents >= 0),
  add constraint public_quotes_change_parts check ((change_reason is null) = (earlier_total_cents is null));
comment on column app.public_quotes.change_reason is
  'For a change to a job: why it changed, in the maker''s words, as on the change order. Empty for a first quote. Personal data: yes.';
comment on table app.public_quotes is
  'The cleaned copy of a sent version that the customer may see. Never holds costs, hours, margin or the customer list. Personal data: yes (the reason for a change to a job, in the maker''s words).';
comment on column app.public_quotes.earlier_total_cents is
  'For a change to a job: the total of the version the job had when the change started, in cents. Empty for a first quote. Personal data: no.';

-- Same trigger function, now also checking the change parts.
create or replace function app.public_quotes_check() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
  v record;
  c record;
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
  select co.reason, pv.price_cents as earlier into c
  from app.change_orders co
  join app.quote_versions pv on pv.org_id = co.org_id and pv.id = co.previous_version_id
  where co.org_id = new.org_id and co.quote_version_id = new.quote_version_id;
  if found then
    if new.change_reason is distinct from c.reason or new.earlier_total_cents is distinct from c.earlier then
      raise exception 'the customer''s copy of a change must carry its reason and the earlier total'
        using errcode = 'BB003';
    end if;
  elsif new.change_reason is not null or new.earlier_total_cents is not null then
    raise exception 'only the copy of a change carries a reason and an earlier total'
      using errcode = 'BB003';
  end if;
  return new;
end
$$;
comment on function app.public_quotes_check() is
  'Trigger: the customer''s copy must come from a sent version and match its fingerprint, total and deposit; the copy of a change carries the change''s reason and the earlier total, and no other copy does.';

-- ---------------------------------------------------------------------------
-- 5. Approving moves the job
-- ---------------------------------------------------------------------------

-- Same name, arguments and result as 0006, so who may call it is unchanged.
create or replace function app.approve_public_quote(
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
  v_no integer;
  v_status text;
  v_name text := btrim(coalesce(p_typed_name, ''));
  v_id uuid;
  v_at timestamptz;
  v_job uuid;
begin
  select * into l from app.share_links sl
  where sl.token_hash = p_token_hash and sl.revoked_at is null and sl.expires_at > now();
  if not found then
    return query select 'not_found'::text, null::uuid, null::timestamptz;
    return;
  end if;

  select qv.quote_id, qv.version_no into v_quote, v_no
  from app.quote_versions qv where qv.org_id = l.org_id and qv.id = l.quote_version_id;

  -- Wait for anything the shop is doing to this quote right now (sending,
  -- changing, turning links off, settling it, starting or dropping a change
  -- to its job), and make the shop wait for us.
  select q.status into v_status from app.quotes q
  where q.org_id = l.org_id and q.id = v_quote for update;

  -- Now that nothing else can change the quote, look at the link again.
  select * into l from app.share_links sl
  where sl.id = l.id and sl.revoked_at is null and sl.expires_at > now();
  if not found then
    return query select 'not_found'::text, null::uuid, null::timestamptz;
    return;
  end if;

  select * into pq from app.public_quotes p where p.org_id = l.org_id and p.quote_version_id = l.quote_version_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::timestamptz;
    return;
  end if;

  -- A dropped change is never approved.
  if exists (
    select 1 from app.change_orders co
    where co.org_id = l.org_id and co.quote_version_id = l.quote_version_id and co.status = 'dropped'
  ) then
    return query select 'not_found'::text, null::uuid, null::timestamptz;
    return;
  end if;

  -- A version that was never approved can only be approved while the quote
  -- is open (sent, or approved by hand or through an earlier version) and
  -- while it is still the newest version that counts. The version of a
  -- dropped change does not count. A version that was already approved still
  -- answers already_approved below.
  if not exists (
    select 1 from app.approvals a where a.org_id = l.org_id and a.quote_version_id = l.quote_version_id
  ) then
    if v_status is null or v_status not in ('sent', 'approved') or exists (
      select 1 from app.quote_versions nv
      where nv.org_id = l.org_id and nv.quote_id = v_quote and nv.version_no > v_no
        and not exists (
          select 1 from app.change_orders d
          where d.org_id = nv.org_id and d.quote_version_id = nv.id and d.status = 'dropped'
        )
    ) then
      return query select 'not_found'::text, null::uuid, null::timestamptz;
      return;
    end if;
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

  update app.quotes q set status = 'approved'
  where q.org_id = l.org_id and q.id = v_quote and q.status = 'sent';
  insert into app.events (org_id, name) values (l.org_id, 'quote_approved');

  -- A change to a job: the job is measured against this version from now on.
  -- Only an open change moves, so doing this twice moves the job once.
  update app.change_orders co set status = 'approved'
  where co.org_id = l.org_id and co.quote_version_id = l.quote_version_id and co.status = 'open'
  returning co.job_id into v_job;
  if v_job is not null then
    update app.jobs j set quote_version_id = l.quote_version_id
    where j.org_id = l.org_id and j.id = v_job;
    insert into app.events (org_id, name, props)
    values (l.org_id, 'change_order_approved', jsonb_build_object('version_no', v_no, 'by_customer', true));
  end if;

  return query select 'approved'::text, v_id, v_at;
end
$$;

comment on function app.approve_public_quote(text, text, text, inet, text) is
  'bb_public. Record the customer''s approval of the exact version and fingerprint behind a link. Takes the quote''s lock, so it never runs at the same time as a change by the shop; refuses a replaced version, a dropped change or a quote that is not open. Approving a change moves its job to the new version, once. Idempotent.';

-- The customer's page learns whether this is a change, so the function is
-- made again with two more columns. The same rule as before: only bb_public.
drop function app.public_quote_by_token_hash(text);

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
      pq.payment_link, pq.consent_wording, pq.fingerprint, l.expires_at, a.approved_at, o.time_zone,
      pq.change_reason, pq.earlier_total_cents
    from app.public_quotes pq
    join app.share_links l on l.token_hash = p_token_hash
    join app.organizations o on o.id = pq.org_id
    left join app.approvals a on a.org_id = pq.org_id and a.quote_version_id = pq.quote_version_id
    where pq.org_id = v_org and pq.quote_version_id = v_version;

  if found then
    insert into app.events (org_id, name, props) values (v_org, 'quote_viewed', jsonb_build_object('version_no', v_no));
  end if;
end
$$;

revoke execute on function app.public_quote_by_token_hash(text) from public;
grant execute on function app.public_quote_by_token_hash(text) to bb_public;
comment on function app.public_quote_by_token_hash(text) is
  'bb_public. The cleaned quote for a link''s token hash, with the shop''s time zone for showing times and, for a change to a job, the reason and the earlier total; no row for a wrong, expired or revoked link.';
