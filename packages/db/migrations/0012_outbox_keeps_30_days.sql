-- 0012: mail in the outbox is kept 30 days.
--
-- app.email_outbox is where every message goes in every mode there is today,
-- with a real database too (only a sign-in code itself is left out there). It
-- only ever grew. There is no job runner and no hosting, so the clearing
-- happens where mail is written: each call to app.outbox_add first deletes
-- every message, to anyone, that is more than 30 days old. While the app is
-- used at all (every sign-in writes mail) nothing older than 30 days stays.
-- If no mail at all is written for a while, old mail waits for the next one.
--
-- Same name, arguments, result and grant as 0004. One index makes the clearing
-- cheap however large the outbox is.

set local role bb_owner;

create index email_outbox_created_idx on app.email_outbox (created_at);

create or replace function app.outbox_add(p_to_email text, p_subject text, p_body text, p_kind text) returns uuid
language sql
security definer
set search_path = pg_catalog, pg_temp
as $$
  delete from app.email_outbox where created_at < now() - interval '30 days';
  insert into app.email_outbox (to_email, subject, body, kind)
  values (p_to_email, p_subject, p_body, p_kind)
  returning id;
$$;

comment on function app.outbox_add(text, text, text, text) is
  'bb_auth. Write one message to the outbox and return its id. First deletes every message more than 30 days old.';
comment on table app.email_outbox is
  'Mail written by the mail adapter instead of sending it (the only mail mode so far). Written only through app.outbox_add, which deletes each message once it is 30 days old. Personal data: yes.';
comment on column app.email_outbox.created_at is
  'When the message was written. The message is deleted once this is 30 days old. Personal data: no.';
