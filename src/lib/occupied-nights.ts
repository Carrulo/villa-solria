import type { SupabaseClient } from '@supabase/supabase-js';

export type OccupiedNight = { date: string; source: string | null };

/**
 * Every night from `today` on that cannot be sold, plus the sales horizon.
 *
 * `blocked_dates` alone is not the whole calendar. The Booking feed stops
 * exporting a stay the day it begins, and the sync then deletes its blocked
 * nights while the guest is still in the house — so a stay that is under way
 * shows as free unless we also read `bookings`. Same two sources as
 * findAvailabilityConflict().
 */
export async function loadOccupiedNights(
  supabase: SupabaseClient,
  today: string
): Promise<{ dates: OccupiedNight[]; openUntil: string | null; error: string | null }> {
  const [{ data, error }, { data: horizonRow }, { data: stays }] = await Promise.all([
    supabase
      .from('blocked_dates')
      .select('date, source')
      .gte('date', today)
      .order('date', { ascending: true }),
    // How far ahead we sell. Peak months are deliberately held back until
    // next season's prices are set, the same way the calendar is kept
    // closed on Booking/Airbnb/VRBO.
    supabase.from('settings').select('value').eq('key', 'booking_open_until').maybeSingle(),
    supabase
      .from('bookings')
      .select('checkin_date, checkout_date, source')
      .in('status', ['confirmed', 'pending_payment'])
      .gt('checkout_date', today),
  ]);

  const raw = horizonRow?.value;
  const openUntil =
    typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim()) ? raw.trim() : null;

  // Never return `note`: it carries guest names and this feeds a public endpoint.
  const dates: OccupiedNight[] = [...((data || []) as OccupiedNight[])];
  const seen = new Set(dates.map((b) => b.date));
  for (const stay of stays || []) {
    // Nights are half-open: checkout morning is free for the next guest.
    const cur = new Date(`${stay.checkin_date}T00:00:00Z`);
    const end = new Date(`${stay.checkout_date}T00:00:00Z`);
    for (; cur < end; cur.setUTCDate(cur.getUTCDate() + 1)) {
      const iso = cur.toISOString().slice(0, 10);
      if (iso < today || seen.has(iso)) continue;
      seen.add(iso);
      dates.push({ date: iso, source: stay.source || 'website' });
    }
  }
  dates.sort((a, b) => a.date.localeCompare(b.date));

  return { dates, openUntil, error: error?.message ?? null };
}
