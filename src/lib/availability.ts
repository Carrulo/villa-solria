// The single answer to "are these nights free?".
//
// The villa has two independent sources of occupancy and they were being
// consulted separately, which is how nights ended up on sale twice:
//
//   `bookings`      — stays that came through the site, plus the ones the
//                     host typed in by hand.
//   `blocked_dates` — written by the iCal sync from the Airbnb, Booking
//                     and VRBO feeds. Channel reservations the host never
//                     turned into a `bookings` row exist ONLY here.
//
// /api/booking checked the first and not the second, so three channel
// stays were bookable through the site on 2026-09-17 — including 24 Dec
// to 1 Jan. /api/bookings/manual checked the second and not the first, so
// the admin could book straight over a live checkout hold, which the
// database would then reject with an unexplained 500.
//
// Both gates now come through here. Adding a third source means changing
// one function, not remembering to change two routes.

import type { createServerClient } from './supabase-server';

type Supabase = ReturnType<typeof createServerClient>;

/** Statuses that genuinely hold the calendar. */
const HOLDING_STATUSES = ['confirmed', 'pending_payment'] as const;

export type AvailabilityConflict =
  | {
      kind: 'booking';
      /** What the guest sees is the same either way; this is for the host. */
      detail: string;
    }
  | { kind: 'blocked'; detail: string };

export interface AvailabilityOptions {
  /**
   * Skip the `blocked_dates` half. Only for the admin enriching an
   * iCal-imported stay: those dates are blocked *by that very stay*, so
   * the host is attaching a booking row to something already on the
   * calendar rather than double-selling it. The `bookings` half still
   * runs — a second row for the same nights would be a real duplicate.
   */
  ignoreBlockedDates?: boolean;
  /** Ignore one booking, e.g. when editing it. */
  excludeBookingId?: string;
}

/**
 * Returns the first conflict found, or null when the nights are free.
 *
 * Ranges are half-open: a stay occupies the nights from `checkIn` up to
 * but not including `checkOut`, so one guest checking out on the morning
 * another checks in is not a conflict.
 */
export async function findAvailabilityConflict(
  supabase: Supabase,
  checkIn: string,
  checkOut: string,
  options: AvailabilityOptions = {}
): Promise<AvailabilityConflict | null> {
  let bookingQuery = supabase
    .from('bookings')
    .select('id, guest_name, checkin_date, checkout_date, status')
    .in('status', HOLDING_STATUSES as unknown as string[])
    .lt('checkin_date', checkOut)
    .gt('checkout_date', checkIn)
    .limit(1);

  if (options.excludeBookingId) {
    bookingQuery = bookingQuery.neq('id', options.excludeBookingId);
  }

  const { data: bookingHits } = await bookingQuery;
  if (bookingHits && bookingHits.length > 0) {
    const b = bookingHits[0];
    const who = b.guest_name || 'reserva';
    const held = b.status === 'pending_payment' ? ' (pagamento a decorrer)' : '';
    return {
      kind: 'booking',
      detail: `${who} · ${b.checkin_date} → ${b.checkout_date}${held}`,
    };
  }

  if (options.ignoreBlockedDates) return null;

  const { data: blockedHits } = await supabase
    .from('blocked_dates')
    .select('date, source')
    .gte('date', checkIn)
    .lt('date', checkOut)
    .limit(1);

  if (blockedHits && blockedHits.length > 0) {
    const d = blockedHits[0];
    return { kind: 'blocked', detail: `${d.date} · ${d.source || 'bloqueado'}` };
  }

  return null;
}

export interface OccupiedRange {
  /** First occupied night. */
  from: string;
  /** Morning the house is free again (half-open, like a checkout). */
  to: string;
  /** Who or what holds it, for the host. */
  labels: string[];
}

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Every occupied night between `from` and `to` (half-open), from the same
 * two sources and statuses as `findAvailabilityConflict`, merged into
 * contiguous ranges. The free periods are the gaps between them.
 */
export async function listOccupiedRanges(
  supabase: Supabase,
  from: string,
  to: string
): Promise<OccupiedRange[]> {
  const [{ data: bookingRows }, { data: blockedRows }] = await Promise.all([
    supabase
      .from('bookings')
      .select('guest_name, checkin_date, checkout_date, status, source')
      .in('status', HOLDING_STATUSES as unknown as string[])
      .lt('checkin_date', to)
      .gt('checkout_date', from),
    supabase
      .from('blocked_dates')
      .select('date, source')
      .gte('date', from)
      .lt('date', to)
      .order('date')
      .limit(2000),
  ]);

  const nights = new Map<string, Set<string>>();
  const mark = (iso: string, label: string) => {
    if (iso < from || iso >= to) return;
    if (!nights.has(iso)) nights.set(iso, new Set());
    nights.get(iso)!.add(label);
  };

  for (const b of bookingRows || []) {
    const label = b.guest_name || `reserva ${b.source || ''}`.trim();
    for (let d = b.checkin_date as string; d < (b.checkout_date as string); d = addDays(d, 1)) {
      mark(d, b.status === 'pending_payment' ? `${label} (pagamento a decorrer)` : label);
    }
  }
  for (const r of blockedRows || []) mark(r.date as string, (r.source as string) || 'bloqueado');

  const ranges: OccupiedRange[] = [];
  for (const iso of [...nights.keys()].sort()) {
    const last = ranges[ranges.length - 1];
    if (last && last.to === iso) {
      last.to = addDays(iso, 1);
      for (const l of nights.get(iso)!) if (!last.labels.includes(l)) last.labels.push(l);
    } else {
      ranges.push({ from: iso, to: addDays(iso, 1), labels: [...nights.get(iso)!] });
    }
  }
  return ranges;
}

/**
 * Nights the host closed by hand (`blocked_dates.source = 'manual'`, e.g.
 * from the voice assistant's `bloquear_datas`), merged into ranges. The
 * channel feeds (/api/ical/villa-solria.ics and /api/ical/export) export
 * them next to the bookings, so a block closes Booking/Airbnb/VRBO too —
 * a block that only closed the site would sell the nights elsewhere.
 */
export async function manualBlockRanges(supabase: Supabase): Promise<Array<{ from: string; to: string }>> {
  const { data } = await supabase
    .from('blocked_dates')
    .select('date')
    .eq('source', 'manual')
    .order('date')
    .limit(2000);
  const ranges: Array<{ from: string; to: string }> = [];
  for (const r of data || []) {
    const d = r.date as string;
    const last = ranges[ranges.length - 1];
    if (last && last.to === d) last.to = addDays(d, 1);
    else ranges.push({ from: d, to: addDays(d, 1) });
  }
  return ranges;
}
