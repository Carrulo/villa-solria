import type { SupabaseClient } from '@supabase/supabase-js';
import type { UpcomingCleaning } from '@/lib/cleaning-message';

/** Today in Lisbon, YYYY-MM-DD — the house's calendar day. */
export function lisbonToday(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Lisbon' });
}

export interface ScheduledCleaning extends UpcomingCleaning {
  done: boolean;
}

/**
 * Every cleaning from `today` on, as the cleaner sees it: one per checkout,
 * a turnover when someone checks in that same day. Grouped rows are left
 * out (the group's head owns the cleaning), as everywhere else.
 */
export async function loadCleaningSchedule(
  supabase: SupabaseClient,
  today: string
): Promise<ScheduledCleaning[]> {
  const { data } = await supabase
    .from('cleaning_tasks')
    .select('cleaning_date, checkin_date, num_guests, cleaning_done')
    .is('linked_to_booking_id', null)
    .is('linked_to_external_ref', null)
    .gte('cleaning_date', today);

  const rows = (data || []) as Array<{
    cleaning_date: string;
    checkin_date: string | null;
    num_guests: number | null;
    cleaning_done: boolean | null;
  }>;
  const arrivals = new Map<string, number | null>();
  for (const t of rows) if (t.checkin_date) arrivals.set(t.checkin_date, t.num_guests ?? null);

  // One house, one cleaning per day: two rows on the same date (a feed
  // row next to a booking-owned one) are still one job for her.
  const seen = new Set<string>();
  return rows
    .sort((a, b) => a.cleaning_date.localeCompare(b.cleaning_date))
    .filter((t) => (seen.has(t.cleaning_date) ? false : (seen.add(t.cleaning_date), true)))
    .map((t) => ({
      cleaning_date: t.cleaning_date,
      isTurn: arrivals.has(t.cleaning_date),
      nextGuests: arrivals.get(t.cleaning_date) ?? null,
      done: !!t.cleaning_done,
    }));
}

export async function loadCleanerSettings(
  supabase: SupabaseClient
): Promise<{ phone: string; name: string }> {
  const { data } = await supabase
    .from('settings')
    .select('key, value')
    .in('key', ['cleaner_phone', 'cleaner_name']);
  const s: Record<string, string> = {};
  for (const r of data || []) s[r.key] = typeof r.value === 'string' ? r.value : String(r.value ?? '');
  return { phone: s.cleaner_phone || '', name: s.cleaner_name || '' };
}
