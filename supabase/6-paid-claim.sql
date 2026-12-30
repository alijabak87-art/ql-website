-- QL: "Already paid?" on Plan & billing. 30 Dec 2026.
-- The owner says the Whish transfer is done; the system shows "Under review" until QL activates or renews.
-- A claim counts only while the restaurant is not active and it is newer than the last activation.
alter table public.restaurants add column if not exists paid_claim_at timestamptz;
create or replace function public.claim_paid() returns void language plpgsql security definer set search_path = public, private as
$$
begin
  if my_role() is distinct from 'owner' then raise exception 'owner only'; end if;
  update restaurants set paid_claim_at = now() where id = my_rid() and status <> 'active';
end
$$;
revoke execute on function public.claim_paid() from public, anon;
grant execute on function public.claim_paid() to authenticated;
