// What a stay costs on the site. One formula, used by /api/booking (which
// charges it) and by the voice assistant's `preco` tool (which quotes it).
// Until 2026-11-29 it lived inline in the booking route; a second copy for
// the assistant would have drifted the first time a season rule changed.

import { CLEANING_FEE } from '@/lib/cleaning-fee';
import type { SupabaseClient } from '@supabase/supabase-js';
import { checkStayRules, describeViolation, type StayRuleViolation } from './stay-rules';
import { midStayCleaningDates, offersMidStayCleaning } from './mid-stay';

/**
 * Last checkout date the site sells (`settings.booking_open_until`), or
 * null when no horizon is set. Peak months are held back until the next
 * season's prices are set, and the same window is closed on the channels.
 */
export async function loadBookingHorizon(supabase: SupabaseClient): Promise<string | null> {
  const { data: horizonRow } = await supabase
    .from('settings')
    .select('value')
    .eq('key', 'booking_open_until')
    .maybeSingle();
  const horizonRaw = horizonRow?.value;
  return typeof horizonRaw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(horizonRaw.trim())
    ? horizonRaw.trim()
    : null;
}

/** Most dogs the site takes in one booking. */
export const MAX_PETS = 2;

export interface StayExtras {
  /** Weekly cleanings the guest picked, as dates from the stay's schedule. */
  midStayDates?: string[];
  /** Or just how many (older clients); MAX_SAFE_INTEGER = all of them. */
  midStayCleanings?: number;
  /** How many dogs. The fee is per dog, the deposit per booking. */
  pets?: number;
}

export interface StayQuote {
  nights: number;
  /** Sum of the nightly rates, before any discount. */
  subTotalNights: number;
  /** Blended nightly rate when the stay crosses seasons. */
  pricePerNight: number;
  discountPercent: number;
  discountAmount: number;
  cleaningFee: number;
  midStayDates: string[];
  midStayFee: number;
  midStayTotal: number;
  /** Weekly cleanings this stay could have, whether or not they were picked. */
  midStayOffered: string[];
  petFee: number;
  petDeposit: number;
  totalPrice: number;
  arrivalSeasonName: string | null;
}

export type StayPricing =
  | { ok: true; quote: StayQuote }
  | { ok: false; error: 'Invalid dates' }
  | { ok: false; error: 'Dates not priced yet'; unpriced: string[] }
  | {
      ok: false;
      error: 'Stay rules not met';
      reason: string;
      violation: StayRuleViolation;
    };

type SeasonRow = {
  name: string | null;
  start_date: string;
  end_date: string;
  price_per_night: number;
  min_nights: number | null;
  allowed_checkin_days: number[] | null;
  enforce_stay_rules: boolean | null;
  cleaning_fee: number | null;
  weekly_discount: number | null;
  biweekly_discount: number | null;
  monthly_discount: number | null;
  mid_stay_cleaning_fee: number | null;
  mid_stay_cleaning_auto_threshold: number | null;
};

/**
 * Prices a stay night by night from `seasons`. Does NOT check availability
 * or the sales horizon — callers do that first (src/lib/availability.ts).
 */
