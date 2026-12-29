-- QL Hospitality Group: database for the QL system.
-- Run once in Supabase > SQL Editor > New query > paste all > Run.
-- Safe to run again: it drops nothing that holds data.

create extension if not exists pgcrypto with schema extensions;

-- ---------- tables ----------
create table if not exists public.restaurants (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  plan text not null default 'monthly',
  cuisine text not null default 'lebanese',
  country text not null default 'QA',
  status text not null default 'pending' check (status in ('pending', 'active', 'suspended')),
  activated_at timestamptz,
  created_at timestamptz not null default now()
);

-- one login belongs to one restaurant; the position is set when the user is created
create table if not exists public.members (
  user_id uuid primary key references auth.users (id) on delete cascade,
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  email text not null,
  name text not null,
  phone text not null default '',
  role text not null check (role in ('owner', 'gm', 'exec', 'head', 'sous', 'pm', 'bar')),
  dept text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists members_restaurant on public.members (restaurant_id);

-- a user the owner is adding: picked up by the trigger the moment that email signs up
create table if not exists public.invites (
  email text primary key,
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  name text not null,
  role text not null check (role in ('gm', 'exec', 'head', 'sous', 'pm', 'bar')),
  dept text not null default '',
  created_at timestamptz not null default now()
);

-- the restaurant's workspace, in parts: core, pl, labour, and one part per department (dept:Main Kitchen, dept:Bar)
create table if not exists public.ws_parts (
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  part text not null,
  data jsonb not null,
  rev bigint not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (restaurant_id, part)
);

create table if not exists public.logins (
  id bigint generated always as identity primary key,
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  user_id uuid,
  name text,
  role text,
  at timestamptz not null default now()
);
create index if not exists logins_restaurant on public.logins (restaurant_id, at desc);

-- ---------- who am I ----------
create or replace function public.my_rid() returns uuid language sql stable security definer set search_path = public as
$$ select restaurant_id from members where user_id = auth.uid() $$;
create or replace function public.my_role() returns text language sql stable security definer set search_path = public as
$$ select role from members where user_id = auth.uid() $$;
create or replace function public.my_dept() returns text language sql stable security definer set search_path = public as
$$ select dept from members where user_id = auth.uid() $$;

-- which workspace parts a position may read and write
create or replace function public.can_part(p_part text) returns boolean language sql stable security definer set search_path = public as
$$
  select case
    when my_role() is null then false
    when p_part = 'core' then true
    when p_part in ('pl', 'labour') then my_role() in ('owner', 'gm', 'exec')
    when p_part like 'dept:%' then my_role() in ('owner', 'gm', 'exec') or substr(p_part, 6) = my_dept()
    else false
  end
$$;

-- ---------- row level security: a restaurant only ever sees its own rows ----------
alter table public.restaurants enable row level security;
alter table public.members enable row level security;
alter table public.invites enable row level security;
alter table public.ws_parts enable row level security;
alter table public.logins enable row level security;

drop policy if exists r_read on public.restaurants;
create policy r_read on public.restaurants for select to authenticated using (id = my_rid());

drop policy if exists m_read on public.members;
create policy m_read on public.members for select to authenticated
  using (user_id = auth.uid() or (restaurant_id = my_rid() and my_role() = 'owner'));

drop policy if exists w_read on public.ws_parts;
create policy w_read on public.ws_parts for select to authenticated
  using (restaurant_id = my_rid() and can_part(part));

drop policy if exists l_read on public.logins;
create policy l_read on public.logins for select to authenticated
  using (restaurant_id = my_rid() and my_role() = 'owner');

-- no direct writes from the site: every change goes through the functions below
revoke insert, update, delete, truncate, references, trigger on public.restaurants, public.members, public.invites, public.ws_parts, public.logins from anon, authenticated;
revoke select on public.invites from anon, authenticated;

-- ---------- a new login: staff the owner invited join that restaurant ----------
create or replace function public.on_new_user() returns trigger language plpgsql security definer set search_path = public as
$$
declare i invites;
begin
  select * into i from invites where email = lower(new.email);
  if found then
    insert into members (user_id, restaurant_id, email, name, role, dept)
      values (new.id, i.restaurant_id, lower(new.email), i.name, i.role, i.dept);
    delete from invites where email = i.email;
  end if;
  return new;
end
$$;
drop trigger if exists ql_on_new_user on auth.users;
create trigger ql_on_new_user after insert on auth.users for each row execute function public.on_new_user();

-- ---------- functions the site calls ----------
-- the owner's sign-up: the restaurant starts as pending until QL confirms the payment
create or replace function public.create_restaurant(p_name text, p_owner text, p_phone text, p_plan text, p_cuisine text, p_country text)
returns uuid language plpgsql security definer set search_path = public as
$$
declare rid uuid; em text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if exists (select 1 from members where user_id = auth.uid()) then raise exception 'exists'; end if;
  select email into em from auth.users where id = auth.uid();
  insert into restaurants (name, plan, cuisine, country)
    values (coalesce(nullif(trim(p_name), ''), 'My kitchen'),
            case when p_plan = 'yearly' then 'yearly' else 'monthly' end,
            coalesce(nullif(p_cuisine, ''), 'lebanese'),
            case when p_country = 'LB' then 'LB' else 'QA' end)
    returning id into rid;
  insert into members (user_id, restaurant_id, email, name, phone, role)
    values (auth.uid(), rid, lower(em), coalesce(nullif(trim(p_owner), ''), 'Owner'), coalesce(p_phone, ''), 'owner');
  return rid;
end
$$;

-- the owner adds a user (at most 7 besides the owner); the site then creates that login
create or replace function public.add_invite(p_email text, p_name text, p_role text, p_dept text)
returns void language plpgsql security definer set search_path = public as
$$
declare d text;
begin
  if my_role() is distinct from 'owner' then raise exception 'owner only'; end if;
  if (select count(*) from members where restaurant_id = my_rid() and role <> 'owner') >= 7 then raise exception 'full'; end if;
  if exists (select 1 from auth.users where email = lower(trim(p_email))) then raise exception 'exists'; end if;
  d := case when p_role in ('gm', 'exec') then ''
            when p_role = 'bar' then 'Bar'
            else coalesce(nullif(p_dept, ''), 'Main Kitchen') end;
  insert into invites (email, restaurant_id, name, role, dept)
    values (lower(trim(p_email)), my_rid(), trim(p_name), p_role, d)
    on conflict (email) do update set restaurant_id = excluded.restaurant_id, name = excluded.name, role = excluded.role, dept = excluded.dept, created_at = now();
end
$$;

create or replace function public.drop_invite(p_email text) returns void language sql security definer set search_path = public as
$$ delete from invites where email = lower(trim(p_email)) and restaurant_id = my_rid() and my_role() = 'owner' $$;

-- the position stays as it was set; the owner can move a kitchen user between departments
create or replace function public.set_member_dept(p_user uuid, p_dept text) returns void language plpgsql security definer set search_path = public as
$$
begin
  if my_role() is distinct from 'owner' then raise exception 'owner only'; end if;
  update members set dept = coalesce(p_dept, '')
    where user_id = p_user and restaurant_id = my_rid() and role in ('head', 'sous', 'pm');
end
$$;

create or replace function public.set_member_password(p_user uuid, p_pass text) returns void language plpgsql security definer set search_path = public, extensions as
$$
begin
  if my_role() is distinct from 'owner' then raise exception 'owner only'; end if;
  if length(coalesce(p_pass, '')) < 8 then raise exception 'short'; end if;
  if not exists (select 1 from members where user_id = p_user and restaurant_id = my_rid() and role <> 'owner') then raise exception 'not found'; end if;
  update auth.users set encrypted_password = crypt(p_pass, gen_salt('bf')), updated_at = now() where id = p_user;
end
$$;

create or replace function public.remove_member(p_user uuid) returns void language plpgsql security definer set search_path = public as
$$
begin
  if my_role() is distinct from 'owner' then raise exception 'owner only'; end if;
  if not exists (select 1 from members where user_id = p_user and restaurant_id = my_rid() and role <> 'owner') then raise exception 'not found'; end if;
  delete from auth.users where id = p_user;
end
$$;

create or replace function public.update_restaurant(p_name text, p_cuisine text, p_owner text) returns void language plpgsql security definer set search_path = public as
$$
begin
  if my_role() is distinct from 'owner' then raise exception 'owner only'; end if;
  update restaurants set name = coalesce(nullif(trim(p_name), ''), name), cuisine = coalesce(nullif(p_cuisine, ''), cuisine) where id = my_rid();
  if nullif(trim(p_owner), '') is not null then update members set name = trim(p_owner) where user_id = auth.uid(); end if;
end
$$;

create or replace function public.record_login() returns void language sql security definer set search_path = public as
$$ insert into logins (restaurant_id, user_id, name, role) select restaurant_id, user_id, name, role from members where user_id = auth.uid() $$;

-- save one part of the workspace; p_rev is the version this browser last saw (0 for a new part).
-- If someone else saved in between, nothing is written and the newer version comes back to merge.
create or replace function public.save_part(p_part text, p_data jsonb, p_rev bigint) returns jsonb language plpgsql security definer set search_path = public as
$$
declare rid uuid := my_rid(); cur ws_parts;
begin
  if rid is null then raise exception 'not a member'; end if;
  if not can_part(p_part) then raise exception 'not allowed'; end if;
  if (select status from restaurants where id = rid) <> 'active' then raise exception 'not active'; end if;
  select * into cur from ws_parts where restaurant_id = rid and part = p_part for update;
  if not found then
    if p_rev <> 0 then return jsonb_build_object('ok', false, 'rev', 0, 'data', null); end if;
    insert into ws_parts (restaurant_id, part, data, rev, updated_by) values (rid, p_part, p_data, 1, auth.uid());
    return jsonb_build_object('ok', true, 'rev', 1);
  end if;
  if cur.rev <> p_rev then return jsonb_build_object('ok', false, 'rev', cur.rev, 'data', cur.data); end if;
  update ws_parts set data = p_data, rev = cur.rev + 1, updated_at = now(), updated_by = auth.uid()
    where restaurant_id = rid and part = p_part;
  return jsonb_build_object('ok', true, 'rev', cur.rev + 1);
end
$$;

revoke execute on all functions in schema public from anon, public;
grant execute on function public.on_new_user to supabase_auth_admin;
grant execute on function public.create_restaurant, public.add_invite, public.drop_invite, public.set_member_dept,
  public.set_member_password, public.remove_member, public.update_restaurant, public.record_login, public.save_part,
  public.my_rid, public.my_role, public.my_dept, public.can_part to authenticated;

-- To activate a restaurant after payment: Table Editor > restaurants > set status to active.
