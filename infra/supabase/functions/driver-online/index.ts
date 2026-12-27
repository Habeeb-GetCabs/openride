import { createClient } from 'jsr:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return respond({ error: 'Method not allowed' }, 405);
  const url = Deno.env.get('SUPABASE_URL');
  const anon = Deno.env.get('SUPABASE_ANON_KEY');
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const authorization = req.headers.get('authorization') ?? '';
  if (!url || !anon || !service) return respond({ error: 'Server misconfigured' }, 500);
  if (!authorization.toLowerCase().startsWith('bearer ')) return respond({ error: 'Authentication required' }, 401);

  try {
    const userClient = createClient(url, anon, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false } });
    const { data: authData, error: authError } = await userClient.auth.getUser();
    if (authError || !authData.user) return respond({ error: 'Invalid session' }, 401);
    const serviceClient = createClient(url, service, { auth: { persistSession: false } });
    const userId = authData.user.id;

    const { data: caller, error: callerError } = await serviceClient.from('users')
      .select('role,operator_id,is_active').eq('id', userId).maybeSingle();
    if (callerError) return respond({ error: 'Unable to verify account' }, 500);
    if (!caller || caller.role !== 'driver' || caller.is_active !== true) return respond({ error: 'Active driver account required' }, 403);

    const body = await req.json().catch(() => null) as { vehicle_id?: string } | null;
    if (!body?.vehicle_id) return respond({ error: 'vehicle_id is required' }, 400);

    const { data: driver, error: driverError } = await serviceClient.from('driver_profiles')
      .select('status,fatigue_locked_until').eq('user_id', userId).maybeSingle();
    if (driverError) return respond({ error: 'Unable to load driver profile' }, 500);
    if (!driver || driver.status !== 'approved') return respond({ error: 'Driver not approved' }, 403);
    if (driver.fatigue_locked_until && new Date(driver.fatigue_locked_until).getTime() > Date.now()) {
      return respond({ error: 'Driver is fatigue-locked' }, 403);
    }

    const { data: vehicle, error: vehicleError } = await serviceClient.from('vehicles')
      .select('id').eq('id', body.vehicle_id).eq('default_driver_id', userId)
      .eq('operator_id', caller.operator_id).eq('status', 'active').maybeSingle();
    if (vehicleError) return respond({ error: 'Unable to verify vehicle' }, 500);
    if (!vehicle) return respond({ error: 'Vehicle is not assigned to this driver or is inactive' }, 403);

    const now = new Date().toISOString();
    await serviceClient.from('driver_status').update({ status: 'offline', ended_at: now })
      .eq('driver_id', userId).is('ended_at', null);

    const { data: shift, error: shiftError } = await serviceClient.from('driver_status')
      .insert({ driver_id: userId, operator_id: caller.operator_id, status: 'online', vehicle_id: body.vehicle_id })
      .select('id').single();
    if (shiftError) return respond({ error: 'Unable to start driver shift' }, 500);

    const { data: fatigue } = await serviceClient.from('fatigue_sessions').select('id')
      .eq('driver_id', userId).is('ended_at', null).maybeSingle();
    if (!fatigue) {
      const { error: fatigueError } = await serviceClient.from('fatigue_sessions')
        .insert({ driver_id: userId, operator_id: caller.operator_id });
      if (fatigueError) return respond({ error: 'Shift started but fatigue session could not be opened' }, 500);
    }

    await serviceClient.from('audit_logs').insert({
      actor_id: userId, actor_role: caller.role, action: 'driver.online',
      target_table: 'driver_status', target_id: shift.id,
      before: null, after: { status: 'online', vehicle_id: body.vehicle_id },
      operator_id: caller.operator_id,
    });
    return respond({ ok: true });
  } catch {
    return respond({ error: 'Unexpected server error' }, 500);
  }
});