export async function priceStay(
  supabase: SupabaseClient,
  checkIn: string,
  checkOut: string,
  extras: StayExtras = {}
): Promise<StayPricing> {
  const checkInDate = new Date(checkIn);
  const checkOutDate = new Date(checkOut);
  const nights = Math.ceil((checkOutDate.getTime() - checkInDate.getTime()) / (1000 * 60 * 60 * 24));

  if (!(nights >= 1)) return { ok: false, error: 'Invalid dates' };

  // A stay that straddles two seasons used to match no row at all (the
  // query demanded one season cover the whole range), and dates with no
  // season — next year, before the rates are set — fell through to a
  // hardcoded 100 EUR. Both quietly sold nights below their worth, so an
  // unpriced night is now refused rather than guessed.
  const { data: seasons } = await supabase
    .from('seasons')
    .select(
      'name, start_date, end_date, price_per_night, min_nights, allowed_checkin_days, enforce_stay_rules, cleaning_fee, weekly_discount, biweekly_discount, monthly_discount, mid_stay_cleaning_fee, mid_stay_cleaning_auto_threshold'
    )
    .lte('start_date', checkOut)
    .gte('end_date', checkIn);

  const seasonRows = (seasons || []) as SeasonRow[];
  const seasonFor = (iso: string) =>
    seasonRows.find((s) => iso >= s.start_date && iso <= s.end_date) || null;

  let subTotalNights = 0;
  const unpriced: string[] = [];
  for (let i = 0; i < nights; i++) {
    const night = new Date(checkInDate);
    night.setUTCDate(night.getUTCDate() + i);
    const iso = night.toISOString().slice(0, 10);
    const season = seasonFor(iso);
    if (!season) {
      unpriced.push(iso);
      continue;
    }
    subTotalNights += Number(season.price_per_night) || 0;
  }

  if (unpriced.length > 0) {
    return { ok: false, error: 'Dates not priced yet', unpriced: unpriced.slice(0, 5) };
  }

  // Fees and discount tiers follow the season the guest checks in on.
  const arrivalSeason = seasonFor(checkIn)!;

  // High season runs Saturday to Saturday, seven nights.
  const violation = checkStayRules(arrivalSeason, checkIn, checkOut, nights);
  if (violation) {
    return { ok: false, error: 'Stay rules not met', reason: describeViolation(violation), violation };
  }

  const cleaningFee = arrivalSeason.cleaning_fee || CLEANING_FEE;
  const weeklyDiscount = arrivalSeason.weekly_discount || 0;
  const biweeklyDiscount = arrivalSeason.biweekly_discount || 0;
  const monthlyDiscount = arrivalSeason.monthly_discount || 0;

  // Long-stay discount tier (matches frontend BookingForm logic)
  let discountPercent = 0;
  if (nights >= 28) {
    discountPercent = monthlyDiscount;
  } else if (nights >= 14) {
    discountPercent = biweeklyDiscount;
  } else if (nights >= 7) {
    discountPercent = weeklyDiscount;
  }

  const discountAmount = Math.round(subTotalNights * (discountPercent / 100));

  // Optional weekly cleanings on long stays (src/lib/mid-stay.ts). Only
  // dates from the stay's own weekly schedule are accepted.
  const requestedDates = extras.midStayDates ?? [];
  const requestedCleanings = extras.midStayCleanings ?? 0;
  let midStayDates: string[] = [];
  let midStayOffered: string[] = [];
  if (offersMidStayCleaning(nights, arrivalSeason.mid_stay_cleaning_auto_threshold)) {
    midStayOffered = midStayCleaningDates(checkIn, checkOut);
    if (requestedDates.length > 0) {
      const allowed = new Set(midStayOffered);
      midStayDates = [...new Set(requestedDates)].filter((d) => allowed.has(d)).sort();
    } else if (requestedCleanings > 0) {
      midStayDates = midStayCleaningDates(checkIn, checkOut, requestedCleanings);
    }
  }
  const midStayFee = Number(arrivalSeason.mid_stay_cleaning_fee) || 0;
  const midStayTotal = midStayFee > 0 ? midStayDates.length * midStayFee : 0;

  // Dogs: an extra-cleaning fee each, plus one refundable damage deposit
  // for the booking, both from settings.
  const pets = Math.min(MAX_PETS, Math.max(0, Math.floor(extras.pets ?? 0)));
  let petFee = 0;
  let petDeposit = 0;
  if (pets > 0) {
    const { data: petRows } = await supabase
      .from('settings')
      .select('key, value')
      .in('key', ['pet_fee', 'pet_deposit']);
    for (const row of petRows ?? []) {
      const v = Number(row.value) || 0;
      if (row.key === 'pet_fee') petFee = v * pets;
      if (row.key === 'pet_deposit') petDeposit = v;
    }
  }

  const totalPrice = subTotalNights - discountAmount + cleaningFee + midStayTotal + petFee + petDeposit;

  return {
    ok: true,
    quote: {
      nights,
      subTotalNights,
      pricePerNight: nights > 0 ? Math.round(subTotalNights / nights) : 0,
      discountPercent,
      discountAmount,
      cleaningFee,
      midStayDates: midStayTotal > 0 ? midStayDates : [],
      midStayFee,
      midStayTotal,
      midStayOffered,
      petFee,
      petDeposit,
      totalPrice: Math.round(totalPrice * 100) / 100,
      arrivalSeasonName: arrivalSeason.name,
    },
  };
}
