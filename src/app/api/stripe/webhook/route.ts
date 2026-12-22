import { NextRequest, NextResponse } from 'next/server';
import { getStripeFromSettings } from '@/lib/stripe';
import { createServerClient } from '@/lib/supabase-server';
import { generateBookingReference, sendBookingConfirmationEmail, sendAbandonmentEmail, sendOwnerBookingEmail } from '@/lib/email';
import { sendTelegramNotification, buildNewBookingMessage, buildCancellationMessage } from '@/lib/telegram';
import { sendMetaEvent, eventIdFor } from '@/lib/meta-capi';
import Stripe from 'stripe';
import { midStayCleaningDates } from '@/lib/mid-stay';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 30; // Allow up to 30s for email + telegram

// Stripe sends raw body — we must NOT parse it as JSON
export async function POST(request: NextRequest) {
  try {
    const body = await request.text();
    const sig = request.headers.get('stripe-signature');

    if (!sig) {
      return NextResponse.json({ error: 'Missing signature' }, { status: 400 });
    }

    const stripeClient = await getStripeFromSettings();

    // Read webhook secret from settings or env
    const supabaseInit = createServerClient();
    const { data: whData } = await supabaseInit
      .from('settings')
      .select('value')
      .eq('key', 'stripe_webhook_secret')
      .single();
    const webhookSecret = (whData?.value as string) || process.env.STRIPE_WEBHOOK_SECRET!;

    let event: Stripe.Event;
    try {
      event = stripeClient.webhooks.constructEvent(body, sig, webhookSecret);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown';
      console.error('Webhook signature verification failed:', message);
      return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
    }

    const supabase = createServerClient();

    // ──────────────────────────────────────────────────────────────────
    // Helpers
    // ──────────────────────────────────────────────────────────────────

    /** Block calendar dates for a booking. Idempotent at insert level. */
    const blockBookingDates = async (booking: { id: string; checkin_date: string; checkout_date: string; guest_name?: string | null }) => {
      const dates: { date: string; source: string; note: string }[] = [];
      const cur = new Date(booking.checkin_date);
      const end = new Date(booking.checkout_date);
      while (cur < end) {
        dates.push({
          date: cur.toISOString().slice(0, 10),
          source: 'website',
          note: `Reserva: ${booking.guest_name || 'Website'}`,
        });
        cur.setUTCDate(cur.getUTCDate() + 1);
      }
      if (dates.length > 0) {
        await supabase.from('blocked_dates').insert(dates);
      }
    };

    /** Release calendar dates for a booking (Multibanco voucher expired/failed). */
    const unblockBookingDates = async (booking: { checkin_date: string; checkout_date: string }) => {
      const cur = new Date(booking.checkin_date);
      const end = new Date(booking.checkout_date);
      const datesToDelete: string[] = [];
      while (cur < end) {
        datesToDelete.push(cur.toISOString().slice(0, 10));
        cur.setUTCDate(cur.getUTCDate() + 1);
      }
      if (datesToDelete.length > 0) {
        await supabase
          .from('blocked_dates')
          .delete()
          .eq('source', 'website')
          .in('date', datesToDelete);
      }
    };

    /** Run full booking fulfillment: reference, dates, cleaning task, email + telegram. */
    const fulfillBooking = async (session: Stripe.Checkout.Session, bookingId: string) => {
      // Stripe retries a webhook it thinks failed (slow handler, timeout),
      // so the same completion can arrive twice. Only the call that flips
      // payment_status to 'paid' carries on; a replay used to mint a new
      // reference and resend the confirmation email and Purchase event.
      const { data: claimed, error: updateError } = await supabase
        .from('bookings')
        .update({
          status: 'confirmed',
          payment_status: 'paid',
          stripe_session_id: session.id,
          stripe_payment_intent:
            typeof session.payment_intent === 'string'
              ? session.payment_intent
              : session.payment_intent?.id || null,
        })
        .eq('id', bookingId)
        .neq('payment_status', 'paid')
        .select('id');

      if (!updateError && (!claimed || claimed.length === 0)) {
        console.log(`Booking ${bookingId} already fulfilled — duplicate webhook ignored`);
        return;
      }

      if (updateError) {
        // 23P01 = the no-overlap exclusion constraint fired: another
        // booking was confirmed for these nights while this guest paid.
        // The money is already taken, so this needs a human — shout.
        if (updateError.code === '23P01') {
          console.error(`DOUBLE BOOKING BLOCKED for ${bookingId} — payment taken, dates already sold`);
          try {
            await sendTelegramNotification(
              `🚨 *Pagamento recebido para datas já vendidas*\n\n` +
                `Reserva \`${bookingId}\` foi paga mas as noites já estavam confirmadas para outra pessoa. ` +
                `A base de dados recusou a confirmação.\n\n` +
                `*É preciso reembolsar e contactar o hóspede.*`,
            );
          } catch (notifyErr) {
            console.error('Failed to send double-booking alert:', notifyErr);
          }
          return;
        }
        console.error('Failed to update booking after payment:', updateError);
        return;
      }
      console.log(`Booking ${bookingId} confirmed + paid`);

      // Generate booking reference
      let reference: string;
      try {
        reference = await generateBookingReference();
        const { error: refError } = await supabase
          .from('bookings')
          .update({ reference })
          .eq('id', bookingId);

        if (refError) {
          console.warn('Could not save reference (column may not exist):', refError.message);
          reference = bookingId.slice(0, 8).toUpperCase();
        }
      } catch {
        reference = bookingId.slice(0, 8).toUpperCase();
      }

      // Fetch full booking data
      const { data: booking } = await supabase
        .from('bookings')
        .select('*')
        .eq('id', bookingId)
        .single();

      if (!booking) return;

      // Block dates (no-op if already blocked from Multibanco hold)
      await blockBookingDates(booking);

      // Create cleaning task — snapshot current base fee
      try {
        const { data: feeRow } = await supabase
          .from('settings')
          .select('value')
          .eq('key', 'cleaning_base_fee')
          .maybeSingle();
        const baseFee = Number(feeRow?.value ?? 50) || 50;

        await supabase.from('cleaning_tasks').upsert(
          {
            booking_id: bookingId,
            cleaning_date: booking.checkout_date,
            checkin_date: booking.checkin_date,
            stay_checkout_date: booking.checkout_date,
            guest_name: booking.guest_name || null,
            num_guests: booking.num_guests ?? null,
            cleaning_fee_snapshot: baseFee,
            laundry_fee_snapshot: 0,
            rooms_with_laundry: 0,
          },
          { onConflict: 'booking_id' }
        );
      } catch (err) {
        console.error('Failed to create cleaning_task for booking:', err);
      }

      // Weekly cleanings the guest paid for. Same shape the admin's manual
      // route uses for mid-stay cleanings: no booking_id (that column is
      // unique to the exit cleaning), the stay named in guest_name and the
      // reference in notes. Safe from webhook retries — fulfillBooking only
      // gets this far once per booking.
      if (Number(booking.mid_stay_cleanings) > 0) {
        try {
          const { data: feeRow } = await supabase
            .from('settings')
            .select('value')
            .eq('key', 'cleaning_base_fee')
            .maybeSingle();
          const baseFee = Number(feeRow?.value ?? 50) || 50;
          // The weeks the guest picked; older bookings only stored a count.
          const dates: string[] =
            Array.isArray(booking.mid_stay_dates) && booking.mid_stay_dates.length > 0
              ? booking.mid_stay_dates
              : midStayCleaningDates(booking.checkin_date, booking.checkout_date, Number(booking.mid_stay_cleanings));
          if (dates.length > 0) {
            await supabase.from('cleaning_tasks').insert(
              dates.map((d) => ({
                cleaning_date: d,
                checkin_date: d,
                stay_checkout_date: d,
                kind: 'midstay',
                guest_name: `${booking.guest_name || 'Hóspede'} (limpeza intermédia)`,
                num_guests: booking.num_guests ?? null,
                cleaning_fee_snapshot: baseFee,
                laundry_fee_snapshot: 0,
                rooms_with_laundry: 0,
                notes: `Ref: ${reference}`,
              }))
            );
          }
        } catch (err) {
          console.error('Failed to create mid-stay cleaning tasks:', err);
        }
      }

      // Email + Telegram in parallel
      const emailData = {
        reference,
        guest_name: booking.guest_name || '',
        guest_email: booking.guest_email || '',
        checkin_date: booking.checkin_date,
        checkout_date: booking.checkout_date,
        num_nights: booking.num_nights || 1,
        num_guests: booking.num_guests || 1,
        total_price: booking.total_price || 0,
        language: booking.language || 'pt',
        stripe_receipt_url: null as string | null,
      };

      const telegramData = {
        reference,
        guest_name: booking.guest_name || '',
        guest_email: booking.guest_email || '',
        guest_phone: booking.guest_phone,
        checkin_date: booking.checkin_date,
        checkout_date: booking.checkout_date,
        num_nights: booking.num_nights || 1,
        num_guests: booking.num_guests || 1,
        total_price: booking.total_price || 0,
        mid_stay_cleanings: Number(booking.mid_stay_cleanings) || 0,
        has_pet: !!booking.has_pet,
        pet_fee: Number(booking.pet_fee) || 0,
        pet_deposit: Number(booking.pet_deposit) || 0,
      };

      // Meta CAPI Purchase — server-side, dedup with browser via deterministic event_id.
      // Stripe webhook never has access to the original visitor's IP / UA / fbp cookies,
      // so the match quality relies mainly on hashed email + value. Browser-side fires
      // the same event_id from /booking/success so duplicates are merged within 7 days.
      const [firstName, ...rest] = (booking.guest_name || '').trim().split(/\s+/);
      const lastName = rest.join(' ') || null;

      const capiPromise = sendMetaEvent(
        'Purchase',
        {
          email: booking.guest_email || null,
          phone: booking.guest_phone || null,
          firstName: firstName || null,
          lastName,
          country: booking.guest_country || 'pt',
        },
        {
          currency: 'EUR',
          // The pet deposit is handed back after the stay — not revenue.
          value: (Number(booking.total_price) || 0) - (Number(booking.pet_deposit) || 0),
          contentName: 'Villa Solria Booking',
          contentCategory: 'vacation_rental',
          contentIds: [bookingId],
          numItems: 1,
          extra: {
            order_id: reference,
            num_nights: booking.num_nights ?? undefined,
            checkin_date: booking.checkin_date,
            checkout_date: booking.checkout_date,
          },
        },
        {
          eventId: eventIdFor.purchase(bookingId),
          eventSourceUrl: `https://villasolria.com/${booking.language || 'pt'}/booking/success`,
          actionSource: 'website',
        },
      ).catch((e) => {
        console.error('Meta CAPI Purchase failed:', e);
        return false;
      });

      await Promise.allSettled([
        sendBookingConfirmationEmail(emailData).catch((e) =>
          console.error('Email failed:', e)
        ),
        sendTelegramNotification(buildNewBookingMessage(telegramData)).catch((e) =>
          console.error('Telegram failed:', e)
        ),
        // Same news by email, so a failed Telegram is not a missed booking.
        sendOwnerBookingEmail({ ...telegramData, language: booking.language }).catch((e) =>
          console.error('Owner email failed:', e)
        ),
        capiPromise,
      ]);
    };

    // ──────────────────────────────────────────────────────────────────
    // Event handlers
    // ──────────────────────────────────────────────────────────────────

    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        const bookingId = session.metadata?.booking_id;

        if (!bookingId) {
          console.warn('checkout.session.completed without booking_id metadata');
          break;
        }

        // For card / MB Way: payment_status === 'paid' on completion → fulfill now.
        // For Multibanco: payment_status === 'unpaid' → voucher generated, await
        // checkout.session.async_payment_succeeded (or _failed) before fulfilling.
        if (session.payment_status === 'paid') {
          await fulfillBooking(session, bookingId);
        } else {
          // Multibanco hold: mark pending_payment, block dates immediately to
          // prevent overselling while customer pays at ATM (up to 3 days).
          const { data: booking } = await supabase
            .from('bookings')
            .update({
              status: 'pending_payment',
              payment_status: 'pending',
              stripe_session_id: session.id,
              stripe_payment_intent:
                typeof session.payment_intent === 'string'
                  ? session.payment_intent
                  : session.payment_intent?.id || null,
            })
            .eq('id', bookingId)
            .select('id, checkin_date, checkout_date, guest_name')
            .single();

          if (booking) {
            await blockBookingDates(booking);
            console.log(`Booking ${bookingId} pending Multibanco payment — dates held`);
          }
        }
        break;
      }

      case 'checkout.session.async_payment_succeeded': {
        const session = event.data.object as Stripe.Checkout.Session;
        const bookingId = session.metadata?.booking_id;
        if (!bookingId) break;
        // Multibanco voucher paid at ATM — finalize the booking.
        await fulfillBooking(session, bookingId);
        break;
      }

      case 'checkout.session.async_payment_failed': {
        const session = event.data.object as Stripe.Checkout.Session;
        const bookingId = session.metadata?.booking_id;
        if (!bookingId) break;

        // Multibanco voucher expired without payment — release the hold.
        const { data: booking } = await supabase
          .from('bookings')
          .select('id, checkin_date, checkout_date')
          .eq('id', bookingId)
          .single();

        await supabase
          .from('bookings')
          .update({ status: 'cancelled', payment_status: 'failed' })
          .eq('id', bookingId);

        if (booking) {
          await unblockBookingDates(booking);
        }
        console.log(`Booking ${bookingId} Multibanco payment failed — dates released`);
        break;
      }

      case 'checkout.session.expired': {
        const session = event.data.object as Stripe.Checkout.Session;
        const bookingId = session.metadata?.booking_id;

        if (bookingId) {
          // Fetch booking details before cancelling — needed for abandonment email
          // The checkout hold moved the booking to 'pending_payment', so
          // matching only 'pending' here would leave the dates held forever.
          //
          // Only the session that currently holds the booking may release
          // it. A guest who reopens checkout gets a new session; the old
          // one expiring must not cancel the booking under the new one.
          const { data: expiredBooking } = await supabase
            .from('bookings')
            .select('*')
            .eq('id', bookingId)
            .eq('stripe_session_id', session.id)
            .in('status', ['pending', 'pending_payment'])
            .maybeSingle();

          // Send abandonment email (non-blocking — cancellation proceeds regardless)
          if (expiredBooking?.guest_email) {
            try {
              await sendAbandonmentEmail({
                guest_name: expiredBooking.guest_name || '',
                guest_email: expiredBooking.guest_email,
                checkin_date: expiredBooking.checkin_date,
                checkout_date: expiredBooking.checkout_date,
                num_nights: expiredBooking.num_nights || 1,
                total_price: expiredBooking.total_price || 0,
                language: expiredBooking.language || 'pt',
              });
            } catch (emailErr) {
              console.error('Failed to send abandonment email:', emailErr);
            }
          }

          // Cancel the pending booking since payment expired
          if (expiredBooking) {
            await supabase
              .from('bookings')
              .update({ status: 'cancelled' })
              .eq('id', bookingId)
              .eq('stripe_session_id', session.id)
              .in('status', ['pending', 'pending_payment']);
          }

          console.log(`Booking ${bookingId} cancelled (session expired)`);

          // Telegram notification
          if (expiredBooking) {
            try {
              await sendTelegramNotification(buildCancellationMessage({
                reference: expiredBooking.reference || bookingId.slice(0, 8).toUpperCase(),
                guest_name: expiredBooking.guest_name || '',
                checkin_date: expiredBooking.checkin_date,
                checkout_date: expiredBooking.checkout_date,
                total_price: expiredBooking.total_price || 0,
              }));
            } catch {
              // non-critical
            }
          }
        }
        break;
      }

      default:
        // Ignore other events
        break;
    }

    return NextResponse.json({ received: true });
  } catch (err) {
    console.error('Webhook error:', err);
    return NextResponse.json({ error: 'Webhook handler failed' }, { status: 500 });
  }
}
