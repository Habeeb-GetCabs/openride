alter table public.trips
  add column if not exists tariff_config jsonb,
  add column if not exists customer_details jsonb not null default '{}'::jsonb,
  add column if not exists created_by uuid references public.users(id) on delete set null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'trips_tariff_config_object_check'
      and conrelid = 'public.trips'::regclass
  ) then
    alter table public.trips
      add constraint trips_tariff_config_object_check
      check (tariff_config is null or jsonb_typeof(tariff_config) = 'object');
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'trips_customer_details_object_check'
      and conrelid = 'public.trips'::regclass
  ) then
    alter table public.trips
      add constraint trips_customer_details_object_check
      check (jsonb_typeof(customer_details) = 'object');
  end if;
end;
$$;

create index if not exists trips_created_by_idx on public.trips(created_by);
