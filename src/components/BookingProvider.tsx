'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { supabase, type Season } from '@/lib/supabase';
import { checkStayRules, type StayRuleViolation } from '@/lib/stay-rules';
import { midStayCleaningDates, offersMidStayCleaning } from '@/lib/mid-stay';
import { addDaysISO, nightsBetween } from '@/lib/format';

export type DateRange = { checkIn: string | null; checkOut: string | null };

/** What the chosen stay costs. Mirrors src/lib/pricing.ts, which charges it. */
export type StayTotals = {
  nights: number;
  subTotal: number;
  averageNightly: number;
  discountPercent: number;
  discountAmount: number;
  cleaningFee: number;
  midStayOffered: string[];
  midStayDates: string[];
  midStayFee: number;
  midStayTotal: number;
  petTotal: number;
  total: number;
  arrivalSeason: Season | null;
  /** Some night has no published rate, so there is no total to show. */
  unpriced: boolean;
  violation: StayRuleViolation | null;
};

type BookingState = {
  range: DateRange;
  setRange: (range: DateRange) => void;
  guests: number;
  setGuests: (n: number) => void;
  /** Number of dogs. */
  pets: number;
  setPets: (n: number) => void;
  toggleMidStay: (date: string) => void;
  /** Per dog; the deposit is per booking. */
  petFee: number;
  petDeposit: number;
  /** Share of the total charged at checkout, 100 = all of it. */
  depositPercent: number;
  seasons: Season[];
  blocked: Set<string>;
  openUntil: string | null;
  loading: boolean;
  /** EUR→GBP reference rate, null until (or unless) it is known. */
  gbpRate: number | null;
  /** null until both dates are chosen. */
  stay: StayTotals | null;
  /** Fetches rates and availability the first time a form needs them. */
  load: () => void;
};

const BookingContext = createContext<BookingState | null>(null);

export function useBooking(): BookingState {
  const ctx = useContext(BookingContext);
  if (!ctx) throw new Error('useBooking must be used inside <BookingProvider>');
  return ctx;
}

export function seasonFor(seasons: Season[], iso: string): Season | null {
  // Dates no season covers — next year, before the seasons are set — have
  // no price. Never fall back to another season's rate.
  return seasons.find((s) => iso >= s.start_date && iso <= s.end_date) ?? null;
}

/**
 * One stay, shared by every place that shows it. The booking form is mounted
 * in three spots (pricing page, mobile drawer, floating modal) and each used
 * to keep its own dates, so closing the modal lost them and nothing outside
 * the form — the summary bar, the WhatsApp message — could read them.
 */
