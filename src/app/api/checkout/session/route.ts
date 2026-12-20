import { NextRequest, NextResponse } from 'next/server';
import { getStripeFromSettings } from '@/lib/stripe';
import { createServerClient } from '@/lib/supabase-server';
import { sendMetaEvent, eventIdFor, extractClientContext } from '@/lib/meta-capi';
import { cleanAttribution } from '@/lib/attribution';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/* ------------------------------------------------------------------ */
/*  i18n translation map for Stripe line items                        */
/* ------------------------------------------------------------------ */

type SupportedLocale = 'pt' | 'en' | 'es' | 'de';

const t: Record<SupportedLocale, {
  accommodation: string;
  nights: (n: number) => string;
  cleaningFee: string;
  midStayCleaning: (n: number) => string;
  petFee: string;
  petDeposit: string;
  depositNote: (pct: number) => string;
}> = {
  pt: {
    accommodation: 'Villa Solria — Estadia',
    nights: (n) => `${n} noite${n > 1 ? 's' : ''}`,
    cleaningFee: 'Taxa de limpeza',
    midStayCleaning: (n) => `Limpeza semanal (${n}×)`,
    petFee: 'Taxa de animal de estimação',
    petDeposit: 'Caução de danos (reembolsável)',
    depositNote: (pct) => `(${pct}% depósito — restante na chegada)`,
  },
  en: {
    accommodation: 'Villa Solria — Accommodation',
    nights: (n) => `${n} night${n > 1 ? 's' : ''}`,
    cleaningFee: 'Cleaning fee',
    midStayCleaning: (n) => `Weekly cleaning (${n}×)`,
    petFee: 'Pet fee',
    petDeposit: 'Damage deposit (refundable)',
    depositNote: (pct) => `(${pct}% deposit — remainder due on arrival)`,
  },
  es: {
    accommodation: 'Villa Solria — Estancia',
    nights: (n) => `${n} noche${n > 1 ? 's' : ''}`,
    cleaningFee: 'Tasa de limpieza',
    midStayCleaning: (n) => `Limpieza semanal (${n}×)`,
    petFee: 'Tasa por mascota',
    petDeposit: 'Fianza por daños (reembolsable)',
    depositNote: (pct) => `(${pct}% depósito — resto a la llegada)`,
  },
  de: {
    accommodation: 'Villa Solria — Unterkunft',
    nights: (n) => `${n} ${n > 1 ? 'Nächte' : 'Nacht'}`,
    cleaningFee: 'Reinigungsgebühr',
    midStayCleaning: (n) => `Wöchentliche Reinigung (${n}×)`,
    petFee: 'Haustiergebühr',
    petDeposit: 'Schadenskaution (erstattbar)',
    depositNote: (pct) => `(${pct}% Anzahlung — Rest bei Anreise)`,
  },
};

function resolveLocale(raw: string): SupportedLocale {
  const key = raw?.toLowerCase() as SupportedLocale;
  return key in t ? key : 'en';
}

/* ------------------------------------------------------------------ */
/*  GET handler — retrieve session details for conversion tracking    */
/* ------------------------------------------------------------------ */

export async function GET(request: NextRequest) {
  try {
    const sessionId = request.nextUrl.searchParams.get('session_id');
    if (!sessionId) {
      return NextResponse.json({ error: 'Missing session_id' }, { status: 400 });
    }

    const stripe = await getStripeFromSettings();
    const session = await stripe.checkout.sessions.retrieve(sessionId);

    const paymentIntentId = typeof session.payment_intent === 'string'
      ? session.payment_intent
      : session.payment_intent?.id ?? null;

    // Fetch booking details from Supabase if booking_id exists in metadata
    let booking = null;
    let receiptUrl: string | null = null;
    const bookingId = session.metadata?.booking_id;

    if (bookingId) {
      const supabase = createServerClient();
      const { data } = await supabase
        .from('bookings')
        .select('*')
        .eq('id', bookingId)
        .single();

      if (data) {
        booking = {
          id: data.id,
          reference: data.reference || data.id.slice(0, 8).toUpperCase(),
          guest_name: data.guest_name,
          checkin_date: data.checkin_date,
          checkout_date: data.checkout_date,
          num_nights: data.num_nights,
          num_guests: data.num_guests,
          total_price: data.total_price,
          status: data.status,
          payment_status: data.payment_status,
        };
      }
    }

    // Try to get Stripe receipt URL
    if (paymentIntentId) {
      try {
        const pi = await stripe.paymentIntents.retrieve(paymentIntentId);
        const chargeId =
          typeof pi.latest_charge === 'string'
            ? pi.latest_charge
            : (pi.latest_charge as { id?: string })?.id;
        if (chargeId) {
          const charge = await stripe.charges.retrieve(chargeId);
          receiptUrl = charge.receipt_url || null;
        }
      } catch {
        // Non-critical
      }
    }

    return NextResponse.json({
      amount_total: session.amount_total,
      currency: session.currency,
      payment_intent: paymentIntentId,
      booking,
      receipt_url: receiptUrl,
    });
  } catch (err) {
    console.error('Checkout session GET error:', err);
    return NextResponse.json({ error: 'Failed to retrieve session' }, { status: 500 });
  }
}

