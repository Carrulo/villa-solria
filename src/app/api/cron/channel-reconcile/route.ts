import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase-server';
import { splitBlocks, type ChannelReservation, type FeedBlock } from '@/lib/channel-split';
import { lisbonToday } from '@/lib/cleaning-schedule';
import { formatPtDate } from '@/lib/cleaning-message';
import { sendTelegramNotification } from '@/lib/telegram';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Turns what the Booking emails say (channel_reservations, filled by the
 * reader on the Mac mini) into bookings rows:
 *
 * 1. Split: a feed block with a guest arriving strictly inside it is cut
 *    into one booking per guest, exactly as the admin's manual split does,
 *    so the turnover cleaning exists and the cleaner hears about it.
 * 2. Names: a booking created from a block gets the guest's name and head
 *    count once a guest message brings them.
 * 3. Cancellations: a cancelled reservation cancels its booking row only
 *    when the Booking feed no longer closes those nights. If the feed still
 *    does, nothing changes and the owner is told — the email alone is never
 *    enough to free nights or drop a cleaning.
 *
 * The iCal feed stays the authority on which nights are closed. `?dry=1`
 * returns the plan without writing. Called every 10 min by pg_cron
 * (migration 033), guarded by CRON_SECRET.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const dry = new URL(request.url).searchParams.get('dry') === '1';
  const supabase = createServerClient();
  const today = lisbonToday();
  const plan: string[] = [];
  const notes: string[] = [];

  const [{ data: resRows }, { data: taskRows }, { data: bookingRows }, { data: feedNights }, { data: feeRow }] =
    await Promise.all([
      supabase.from('channel_reservations').select('*').eq('source', 'booking'),
      supabase
        .from('cleaning_tasks')
        .select('external_ref, checkin_date, stay_checkout_date, booking_id, linked_to_booking_id, linked_to_external_ref')
        .eq('external_source', 'booking_ical')
        .gte('stay_checkout_date', today),
      supabase
        .from('bookings')
        .select('id, guest_name, num_guests, checkin_date, checkout_date, status, channel_ref, reference')
        .eq('source', 'booking'),
      supabase.from('blocked_dates').select('date').eq('source', 'booking_ical').gte('date', today),
      supabase.from('settings').select('value').eq('key', 'cleaning_base_fee').maybeSingle(),
    ]);

  const reservations = (resRows || []) as (ChannelReservation & { updated_at: string })[];
  const bookings = (bookingRows || []) as Array<{
    id: string; guest_name: string; num_guests: number; checkin_date: string; checkout_date: string;
    status: string; channel_ref: string | null; reference: string;
  }>;
  const byRef = new Map(bookings.filter((b) => b.channel_ref).map((b) => [b.channel_ref as string, b]));
  const baseFee = Number(feeRow?.value ?? 50) || 50;

  // --- 1. Split blocks ----------------------------------------------------
  const blocks: FeedBlock[] = (taskRows || [])
    .filter((t) => t.external_ref && !t.booking_id && !t.linked_to_booking_id && !t.linked_to_external_ref && t.checkin_date)
    .map((t) => ({ external_ref: t.external_ref as string, checkin: t.checkin_date as string, checkout: t.stay_checkout_date as string }));

  for (const split of splitBlocks(blocks, reservations)) {
    // A reservation that already owns a booking row means a human (or an
    // earlier run) is mid-way through this block; leave it to them.
    if (split.pieces.some((p) => p.reservation && byRef.has(p.reservation.channel_ref))) {
      notes.push(`Bloco ${split.block.checkin}→${split.block.checkout} já tem reservas associadas — não mexi.`);
      continue;
    }
    const desc = split.pieces
      .map((p) => `${p.reservation?.guest_name || 'hóspede Booking'} ${formatPtDate(p.checkin)}→${formatPtDate(p.checkout)}`)
      .join(' · ');
    plan.push(`✂️ Separar bloco ${formatPtDate(split.block.checkin)}→${formatPtDate(split.block.checkout)}: ${desc}`);
    if (dry) continue;

    for (const piece of split.pieces) {
      const r = piece.reservation;
      const name = r?.guest_name || `Hóspede Booking${r ? ` ${r.channel_ref}` : ''}`;
      const nights = Math.round((Date.parse(piece.checkout) - Date.parse(piece.checkin)) / 86400000);
      const { data: ref } = await supabase.rpc('next_manual_reference');
      const reference = (ref as string | null) || `VS-M-${new Date().getUTCFullYear()}-A${Date.now() % 100000}`;
      const { data: inserted, error } = await supabase
        .from('bookings')
        .insert({
          guest_name: name,
          guide_token: crypto.randomUUID().replace(/-/g, '').slice(0, 24),
          guest_email: '',
          checkin_date: piece.checkin,
          checkout_date: piece.checkout,
          num_guests: r?.num_guests || 1,
          num_nights: nights,
          price_per_night: 0,
          cleaning_fee: 0,
          total_price: 0,
          status: 'confirmed',
          payment_status: 'paid',
          source: 'booking',
          language: 'en',
          reference,
          channel_ref: r?.channel_ref ?? null,
          message: 'Criada automaticamente a partir dos emails do Booking (bloco separado).',
        })
        .select('id')
        .single();
      if (error || !inserted) {
        notes.push(`Falhou criar ${name} ${piece.checkin}: ${error?.message}`);
        break;
      }
      if (piece.adoptsFeedTask) {
        await supabase
          .from('cleaning_tasks')
          .update({ booking_id: inserted.id, guest_name: name, num_guests: r?.num_guests ?? null, checkin_date: piece.checkin, cleaning_fee_snapshot: baseFee })
          .eq('external_source', 'booking_ical')
          .eq('external_ref', split.block.external_ref);
      } else {
        await supabase.from('cleaning_tasks').insert({
          booking_id: inserted.id,
          cleaning_date: piece.checkout,
          checkin_date: piece.checkin,
          stay_checkout_date: piece.checkout,
          guest_name: name,
          num_guests: r?.num_guests ?? null,
          cleaning_fee_snapshot: baseFee,
          laundry_fee_snapshot: 0,
          rooms_with_laundry: 0,
        });
      }
    }
  }

  // --- 2. Names and head counts for rows created from a block -------------
  for (const r of reservations) {
    const b = byRef.get(r.channel_ref);
    if (!b || b.status !== 'confirmed' || !r.guest_name) continue;
    if (!b.guest_name.startsWith('Hóspede Booking')) continue;
    plan.push(`🪪 ${b.reference}: nome ${r.guest_name}${r.num_guests ? `, ${r.num_guests} pessoas` : ''}`);
    if (dry) continue;
    await supabase.from('bookings').update({ guest_name: r.guest_name, ...(r.num_guests ? { num_guests: r.num_guests } : {}) }).eq('id', b.id);
    await supabase.from('cleaning_tasks').update({ guest_name: r.guest_name, ...(r.num_guests ? { num_guests: r.num_guests } : {}) }).eq('booking_id', b.id);
  }

  // --- 3. Cancellations -----------------------------------------------------
  const closed = new Set((feedNights || []).map((n: { date: string }) => n.date));
  for (const r of reservations) {
    if (r.status !== 'cancelled') continue;
    const b = byRef.get(r.channel_ref);
    if (!b || b.status !== 'confirmed' || b.checkout_date < today) continue;
    const nights: string[] = [];
    for (let d = new Date(`${b.checkin_date}T00:00:00Z`); d < new Date(`${b.checkout_date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
      nights.push(d.toISOString().slice(0, 10));
    }
    const stillClosed = nights.filter((n) => n >= today && closed.has(n));
    const when = `${formatPtDate(b.checkin_date)}→${formatPtDate(b.checkout_date)}`;
    if (stillClosed.length > 0) {
      plan.push(`⚠️ ${b.guest_name} ${when}: email diz cancelada mas o calendário do Booking ainda fecha ${stillClosed.length} noite(s) — não mexi`);
      continue;
    }
    plan.push(`❌ Cancelar ${b.guest_name} ${when} (${b.reference}, Booking ${r.channel_ref})`);
    if (dry) continue;
    await supabase.from('bookings').update({ status: 'cancelled' }).eq('id', b.id);
    // Its own cleaning goes; one it adopted from the feed goes back to the
    // feed, which deletes it on the next sync if the nights are gone.
    await supabase
      .from('cleaning_tasks')
      .delete()
      .eq('booking_id', b.id)
      .is('external_ref', null)
      .eq('cleaning_paid', false)
      .eq('cleaning_done', false);
    await supabase
      .from('cleaning_tasks')
      .update({ booking_id: null, guest_name: 'CLOSED - Not available' })
      .eq('booking_id', b.id)
      .not('external_ref', 'is', null);
  }

  if (!dry && plan.length > 0) {
    await sendTelegramNotification(`📬 Emails do Booking — alterações feitas\n\n${plan.join('\n')}`);
  }
  return NextResponse.json({ ok: true, dry, plan, notes });
}
