-- QL: subscription dates, Whish reminders, pause after the grace days, card renewals, and owner data reset. 30 Dec 2026.
-- paid_until: the subscription is paid up to this moment. Activate / Renew adds a month or a year.
-- pay_method: 'whish' (manual, reminder emails) or 'card' (Paddle renews by itself).
-- last_notice: the day the last reminder went out, so the daily job sends one a day at most.
-- Pause: 3 days after paid_until the daily job sets status = 'suspended'. Nothing is deleted; Renew opens it again.
alter table public.restaurants add column if not exists paid_until timestamptz;
alter table public.restaurants add column if not exists pay_method text not null default 'whish';
alter table public.restaurants add column if not exists paddle_sub_id text;
alter table public.restaurants add column if not exists last_notice date;
do $$ begin
  alter table public.restaurants add constraint restaurants_pay_method_check check (pay_method in ('whish', 'card'));
exception when duplicate_object then null; end $$;

-- the owner starts again in a new place: all working data goes, the subscription and the owner's login stay.
-- Staff users belong to the old restaurant, so their logins are removed too.
-- The owner proves it is them: their username (user@restaurant) or email, their password, and the restaurant name typed.
create or replace function public.reset_workspace(p_login text, p_pass text, p_confirm text) returns void language plpgsql security definer set search_path = public, private, extensions as
$$
declare rid uuid := my_rid(); m members; pw text; h text; l text := lower(trim(coalesce(p_login, '')));
begin
  if my_role() is distinct from 'owner' then raise exception 'owner only'; end if;
  select * into m from members where user_id = auth.uid();
  select handle into h from restaurants where id = rid;
  if not (l = lower(m.email) or l = m.login || '@' || h) then perform pg_sleep(0.5); raise exception 'bad login'; end if;
  select encrypted_password into pw from auth.users where id = auth.uid();
  if pw is null or crypt(coalesce(p_pass, ''), pw) <> pw then perform pg_sleep(0.5); raise exception 'bad login'; end if;
  if lower(trim(coalesce(p_confirm, ''))) <> lower(trim((select name from restaurants where id = rid))) then raise exception 'confirm'; end if;
  delete from ws_parts where restaurant_id = rid;
  delete from logins where restaurant_id = rid;
  delete from invites where restaurant_id = rid;
  delete from auth.users where id in (select user_id from members where restaurant_id = rid and role <> 'owner');
end
$$;
revoke execute on function public.reset_workspace(text, text, text) from public, anon;
grant execute on function public.reset_workspace(text, text, text) to authenticated;
