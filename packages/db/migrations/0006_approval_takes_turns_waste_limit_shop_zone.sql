-- 0006: three small gaps found while building.
--
-- 1. A customer approving at the same moment the maker changed the quote could
--    leave it approved with a new draft version beside it. Approving now takes
--    the same lock on the quote that the maker's changes take, looks at the
--    link again once it has the lock, and refuses a version that has been
--    replaced or a quote that is no longer open.
-- 2. The pricing engine allows waste up to 1000 percent; the column stopped at
--    999.99. The column now holds what the engine allows, and no more.
-- 3. The customer's page could not show times in the shop's own time zone,
--    because the function behind it did not say which zone that is.

set local role bb_owner;

-- ---------------------------------------------------------------------------
-- 1. Approving takes turns with the maker's changes
-- ---------------------------------------------------------------------------

-- Same name, arguments and result as before, so who may call it is unchanged.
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
  -- changing, turning links off, settling it), and make the shop wait for us.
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

  -- A version that was never approved can only be approved while the quote
  -- is open (sent, or approved by hand or through an earlier version) and
  -- while it is still the newest version. A version that was already approved
  -- still answers already_approved below.
  if not exists (
    select 1 from app.approvals a where a.org_id = l.org_id and a.quote_version_id = l.quote_version_id
  ) then
    if v_status is null or v_status not in ('sent', 'approved') or exists (
      select 1 from app.quote_versions nv
      where nv.org_id = l.org_id and nv.quote_id = v_quote and nv.version_no > v_no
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
  return query select 'approved'::text, v_id, v_at;
end
$$;

comment on function app.approve_public_quote(text, text, text, inet, text) is
  'bb_public. Record the customer''s approval of the exact version and fingerprint behind a link. Takes the quote''s lock, so it never runs at the same time as a change by the shop; refuses a replaced version or a quote that is not open. Idempotent.';

-- ---------------------------------------------------------------------------
-- 2. Waste: what the pricing engine allows, and no more
-- ---------------------------------------------------------------------------

alter table app.quote_lines alter column waste_percent type numeric(6, 2);
alter table app.quote_lines
  add constraint quote_lines_waste_percent_max check (waste_percent <= 1000);
comment on column app.quote_lines.waste_percent is
  'Waste allowance percent (2 decimal places, 0 to 1000), for materials. Personal data: no.';

-- ---------------------------------------------------------------------------
-- 3. The customer's page learns the shop's time zone
-- ---------------------------------------------------------------------------

-- The result gains one column, so the function is made again. The same rule
-- as before: only bb_public may call it.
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
  shop_time_zone text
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
      pq.payment_link, pq.consent_wording, pq.fingerprint, l.expires_at, a.approved_at, o.time_zone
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
  'bb_public. The cleaned quote for a link''s token hash, with the shop''s time zone for showing times; no row for a wrong, expired or revoked link.';
