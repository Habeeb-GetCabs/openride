-- Get Taxi development tenant. The UUID matches the existing multitenant
-- bootstrap convention used by the upstream migrations and auth trigger.
insert into public.operators (id,name,legal_name,timezone,currency,country,state)
values ('00000000-0000-0000-0000-000000000001','Get Taxi','Get Taxi','Asia/Kolkata','INR','IN','Tamil Nadu')
on conflict (id) do update set
  name=excluded.name,
  legal_name=excluded.legal_name,
  timezone=excluded.timezone,
  currency=excluded.currency,
  country=excluded.country,
  state=excluded.state;
