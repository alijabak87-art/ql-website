-- QL: logins by username (name@restaurant), 30 Dec 2026.
-- Every restaurant gets a short handle from its name (unique on the whole system). Staff are added with a
-- username only: their login address is username@handle.users.hospitalityql.com (never gets mail).
-- The owner keeps the email they subscribed with and also gets a username (ali@aliis).
create or replace function private.slug(t text, n int default 20) returns text language sql immutable as
$$ select left(regexp_replace(lower(coalesce(t, '')), '[^a-z0-9]', '', 'g'), n) $$;

alter table public.restaurants add column if not exists handle text;
alter table public.members add column if not exists login text;

-- a free handle: the name's letters, then 2, 3... if taken
create or replace function private.free_handle(p_name text) returns text language plpgsql volatile security definer set search_path = public as
$$
declare b text := private.slug(p_name, 18); h text; i int := 1;
begin
  if length(b) < 2 then b := 'kitchen'; end if;
  h := b;
  while exists (select 1 from restaurants where handle = h) loop i := i + 1; h := b || i; end loop;
  return h;
end
$$;

update public.restaurants set handle = private.free_handle(name) where handle is null;
alter table public.restaurants alter column handle set not null;
create unique index if not exists restaurants_handle_key on public.restaurants (handle);
-- the owner's username from the first word of their name, where none is set yet
update public.members m set login = coalesce(nullif(private.slug(split_part(m.name, ' ', 1), 30), ''), 'owner')
  where m.role = 'owner' and m.login is null;
update public.members m set login = split_part(m.email, '@', 1)
  where m.role <> 'owner' and m.login is null and m.email like '%.users.hospitalityql.com';
create unique index if not exists members_login_key on public.members (restaurant_id, login) where login is not null;

-- the owner's sign-up, now with a username (the 6-argument version stays for pages not yet updated)
create or replace function public.create_restaurant(p_name text, p_owner text, p_phone text, p_plan text, p_cuisine text, p_country text, p_login text)
returns uuid language plpgsql security definer set search_path = public as
$$
declare rid uuid; em text; lg text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if exists (select 1 from members where user_id = auth.uid()) then raise exception 'exists'; end if;
  select email into em from auth.users where id = auth.uid();
  lg := nullif(private.slug(p_login, 30), '');
  if lg is null then lg := coalesce(nullif(private.slug(split_part(coalesce(p_owner, ''), ' ', 1), 30), ''), 'owner'); end if;
  insert into restaurants (name, plan, cuisine, country, handle)
    values (coalesce(nullif(trim(p_name), ''), 'My kitchen'),
            case when p_plan = 'yearly' then 'yearly' else 'monthly' end,
            coalesce(nullif(p_cuisine, ''), 'lebanese'),
            case when p_country = 'LB' then 'LB' else 'QA' end,
            private.free_handle(coalesce(nullif(trim(p_name), ''), 'kitchen')))
    returning id into rid;
  insert into members (user_id, restaurant_id, email, name, phone, role, login)
    values (auth.uid(), rid, lower(em), coalesce(nullif(trim(p_owner), ''), 'Owner'), coalesce(p_phone, ''), 'owner', lg);
  return rid;
end
$$;
create or replace function public.create_restaurant(p_name text, p_owner text, p_phone text, p_plan text, p_cuisine text, p_country text)
returns uuid language sql security definer set search_path = public as
$$ select public.create_restaurant(p_name, p_owner, p_phone, p_plan, p_cuisine, p_country, null) $$;

-- staff the owner invited join the restaurant; their username is the part before @
create or replace function public.on_new_user() returns trigger language plpgsql security definer set search_path = public as
$$
declare i invites;
begin
  select * into i from invites where email = lower(new.email);
  if found then
    insert into members (user_id, restaurant_id, email, name, role, dept, login)
      values (new.id, i.restaurant_id, lower(new.email), i.name, i.role, i.dept,
              case when lower(new.email) like '%.users.hospitalityql.com' then split_part(lower(new.email), '@', 1) end);
    delete from invites where email = i.email;
  end if;
  return new;
end
$$;

-- the owner changes their own username
create or replace function public.set_my_login(p_login text) returns text language plpgsql security definer set search_path = public, private as
$$
declare lg text := private.slug(p_login, 30);
begin
  if my_role() is distinct from 'owner' then raise exception 'owner only'; end if;
  if length(lg) < 2 then raise exception 'short'; end if;
  if exists (select 1 from members where restaurant_id = my_rid() and login = lg and user_id <> auth.uid()) then raise exception 'exists'; end if;
  update members set login = lg where user_id = auth.uid();
  return lg;
end
$$;

-- log in by username: "ali@aliis" or "mohammad@aliis" gives back the login address, only when the password is right
create or replace function public.login_email(p_login text, p_pass text) returns text language plpgsql volatile security definer set search_path = public, extensions as
$$
declare u text := private.slug(split_part(coalesce(p_login, ''), '@', 1), 30); h text := lower(trim(split_part(coalesce(p_login, ''), '@', 2))); em text; pw text;
begin
  select m.email, au.encrypted_password into em, pw
    from members m join restaurants r on r.id = m.restaurant_id join auth.users au on au.id = m.user_id
    where r.handle = h and m.login = u;
  if em is null or pw is null or crypt(coalesce(p_pass, ''), pw) <> pw then perform pg_sleep(0.5); return null; end if;
  return em;
end
$$;

revoke execute on function private.slug(text, int), private.free_handle(text) from public, anon, authenticated;
revoke execute on function public.create_restaurant(text, text, text, text, text, text, text), public.set_my_login(text), public.login_email(text, text) from public, anon;
grant execute on function public.create_restaurant(text, text, text, text, text, text, text), public.set_my_login(text) to authenticated;
grant execute on function public.login_email(text, text) to anon, authenticated;
