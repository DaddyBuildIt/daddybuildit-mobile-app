-- 0013: the customer's page learns whether an approval would be accepted.
--
-- The page decided whether to show the Approve form from approved_at, which is
-- filled only from the customer's own approval. So two things went wrong:
--   1. The shop marked a quote approved by hand (the customer said yes in
--      person). There is no approval row, so the page still asked for one.
--   2. A job was started from that quote and the shop was writing a change
--      (a newer draft version). The old link still worked and the page still
--      showed the form, but app.approve_public_quote refused it.
--
-- app.public_quote_by_token_hash now also says, as two plain yes or no facts:
--   can_approve      true when app.approve_public_quote would take an approval
--                    through this link now. It uses the same rule: this version
--                    has no approval yet, it is not a dropped change, the quote
--                    is sent or approved, and no newer version counts (the
--                    version of a dropped change does not count).
--   approved_by_shop true when this version has no approval of its own and the
--                    shop settled it by hand: the quote is marked approved, or
--                    a job already stands on this version (a job starts only
--                    from an approved quote, and a change in the making sets
--                    the quote back to a draft).
-- Nothing else about the shop's private data is added. app.approve_public_quote
-- is not changed.
--
-- The result gains two columns, so the function is made again (as 0006 and
-- 0007 did). Everything 0008 does stays: it marks the link opened (first and
-- last time, how many times), writes no audit row for that, and records the
-- quote_viewed event. Only bb_public may call it.

set local role bb_owner;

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
  earlier_total_cents bigint,
  can_approve boolean,
  approved_by_shop boolean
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
  v_quote uuid;
  v_no integer;
  v_status text;
  v_approved boolean;
  v_can boolean;
  v_by_shop boolean;
begin
  select l.id, l.org_id, l.quote_version_id into v_link, v_org, v_version
  from app.share_links l
  where l.token_hash = p_token_hash and l.revoked_at is null and l.expires_at > now();
  if not found then
    return;
  end if;
  select qv.quote_id, qv.version_no into v_quote, v_no
  from app.quote_versions qv where qv.org_id = v_org and qv.id = v_version;
  select q.status into v_status from app.quotes q where q.org_id = v_org and q.id = v_quote;

  v_approved := exists (
    select 1 from app.approvals a where a.org_id = v_org and a.quote_version_id = v_version
  );

  -- The same rule as app.approve_public_quote (0007).
  v_can := not v_approved
    and coalesce(v_status in ('sent', 'approved'), false)
    and not exists (
      select 1 from app.change_orders co
      where co.org_id = v_org and co.quote_version_id = v_version and co.status = 'dropped'
    )
    and not exists (
      select 1 from app.quote_versions nv
      where nv.org_id = v_org and nv.quote_id = v_quote and nv.version_no > v_no
        and not exists (
          select 1 from app.change_orders d
          where d.org_id = nv.org_id and d.quote_version_id = nv.id and d.status = 'dropped'
        )
    );

  v_by_shop := not v_approved
    and (
      coalesce(v_status = 'approved', false)
      or exists (
        select 1 from app.jobs j where j.org_id = v_org and j.quote_version_id = v_version
      )
    );

  return query
    select pq.shop_name, pq.quote_title, v_no, pq.lines, pq.total_cents, pq.deposit_cents,
      pq.payment_link, pq.consent_wording, pq.fingerprint, l.expires_at, a.approved_at, o.time_zone,
      pq.change_reason, pq.earlier_total_cents, v_can, v_by_shop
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

revoke execute on function app.public_quote_by_token_hash(text) from public;
grant execute on function app.public_quote_by_token_hash(text) to bb_public;
comment on function app.public_quote_by_token_hash(text) is
  'bb_public. The cleaned quote for a link''s token hash, with the shop''s time zone for showing times and, for a change to a job, the reason and the earlier total; no row for a wrong, expired or revoked link. Also two yes or no facts: can_approve (an approval through this link would be accepted now, by the same rule as app.approve_public_quote) and approved_by_shop (no approval of this version, but the shop settled it by hand). A link that answers is marked opened (first and last time, and how many times).';
