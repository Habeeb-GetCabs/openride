create or replace function public.claim_trip_with_access_otp(
  p_trip_id uuid,
  p_otp text
)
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
  v_active_trip uuid;
  v_claimed_at timestamptz := now();
begin
  if v_driver_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if p_otp is null or p_otp !~ '^[0-9]{8}$' then
    raise exception 'Invalid trip access code' using errcode = '22023';
  end if;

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

  select t.* into v_trip
    from public.trips t
   where t.id = p_trip_id
   for update;

  if not found
     or v_trip.status <> 'requested'
     or v_trip.driver_id is not null
     or v_trip.operator_id is distinct from v_operator_id
     or v_trip.trip_access_otp_consumed_at is not null
     or v_trip.trip_access_otp_expires_at is null
     or v_trip.trip_access_otp_expires_at <= v_claimed_at
     or v_trip.trip_access_otp_hash is null
     or v_trip.trip_access_otp_hash <> encode(digest(p_otp, 'sha256'), 'hex') then
    raise exception 'Trip is unavailable or the access code is invalid' using errcode = 'P0001';
  end if;

  -- Locking the driver profile serializes claims by the same driver across trips.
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
   where id = p_trip_id
     and status = 'requested'
     and driver_id is null;

  if not found then
    raise exception 'Trip has already been claimed' using errcode = '40001';
  end if;

  insert into public.trip_claims (trip_id, driver_id, operator_id, claimed_at)
  values (p_trip_id, v_driver_id, v_operator_id, v_claimed_at);

  return jsonb_build_object(
    'ok', true,
    'trip_id', p_trip_id,
    'driver_id', v_driver_id,
    'status', 'CLAIMED',
    'claimed_at', v_claimed_at
  );
end;
$function$;
