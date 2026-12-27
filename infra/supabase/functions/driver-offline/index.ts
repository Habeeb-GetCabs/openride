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

    const now = new Date().toISOString();
    const { data: closed, error: closeError } = await serviceClient.from('driver_status')
      .update({ status: 'offline', ended_at: now }).eq('driver_id', userId)
      .is('ended_at', null).select('id').maybeSingle();
    if (closeError) return respond({ error: 'Unable to close driver shift' }, 500);

    await serviceClient.from('fatigue_sessions').update({ ended_at: now })
      .eq('driver_id', userId).is('ended_at', null);
    if (closed) {
      await serviceClient.from('audit_logs').insert({
        actor_id: userId, actor_role: caller.role, action: 'driver.offline',
        target_table: 'driver_status', target_id: closed.id,
        before: { status: 'online' }, after: { status: 'offline' },
        operator_id: caller.operator_id,
      });
    }
    return respond({ ok: true });
  } catch {
    return respond({ error: 'Unexpected server error' }, 500);
  }
});
