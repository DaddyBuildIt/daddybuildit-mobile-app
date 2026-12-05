-- 0009: deleting a shop also removes the mail written to the people it deletes.
--
-- Mail goes to app.email_outbox in every mode there is today, with a real
-- database too (only the sign-in code itself is left out there). Before this,
-- app.delete_shop deleted a person who belonged only to the deleted shop, with
-- their sessions and sign-in codes, but every message written to their
-- address stayed: their email address, the subject and the body. Now those
-- go in the same transaction. Mail to anyone who stays (someone who also
-- belongs to another shop) is kept.
--
-- Same name, argument and result as 0004, so who may call it (bb_app, owners
-- only) is unchanged. The one change is the last statement.

set local role bb_owner;

create or replace function app.delete_shop(p_org_id uuid) returns void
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
  delete from app.email_outbox where to_email = any (v_emails);
end
$$;

comment on function app.delete_shop(uuid) is
  'bb_app, owners only. Delete every row of the shop; its events lose the shop id. The people who belonged only to it go too, with their sessions, sign-in codes and the mail written to them.';
