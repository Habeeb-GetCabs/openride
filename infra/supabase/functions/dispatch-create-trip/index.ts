import { createClient } from 'jsr:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
}
function makeOtp(): string {
  const range = 90_000_000;
  const limit = Math.floor(0x1_0000_0000 / range) * range;
  const value = new Uint32Array(1);
  do crypto.getRandomValues(value); while (value[0] >= limit);
  return String(10_000_000 + (value[0] % range));
}
async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

interface Body {
  pickup: { lat: number; lng: number; address: string };
  dropoff: { lat: number; lng: number; address: string };
  vehicle_type: 'sedan' | 'suv' | 'van' | 'wagon' | 'wheelchair_accessible';
  tariff_config: Record<string, unknown>;
  customer_details?: Record<string, unknown>;
}

function validPoint(p: Body['pickup'] | undefined): boolean {
  return !!p && Number.isFinite(p.lat) && p.lat >= -90 && p.lat <= 90 &&
    Number.isFinite(p.lng) && p.lng >= -180 && p.lng <= 180 &&
    typeof p.address === 'string' && p.address.trim().length >= 2 && p.address.length <= 500;
}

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
      .from('users').select('role,operator_id,is_active').eq('id', authData.user.id).maybeSingle();
    if (callerError) return respond({ error: 'Unable to verify account' }, 500);
    if (!caller || caller.is_active !== true ||
        !['dispatcher', 'admin', 'operator_owner'].includes(caller.role)) {
      return respond({ error: 'Dispatcher permission required' }, 403);
    }
    if (!caller.operator_id) return respond({ error: 'Dispatcher has no operator assignment' }, 403);

    const body = await req.json().catch(() => null) as Body | null;
    if (!body || !validPoint(body.pickup) || !validPoint(body.dropoff)) {
      return respond({ error: 'Valid pickup and dropoff coordinates and addresses are required' }, 400);
    }
    if (!['sedan', 'suv', 'van', 'wagon', 'wheelchair_accessible'].includes(body.vehicle_type)) {
      return respond({ error: 'Unsupported vehicle type' }, 400);
    }
    if (!body.tariff_config || typeof body.tariff_config !== 'object' ||
        Array.isArray(body.tariff_config) || Object.keys(body.tariff_config).length === 0) {
      return respond({ error: 'A custom tariff_config is required for every trip' }, 400);
    }
    const customerDetails = body.customer_details && typeof body.customer_details === 'object' &&
      !Array.isArray(body.customer_details) ? body.customer_details : {};

    const otp = makeOtp();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const otpHash = await sha256Hex(otp);

    const { data: created, error: createError } = await serviceClient.rpc('create_dispatch_trip', {
      p_dispatcher_id: authData.user.id,
      p_operator_id: caller.operator_id,
      p_pickup_lat: body.pickup.lat,
      p_pickup_lng: body.pickup.lng,
      p_pickup_address: body.pickup.address.trim(),
      p_dropoff_lat: body.dropoff.lat,
      p_dropoff_lng: body.dropoff.lng,
      p_dropoff_address: body.dropoff.address.trim(),
      p_vehicle_type: body.vehicle_type,
      p_tariff_config: body.tariff_config,
      p_customer_details: customerDetails,
      p_otp_hash: otpHash,
      p_otp_expires_at: expiresAt,
    });
    if (createError) return respond({ error: 'Unable to create trip' }, 400);
    const row = Array.isArray(created) ? created[0] : created;
    if (!row?.trip_id || !row?.booking_id) return respond({ error: 'Trip creation returned no identifiers' }, 500);

    const { error: auditError } = await serviceClient.from('audit_logs').insert([
      {
        actor_id: authData.user.id, actor_role: caller.role, action: 'trip.created',
        target_table: 'trips', target_id: row.trip_id, before: null,
        after: { status: 'requested', tariff_config: body.tariff_config },
        operator_id: caller.operator_id,
      },
      {
        actor_id: authData.user.id, actor_role: caller.role, action: 'trips.access_otp_issued',
        target_table: 'trips', target_id: row.trip_id, before: null,
        after: { expires_at: expiresAt, method: 'dispatcher_trip_creation' },
        operator_id: caller.operator_id,
      },
    ]);
    if (auditError) return respond({ error: 'Trip created but audit logging failed; reissue its access code' }, 500);

    return respond({
      ok: true,
      booking_id: row.booking_id,
      trip_id: row.trip_id,
      trip_access_otp: otp,
      expires_at: expiresAt,
      expires_in_seconds: 900,
      status: 'OPEN',
      driver_id: null,
    });
  } catch {
    return respond({ error: 'Unexpected server error' }, 500);
  }
});
