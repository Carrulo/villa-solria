import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase-server';
import { sendTelegramNotification } from '@/lib/telegram';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

type SyncResult = { events: number; dates_blocked: number; error?: string };

function formatDate(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Today's date at the villa, not on the Vercel server (UTC). */
function lisbonToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(new Date());
}

function parseICalDate(value: string): Date | null {
  // Handles YYYYMMDD (date-only) and YYYYMMDDTHHMMSSZ (date-time)
  const clean = value.trim();
  if (/^\d{8}$/.test(clean)) {
    const y = parseInt(clean.substring(0, 4), 10);
    const m = parseInt(clean.substring(4, 6), 10) - 1;
    const d = parseInt(clean.substring(6, 8), 10);
    return new Date(Date.UTC(y, m, d));
  }
  if (/^\d{8}T\d{6}Z?$/.test(clean)) {
    const y = parseInt(clean.substring(0, 4), 10);
    const mo = parseInt(clean.substring(4, 6), 10) - 1;
    const d = parseInt(clean.substring(6, 8), 10);
    const h = parseInt(clean.substring(9, 11), 10);
    const mi = parseInt(clean.substring(11, 13), 10);
    const s = parseInt(clean.substring(13, 15), 10);
    return new Date(Date.UTC(y, mo, d, h, mi, s));
  }
  return null;
}

function datesInRange(start: Date, end: Date): string[] {
  const dates: string[] = [];
  const cur = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()));
  const stop = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()));
  // DTEND in iCal is exclusive
  while (cur < stop) {
    dates.push(formatDate(cur));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return dates;
}

type VEvent = { dtstart?: string; dtend?: string; summary?: string; uid?: string };

// Booking iCal: real guest reservations and host-side availability
// closures both surface as "CLOSED - Not available" with no guest
// name. The platform doesn't expose a structural marker, so we use
// duration as the proxy — vacation stays are ≤ this many nights;
// anything longer is a calendar-window/seasonal close, not a stay.
const BOOKING_MAX_RESERVATION_NIGHTS = 30;

function isReservation(
  summary: string | null | undefined,
  source: 'airbnb_ical' | 'booking_ical' | 'vrbo_ical',
  start?: Date,
  end?: Date
): boolean {
  if (source === 'booking_ical') {
    if (start && end) {
      const nights = Math.round((end.getTime() - start.getTime()) / 86_400_000);
      if (nights > BOOKING_MAX_RESERVATION_NIGHTS) return false;
    }
    return true;
  }
  if (!summary) return false;
  const s = summary.trim().toLowerCase();
  if (s.includes('not available')) return false;
  if (s.startsWith('closed')) return false;
  if (s === 'blocked') return false;
  return true;
}

function parseICS(text: string): VEvent[] {
  // Unfold folded lines (RFC 5545: lines starting with space/tab continue previous line)
  const unfolded = text.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
  const lines = unfolded.split(/\r\n|\n|\r/);

  const events: VEvent[] = [];
  let current: VEvent | null = null;

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      current = {};
    } else if (line === 'END:VEVENT') {
      if (current) events.push(current);
      current = null;
    } else if (current) {
      // Match PROPERTY[;PARAMS]:VALUE
      const colonIdx = line.indexOf(':');
      if (colonIdx < 0) continue;
      const left = line.substring(0, colonIdx);
      const value = line.substring(colonIdx + 1);
      const propName = left.split(';')[0].toUpperCase();
      if (propName === 'DTSTART') current.dtstart = value;
      else if (propName === 'DTEND') current.dtend = value;
      else if (propName === 'SUMMARY') current.summary = value;
      else if (propName === 'UID') current.uid = value;
    }
  }

  return events;
}

