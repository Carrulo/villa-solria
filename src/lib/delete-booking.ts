// Removing a booking and everything hanging off it: the admin's delete
// (DELETE /api/bookings/[id]) and the voice assistant's `apagar_reserva`
// (src/lib/mcp/write-tools.ts). Moved here from the route on 2026-11-29.
//
// Deleting the row is what reopens the dates: the site's availability and
// the channel feed (/api/ical/villa-solria.ics) both read `bookings`, and
// the guide page looks the stay up by its token, so the guide link dies
// with it.

import type { SupabaseClient } from '@supabase/supabase-js';

function datesInRange(start: string, endExclusive: string): string[] {
  const out: string[] = [];
  const d = new Date(start + 'T00:00:00Z');
  const stop = new Date(endExclusive + 'T00:00:00Z');
  while (d < stop) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export interface DeletableBooking {
  id: string;
  reference: string | null;
  guest_name: string | null;
  checkin_date: string;
  checkout_date: string;
  source: string | null;
}

export async function deleteBookingCascade(
  supabase: SupabaseClient,
  booking: DeletableBooking
): Promise<{ ok: true } | { ok: false; error: string }> {
  // Derived rows first; best-effort, nothing cascades in the DB.
  await supabase.from('cleaning_tasks').delete().eq('booking_id', booking.id);
  // Weekly mid-stay cleanings of a manual booking carry no booking_id —
  // createManualBooking() tags them "Ref: <reference>" instead.
  if (booking.reference) {
    await supabase
      .from('cleaning_tasks')
      .delete()
      .is('booking_id', null)
      .eq('notes', `Ref: ${booking.reference}`);
  }

  // blocked_dates rows created by a manual/website booking — matched by
  // date range + source 'website' (manual bookings also stamp 'website').
  if (booking.source === 'website' || booking.source === 'manual') {
    const dates = datesInRange(booking.checkin_date, booking.checkout_date);
    if (dates.length > 0) {
      await supabase.from('blocked_dates').delete().in('date', dates).eq('source', 'website');
    }
  }

  const { error } = await supabase.from('bookings').delete().eq('id', booking.id);
  return error ? { ok: false, error: error.message } : { ok: true };
}
