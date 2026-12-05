-- 0011: a daily cap on wrong sign-in tries for each address.
--
-- Before this an address could be sent 5 codes an hour, each taking 5 wrong
-- tries, for as long as anyone liked: 600 guesses a day at a 6-number code.
-- Now app.auth_request_code also answers 'too_many' (nothing stored, nothing
-- sent, the answer the server already handles) when the address has had 20 or
-- more wrong tries on codes asked for in the last 24 hours.
--
-- It counts wrong tries, not codes, on purpose: asking for a code again and
-- again, or mistyping a few times, never shuts a person out for the day. Only
-- 20 wrong tries do, which is four codes locked by wrong guesses. The newest
-- code replaces every earlier one, so only one code is open at a time and at
-- most 20 + 4 = 24 wrong tries fit in any 24 hours.
--
-- The 24 hours are counted from when each code was asked for; a code takes
-- tries only in the 10 minutes it works. app.auth_purge_expired keeps codes a
-- day past their end, so the count always has the rows it needs.
--
-- Same name, arguments, result and grant as 0004. Everything else is as there.

set local role bb_owner;

create or replace function app.auth_request_code(p_email text, p_code_hash text) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_wrong_a_day constant integer := 20;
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
  if (
    select coalesce(sum(c.attempts), 0) from app.login_codes c
    where c.email = v_email and c.created_at > now() - interval '24 hours'
  ) >= v_wrong_a_day then
    return 'too_many';
  end if;
  update app.login_codes set consumed_at = now() where email = v_email and consumed_at is null;
  insert into app.login_codes (email, code_hash, expires_at)
  values (v_email, p_code_hash, now() + interval '10 minutes');
  return 'sent';
end
$$;

comment on function app.auth_request_code(text, text) is
  'bb_auth. Store a new sign-in code''s keyed hash for an email. Returns sent, too_many (5 codes in the last hour, or 20 wrong tries on codes asked for in the last 24 hours; nothing stored) or invalid_email.';
