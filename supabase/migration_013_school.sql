-- Mokyklos (klasės) šventė: naujas rezervacijos tipas 'school'.
-- Paleisti rankiniu būdu Supabase SQL Editor'iuje PRIEŠ deployinant atitinkamą kodą.
-- Reikalauja migration_007 (booking_guard_range + exclusion constraints).
--
-- Taisyklės (atitinka src/lib/booking/school.ts + window.ts):
--   • trukmė: school_2h = 120 min, school_25h = 150 min;
--   • 60 min laisva PRIEŠ ir PO šventės, nepriklausomai nuo gretimo užsakymo tipo.
-- Dvi exclusion constraint'os (guard_before / guard_after) iš migration_007
-- realizuoja max(prieš kitą, po ankstesnio), todėl pakanka išplėsti range'us.
begin;
lock table public.bookings in access exclusive mode;

alter table public.bookings drop constraint if exists bookings_type_check;
alter table public.bookings add constraint bookings_type_check
  check (type in ('room', 'party', 'game', 'school'));

create or replace function public.booking_guard_range(
  p_date date, p_time text, p_type text, p_package text, p_addons jsonb,
  p_status text, p_before boolean
) returns tsrange language plpgsql immutable set search_path = pg_catalog as $$
declare
  starts timestamp;
  duration_min integer;
  pad_before integer := 0;
  pad_after integer := 0;
begin
  if p_status not in ('pending', 'paid') then return null; end if;
  if p_time is null or p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'Invalid booking time' using errcode = '23514';
  end if;
  starts := p_date + p_time::time;
  if p_type = 'party' then
    duration_min := case p_package when 'maksi' then 120 when 'vip' then 150 when 'gold' then 180 end;
    if duration_min is null then
      raise exception 'Unknown party package: %', p_package using errcode = '23514';
    end if;
    if p_addons ? 'extratime' then duration_min := duration_min + 15; end if;
    pad_before := 30;
    pad_after := 15;
  elsif p_type = 'school' then
    duration_min := case p_package when 'school_2h' then 120 when 'school_25h' then 150 end;
    if duration_min is null then
      raise exception 'Unknown school package: %', p_package using errcode = '23514';
    end if;
    pad_before := 60;
    pad_after := 60;
  elsif p_type in ('room', 'game') then duration_min := 60;
  else raise exception 'Unknown booking type' using errcode = '23514';
  end if;
  return tsrange(
    starts - make_interval(mins => case when p_before then pad_before else 0 end),
    starts + make_interval(mins => duration_min + case when not p_before then pad_after else 0 end),
    '[)'
  );
end $$;

revoke all on function public.booking_guard_range(date,text,text,text,jsonb,text,boolean) from public, anon, authenticated;
grant execute on function public.booking_guard_range(date,text,text,text,jsonb,text,boolean) to service_role;
notify pgrst, 'reload schema';
commit;
