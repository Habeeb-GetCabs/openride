-- Postgres 15+ invoker-security view ensures underlying driver_status RLS applies.
create or replace view public.driver_status_current
with (security_invoker = true)
as
select distinct on (driver_id)
  driver_id, id, status, vehicle_id, started_at, ended_at, last_heartbeat_at
from public.driver_status
where ended_at is null
order by driver_id, started_at desc;
