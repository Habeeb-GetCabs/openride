begin;

insert into public.operators
  (id, name, legal_name, timezone, currency, country, state)
values
  ('00000000-0000-0000-0000-000000000001',
   'Get Taxi', 'Get Taxi', 'Asia/Kolkata', 'INR', 'IN', 'Tamil Nadu')
on conflict (id) do update
set name=excluded.name, legal_name=excluded.legal_name,
    timezone=excluded.timezone, currency=excluded.currency,
    country=excluded.country, state=excluded.state;

create or replace view public.driver_status_current
with (security_invoker = true)
as
select distinct on (driver_id)
  driver_id, id, status, vehicle_id, started_at, ended_at, last_heartbeat_at
from public.driver_status
where ended_at is null
order by driver_id, started_at desc;

revoke all on function public.accumulate_fatigue() from public, anon, authenticated;
revoke all on function public.audit_row_changes() from public, anon, authenticated;
revoke all on function public.guard_driver_approval_fields() from public, anon, authenticated;
revoke all on function public.guard_user_privilege_fields() from public, anon, authenticated;
revoke all on function public.handle_new_auth_user() from public, anon, authenticated;
revoke all on function public.set_operator_id() from public, anon, authenticated;

revoke all on function public.enforce_compliance() from public, anon, authenticated;
grant execute on function public.enforce_compliance() to service_role;
revoke all on function public.expire_stale_offers() from public, anon, authenticated;
grant execute on function public.expire_stale_offers() to service_role;
revoke all on function public.dispatch_candidates(uuid) from public, anon, authenticated;
grant execute on function public.dispatch_candidates(uuid) to service_role;
revoke all on function public.write_audit_log(text, text, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.write_audit_log(text, text, uuid, jsonb, jsonb) to service_role;

revoke all on function public.auth_operator() from public, anon;
grant execute on function public.auth_operator() to authenticated, service_role;
revoke all on function public.auth_role() from public, anon;
grant execute on function public.auth_role() to authenticated, service_role;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated, service_role;
revoke all on function public.is_staff() from public, anon;
grant execute on function public.is_staff() to authenticated, service_role;

revoke all on function public.claim_trip_with_access_otp(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_trip_with_access_otp(uuid, text) to authenticated, service_role;

commit;
