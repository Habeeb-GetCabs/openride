// Get Taxi dispatch mode: trips remain universally OPEN until a driver enters
// the dispatcher-issued Trip Access OTP. No driver is selected or offered a trip.
export interface DispatchResult {
  status: 'open' | 'skip' | 'error';
  message?: string;
}

export async function runDispatch(service: any, tripId: string): Promise<DispatchResult> {
  const { data: trip, error: tripErr } = await service
    .from('trips')
    .select('id, status')
    .eq('id', tripId)
    .maybeSingle();

  if (tripErr) return { status: 'error', message: tripErr.message };
  if (!trip || !['requested', 'scheduled'].includes(trip.status)) return { status: 'skip' };

  // Intentionally do not call dispatch_candidates or create trip_offers.
  // The dispatcher issues one access OTP; the first approved driver to claim wins.
  return { status: 'open' };
}
