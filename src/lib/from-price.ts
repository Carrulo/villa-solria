import { cache } from 'react';
import { createServerClient } from './supabase-server';
import { loadOccupiedNights } from './occupied-nights';
import { addDaysISO } from './format';
import type { Season } from './supabase';

/** A month needs at least this many free nights to be the advertised one. */
const MIN_FREE_NIGHTS = 7;

export type FromPrice = {
  price: number;
  cleaningFee: number;
  /** First day of the month the price belongs to, YYYY-MM-01. */
  month: string;
  season: Season;
};

/**
 * The "from" price, tied to a month a guest can actually book: the first
 * one with a week's worth of free nights left. On 22 December, with the
 * house full until the 27th, that is January — advertising December's rate
 * would quote a price almost nobody could pay.
 */
export const getFromPrice = cache(async (): Promise<FromPrice | null> => {
  const supabase = createServerClient();
  const today = new Date().toISOString().slice(0, 10);
  const [{ data }, { dates, openUntil }] = await Promise.all([
    supabase.from('seasons').select('*').gte('end_date', today).order('start_date'),
    loadOccupiedNights(supabase, today),
  ]);
  const seasons = (data || []) as Season[];
  const taken = new Set(dates.map((d) => d.date));

  let month = '';
  let free = 0;
  let best: Season | null = null;
  for (let i = 0, iso = today; i < 550; i++, iso = addDaysISO(iso, 1)) {
    if (iso.slice(0, 7) !== month) {
      if (best && free >= MIN_FREE_NIGHTS) break;
      month = iso.slice(0, 7);
      free = 0;
      best = null;
    }
    // The horizon is the last checkout date, so its own night is not sold.
    if (taken.has(iso) || (openUntil && iso >= openUntil)) continue;
    const season = seasons.find((s) => iso >= s.start_date && iso <= s.end_date);
    if (!season) continue;
    free++;
    if (!best || Number(season.price_per_night) < Number(best.price_per_night)) best = season;
  }

  if (!best) return null;
  return {
    price: Math.round(Number(best.price_per_night)),
    cleaningFee: Math.round(Number(best.cleaning_fee) || 0),
    month: `${month}-01`,
    season: best,
  };
});
