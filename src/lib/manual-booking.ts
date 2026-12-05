// A booking typed in by the host: from /admin/bookings (POST
// /api/bookings/manual) and from the voice assistant's `criar_reserva`
// (src/lib/mcp/write-tools.ts). Moved here from the route on 2026-11-29 so
// both go through the same availability gate, cleaning task, blocked
// nights and confirmation email.

import { createServerClient } from '@/lib/supabase-server';
import { sendBookingConfirmationEmail } from '@/lib/email';
import { findAvailabilityConflict } from '@/lib/availability';

export interface ManualBookingResult {
  status: number;
  body: Record<string, unknown>;
}

const respond = (body: Record<string, unknown>, init?: { status?: number }): ManualBookingResult => ({
  status: init?.status ?? 200,
  body,
});

type InvoiceDetailsInput = {
  company?: string;
  vat?: string;
  address?: string;
  postal_code?: string;
  city?: string;
  country?: string;
  email?: string;
  issued_at?: string | null;
} | null;

export type ManualBookingInput = {
  guest_name?: string;
  guest_phone?: string;
  guest_email?: string;
  checkin_date?: string;
  checkout_date?: string;
  num_guests?: number;
  total_price?: number;
  deposit_paid?: number;
  deposit_date?: string;
  language?: string;
  country?: string | null;
  notes?: string;
  mid_stay_dates?: string[];
  link_external?: { external_source?: string; external_ref?: string };
  door_code?: string | null;
  invoice_details?: InvoiceDetailsInput;
  /**
   * Test booking (migration 039): no cleaning task (Leonor never sees it),
   * no "Nova reserva" notification, not in the channel feeds or revenue.
   */
  is_test?: boolean;
};

function daysBetween(from: string, to: string): number {
  const a = new Date(from + 'T00:00:00Z').getTime();
  const b = new Date(to + 'T00:00:00Z').getTime();
  return Math.round((b - a) / 86400000);
}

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

async function nextManualReference(
  supabase: ReturnType<typeof createServerClient>
): Promise<string> {
  const year = new Date().getUTCFullYear();
  const prefix = `VS-M-${year}-`;
  const { data } = await supabase
    .from('bookings')
    .select('reference')
    .like('reference', `${prefix}%`)
    .order('reference', { ascending: false })
    .limit(1);
  const last = data?.[0]?.reference as string | undefined;
  const n = last ? parseInt(last.slice(prefix.length), 10) + 1 : 1;
  return `${prefix}${String(n).padStart(4, '0')}`;
}

