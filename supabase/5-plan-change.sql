-- QL: the owner asks to change plan (monthly <-> yearly). 30 Dec 2026.
-- plan_next holds the request; the next Activate / Renew uses it (adds a year for yearly) and clears it.
alter table public.restaurants add column if not exists plan_next text;
do $$ begin
  alter table public.restaurants add constraint restaurants_plan_next_check check (plan_next is null or plan_next in ('monthly', 'yearly'));
exception when duplicate_object then null; end $$;
create or replace function public.request_plan(p_plan text) returns void language plpgsql security definer set search_path = public, private as
$$
begin
  if my_role() is distinct from 'owner' then raise exception 'owner only'; end if;
  if p_plan not in ('monthly', 'yearly') then raise exception 'plan'; end if;
  update restaurants set plan_next = case when plan = p_plan then null else p_plan end where id = my_rid();
end
$$;
revoke execute on function public.request_plan(text) from public, anon;
grant execute on function public.request_plan(text) to authenticated;
