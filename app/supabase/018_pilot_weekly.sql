-- ShareShelf: weekly pilot metrics for the team dashboard. Run once in Supabase SQL Editor. Safe to re-run.
--
-- pilot_weekly() answers only accounts in public.team_members (see 009). It returns:
--   goal   progress towards the pilot target: completed rentals between 4 January and 31 March 2027
--   repeat renters who came back for a second completed rental
--   weeks  the last 12 weeks (Monday to Sunday, Tallinn time), newest first
-- A rental counts as completed in the week of its return check (handovers, kind 'return').

create or replace function public.pilot_weekly()
returns json language plpgsql stable security definer set search_path = public as $$
declare
  r json;
  p_start constant date := date '2027-01-04';
  p_end   constant date := date '2027-03-31';
  p_target constant int := 30;
begin
  if not exists (select 1 from public.team_members where user_id = auth.uid()) then
    raise exception 'TEAM_ONLY';
  end if;

  with done as (
    select b.id, b.renter_id, b.owner_id, b.payment_status, b.captured_amount, b.service_fee, b.damage_charge,
           (h.created_at at time zone 'Europe/Tallinn')::date as day,
           row_number() over (partition by b.renter_id order by h.created_at) as nth
      from public.bookings b
      join public.handovers h on h.booking_id = b.id and h.kind = 'return'
     where b.status = 'completed'
  ),
  weeks as (
    select generate_series(
             date_trunc('week', (now() at time zone 'Europe/Tallinn'))::date - 77,
             date_trunc('week', (now() at time zone 'Europe/Tallinn'))::date,
             interval '7 days')::date as wk
  )
  select json_build_object(
    'goal', json_build_object(
      'start', p_start, 'end', p_end, 'target', p_target,
      'done', (select count(*) from done where day between p_start and p_end),
      'days_left', greatest(0, p_end - (now() at time zone 'Europe/Tallinn')::date)),
    'repeat', json_build_object(
      'renters', (select count(distinct renter_id) from done),
      'returning', (select count(distinct renter_id) from done where nth >= 2)),
    'weeks', (select coalesce(json_agg(w order by w.week desc), '[]') from (
      select wk as week,
        (select count(*) from auth.users u where (u.created_at at time zone 'Europe/Tallinn')::date between wk and wk + 6) as signups,
        (select count(*) from public.items i where (i.created_at at time zone 'Europe/Tallinn')::date between wk and wk + 6) as listings,
        (select count(*) from public.bookings b where (b.created_at at time zone 'Europe/Tallinn')::date between wk and wk + 6) as requests,
        (select count(*) from done d where d.day between wk and wk + 6) as completed,
        (select count(*) from done d where d.day between wk and wk + 6 and d.nth >= 2) as repeat_rentals,
        (select count(*) from done d where d.day between wk and wk + 6 and coalesce(d.damage_charge, 0) > 0) as damage,
        (select coalesce(sum(d.captured_amount), 0) from done d where d.day between wk and wk + 6 and d.payment_status = 'captured') as turnover,
        (select coalesce(sum(d.service_fee), 0) from done d where d.day between wk and wk + 6 and d.payment_status = 'captured') as fees,
        (select round(avg(rv.rating)::numeric, 1) from public.reviews rv where (rv.created_at at time zone 'Europe/Tallinn')::date between wk and wk + 6) as rating
      from weeks) w)
  ) into r;
  return r;
end $$;
grant execute on function public.pilot_weekly() to authenticated;
