-- Remove inherited PUBLIC access to PostGIS reference metadata where ownership allows.
revoke all on table public.spatial_ref_sys from public, anon, authenticated;