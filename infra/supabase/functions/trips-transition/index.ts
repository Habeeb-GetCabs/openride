import { createClient } from 'jsr:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders },
  });
}

type Event = 'en-route' | 'arrived' | 'start' | 'complete' | 'cancel';
interface Body { trip_id: string; event: Event; reason?: string; }

const TRANSITIONS: Record<Event, { from: string[]; to: string }> = {
  'en-route': { from: ['assigned'], to: 'driver_en_route' },
  arrived: { from: ['assigned', 'driver_en_route'], to: 'arrived_at_pickup' },
  start: { from: ['arrived_at_pickup'], to: 'in_progress' },
  complete: { from: ['in_progress'], to: 'completed' },
  cancel: { from: ['assigned', 'driver_en_route', 'arrived_at_pickup'], to: 'cancelled' },
};

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return respond({ error: 'Method not allowed' }, 405);

  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const authorization = req.headers.get('authorization') ?? '';
  if (!url || !anonKey || !serviceKey) return respond({ error: 'Server misconfigured' }, 500);
  if (!authorization.toLowerCase().startsWith('bearer ')) return respond({ error: 'Authentication required' }, 401);

  try {
    const userClient = createClient(url, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false },
    });
    const { data: authData, error: authError } = await userClient.auth.getUser();
    if (authError || !authData.user) return respond({ error: 'Invalid session' }, 401);

    const serviceClient = createClient(url, serviceKey, { auth: { persistSession: false } });
    const { data: caller, error: callerError } = await serviceClient
      .from('users').select('role, operator_id, is_active').eq('id', authData.user.id).maybeSingle();
    if (callerError) return respond({ error: 'Unable to verify account' }, 500);
    if (!caller || caller.role !== 'driver' || caller.is_active !== true) {
      return respond({ error: 'Active driver account required' }, 403);
    }

    const body = await req.json().catch(() => null) as Body | null;
    const def = body?.event ? TRANSITIONS[body.event] : undefined;
    if (!body?.trip_id || !def) return respond({ error: 'trip_id and a valid event are required' }, 400);

    const { data: trip, error: loadError } = await serviceClient
      .from('trips').select('*').eq('id', body.trip_id).eq('operator_id', caller.operator_id).maybeSingle();
    if (loadError) return respond({ error: 'Unable to load trip' }, 500);
    if (!trip) return respond({ error: 'Trip not found' }, 404);
    if (trip.driver_id !== authData.user.id) return respond({ error: 'Not your trip' }, 403);
    if (!def.from.includes(trip.status)) return respond({ error: `Cannot ${body.event} from status '${trip.status}'` }, 409);

    const now = new Date().toISOString();
    const patch: Record<string, unknown> = { status: def.to };
    if (body.event === 'arrived') patch.arrived_at = now;
    if (body.event === 'start') patch.started_at = now;
    if (body.event === 'complete') {
      patch.completed_at = now;
      patch.final_fare_cents = trip.estimated_fare_cents;
    }
    if (body.event === 'cancel') {
      patch.cancelled_at = now;
      patch.cancelled_by = 'driver';
      patch.cancel_reason = body.reason ?? null;
    }

    const { data: updated, error: updateError } = await serviceClient
      .from('trips').update(patch).eq('id', body.trip_id).eq('driver_id', authData.user.id)
      .in('status', def.from).select('*').maybeSingle();
    if (updateError) return respond({ error: 'Unable to update trip' }, 500);
    if (!updated) return respond({ error: 'Trip changed; retry' }, 409);

    const { error: auditError } = await serviceClient.from('audit_logs').insert({
      actor_id: authData.user.id,
      actor_role: caller.role,
      action: `trip.${body.event}`,
      target_table: 'trips',
      target_id: body.trip_id,
      before: { status: trip.status },
      after: { status: updated.status },
      operator_id: caller.operator_id,
    });
    if (auditError) return respond({ error: 'Trip updated but audit logging failed' }, 500);

    if (body.event === 'complete' || body.event === 'cancel') {
      const { data: driverProfile } = await serviceClient
        .from('driver_profiles').select('fatigue_locked_until').eq('user_id', authData.user.id).maybeSingle();
      const locked = driverProfile?.fatigue_locked_until &&
        new Date(driverProfile.fatigue_locked_until).getTime() > Date.now();
      const { error: statusError } = await serviceClient
        .from('driver_status').update({ status: locked ? 'offline' : 'online' })
        .eq('driver_id', authData.user.id).is('ended_at', null);
      if (statusError) return respond({ error: 'Trip updated but driver status could not be refreshed' }, 500);
    }

    return respond({ ok: true, trip: updated });
  } catch {
    return respond({ error: 'Unexpected server error' }, 500);
  }
});