export async function createManualBooking(
  supabase: ReturnType<typeof createServerClient>,
  body: ManualBookingInput
): Promise<ManualBookingResult> {
  const guest_name = (body.guest_name || '').trim();
  const guest_phone = (body.guest_phone || '').trim();
  const guest_email = (body.guest_email || '').trim();
  const checkin_date = (body.checkin_date || '').trim();
  const checkout_date = (body.checkout_date || '').trim();
  const num_guests = Math.max(1, Math.floor(Number(body.num_guests) || 1));
  const total_price = Math.max(0, Number(body.total_price) || 0);
  const deposit_paid = Math.max(0, Number(body.deposit_paid) || 0);
  const notes = (body.notes || '').trim();
  const mid_stay_dates = Array.isArray(body.mid_stay_dates)
    ? body.mid_stay_dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    : [];

  if (!guest_name) {
    return respond({ error: 'Nome é obrigatório' }, { status: 400 });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkin_date) || !/^\d{4}-\d{2}-\d{2}$/.test(checkout_date)) {
    return respond({ error: 'Datas inválidas' }, { status: 400 });
  }
  if (checkout_date <= checkin_date) {
    return respond({ error: 'Saída tem de ser depois da entrada' }, { status: 400 });
  }

  const num_nights = daysBetween(checkin_date, checkout_date);
  const price_per_night = num_nights > 0 ? total_price / num_nights : total_price;

  // Same gate the public site uses. The admin half used to check only
  // blocked_dates, so a manual booking could land on top of a live
  // checkout hold — the exclusion constraint would then reject it with an
  // unexplained 500 instead of a clear message.
  //
  // Exception: when link_external is set the host is attaching a booking
  // row to a stay the iCal sync already blocked, so the blocked_dates
  // half is skipped. A second bookings row for those nights is still a
  // real duplicate and is still refused.
  const isEnrichingExternal =
    body.link_external &&
    (body.link_external.external_source === 'airbnb_ical' ||
      body.link_external.external_source === 'booking_ical' ||
      body.link_external.external_source === 'vrbo_ical') &&
    !!body.link_external.external_ref;

  const conflict = await findAvailabilityConflict(supabase, checkin_date, checkout_date, {
    ignoreBlockedDates: !!isEnrichingExternal,
  });
  if (conflict) {
    return respond(
      {
        error:
          conflict.kind === 'blocked'
            ? `Datas já bloqueadas (${conflict.detail})`
            : `Datas já reservadas (${conflict.detail})`,
      },
      { status: 409 }
    );
  }

  // Compose the booking row.
  const reference = await nextManualReference(supabase);
  let stamp: string;
  const depositDateRaw = (body.deposit_date || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(depositDateRaw)) {
    const [y, mo, d] = depositDateRaw.split('-');
    stamp = `${d}/${mo}/${y}`;
  } else {
    const today = new Date();
    stamp = `${String(today.getDate()).padStart(2, '0')}/${String(today.getMonth() + 1).padStart(2, '0')}/${today.getFullYear()}`;
  }
  const messageBlob = [
    notes || '',
    deposit_paid > 0 ? `${stamp} — Sinal pago: ${deposit_paid}€` : '',
    guest_phone ? `Tel: ${guest_phone}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  // Door code: respect the admin's explicit choice from the modal.
  // - String with content → snapshot it
  // - Null or empty string → leave null on purpose (guest sees the
  //   "a comunicar em breve" placeholder until the admin reveals it).
  //   This is the "share guide before payment" workflow.
  // - Field omitted entirely (legacy callers) → fall back to global.
  let doorSnapshot: string | null = null;
  if ('door_code' in body) {
    doorSnapshot =
      typeof body.door_code === 'string' && body.door_code.trim()
        ? body.door_code.trim()
        : null;
  } else {
    const { data: doorRow } = await supabase
      .from('settings')
      .select('value')
      .eq('key', 'guide_door_code')
      .maybeSingle();
    doorSnapshot =
      typeof doorRow?.value === 'string' && doorRow.value.trim()
        ? doorRow.value.trim()
        : null;
  }

  // Generate the guide_token here (no DB default exists) so the host
  // can share the personal guide URL immediately after creation.
  const guide_token = (() => {
    const arr = new Uint8Array(12);
    crypto.getRandomValues(arr);
    return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  })();

  const { data: inserted, error: insertError } = await supabase
    .from('bookings')
    .insert({
      guest_name,
      guide_token,
      guest_email: guest_email || '',
      guest_phone: guest_phone || null,
      guest_country: typeof body.country === 'string' && body.country.trim()
        ? body.country.trim().toUpperCase()
        : null,
      checkin_date,
      checkout_date,
      num_guests,
      num_nights,
      price_per_night,
      cleaning_fee: 0,
      total_price,
      status: 'confirmed',
      payment_status: 'paid',
      // Preserve the iCal origin when this row is enriching an external
      // booking — the calendar in admin shows "booking" / "airbnb"
      // instead of "manual", which matches reality (Booking.com still
      // owns the payment, channel, and cancellation flow).
      // Normalize "<channel>_ical" → "<channel>" so the rendering matches
      // the synthetic external rows in `fetchBookings` (which use
      // sourceLabel = 'booking' / 'airbnb' / 'vrbo').
      source: isEnrichingExternal
        ? (body.link_external!.external_source as string).replace(/_ical$/, '')
        : 'manual',
      language: ['pt', 'en', 'es', 'de', 'fr'].includes((body.language || '').toLowerCase())
        ? (body.language || '').toLowerCase()
        : 'pt',
      // Chosen by a person (admin form, assistant) — the automatic guide
      // waits for this; ficha created by a cron without one → asks Bruno.
      language_set: ['pt', 'en', 'es', 'de', 'fr'].includes((body.language || '').toLowerCase()),
      message: messageBlob || null,
      reference,
      door_code: doorSnapshot,
      is_test: body.is_test === true,
      // B2B invoice details (optional) — captured from the booking detail
      // modal / quick-create form. Stored as JSONB so we can add fields
      // later without a migration. Empty objects are normalized to NULL
      // upstream so the "facturas pendentes" partial index stays tight.
      invoice_details: body.invoice_details && Object.keys(body.invoice_details).some(
        (k) => typeof (body.invoice_details as Record<string, unknown>)[k] === 'string'
          && ((body.invoice_details as Record<string, string>)[k] || '').trim().length > 0,
      ) ? body.invoice_details : null,
    })
    .select('id, guide_token, language')
    .single();

  if (insertError || !inserted) {
    return respond(
      { error: insertError?.message || 'Failed to create booking' },
      { status: 500 }
    );
  }

  const bookingId = inserted.id as string;

  // Block dates for the stay. Skipped when enriching an external
  // booking — the iCal sync already inserted those rows and we'd just
  // duplicate them (or fail a unique constraint).
  if (!isEnrichingExternal) {
    const occupied = datesInRange(checkin_date, checkout_date);
    const blockedRows = occupied.map((date) => ({
      date,
      source: 'website',
      note: `Reserva manual: ${guest_name}`,
    }));
    if (blockedRows.length > 0) {
      await supabase.from('blocked_dates').insert(blockedRows);
    }
  }

  // Fetch base cleaning fee for snapshots.
  const { data: feeRow } = await supabase
    .from('settings')
    .select('value')
    .eq('key', 'cleaning_base_fee')
    .maybeSingle();
  const baseFee = Number(feeRow?.value ?? 50) || 50;

  // Cleaning task at check-out (guests leave by 11h, cleaner has the
  // 11h-16h window before new arrivals — villa stays ready, no wait).
  //
  // When enriching an external iCal entry, the cleaning_task ALREADY
  // exists (created by iCal sync with guest_name="CLOSED - Not avail..."
  // / "Reserved"). Inserting a second row here produced duplicate
  // entries on /admin/cleaning ("ANGEL" + "CLOSED" on the same day).
  // Instead, UPDATE the existing iCal cleaning_task with the proper
  // guest_name + booking_id, and let the link block below finish wiring.
  //
  // Booking.com exports one event per run of closed nights, not per
  // reservation: two guests back to back (Celia 6-8 Dec + Chen 8-9 Dec
  // 2026) arrive as a single 6-9 Dec block with one cleaning on the 9th.
  // The host splits it by creating each guest against the same ref. Only
  // the guest who leaves on the block's last day adopts the iCal task;
  // the others get a task of their own, owned by the booking and
  // therefore out of the sync's reach.
  let adoptsExternalTask = false;
  if (isEnrichingExternal) {
    const { data: externalTask } = await supabase
      .from('cleaning_tasks')
      .select('cleaning_date')
      .eq('external_source', body.link_external!.external_source!)
      .eq('external_ref', body.link_external!.external_ref!)
      .maybeSingle();
    adoptsExternalTask = !externalTask || externalTask.cleaning_date === checkout_date;
  }

  const isTest = body.is_test === true;
  if (isTest) {
    // A test stay has no cleaning: nothing reaches Leonor's lists.
  } else if (isEnrichingExternal && adoptsExternalTask) {
    await supabase
      .from('cleaning_tasks')
      .update({
        booking_id: bookingId,
        guest_name,
        num_guests,
        checkin_date,
        cleaning_fee_snapshot: baseFee,
      })
      .eq('external_source', body.link_external!.external_source!)
      .eq('external_ref', body.link_external!.external_ref!);
  } else {
    await supabase.from('cleaning_tasks').insert({
      booking_id: bookingId,
      cleaning_date: checkout_date,
      checkin_date,
      stay_checkout_date: checkout_date,
      guest_name,
      num_guests,
      cleaning_fee_snapshot: baseFee,
      laundry_fee_snapshot: 0,
      rooms_with_laundry: 0,
    });
  }

  // Additional mid-stay cleanings (not linked via booking_id because of
  // the unique partial index — rely on admin to not duplicate).
  const validMidStays = mid_stay_dates
    .filter((d) => d > checkin_date && d < checkout_date)
    .map((d) => ({
      cleaning_date: d,
      checkin_date: d,
      stay_checkout_date: d,
      guest_name: `${guest_name} (limpeza intermédia)`,
      num_guests,
      cleaning_fee_snapshot: baseFee,
      laundry_fee_snapshot: 0,
      rooms_with_laundry: 0,
      notes: `Ref: ${reference}`,
    }));

  if (validMidStays.length > 0 && !isTest) {
    await supabase.from('cleaning_tasks').insert(validMidStays);
  }

  // Optional: link an external iCal entry to this fresh booking in the
  // same request so the admin doesn't have to do it as a second step.
  const linkExt = body.link_external as
    | { external_source?: string; external_ref?: string }
    | undefined;
  if (
    adoptsExternalTask &&
    linkExt &&
    (linkExt.external_source === 'airbnb_ical' ||
      linkExt.external_source === 'booking_ical' ||
      linkExt.external_source === 'vrbo_ical') &&
    typeof linkExt.external_ref === 'string' &&
    linkExt.external_ref.length > 0
  ) {
    // Never link a task to the booking that already owns it. Grouped
    // rows are hidden on the assumption the parent holds the clean — if
    // the parent is the row itself, the cleaning vanishes from the
    // ledger and from the cleaner's message. A DB constraint blocks it
    // too; this keeps the request from failing outright.
    await supabase
      .from('cleaning_tasks')
      .update({ linked_to_booking_id: bookingId })
      .eq('external_source', linkExt.external_source)
      .eq('external_ref', linkExt.external_ref)
      .or(`booking_id.is.null,booking_id.neq.${bookingId}`);

    // Refresh the existing "Nova reserva Booking — CLOSED - Not available"
    // notification with the real guest name and dates instead of creating
    // a second entry. We match by checkout_date + booking_external type
    // (one stay per night → no false positives in this single-property
    // setup). Keep `read_at` untouched so it stays unread if the host
    // hadn't seen it yet.
    const srcLabel =
      linkExt.external_source === 'airbnb_ical'
        ? 'Airbnb'
        : linkExt.external_source === 'vrbo_ical'
          ? 'VRBO'
          : 'Booking';
    await supabase
      .from('notifications')
      .update({
        title: `Reserva ${srcLabel} — ${guest_name}`,
        body: `Check-in ${checkin_date} · check-out ${checkout_date}`,
      })
      .eq('type', 'booking_external')
      .like('body', `%${checkin_date}%`);
  }

  // Send confirmation email if the guest has one. Fire-and-forget so a
  // Resend hiccup doesn't fail the whole booking create.
  if (guest_email) {
    sendBookingConfirmationEmail({
      reference,
      guest_name,
      guest_email,
      checkin_date,
      checkout_date,
      num_nights,
      num_guests,
      total_price,
      language:
        ['pt', 'en', 'es', 'de', 'fr'].includes((body.language || '').toLowerCase())
          ? (body.language || '').toLowerCase()
          : 'pt',
    }).catch((e) => console.error('[manual-booking] confirmation email failed:', e));
  }

  return respond({
    ok: true,
    booking_id: bookingId,
    reference,
    mid_stays_created: isTest ? 0 : validMidStays.length,
    guide_token: (inserted as { guide_token?: string | null }).guide_token || null,
    language: (inserted as { language?: string | null }).language || 'pt',
    guest_name,
    guest_email: guest_email || null,
    guest_phone: guest_phone || null,
    checkin_date,
    checkout_date,
  });
}