async function syncSource(
  supabase: ReturnType<typeof createServerClient>,
  url: string,
  source: 'airbnb_ical' | 'booking_ical' | 'vrbo_ical',
  baseCleaningFee: number
): Promise<SyncResult> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'VillaSolria-iCalSync/1.0' },
      cache: 'no-store',
    });
    if (!res.ok) {
      return { events: 0, dates_blocked: 0, error: `HTTP ${res.status}` };
    }
    const text = await res.text();
    // Everything below starts by deleting this source's blocked_dates. A
    // 200 with an error page, a login wall or an empty body would parse as
    // zero events and wipe the channel's occupancy — every stay that only
    // exists as blocked_dates back on sale. Refuse anything that is not a
    // calendar.
    if (!text.includes('BEGIN:VCALENDAR')) {
      return { events: 0, dates_blocked: 0, error: 'response is not an iCal feed — kept existing dates' };
    }
    const rawEvents = parseICS(text);

    // Each VEVENT becomes its own row — the admin can manually link
    // contiguous entries to a single parent reservation via the UI.
    type ParsedEvent = {
      start: Date;
      end: Date;
      summary: string | null;
      uid: string | null;
      isReservation: boolean;
    };
    const merged: ParsedEvent[] = [];
    for (const e of rawEvents) {
      if (!e.dtstart || !e.dtend) continue;
      const s = parseICalDate(e.dtstart);
      const en = parseICalDate(e.dtend);
      if (!s || !en) continue;
      merged.push({
        start: s,
        end: en,
        summary: e.summary || null,
        uid: e.uid || null,
        isReservation: isReservation(e.summary, source, s, en),
      });
    }
    merged.sort((a, b) => a.start.getTime() - b.start.getTime());

    const blockedRows: { date: string; source: string; note: string | null }[] = [];
    let eventCount = 0;

    type CleaningRow = {
      external_source: 'airbnb_ical' | 'booking_ical' | 'vrbo_ical';
      external_ref: string;
      cleaning_date: string;
      checkin_date: string;
      stay_checkout_date: string;
      guest_name: string | null;
      num_guests: null;
      cleaning_fee_snapshot: number;
      laundry_fee_snapshot: number;
      rooms_with_laundry: number;
    };
    const cleaningRows: CleaningRow[] = [];
    const seenRefs = new Set<string>();

    for (const event of merged) {
      const startDate = event.start;
      const endDate = event.end;
      eventCount += 1;

      const note = event.summary;

      // Booking.com only keeps a rolling window of dates open and exports
      // everything beyond it as one enormous "CLOSED - Not available"
      // event — 2026-11-01 to 2027-09-01, for instance. That is their
      // sales horizon, not the villa being unavailable, and mirroring it
      // would shut our own site for months at a time. Real host blocks
      // are short; anything longer than a month is a calendar window.
      const nights = Math.round((endDate.getTime() - startDate.getTime()) / 86_400_000);
      const isPlatformHorizon =
        source === 'booking_ical' &&
        !event.isReservation &&
        nights > BOOKING_MAX_RESERVATION_NIGHTS;

      if (!isPlatformHorizon) {
        for (const date of datesInRange(startDate, endDate)) {
          blockedRows.push({ date, source, note });
        }
      }

      // Skip availability blocks — they block the calendar but are not
      // real reservations, so no cleaning task / "booking" entry.
      if (!event.isReservation) continue;

      // One cleaning task per external reservation, on its DTEND (the
      // checkout day — guests leave by 11h, cleaner has the window 11h-16h
      // before new arrivals are accepted, so the villa is always ready).
      // DTSTART is kept as checkin_date for the stay range and same-day
      // turn detection. Stable ref per platform — prefer UID, fall back
      // to DTSTART.
      const ref = (event.uid || formatDate(startDate)).slice(0, 200);
      const cleaningDate = formatDate(endDate);
      const stayCheckout = formatDate(endDate);
      const dedupeKey = `${ref}|${cleaningDate}`;
      if (!seenRefs.has(dedupeKey)) {
        seenRefs.add(dedupeKey);
        cleaningRows.push({
          external_source: source,
          external_ref: ref,
          cleaning_date: cleaningDate,
          checkin_date: formatDate(startDate),
          stay_checkout_date: stayCheckout,
          guest_name: note,
          num_guests: null,
          cleaning_fee_snapshot: baseCleaningFee,
          laundry_fee_snapshot: 0,
          rooms_with_laundry: 0,
        });
      }
    }

    // Platform feeds stop exporting a stay once it has begun — Booking
    // does it on check-in day (Raquel, Ailsa, Luis in Sep/Oct 2026). A
    // plain full refresh would then free the remaining nights while the
    // guest is still in the house, and put them back on sale anywhere
    // that only reads blocked_dates. A stay we already know about and
    // that is under way keeps its nights until it ends.
    const today = lisbonToday();
    const feedKeys = new Set(cleaningRows.map((r) => `${r.external_ref}|${r.cleaning_date}`));
    const { data: ongoing } = await supabase
      .from('cleaning_tasks')
      .select('external_ref, cleaning_date, checkin_date, stay_checkout_date, guest_name')
      .eq('external_source', source)
      .lte('checkin_date', today)
      .gt('stay_checkout_date', today);
    const ongoingKeys = new Set<string>();
    for (const stay of ongoing || []) {
      const key = `${stay.external_ref}|${stay.cleaning_date}`;
      ongoingKeys.add(key);
      if (feedKeys.has(key)) continue;
      const start = new Date(`${stay.checkin_date}T00:00:00Z`);
      const end = new Date(`${stay.stay_checkout_date}T00:00:00Z`);
      for (const date of datesInRange(start, end)) {
        blockedRows.push({ date, source, note: stay.guest_name });
      }
    }

    // Full refresh of blocked_dates for this source
    const { error: delError } = await supabase.from('blocked_dates').delete().eq('source', source);
    if (delError) {
      return { events: eventCount, dates_blocked: 0, error: `delete failed: ${delError.message}` };
    }

    // Dedupe by date
    const uniqueByDate = new Map<string, { date: string; source: string; note: string | null }>();
    for (const row of blockedRows) {
      if (!uniqueByDate.has(row.date)) uniqueByDate.set(row.date, row);
    }
    const rowsToInsert = Array.from(uniqueByDate.values());

    if (rowsToInsert.length > 0) {
      const { error: insError } = await supabase.from('blocked_dates').insert(rowsToInsert);
      if (insError) {
        return { events: eventCount, dates_blocked: 0, error: `insert failed: ${insError.message}` };
      }
    }

    // Sync cleaning_tasks for this external source.
    // Keep paid tasks (historical ledger). Remove unpaid tasks whose
    // reservation no longer exists in the feed.
    try {
      const { data: existingRows } = await supabase
        .from('cleaning_tasks')
        .select('external_ref, cleaning_date, cleaning_paid, laundry_paid, booking_id, linked_to_booking_id, linked_to_external_ref')
        .eq('external_source', source);

      const currentKeys = new Set(cleaningRows.map((r) => `${r.external_ref}|${r.cleaning_date}`));
      const toDelete = (existingRows || [])
        .filter(
          (r: { external_ref: string | null; cleaning_date: string; cleaning_paid: boolean; laundry_paid: boolean; booking_id: string | null; linked_to_booking_id: string | null; linked_to_external_ref: string | null }) =>
            r.external_ref &&
            !r.cleaning_paid &&
            !r.laundry_paid &&
            // A task a real booking has adopted is owned by that booking,
            // not by the feed. Platform feeds drop past and cancelled
            // stays, and deleting on that basis destroyed 13 historical
            // cleanings on 2026-09-04 the moment an unrelated fix removed
            // the flag that had been shielding them by accident.
            !r.booking_id &&
            !r.linked_to_booking_id &&
            !r.linked_to_external_ref &&
            // Dropped from the feed because it started, not because it
            // was cancelled — the checkout-day cleaning still happens.
            !ongoingKeys.has(`${r.external_ref}|${r.cleaning_date}`) &&
            !currentKeys.has(`${r.external_ref}|${r.cleaning_date}`)
        )
        .map((r: { external_ref: string | null; cleaning_date: string }) => ({
          external_ref: r.external_ref!,
          cleaning_date: r.cleaning_date,
        }));

      for (const row of toDelete) {
        await supabase
          .from('cleaning_tasks')
          .delete()
          .eq('external_source', source)
          .eq('external_ref', row.external_ref)
          .eq('cleaning_date', row.cleaning_date);
      }

      // Channel reservations used to reach only the admin bell. A same-day
      // Booking stay on 28 Nov 2026 went unseen for three hours until the
      // guest wrote again. Tell the owner on Telegram, as site bookings do.
      const knownKeys = new Set(
        (existingRows || []).map(
          (r: { external_ref: string | null; cleaning_date: string }) => `${r.external_ref}|${r.cleaning_date}`
        )
      );

      // A block the host already split into real bookings (Booking merges
      // back-to-back guests into one event) can come back under a new UID
      // — e.g. once the first guest checks in and drops off the feed. The
      // guest leaving on the block's last day already owns that cleaning
      // through their booking, so a fresh feed row would be a duplicate
      // task and a false "Nova reserva" alert.
      const channel = source.replace(/_ical$/, '');
      const { data: ownedStays } = await supabase
        .from('bookings')
        .select('checkin_date, checkout_date')
        .eq('source', channel)
        .in('status', ['confirmed', 'pending_payment'])
        .gte('checkout_date', today);
      const coveredByBooking = (row: { checkin_date: string; stay_checkout_date: string }) =>
        (ownedStays || []).some(
          (b: { checkin_date: string; checkout_date: string }) =>
            b.checkout_date === row.stay_checkout_date && b.checkin_date >= row.checkin_date
        );
      const freshRows = cleaningRows.filter(
        (row) => knownKeys.has(`${row.external_ref}|${row.cleaning_date}`) || !coveredByBooking(row)
      );

      for (const row of freshRows) {
        if (knownKeys.has(`${row.external_ref}|${row.cleaning_date}`)) continue;
        if (row.stay_checkout_date <= today) continue;
        await sendTelegramNotification(buildNewChannelStayMessage(source, row.checkin_date, row.stay_checkout_date, today));
      }

      if (freshRows.length > 0) {
        // ignoreDuplicates: true → only insert new rows, leave existing
        // ones untouched. This preserves admin-edited guest_name and
        // team-entered rooms_with_laundry between syncs.
        await supabase
          .from('cleaning_tasks')
          .upsert(freshRows, {
            onConflict: 'external_source,external_ref,cleaning_date',
            ignoreDuplicates: true,
          });

        // Always sync stay_checkout_date and checkin_date — when host
        // adds/removes contiguous side-blocks on the source platform,
        // the merged stay range expands or shrinks and the existing
        // row (kept by ignoreDuplicates) must follow.
        for (const row of cleaningRows) {
          await supabase
            .from('cleaning_tasks')
            .update({
              stay_checkout_date: row.stay_checkout_date,
              checkin_date: row.checkin_date,
            })
            .eq('external_source', row.external_source)
            .eq('external_ref', row.external_ref)
            .eq('cleaning_date', row.cleaning_date)
            // A task a booking has adopted carries that guest's own
            // check-in. The feed's is the start of the whole block, which
            // differs when Booking merged back-to-back reservations.
            .is('booking_id', null);
        }
      }
    } catch (err) {
      console.error('[ical-sync] cleaning_tasks sync failed:', err);
    }

    return { events: eventCount, dates_blocked: rowsToInsert.length };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown error';
    return { events: 0, dates_blocked: 0, error: message };
  }
}

