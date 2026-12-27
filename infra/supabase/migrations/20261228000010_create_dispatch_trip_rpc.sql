create or replace function public.create_dispatch_trip(
  p_dispatcher_id uuid,
  p_operator_id uuid,
  p_pickup_lat double precision,
  p_pickup_lng double precision,
  p_pickup_address text,
  p_dropoff_lat double precision,
  p_dropoff_lng double precision,
  p_dropoff_address text,
  p_vehicle_type public.vehicle_type,
  p_tariff_config jsonb,
  p_customer_details jsonb,
  p_otp_hash text,
  p_otp_expires_at timestamptz
)
returns table (booking_id uuid, trip_id uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_booking_id uuid;
  v_trip_id uuid;
begin
  if not exists (
    select 1 from public.users u
    where u.id = p_dispatcher_id
      and u.operator_id = p_operator_id
      and u.is_active = true
      and u.role in ('dispatcher', 'admin', 'operator_owner')
  ) then
    raise exception 'Authorized dispatcher account required' using errcode = '42501';
  end if;

  if p_tariff_config is null
     or jsonb_typeof(p_tariff_config) <> 'object'
     or p_tariff_config = '{}'::jsonb then
    raise exception 'A custom per-trip tariff configuration is required' using errcode = '22023';
  end if;

  if p_customer_details is null or jsonb_typeof(p_customer_details) <> 'object' then
    raise exception 'Customer details must be a JSON object' using errcode = '22023';
  end if;

  if p_otp_hash is null or p_otp_hash !~ '^[0-9a-f]{64}$'
     or p_otp_expires_at <= now() then
    raise exception 'A valid hashed access code and future expiry are required' using errcode = '22023';
  end if;

  insert into public.bookings (
    rider_id, operator_id, type, pickup_label, pickup_point,
    dropoff_label, dropoff_point, vehicle_type_requested, passenger_count, notes, status
  ) values (
    p_dispatcher_id, p_operator_id, 'now',
    p_pickup_address, st_setsrid(st_makepoint(p_pickup_lng, p_pickup_lat), 4326)::geography,
    p_dropoff_address, st_setsrid(st_makepoint(p_dropoff_lng, p_dropoff_lat), 4326)::geography,
    p_vehicle_type,
    greatest(1, least(8, coalesce(nullif(p_customer_details->>'passenger_count','')::int, 1))),
    nullif(p_customer_details->>'notes',''),
    'active'
  ) returning id into v_booking_id;

  insert into public.trips (
    booking_id, rider_id, operator_id, created_by, status,
    pickup_point, dropoff_point, pickup_address, dropoff_address,
    tariff_config, customer_details,
    trip_access_otp_hash, trip_access_otp_expires_at
  ) values (
    v_booking_id, p_dispatcher_id, p_operator_id, p_dispatcher_id, 'requested',
    st_setsrid(st_makepoint(p_pickup_lng, p_pickup_lat), 4326)::geography,
    st_setsrid(st_makepoint(p_dropoff_lng, p_dropoff_lat), 4326)::geography,
    p_pickup_address, p_dropoff_address,
    p_tariff_config, p_customer_details,
    p_otp_hash, p_otp_expires_at
  ) returning id into v_trip_id;

  return query select v_booking_id, v_trip_id;
end;
$$;

revoke all on function public.create_dispatch_trip(uuid,uuid,double precision,double precision,text,double precision,double precision,text,public.vehicle_type,jsonb,jsonb,text,timestamptz) from public, anon, authenticated;
grant execute on function public.create_dispatch_trip(uuid,uuid,double precision,double precision,text,double precision,double precision,text,public.vehicle_type,jsonb,jsonb,text,timestamptz) to service_role;