/* ------------------------------------------------------------------ */
/*  POST handler                                                      */
/* ------------------------------------------------------------------ */

export async function POST(request: NextRequest) {
  try {
    const stripe = await getStripeFromSettings();

    const body = await request.json();
    const { bookingId, locale: rawLocale = 'pt' } = body;
    const attribution = cleanAttribution(body.attribution);

    if (!bookingId) {
      return NextResponse.json({ error: 'Missing bookingId' }, { status: 400 });
    }

    const locale = resolveLocale(rawLocale);
    const i18n = t[locale];

    const supabase = createServerClient();

    // ---- Fetch settings (deposit_percent, session_timeout_min) ----
    const { data: settingsRows } = await supabase
      .from('settings')
      .select('key, value')
      .in('key', ['deposit_percent', 'session_timeout_min']);

    const settingsMap: Record<string, string> = {};
    for (const row of settingsRows ?? []) {
      settingsMap[row.key] = row.value;
    }

    const depositPercent = Math.max(
      0,
      Math.min(100, Number(settingsMap['deposit_percent']) || 100),
    );
    const sessionTimeoutMin = Math.max(
      5,
      Number(settingsMap['session_timeout_min']) || 1440,
    );

    // If deposit_percent is 0, payments are in inquiry mode
    if (depositPercent === 0) {
      return NextResponse.json(
        { error: 'Payments are currently in inquiry mode. Please contact us directly to book.' },
        { status: 400 },
      );
    }

    // ---- Fetch booking ----
    const { data: booking, error: fetchError } = await supabase
      .from('bookings')
      .select('*')
      .eq('id', bookingId)
      .single();

    if (fetchError || !booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
    }

    if (booking.status === 'confirmed' && booking.payment_status === 'paid') {
      return NextResponse.json({ error: 'Booking already paid' }, { status: 400 });
    }

    const nights: number = booking.num_nights || 1;
    const cleaningFee: number = booking.cleaning_fee || 0;
    // Charge exactly what the guest was quoted. This used to rebuild the
    // price as nights × price_per_night plus a coupon from
    // booking.discount — but /api/booking never wrote `discount`, and
    // price_per_night is a rounded blend across seasons. A 7+ night stay
    // outside peak season would have been charged without its long-stay
    // discount (12-20 Oct 2026: 1 320 € instead of 1 260 €).
    const totalPrice = Number(booking.total_price);
    // Extras get their own lines so the receipt says what was bought.
    const midStayCount: number = Number(booking.mid_stay_cleanings) || 0;
    const midStayTotal: number = Number(booking.mid_stay_cleaning_total) || 0;
    const petFee: number = Number(booking.pet_fee) || 0;
    const petDeposit: number = Number(booking.pet_deposit) || 0;
    const accommodationTotal =
      Math.round((totalPrice - cleaningFee - midStayTotal - petFee - petDeposit) * 100) / 100;
    if (!(accommodationTotal > 0)) {
      return NextResponse.json({ error: 'Invalid booking total' }, { status: 400 });
    }

    const isPartialDeposit = depositPercent < 100;
    const depositMultiplier = depositPercent / 100;

    // Build line items
    const lineItems: {
      price_data: {
        currency: string;
        product_data: { name: string; description?: string };
        unit_amount: number;
      };
      quantity: number;
    }[] = [];

    // Accommodation
    const nightsDesc = i18n.nights(nights);
    const dateRange = `${booking.checkin_date} → ${booking.checkout_date}`;
    const accommDesc = isPartialDeposit
      ? `${nightsDesc} (${dateRange}) ${i18n.depositNote(depositPercent)}`
      : `${nightsDesc} (${dateRange})`;

    lineItems.push({
      price_data: {
        currency: 'eur',
        product_data: {
          name: i18n.accommodation,
          description: accommDesc,
        },
        unit_amount: Math.round(accommodationTotal * depositMultiplier * 100), // cents
      },
      quantity: 1,
    });

    // Cleaning fee
    if (cleaningFee > 0) {
      lineItems.push({
        price_data: {
          currency: 'eur',
          product_data: { name: i18n.cleaningFee },
          unit_amount: Math.round(cleaningFee * depositMultiplier * 100),
        },
        quantity: 1,
      });
    }

    const extras: [string, number][] = [
      [i18n.midStayCleaning(midStayCount), midStayTotal],
      [i18n.petFee, petFee],
      [i18n.petDeposit, petDeposit],
    ];
    for (const [name, amount] of extras) {
      if (amount <= 0) continue;
      lineItems.push({
        price_data: {
          currency: 'eur',
          product_data: { name },
          unit_amount: Math.round(amount * depositMultiplier * 100),
        },
        quantity: 1,
      });
    }

    // Determine base URL
    const origin = request.headers.get('origin') || 'https://villasolria.com';

    // Create Checkout Session
    // Only immediate-confirmation methods (card + MB Way). Multibanco
    // was removed because its 7-day voucher expiry would hold dates for
    // potentially-abandoned bookings on a single-property rental, which
    // is bad for visibility during peak season. The webhook still has
    // async_payment_succeeded/failed handlers in case Multibanco is
    // re-enabled later.
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card', 'mb_way'],
      mode: 'payment',
      line_items: lineItems,
      customer_email: booking.guest_email,
      payment_intent_data: {
        statement_descriptor: 'VILLA SOLRIA',
        description: `Villa Solria — ${booking.checkin_date} → ${booking.checkout_date}`,
      },
      metadata: {
        booking_id: bookingId,
        checkin_date: booking.checkin_date,
        checkout_date: booking.checkout_date,
        deposit_percent: String(depositPercent),
      },
      success_url: `${origin}/${locale}/booking/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/${locale}/booking/cancel?booking_id=${bookingId}`,
      expires_at: Math.floor(Date.now() / 1000) + sessionTimeoutMin * 60,
      locale,
    });

    // Hold the dates for the length of the checkout window.
    //
    // Stripe's limited-inventory guidance is to reserve when the session
    // is created and release on checkout.session.expired. We already did
    // the releasing half; this is the reserve half that was missing, and
    // without it two guests could pay for the same nights.
    //
    // 'pending_payment' is the status the Multibanco hold already uses,
    // so the availability check in /api/booking blocks on it for free.
    // The exclusion constraint rejects the update if someone got there
    // first — in that case the dates are genuinely gone, so refuse the
    // checkout instead of taking money we would have to refund.
    //
    // A guest who comes back to checkout (second click, back button) is
    // already in 'pending_payment'. Move the hold to the new session and
    // expire the old one, so only one session can be paid and the old
    // one's expiry cannot release the dates (the webhook matches
    // stripe_session_id). If nothing was updated the booking is no longer
    // payable — cancelled, or paid meanwhile.
    const previousSessionId: string | null =
      booking.status === 'pending_payment' ? booking.stripe_session_id || null : null;
    const { data: held, error: holdError } = await supabase
      .from('bookings')
      .update({ status: 'pending_payment', stripe_session_id: session.id, ...(attribution ? { attribution } : {}) })
      .eq('id', bookingId)
      .in('status', ['pending', 'pending_payment'])
      .select('id');

    if (!holdError && (!held || held.length === 0)) {
      try {
        await stripe.checkout.sessions.expire(session.id);
      } catch {
        // Expires on its own.
      }
      return NextResponse.json(
        { error: 'This booking can no longer be paid. Please start a new booking.' },
        { status: 409 },
      );
    }

    if (!holdError && previousSessionId && previousSessionId !== session.id) {
      try {
        await stripe.checkout.sessions.expire(previousSessionId);
      } catch {
        // Already expired or completed — nothing to do.
      }
    }

    if (holdError) {
      // 23P01 = exclusion_violation → the nights were taken meanwhile.
      const taken = holdError.code === '23P01';
      console.error('Could not hold dates for checkout:', holdError.message);
      try {
        await stripe.checkout.sessions.expire(session.id);
      } catch {
        // Session will expire on its own; nothing else to do here.
      }
      return NextResponse.json(
        {
          error: taken
            ? 'Dates were just booked by someone else. Please pick other dates.'
            : 'Could not hold these dates. Please try again.',
        },
        { status: 409 },
      );
    }

    // Meta CAPI InitiateCheckout — fired from the server with the original
    // request's IP, UA and _fbp/_fbc cookies for high-quality matching.
    // Browser fires the same event_id from BookingForm so they dedup.
    const ctx = extractClientContext(request);
    const totalForCapi = Math.round(totalPrice * depositMultiplier * 100) / 100;

    const [firstName, ...rest] = (booking.guest_name || '').trim().split(/\s+/);
    const lastName = rest.join(' ') || null;

    sendMetaEvent(
      'InitiateCheckout',
      {
        email: booking.guest_email || null,
        phone: booking.guest_phone || null,
        firstName: firstName || null,
        lastName,
        country: booking.guest_country || 'pt',
        clientIp: ctx.clientIp,
        userAgent: ctx.userAgent,
        fbp: ctx.fbp,
        fbc: ctx.fbc,
      },
      {
        currency: 'EUR',
        value: totalForCapi,
        contentName: 'Villa Solria Booking',
        contentCategory: 'vacation_rental',
        contentIds: [bookingId],
        numItems: 1,
      },
      {
        eventId: eventIdFor.initiateCheckout(bookingId),
        eventSourceUrl: request.headers.get('referer') || `${origin}/${locale}/booking`,
        actionSource: 'website',
      },
    ).catch((e) => console.error('Meta CAPI InitiateCheckout failed:', e));

    return NextResponse.json({ url: session.url });
  } catch (err) {
    console.error('Checkout session error:', err);
    const message = err instanceof Error ? err.message : 'unknown error';
    return NextResponse.json({ error: 'Failed to create checkout session', details: message }, { status: 500 });
  }
}