function buildNewChannelStayMessage(
  source: 'airbnb_ical' | 'booking_ical' | 'vrbo_ical',
  checkin: string,
  checkout: string,
  today: string
): string {
  const label = source === 'airbnb_ical' ? 'Airbnb' : source === 'vrbo_ical' ? 'VRBO' : 'Booking';
  const nights = Math.round(
    (new Date(`${checkout}T00:00:00Z`).getTime() - new Date(`${checkin}T00:00:00Z`).getTime()) / 86_400_000
  );
  const fmt = (d: string) =>
    new Date(`${d}T00:00:00Z`).toLocaleDateString('pt-PT', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const lines = [
    `🛎️ Nova reserva ${label}`,
    `${fmt(checkin)} → ${fmt(checkout)} (${nights} ${nights === 1 ? 'noite' : 'noites'})`,
  ];
  if (checkin <= today) lines.push('⚠️ Entrada HOJE');
  lines.push(`Nome e contacto na app do ${label}.`);
  return lines.join('\n');
}

export async function GET() {
  try {
    const supabase = createServerClient();

    const { data: settingsRows, error: settingsError } = await supabase
      .from('settings')
      .select('key, value')
      .in('key', ['ical_airbnb', 'ical_booking', 'ical_vrbo', 'cleaning_base_fee']);

    if (settingsError) {
      return NextResponse.json({ error: 'Failed to read settings', details: settingsError.message }, { status: 500 });
    }

    const settings: Record<string, string> = {};
    (settingsRows || []).forEach((row: { key: string; value: unknown }) => {
      settings[row.key] = typeof row.value === 'string' ? row.value : String(row.value ?? '');
    });

    const baseCleaningFee = Number(settings.cleaning_base_fee ?? 50) || 50;

    const result: { airbnb: SyncResult; booking: SyncResult; vrbo: SyncResult } = {
      airbnb: { events: 0, dates_blocked: 0 },
      booking: { events: 0, dates_blocked: 0 },
      vrbo: { events: 0, dates_blocked: 0 },
    };

    const airbnbUrl = (settings.ical_airbnb || '').trim();
    if (airbnbUrl) {
      result.airbnb = await syncSource(supabase, airbnbUrl, 'airbnb_ical', baseCleaningFee);
    }

    const bookingUrl = (settings.ical_booking || '').trim();
    if (bookingUrl) {
      result.booking = await syncSource(supabase, bookingUrl, 'booking_ical', baseCleaningFee);
    }

    const vrboUrl = (settings.ical_vrbo || '').trim();
    if (vrboUrl) {
      result.vrbo = await syncSource(supabase, vrboUrl, 'vrbo_ical', baseCleaningFee);
    }

    return NextResponse.json(
      { success: true, synced_at: new Date().toISOString(), ...result },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown error';
    return NextResponse.json({ error: 'Internal server error', details: message }, { status: 500 });
  }
}
