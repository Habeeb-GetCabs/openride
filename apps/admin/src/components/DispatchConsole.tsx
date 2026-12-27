'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { getApi } from '@/lib/api-browser';
import { getSupabaseBrowser } from '@/lib/supabase-browser';

interface TripRow {
  id: string;
  status: string;
  pickup_address: string;
  dropoff_address: string;
  driver_id: string | null;
  requested_at: string;
}

interface OtpResult {
  trip_id: string;
  trip_access_otp: string;
  expires_at: string;
}

const QUEUE_STATUSES = [
  'requested',
  'assigned',
  'driver_en_route',
  'arrived_at_pickup',
  'in_progress',
] as const;

export function DispatchConsole() {
  const supabase = useMemo(() => getSupabaseBrowser(), []);
  const [trips, setTrips] = useState<TripRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [otpResult, setOtpResult] = useState<OtpResult | null>(null);
  const [error, setError] = useState('');

  const [pickupAddress, setPickupAddress] = useState('');
  const [pickupLat, setPickupLat] = useState('');
  const [pickupLng, setPickupLng] = useState('');
  const [dropoffAddress, setDropoffAddress] = useState('');
  const [dropoffLat, setDropoffLat] = useState('');
  const [dropoffLng, setDropoffLng] = useState('');
  const [vehicleType, setVehicleType] = useState<'sedan' | 'suv' | 'van' | 'wagon' | 'wheelchair_accessible'>('sedan');
  const [tariffJson, setTariffJson] = useState('');
  const [customerJson, setCustomerJson] = useState('');

  const load = useCallback(async () => {
    const { data, error: loadError } = await supabase
      .from('trips')
      .select('id,status,pickup_address,dropoff_address,driver_id,requested_at')
      .in('status', QUEUE_STATUSES)
      .order('requested_at', { ascending: false })
      .limit(100);
    if (loadError) setError(loadError.message);
    else setTrips((data as TripRow[]) ?? []);
    setLoading(false);
  }, [supabase]);

  useEffect(() => {
    // Async load updates state after its request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const channel = supabase.channel('get-taxi:dispatch')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'trips' }, () => void load())
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [supabase, load]);

  async function createTrip(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError('');
    setOtpResult(null);
    try {
      let tariff: Record<string, unknown>;
      let customer: Record<string, unknown> = {};
      try {
        tariff = JSON.parse(tariffJson) as Record<string, unknown>;
        if (!tariff || Array.isArray(tariff) || typeof tariff !== 'object' || Object.keys(tariff).length === 0) {
          throw new Error('Tariff configuration must be a non-empty JSON object.');
        }
      } catch (e) {
        throw new Error(e instanceof Error ? e.message : 'Invalid tariff JSON.');
      }
      if (customerJson.trim()) {
        customer = JSON.parse(customerJson) as Record<string, unknown>;
        if (!customer || Array.isArray(customer) || typeof customer !== 'object') {
          throw new Error('Customer details must be a JSON object.');
        }
      }

      const result = await getApi().createDispatchTrip({
        pickup: { address: pickupAddress.trim(), lat: Number(pickupLat), lng: Number(pickupLng) },
        dropoff: { address: dropoffAddress.trim(), lat: Number(dropoffLat), lng: Number(dropoffLng) },
        vehicle_type: vehicleType,
        tariff_config: tariff,
        customer_details: customer,
      });
      setOtpResult({ trip_id: result.trip_id, trip_access_otp: result.trip_access_otp, expires_at: result.expires_at });
      setTariffJson('');
      setCustomerJson('');
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function reissueOtp(tripId: string): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const result = await getApi().issueTripAccessOtp(tripId);
      setOtpResult({ trip_id: result.trip_id, trip_access_otp: result.trip_access_otp, expires_at: result.expires_at });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function copyOtp(): Promise<void> {
    if (!otpResult) return;
    try {
      await navigator.clipboard.writeText(otpResult.trip_access_otp);
    } catch {
      setError('Could not copy the code. Please select and copy it manually.');
    }
  }

  return (
    <div className="space-y-8">
      <section className="bg-white border rounded-xl p-5">
        <h2 className="font-semibold text-lg mb-4">Create open trip</h2>
        <p className="text-sm text-gray-500 mb-5">
          No driver or device is selected. Every trip requires its own tariff configuration and gets one access code.
        </p>
        <form onSubmit={createTrip} className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <fieldset className="space-y-2">
              <legend className="font-medium text-sm">Pickup</legend>
              <input required value={pickupAddress} onChange={(e) => setPickupAddress(e.target.value)} placeholder="Pickup address" className="w-full border rounded px-3 py-2 text-sm" />
              <div className="grid grid-cols-2 gap-2">
                <input required type="number" step="any" value={pickupLat} onChange={(e) => setPickupLat(e.target.value)} placeholder="Latitude" className="w-full border rounded px-3 py-2 text-sm" />
                <input required type="number" step="any" value={pickupLng} onChange={(e) => setPickupLng(e.target.value)} placeholder="Longitude" className="w-full border rounded px-3 py-2 text-sm" />
              </div>
            </fieldset>
            <fieldset className="space-y-2">
              <legend className="font-medium text-sm">Drop-off</legend>
              <input required value={dropoffAddress} onChange={(e) => setDropoffAddress(e.target.value)} placeholder="Drop-off address" className="w-full border rounded px-3 py-2 text-sm" />
              <div className="grid grid-cols-2 gap-2">
                <input required type="number" step="any" value={dropoffLat} onChange={(e) => setDropoffLat(e.target.value)} placeholder="Latitude" className="w-full border rounded px-3 py-2 text-sm" />
                <input required type="number" step="any" value={dropoffLng} onChange={(e) => setDropoffLng(e.target.value)} placeholder="Longitude" className="w-full border rounded px-3 py-2 text-sm" />
              </div>
            </fieldset>
          </div>

          <div className="max-w-xs space-y-2">
            <label className="block text-sm font-medium" htmlFor="vehicle-type">Vehicle type</label>
            <select id="vehicle-type" value={vehicleType} onChange={(e) => setVehicleType(e.target.value as typeof vehicleType)} className="w-full border rounded px-3 py-2 text-sm">
              <option value="sedan">Sedan</option>
              <option value="suv">SUV</option>
              <option value="van">Van / Innova</option>
              <option value="wagon">Wagon</option>
              <option value="wheelchair_accessible">Wheelchair accessible</option>
            </select>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block text-sm font-medium">
              Per-trip tariff configuration (required JSON)
              <textarea required value={tariffJson} onChange={(e) => setTariffJson(e.target.value)} rows={7} placeholder={'{"trip_type":"local","base_fare":0,"per_km":0}'} className="mt-2 w-full border rounded px-3 py-2 font-mono text-xs" />
            </label>
            <label className="block text-sm font-medium">
              Customer details (optional JSON)
              <textarea value={customerJson} onChange={(e) => setCustomerJson(e.target.value)} rows={7} placeholder={'{"name":"","phone":"","passenger_count":1,"notes":""}'} className="mt-2 w-full border rounded px-3 py-2 font-mono text-xs" />
            </label>
          </div>

          <button type="submit" disabled={busy} className="rounded bg-blue-700 text-white px-5 py-2.5 text-sm font-semibold disabled:opacity-50">
            {busy ? 'Creating…' : 'Create trip & generate OTP'}
          </button>
        </form>
      </section>

      {error ? <p role="alert" className="rounded bg-red-50 text-red-700 p-3 text-sm">{error}</p> : null}

      {otpResult ? (
        <section className="border border-green-300 bg-green-50 rounded-xl p-5">
          <h2 className="font-semibold text-green-900">Trip created — share this code with drivers</h2>
          <div className="flex flex-wrap items-center gap-4 mt-3">
            <span className="text-3xl font-bold tracking-[0.35em] text-green-950">{otpResult.trip_access_otp}</span>
            <button type="button" onClick={() => void copyOtp()} className="border border-green-700 rounded px-3 py-2 text-sm font-medium text-green-900">Copy OTP</button>
          </div>
          <p className="text-xs text-green-900 mt-3">Trip {otpResult.trip_id} · Expires {new Date(otpResult.expires_at).toLocaleString()}</p>
          <p className="text-xs text-green-900 mt-1">This code is shown once. Store or share it securely.</p>
        </section>
      ) : null}

      <section>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-semibold text-lg">Trip queue ({trips.length})</h2>
          <button type="button" onClick={() => void load()} className="text-sm text-blue-700">Refresh</button>
        </div>
        {loading ? <p className="text-sm text-gray-500">Loading trips…</p> : trips.length === 0 ? (
          <p className="text-sm text-gray-500">No active trips.</p>
        ) : (
          <div className="space-y-2">
            {trips.map((trip) => (
              <div key={trip.id} className="bg-white border rounded-lg p-4 text-sm flex flex-wrap justify-between gap-3">
                <div>
                  <span className="inline-block rounded bg-blue-100 text-blue-800 px-2 py-0.5 text-xs font-semibold">{({ requested: 'OPEN', assigned: 'CLAIMED', driver_en_route: 'CLAIMED', arrived_at_pickup: 'ARRIVED', in_progress: 'STARTED', completed: 'COMPLETED' } as Record<string, string>)[trip.status] ?? trip.status.replace(/_/g, ' ')}</span>
                  <div className="font-medium mt-2">{trip.pickup_address} → {trip.dropoff_address}</div>
                  <div className="text-gray-500 text-xs mt-1">{trip.id} · {new Date(trip.requested_at).toLocaleString()}</div>
                  {trip.driver_id ? <div className="text-gray-500 text-xs mt-1">Claimed by driver {trip.driver_id}</div> : null}
                </div>
                {trip.status === 'requested' && !trip.driver_id ? (
                  <button type="button" disabled={busy} onClick={() => void reissueOtp(trip.id)} className="border rounded px-3 py-2 text-xs font-medium disabled:opacity-50">
                    Reissue OTP
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
