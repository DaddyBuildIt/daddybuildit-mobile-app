-- 0010: the customer's copy of a quote is frozen, and a link's end only moves
-- sooner.
--
-- 1. app.public_quotes (the cleaned copy a customer sees and approves) can
--    never be changed or deleted once written, by any role. The only delete
--    allowed is the one that comes from deleting the whole shop (the shop row
--    is already gone by then), the same rule as a sent quote version. Before
--    this, bb_app could delete the copy and write another with other lines and
--    wording, as long as the fingerprint, total and deposit matched. bb_app
--    keeps select and insert (sending writes the copy) and loses delete: no
--    route deletes a copy.
-- 2. app.share_links: a link that was turned off stays off (revoked_at, once
--    set, never changes), and a link never ends later than it did (expires_at
--    may only move sooner), for every role. bb_app loses update of expires_at:
--    no route changes it. bb_app keeps update of revoked_at, which turning
--    links off needs. The opened columns are untouched by this, so the
--    customer's page still marks a link opened.

set local role bb_owner;

-- ---------------------------------------------------------------------------
-- 1. The customer's copy
-- ---------------------------------------------------------------------------

create function app.public_quotes_frozen() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from app.organizations o where o.id = old.org_id) then
    return old;
  end if;
  raise exception 'the customer''s copy % can never be changed or deleted', old.id
    using errcode = 'BB001', hint = 'Send a new version instead.';
end
$$;
revoke execute on function app.public_quotes_frozen() from public;
comment on function app.public_quotes_frozen() is
  'Trigger: refuses any update or delete of the customer''s copy, except the delete that comes from deleting the whole shop (SQLSTATE BB001).';
create trigger public_quotes_frozen before update or delete on app.public_quotes
  for each row execute function app.public_quotes_frozen();

revoke delete on app.public_quotes from bb_app;

comment on table app.public_quotes is
  'The cleaned copy of a sent version that the customer may see. Never holds costs, hours, margin or the customer list. Never changed or deleted once written, except with the whole shop. Personal data: yes (the reason for a change to a job, in the maker''s words).';

-- ---------------------------------------------------------------------------
-- 2. Links
-- ---------------------------------------------------------------------------

create function app.share_links_guard() returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at then
    raise exception 'link % was turned off and stays off', old.id
      using errcode = 'BB008', hint = 'Make a new link instead.';
  end if;
  if new.expires_at > old.expires_at then
    raise exception 'link % cannot be made to end later', old.id
      using errcode = 'BB008', hint = 'Make a new link instead.';
  end if;
  return new;
end
$$;
revoke execute on function app.share_links_guard() from public;
comment on function app.share_links_guard() is
  'Trigger: a link that was turned off stays off (revoked_at never changes once set) and a link never ends later than it did (SQLSTATE BB008).';
create trigger share_links_guard before update on app.share_links
  for each row execute function app.share_links_guard();

revoke update (expires_at) on app.share_links from bb_app;

comment on column app.share_links.expires_at is
  'When the link stops working. It can only ever move sooner, never later. Personal data: no.';
comment on column app.share_links.revoked_at is
  'When the maker turned the link off, if they did. Once set it never changes, so a turned-off link stays off. Personal data: no.';