export default function BookingProvider({ children }: { children: ReactNode }) {
  const [range, setRange] = useState<DateRange>({ checkIn: null, checkOut: null });
  const [guests, setGuests] = useState(2);
  const [pets, setPets] = useState(0);
  const [midStayPicked, setMidStayPicked] = useState<string[]>([]);
  const [petFee, setPetFee] = useState(0);
  const [petDeposit, setPetDeposit] = useState(0);
  const [depositPercent, setDepositPercent] = useState(100);
  const [seasons, setSeasons] = useState<Season[]>([]);
  const [blocked, setBlocked] = useState<Set<string>>(new Set());
  const [openUntil, setOpenUntil] = useState<string | null>(null);
  const [gbpRate, setGbpRate] = useState<number | null>(null);
  const [wanted, setWanted] = useState(false);
  const [loading, setLoading] = useState(true);
  const started = useRef(false);

  const load = useCallback(() => setWanted(true), []);

  useEffect(() => {
    if (!wanted || started.current) return;
    started.current = true;

    const rates = fetch('/api/seasons')
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data)) setSeasons(data);
      });
    const calendar = fetch('/api/blocked-dates')
      .then((r) => r.json())
      .then((data) => {
        if (!Array.isArray(data?.dates)) return;
        setBlocked(new Set(data.dates.map((d: { date: string }) => d.date)));
        setOpenUntil(typeof data.openUntil === 'string' ? data.openUntil : null);
      });
    // The server reads the same settings and is what actually charges them.
    const fees = supabase
      .from('settings')
      .select('key, value')
      .in('key', ['pet_fee', 'pet_deposit', 'deposit_percent'])
      .then(({ data }) => {
        for (const row of data ?? []) {
          const n = Number(row.value) || 0;
          if (row.key === 'pet_fee') setPetFee(n);
          if (row.key === 'pet_deposit') setPetDeposit(n);
          if (row.key === 'deposit_percent' && n > 0) setDepositPercent(Math.min(100, n));
        }
      });
    fetch('/api/fx')
      .then((r) => r.json())
      .then((data) => {
        if (typeof data?.gbp === 'number') setGbpRate(data.gbp);
      })
      .catch(() => {});

    Promise.allSettled([rates, calendar, fees]).then(() => setLoading(false));
  }, [wanted]);

  const toggleMidStay = useCallback(
    (date: string) =>
      setMidStayPicked((prev) =>
        prev.includes(date) ? prev.filter((d) => d !== date) : [...prev, date]
      ),
    []
  );

  const stay = useMemo<StayTotals | null>(() => {
    const { checkIn, checkOut } = range;
    if (!checkIn || !checkOut) return null;
    const nights = nightsBetween(checkIn, checkOut);
    if (nights < 1) return null;

    // Each night is billed at its own season's rate; fees and discount tiers
    // follow the season of arrival.
    const arrivalSeason = seasonFor(seasons, checkIn);
    let subTotal = 0;
    let unpriced = !arrivalSeason;
    for (let i = 0; i < nights; i++) {
      const season = seasonFor(seasons, addDaysISO(checkIn, i));
      if (season) subTotal += Number(season.price_per_night) || 0;
      else unpriced = true;
    }

    const discountPercent = Number(
      (nights >= 28
        ? arrivalSeason?.monthly_discount
        : nights >= 14
          ? arrivalSeason?.biweekly_discount
          : nights >= 7
            ? arrivalSeason?.weekly_discount
            : 0) ?? 0
    );
    const discountAmount = Math.round(subTotal * (discountPercent / 100));
    const cleaningFee = Number(arrivalSeason?.cleaning_fee) || 0;

    // Weekly cleanings are an opt-in extra. Picks that belong to other dates
    // fall away when the stay changes.
    const midStayFee = Number(arrivalSeason?.mid_stay_cleaning_fee) || 0;
    const midStayOffered =
      midStayFee > 0 && offersMidStayCleaning(nights, arrivalSeason?.mid_stay_cleaning_auto_threshold ?? 14)
        ? midStayCleaningDates(checkIn, checkOut)
        : [];
    const midStayDates = midStayOffered.filter((d) => midStayPicked.includes(d));
    const midStayTotal = midStayDates.length * midStayFee;
    const petTotal = pets > 0 ? petFee * pets + petDeposit : 0;

    return {
      nights,
      subTotal,
      averageNightly: Math.round(subTotal / nights),
      discountPercent,
      discountAmount,
      cleaningFee,
      midStayOffered,
      midStayDates,
      midStayFee,
      midStayTotal,
      petTotal,
      total: subTotal - discountAmount + cleaningFee + midStayTotal + petTotal,
      arrivalSeason,
      unpriced,
      violation: arrivalSeason ? checkStayRules(arrivalSeason, checkIn, checkOut, nights) : null,
    };
  }, [range, seasons, midStayPicked, pets, petFee, petDeposit]);

  const value = useMemo<BookingState>(
    () => ({
      range, setRange, guests, setGuests, pets, setPets, toggleMidStay, petFee, petDeposit,
      depositPercent, seasons, blocked, openUntil, loading, gbpRate, stay, load,
    }),
    [range, guests, pets, toggleMidStay, petFee, petDeposit, depositPercent, seasons, blocked,
      openUntil, loading, gbpRate, stay, load]
  );

  return <BookingContext.Provider value={value}>{children}</BookingContext.Provider>;
}
