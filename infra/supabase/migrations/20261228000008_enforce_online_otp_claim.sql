create or replace function public.claim_trip_with_access_otp(p_otp text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $function$
declare
  v_driver_id uuid := auth.uid();
  v_trip public.trips%rowtype;
  v_operator_id uuid;
  v_driver_status public.driver_approval_status;
  v_driver_operator uuid;
  v_otp_hash text;
  v_claimed_at timestamptz := now();
begin
  if v_driver_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if p_otp is null or p_otp !~ '^[0-9]{8}$' then
    raise exception 'Invalid trip access code' using errcode = '22023';
  end if;

  v_otp_hash := encode(digest(p_otp, 'sha256'), 'hex');

  select u.operator_id
    into v_operator_id
    from public.users u
   where u.id = v_driver_id
     and u.role = 'driver'
     and u.is_active = true;

  if v_operator_id is null then
    raise exception 'Active driver account required' using errcode = '42501';
  end if;

  select dp.status, dp.operator_id
    into v_driver_status, v_driver_operator
    from public.driver_profiles dp
   where dp.user_id = v_driver_id
   for update;

  if v_driver_status is distinct from 'approved'::public.driver_approval_status
     or v_driver_operator is distinct from v_operator_id then
    raise exception 'Driver is not approved for this operator' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.driver_profiles dp
     where dp.user_id = v_driver_id
       and dp.fatigue_locked_until is not null
       and dp.fatigue_locked_until > v_claimed_at
  ) then
    raise exception 'Driver is temporarily unavailable' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.driver_status ds
     where ds.driver_id = v_driver_id
       and ds.ended_at is null
       and ds.status = 'online'
  ) then
    raise exception 'Go online before claiming a trip' using errcode = '42501';
  end if;

  select t.* into v_trip
    from public.trips t
   where t.trip_access_otp_hash = v_otp_hash
     and t.status = 'requested'
     and t.driver_id is null
     and t.trip_access_otp_consumed_at is null
     and t.trip_access_otp_expires_at > v_claimed_at
   for update;

  if not found then
    raise exception 'Trip is unavailable or the access code is invalid' using errcode = 'P0001';
  end if;

  if v_trip.operator_id is distinct from v_operator_id then
    raise exception 'Trip belongs to a different operator' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.trips t
     where t.driver_id = v_driver_id
       and t.status in ('assigned', 'driver_en_route', 'arrived_at_pickup', 'in_progress')
  ) then
    raise exception 'Driver already has an active trip' using errcode = '23505';
  end if;

  update public.trips
     set driver_id = v_driver_id,
         status = 'assigned',
         assigned_at = v_claimed_at,
         trip_access_otp_consumed_at = v_claimed_at
   where id = v_trip.id
     and status = 'requested'
     and driver_id is null
     and trip_access_otp_consumed_at is null;

  if not found then
    raise exception 'Trip has already been claimed' using errcode = '40001';
  end if;

  update public.driver_status
     set status = 'on_trip'
   where driver_id = v_driver_id
     and ended_at is null
     and status = 'online';

  insert into public.trip_claims (trip_id, driver_id, operator_id, claimed_at)
  values (v_trip.id, v_driver_id, v_operator_id, v_claimed_at);

  return jsonb_build_object(
    'ok', true,
    'trip_id', v_trip.id,
    'driver_id', v_driver_id,
    'status', 'CLAIMED',
    'claimed_at', v_claimed_at
  );
end;
$function$;

revoke all on function public.claim_trip_with_access_otp(text) from public, anon;
grant execute on function public.claim_trip_with_access_otp(text) to authenticated, service_role;
