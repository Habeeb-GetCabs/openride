-- Restrict client access to PostGIS reference metadata.
-- The hosted Supabase table is owned by supabase_admin, so this REVOKE may be
-- ineffective there; retain it for environments where the migration role owns it.
revoke all on table public.spatial_ref_sys from anon, authenticated;