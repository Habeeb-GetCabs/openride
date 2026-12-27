begin;
-- PostGIS reference data is intentionally readable, but clients must not mutate it.
alter table public.spatial_ref_sys enable row level security;
revoke insert, update, delete, truncate, references, trigger on table public.spatial_ref_sys from anon, authenticated;
grant select on table public.spatial_ref_sys to anon, authenticated;
drop policy if exists spatial_ref_sys_read_only on public.spatial_ref_sys;
create policy spatial_ref_sys_read_only on public.spatial_ref_sys
  for select to anon, authenticated using (true);

-- Postgres 15+ supports invoker-security views, so the underlying table RLS applies.
create or replace view public.driver_status_current
with (security_invoker = true)
as
select distinct on (driver_id)
  driver_id, id, status, vehicle_id, started_at, ended_at, last_heartbeat_at
from public.driver_status
where ended_at is null
order by driver_id, started_at desc;
commit;