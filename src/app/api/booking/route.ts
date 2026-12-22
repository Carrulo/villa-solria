import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase-server';
import { countryToLanguage } from '@/lib/countries';
import { findAvailabilityConflict } from '@/lib/availability';
import { MAX_PETS, loadBookingHorizon, priceStay } from '@/lib/pricing';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { name, email, phone, country, locale, checkIn, checkOut, guests, message } = body;
    // Only the guest's choice is taken from the client; what it costs is
    // worked out here from the season.
    // Which weekly cleanings the guest picked. Only dates from the stay's
    // own weekly schedule are accepted (checked below); a count or the
    // older `midStayCleaning: true` are still understood.
    const requestedDates: string[] = Array.isArray(body.midStayDates)
      ? body.midStayDates.filter((d: unknown) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))
      : [];
    const requestedCleanings =
      Number.isInteger(body.midStayCleanings) && body.midStayCleanings > 0
        ? (body.midStayCleanings as number)
        : body.midStayCleaning === true
          ? Number.MAX_SAFE_INTEGER
          : 0;
    // `pet: true` is what pages loaded before the per-dog count still send.
    const pets: number = Number.isInteger(body.pets) && body.pets > 0 ? body.pets : body.pet === true ? 1 : 0;
    if (pets > MAX_PETS) {
      return NextResponse.json({ error: 'Too many pets' }, { status: 400 });
    }

    if (!name || !email || !checkIn || !checkOut || !guests) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    const supabase = createServerClient();

    // Dates past the sales horizon are not on the market yet: peak
    // months are held back until the next season's prices are set, and
    // the same window is kept closed on Booking/Airbnb/VRBO. The
    // calendar hides them, but the API is what actually decides.
    const openUntil = await loadBookingHorizon(supabase);
    if (openUntil && checkOut > openUntil) {
      return NextResponse.json(
        { error: 'Dates not open yet', openUntil },
        { status: 409 }
      );
    }

    // One gate for both sources of occupancy — see src/lib/availability.ts
    // for why this is shared with the admin route instead of duplicated.
    const conflict = await findAvailabilityConflict(supabase, checkIn, checkOut);
    if (conflict) {
      return NextResponse.json({ error: 'Dates not available' }, { status: 409 });
    }

    // The formula lives in src/lib/pricing.ts, shared with the voice
    // assistant's quotes so the two can never disagree.
    const pricing = await priceStay(supabase, checkIn, checkOut, {
      midStayDates: requestedDates,
      midStayCleanings: requestedCleanings,
      pets,
    });
    if (!pricing.ok) {
      if (pricing.error === 'Invalid dates') {
        return NextResponse.json({ error: 'Invalid dates' }, { status: 400 });
      }
      if (pricing.error === 'Dates not priced yet') {
        return NextResponse.json(
          { error: 'Dates not priced yet', unpriced: pricing.unpriced },
          { status: 409 }
        );
      }
      return NextResponse.json(
        { error: 'Stay rules not met', reason: pricing.reason, violation: pricing.violation },
        { status: 409 }
      );
    }
    const q = pricing.quote;

    // Language: country override wins; otherwise use the site locale the
    // guest was browsing. Falls back to English for safety.
    const countryCode = typeof country === 'string' && country.trim() ? country.trim().toUpperCase() : null;
    const localeLang = ['pt', 'en', 'es', 'de'].includes((locale || '').toLowerCase())
      ? (locale as string).toLowerCase()
      : 'en';
    const language = countryCode ? countryToLanguage(countryCode) : localeLang;

    const { data, error } = await supabase
      .from('bookings')
      .insert({
        guest_name: name,
        guest_email: email,
        guest_phone: phone || null,
        guest_country: countryCode,
        language,
        checkin_date: checkIn,
        checkout_date: checkOut,
        num_guests: parseInt(guests),
        message: message || null,
        num_nights: q.nights,
        // Blended nightly rate when the stay crosses seasons.
        price_per_night: q.pricePerNight,
        cleaning_fee: q.cleaningFee,
        mid_stay_cleanings: q.midStayTotal > 0 ? q.midStayDates.length : 0,
        mid_stay_cleaning_total: q.midStayTotal,
        mid_stay_dates: q.midStayTotal > 0 ? q.midStayDates : null,
        has_pet: pets > 0,
        pet_fee: q.petFee,
        pet_deposit: q.petDeposit,
        total_price: q.totalPrice,
        status: 'pending',
        payment_status: 'pending',
        source: 'website',
      })
      .select()
      .single();

    if (error) {
      console.error('Booking insert error:', error);
      return NextResponse.json(
        { error: 'Failed to create booking', details: error.message },
        { status: 500 }
      );
    }

    return NextResponse.json({ success: true, booking: data });
  } catch (err) {
    console.error('Booking API error:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
