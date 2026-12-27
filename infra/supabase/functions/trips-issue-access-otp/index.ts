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

function makeOtp(): string {
  const range = 90_000_000;
  const limit = Math.floor(0x1_0000_0000 / range) * range;
  const value = new Uint32Array(1);
  do crypto.getRandomValues(value); while (value[0] >= limit);
  return String(10_000_000 + (value[0] % range));
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return respond({ error: 'Method not allowed' }, 405);

  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anonKey || !serviceKey) return respond({ error: 'Server misconfigured' }, 500);

  const authorization = req.headers.get('authorization') ?? '';
  if (!authorization.toLowerCase().startsWith('bearer ')) {
    return respond({ error: 'Authentication required' }, 401);
  }

  try {
    const userClient = createClient(url, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false },
    });
    const { data: authData, error: authError } = await userClient.auth.getUser();
    if (authError || !authData.user) return respond({ error: 'Invalid session' }, 401);

    const serviceClient = createClient(url, serviceKey, { auth: { persistSession: false } });
    const { data: caller, error: callerError } = await serviceClient
      .from('users')
      .select('role, operator_id, is_active')
      .eq('id', authData.user.id)
      .maybeSingle();

    if (callerError) return respond({ error: 'Unable to verify account' }, 500);
    if (!caller || caller.is_active !== true ||
        !['dispatcher', 'admin', 'operator_owner'].includes(caller.role)) {
      return respond({ error: 'Dispatcher permission required' }, 403);
    }
    if (!caller.operator_id) return respond({ error: 'Account is not assigned to an operator' }, 403);

    const body = await req.json().catch(() => null) as { trip_id?: string } | null;
    if (!body?.trip_id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.trip_id)) {
      return respond({ error: 'A valid trip_id is required' }, 400);
    }

    const { data: trip, error: tripError } = await serviceClient
      .from('trips')
      .select('id, status, driver_id, operator_id, trip_access_otp_consumed_at')
      .eq('id', body.trip_id)
      .eq('operator_id', caller.operator_id)
      .maybeSingle();

    if (tripError) return respond({ error: 'Unable to load trip' }, 500);
    if (!trip || trip.status !== 'requested' || trip.driver_id !== null ||
        trip.trip_access_otp_consumed_at !== null) {
      return respond({ error: 'Trip is not open for driver claiming' }, 409);
    }

    const otp = makeOtp();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const otpHash = await sha256Hex(otp);

    const { data: updated, error: updateError } = await serviceClient
      .from('trips')
      .update({
        trip_access_otp_hash: otpHash,
        trip_access_otp_expires_at: expiresAt,
        trip_access_otp_consumed_at: null,
      })
      .eq('id', body.trip_id)
      .eq('operator_id', caller.operator_id)
      .eq('status', 'requested')
      .is('driver_id', null)
      .is('trip_access_otp_consumed_at', null)
      .select('id')
      .maybeSingle();

    if (updateError) return respond({ error: 'Unable to issue trip access code' }, 500);
    if (!updated) return respond({ error: 'Trip changed; refresh and try again' }, 409);

    const { error: auditError } = await serviceClient.from('audit_logs').insert({
      actor_id: authData.user.id,
      actor_role: caller.role,
      action: 'trips.access_otp_issued',
      target_table: 'trips',
      target_id: updated.id,
      before: null,
      after: { expires_at: expiresAt, method: 'dispatcher_trip_access_otp' },
      operator_id: caller.operator_id,
    });
    if (auditError) return respond({ error: 'Code issued but audit logging failed; issue a fresh code' }, 500);

    // The plaintext is returned only once to the authenticated dispatcher.
    // It is never persisted or written to logs.
    return respond({
      ok: true,
      trip_id: updated.id,
      trip_access_otp: otp,
      expires_at: expiresAt,
      expires_in_seconds: 900,
    });
  } catch {
    return respond({ error: 'Unexpected server error' }, 500);
  }
});
