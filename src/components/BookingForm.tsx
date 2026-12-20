'use client';

import { useTranslations, useLocale } from 'next-intl';
import { checkStayRules, describeViolation } from '@/lib/stay-rules';
import { midStayCleaningDates, offersMidStayCleaning } from '@/lib/mid-stay';
import { supabase } from '@/lib/supabase';
import { COUNTRIES } from '@/lib/countries';
import { useEffect, useMemo, useState } from 'react';
import { Send, AlertCircle, ShieldCheck, Sparkles, PawPrint, Check } from 'lucide-react';
import AvailabilityCalendar, { type DateRange } from './AvailabilityCalendar';
import { getAttribution, trackGA4Event, trackMetaEvent } from './Analytics';
import TrustStrip from './TrustStrip';

type Season = {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  price_per_night: number;
  min_nights: number;
  allowed_checkin_days: number[] | null;
  enforce_stay_rules?: boolean | null;
  cleaning_fee: number;
  weekly_discount: number;
  biweekly_discount: number;
  monthly_discount: number;
  mid_stay_cleaning_fee: number;
  mid_stay_cleaning_auto_threshold: number;
};

function diffNights(checkIn: string, checkOut: string): number {
  const a = new Date(checkIn);
  const b = new Date(checkOut);
  return Math.max(0, Math.round((b.getTime() - a.getTime()) / (1000 * 60 * 60 * 24)));
}

function findSeasonForDate(seasons: Season[], date: string): Season | null {
  // Use the season whose range contains the date. Dates no season covers
  // — next year, before the seasons are set — have no price, and falling
  // back to seasons[0] quoted them at the cheapest rate of the year with
  // none of its minimum-stay rules.
  for (const s of seasons) {
    if (date >= s.start_date && date <= s.end_date) return s;
  }
  return null;
}

function formatDateDisplay(iso: string, locale: string): string {
  const map: Record<string, string> = {
    pt: 'pt-PT',
    en: 'en-GB',
    es: 'es-ES',
    de: 'de-DE',
  };
  return new Date(iso).toLocaleDateString(map[locale] || 'en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export default function BookingForm() {
  const t = useTranslations('form');
  const tp = useTranslations('priceBreakdown');
  const tc = useTranslations('calendar');
  const td = useTranslations('discounts');
  const locale = useLocale();
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [range, setRange] = useState<DateRange>({ checkIn: null, checkOut: null });
  const [seasons, setSeasons] = useState<Season[]>([]);
  const [seasonsLoading, setSeasonsLoading] = useState(true);
  // Weekly cleanings are an opt-in extra: the guest picks which weeks.
  const [midStayPicked, setMidStayPicked] = useState<string[]>([]);
  const [petOptIn, setPetOptIn] = useState(false);
  const [petFee, setPetFee] = useState(0);
  const [petDeposit, setPetDeposit] = useState(0);
  const [termsAccepted, setTermsAccepted] = useState(false);

  // Pet fee and refundable deposit — the server reads the same settings
  // and is what actually charges them.
  useEffect(() => {
    supabase
      .from('settings')
      .select('key, value')
      .in('key', ['pet_fee', 'pet_deposit'])
      .then(({ data }) => {
        for (const row of data ?? []) {
          if (row.key === 'pet_fee') setPetFee(Number(row.value) || 0);
          if (row.key === 'pet_deposit') setPetDeposit(Number(row.value) || 0);
        }
      });
  }, []);

  useEffect(() => {
    fetch('/api/seasons')
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data)) setSeasons(data);
      })
      .catch(() => {})
      .finally(() => setSeasonsLoading(false));
  }, []);

  const nights = useMemo(() => {
    if (!range.checkIn || !range.checkOut) return 0;
    return diffNights(range.checkIn, range.checkOut);
  }, [range]);

  const activeSeason = useMemo(() => {
    if (!range.checkIn) return null;
    return findSeasonForDate(seasons, range.checkIn);
  }, [range.checkIn, seasons]);

  // Season used to power the discount pills shown ABOVE the calendar — uses
  // either the date the guest picked or today's date as fallback.
  const displaySeason = useMemo(() => {
    if (activeSeason) return activeSeason;
    const today = new Date().toISOString().slice(0, 10);
    return findSeasonForDate(seasons, today);
  }, [activeSeason, seasons]);

  const discountPills = useMemo(() => {
    if (!displaySeason) return [];
    return [
      { nights: 7, percent: displaySeason.weekly_discount || 0 },
      { nights: 14, percent: displaySeason.biweekly_discount || 0 },
      { nights: 28, percent: displaySeason.monthly_discount || 0 },
    ].filter((p) => p.percent > 0);
  }, [displaySeason]);

  const pricePerNight = activeSeason?.price_per_night ?? 0;
  const cleaningFee = activeSeason?.cleaning_fee ?? 0;
  const minNights = activeSeason?.min_nights ?? 3;
  const weeklyDiscount = activeSeason?.weekly_discount ?? 0;
  const biweeklyDiscount = activeSeason?.biweekly_discount ?? 0;
  const monthlyDiscount = activeSeason?.monthly_discount ?? 0;
  const midStayFee = activeSeason?.mid_stay_cleaning_fee ?? 0;
  const midStayThreshold = activeSeason?.mid_stay_cleaning_auto_threshold ?? 14;

  // Each night is billed at its own season's rate: a stay that starts in
  // Mid Season and runs into High Season costs more than the arrival
  // rate, and this is what the server charges. `unpricedNights` catches
  // any night no season covers.
  const { subTotal, unpricedNights } = useMemo(() => {
    if (!range.checkIn || nights <= 0) return { subTotal: 0, unpricedNights: 0 };
    let sum = 0;
    let missing = 0;
    for (let i = 0; i < nights; i++) {
      const night = new Date(range.checkIn);
      night.setDate(night.getDate() + i);
      const iso = `${night.getFullYear()}-${String(night.getMonth() + 1).padStart(2, '0')}-${String(
        night.getDate()
      ).padStart(2, '0')}`;
      const season = findSeasonForDate(seasons, iso);
      if (!season) {
        missing += 1;
        continue;
      }
      sum += Number(season.price_per_night) || 0;
    }
    return { subTotal: sum, unpricedNights: missing };
  }, [range.checkIn, nights, seasons]);

  const averageNightly = nights > 0 ? Math.round(subTotal / nights) : pricePerNight;

  // Long-stay discount tier
  const discountPercent = useMemo(() => {
    if (nights >= 28) return monthlyDiscount;
    if (nights >= 14) return biweeklyDiscount;
    if (nights >= 7) return weeklyDiscount;
    return 0;
  }, [nights, weeklyDiscount, biweeklyDiscount, monthlyDiscount]);

  const discountAmount = Math.round(subTotal * (discountPercent / 100));

  // Next-tier nudge: if the guest is within 4 nights of unlocking a bigger discount,
  // suggest extending the stay. Shows only the nearest reachable upgrade.
  const nudge = useMemo(() => {
    if (nights <= 0 || pricePerNight <= 0) return null;
    const candidates: { tierNights: number; tierPct: number }[] = [];
    if (nights < 7 && weeklyDiscount > 0) candidates.push({ tierNights: 7, tierPct: weeklyDiscount });
    if (nights < 14 && biweeklyDiscount > discountPercent)
      candidates.push({ tierNights: 14, tierPct: biweeklyDiscount });
    if (nights < 28 && monthlyDiscount > discountPercent)
      candidates.push({ tierNights: 28, tierPct: monthlyDiscount });
    const next = candidates.find((c) => c.tierNights - nights <= 4 && c.tierNights - nights > 0);
    if (!next) return null;
    const extra = next.tierNights - nights;
    const newDiscount = Math.round(pricePerNight * next.tierNights * (next.tierPct / 100));
    const delta = newDiscount - discountAmount;
    if (delta <= 0) return null;
    return { extra, percent: next.tierPct, savings: delta };
  }, [nights, pricePerNight, weeklyDiscount, biweeklyDiscount, monthlyDiscount, discountPercent, discountAmount]);

  // Weekly cleanings during long stays — an optional extra, priced per
  // cleaning by the season. Same dates and count the server charges
  // (src/lib/mid-stay.ts). They used to be shown as "included" and were
  // never scheduled.
  const midStayDates = useMemo(
    () =>
      range.checkIn && range.checkOut && offersMidStayCleaning(nights, midStayThreshold)
        ? midStayCleaningDates(range.checkIn, range.checkOut)
        : [],
    [range.checkIn, range.checkOut, nights, midStayThreshold]
  );
  const midStayEligible = midStayDates.length > 0 && midStayFee > 0;
  // Picks from other dates fall away when the stay changes.
  const midStaySelected = midStayEligible ? midStayDates.filter((d) => midStayPicked.includes(d)) : [];
  const midStayCount = midStaySelected.length;
  const midStayTotal = midStayCount * midStayFee;
  const toggleMidStay = (date: string) =>
    setMidStayPicked((prev) => (prev.includes(date) ? prev.filter((d) => d !== date) : [...prev, date]));
  const shortDate = (iso: string) =>
    new Date(`${iso}T00:00:00Z`).toLocaleDateString(
      { pt: 'pt-PT', en: 'en-GB', es: 'es-ES', de: 'de-DE' }[locale] || 'en-GB',
      { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }
    );

  const petTotal = petOptIn ? petFee + petDeposit : 0;

  const total = subTotal - discountAmount + cleaningFee + midStayTotal + petTotal;

  const minNightsViolated = nights > 0 && nights < minNights;
  const datesComplete = Boolean(range.checkIn && range.checkOut);
  // No season covering the check-in means the dates have no price yet.
  const unpriced = datesComplete && (!activeSeason || unpricedNights > 0);
  // Same rules the API enforces: minimum nights, and Saturday-to-Saturday
  // when the season limits check-in days.
  const stayViolation = useMemo(() => {
    if (!datesComplete || !activeSeason || !range.checkIn || !range.checkOut) return null;
    return checkStayRules(activeSeason, range.checkIn, range.checkOut, nights);
  }, [datesComplete, activeSeason, range.checkIn, range.checkOut, nights]);

  const canSubmit =
    datesComplete &&
    !unpriced &&
    !stayViolation &&
    !minNightsViolated &&
    termsAccepted &&
    !loading;

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canSubmit || !range.checkIn || !range.checkOut) return;
    setLoading(true);
    setError(null);

    const formData = new FormData(e.currentTarget);
    const cribRequested = formData.get('crib') === 'on';
    const userMessage = (formData.get('message') as string) || '';
    const finalMessage = cribRequested
      ? userMessage
        ? `${userMessage}\n\n[${t('cribRequested')}]`
        : `[${t('cribRequested')}]`
      : userMessage;

    const data = {
      name: formData.get('name') as string,
      email: formData.get('email') as string,
      phone: formData.get('phone') as string,
      country: (formData.get('country') as string) || null,
      locale,
      checkIn: range.checkIn,
      checkOut: range.checkOut,
      guests: formData.get('guests') as string,
      message: finalMessage,
      needsCrib: cribRequested,
      nights,
      price_per_night: pricePerNight,
      cleaning_fee: cleaningFee,
      discount_percent: discountPercent,
      discount_amount: discountAmount,
      midStayDates: midStaySelected,
      pet: petOptIn,
      total_price: total,
    };

    try {
      // 1. Create booking (pending)
      const res = await fetch('/api/booking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });

      const result = await res.json();

      if (!res.ok) {
        setError(result.error || 'Something went wrong');
        setLoading(false);
        return;
      }

      const bookingId = result.booking?.id;
      if (!bookingId) {
        setError('Booking created but missing ID');
        setLoading(false);
        return;
      }

      // 2. Create Stripe Checkout Session and redirect
      const checkoutRes = await fetch('/api/checkout/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookingId, locale, attribution: getAttribution() }),
      });

      const checkoutResult = await checkoutRes.json();

      if (!checkoutRes.ok || !checkoutResult.url) {
        setError(checkoutResult.error || 'Failed to start payment');
        setLoading(false);
        return;
      }

      // Track begin_checkout conversion event
      trackGA4Event('begin_checkout', {
        currency: 'EUR',
        value: total,
        items: [
          {
            item_name: 'Villa Solria Booking',
            quantity: nights,
            price: pricePerNight,
          },
        ],
      });
      // event_id MUST match server-side (lib/meta-capi.ts -> eventIdFor.initiateCheckout)
      // so that the browser Pixel and the CAPI server event deduplicate.
      trackMetaEvent('InitiateCheckout', {
        currency: 'EUR',
        value: total,
        num_items: 1,
        eventID: `checkout_${bookingId}`,
      });

      // Redirect to Stripe Checkout
      window.location.href = checkoutResult.url;
    } catch {
      setError('Network error. Please try again.');
      setLoading(false);
    }
  };

  if (submitted) {
    return (
      <div className="bg-green-50 border border-green-200 rounded-2xl p-8 text-center">
        <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-4">
          <Send size={24} className="text-green-600" />
        </div>
        <p className="text-green-800 font-medium text-lg">{t('success')}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Long-stay discount pills — surfaced above the calendar so guests see
          the savings while picking dates. */}
      {discountPills.length > 0 && (
        <div className="rounded-xl border border-accent/20 bg-gradient-to-r from-accent/5 to-emerald-50 p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3 text-xs sm:text-sm">
            <span className="font-semibold text-accent inline-flex items-center gap-1.5">
              <span aria-hidden>💸</span>
              {td('eyebrow')}
            </span>
            {discountPills.map((p) => (
              <span
                key={p.nights}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-white rounded-full border border-accent/20 text-gray-700 font-medium shadow-sm"
              >
                <span className="font-bold text-accent">−{p.percent}%</span>
                <span className="text-gray-500">·</span>
                <span>{p.nights}+ {tc('nights')}</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Availability calendar */}
      <AvailabilityCalendar value={range} onChange={setRange} minNights={minNights} />

      {/* Price breakdown */}
      {datesComplete && nights > 0 && seasonsLoading && (
        <div className="bg-white rounded-2xl p-6 border border-gray-100 shadow-sm animate-pulse">
          <div className="h-5 bg-gray-200 rounded w-1/3 mb-4" />
          <div className="space-y-3">
            <div className="flex justify-between">
              <div className="h-4 bg-gray-200 rounded w-2/5" />
              <div className="h-4 bg-gray-200 rounded w-16" />
            </div>
            <div className="flex justify-between">
              <div className="h-4 bg-gray-200 rounded w-1/4" />
              <div className="h-4 bg-gray-200 rounded w-12" />
            </div>
            <div className="border-t border-gray-200 my-2" />
            <div className="flex justify-between">
              <div className="h-5 bg-gray-200 rounded w-1/5" />
              <div className="h-5 bg-gray-200 rounded w-20" />
            </div>
          </div>
        </div>
      )}
      {datesComplete && nights > 0 && !seasonsLoading && (
        <div className="bg-white rounded-2xl p-6 border border-gray-100 shadow-sm">
          <h3 className="text-lg font-semibold text-gray-900 mb-4">{tp('title')}</h3>

          {unpriced && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-center gap-2 mb-4">
              <AlertCircle size={16} className="text-amber-600 shrink-0" />
              <p className="text-amber-800 text-sm">
                Ainda não temos tarifa publicada para estas datas. Contacte-nos e
                respondemos com um orçamento.
              </p>
            </div>
          )}

          {stayViolation && stayViolation.code !== 'min_nights' && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-center gap-2 mb-4">
              <AlertCircle size={16} className="text-amber-600 shrink-0" />
              <p className="text-amber-800 text-sm">{describeViolation(stayViolation)}</p>
            </div>
          )}

          {minNightsViolated && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-center gap-2 mb-4">
              <AlertCircle size={16} className="text-amber-600 shrink-0" />
              <p className="text-amber-800 text-sm">
                {tc('minNightsWarning', { count: minNights })}
              </p>
            </div>
          )}

          <div className="space-y-2 text-sm">
            <div className="flex justify-between text-gray-600">
              <span>
                {nights} × {averageNightly}&euro; {tp('perNight')}
              </span>
              <span>{subTotal.toFixed(0)}&euro;</span>
            </div>
            {discountPercent > 0 && (
              <div className="flex justify-between text-green-600">
                <span>{tp('discount', { percent: discountPercent })}</span>
                <span>-{discountAmount.toFixed(0)}&euro;</span>
              </div>
            )}
            {nudge && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 my-1">
                <p className="text-amber-800 text-xs">
                  {td('addNightsNudge', {
                    count: nudge.extra,
                    percent: nudge.percent,
                    amount: nudge.savings,
                  })}
                </p>
              </div>
            )}
            <div className="flex justify-between text-gray-600">
              <span>{tp('cleaningFee')}</span>
              <span>+{cleaningFee.toFixed(0)}&euro;</span>
            </div>
            {(midStayEligible || petFee + petDeposit > 0) && (
              <div className="pt-3 mt-1 space-y-2.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-400">{tp('extras')}</p>

                {midStayEligible && (
                  <div className="rounded-xl border border-gray-200 p-3.5">
                    <div className="flex items-start gap-3">
                      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent/10 text-accent">
                        <Sparkles size={16} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <p className="font-medium text-gray-900">{tp('midStayTitle')}</p>
                          <span className="shrink-0 text-gray-900">
                            {midStayTotal > 0 ? `+${midStayTotal.toFixed(0)}€` : ''}
                          </span>
                        </div>
                        <p className="text-xs text-gray-500">{tp('midStayHint', { price: midStayFee })}</p>
                        <div className="mt-2.5 flex flex-wrap gap-2">
                          {midStayDates.map((d, i) => {
                            const on = midStaySelected.includes(d);
                            return (
                              <button
                                key={d}
                                type="button"
                                onClick={() => toggleMidStay(d)}
                                aria-pressed={on}
                                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-colors ${
                                  on
                                    ? 'border-accent bg-accent text-white'
                                    : 'border-gray-300 bg-white text-gray-700 hover:border-accent/60'
                                }`}
                              >
                                {on && <Check size={12} />}
                                <span className="font-medium">{tp('weekN', { n: i + 1 })}</span>
                                <span className={on ? 'text-white/80' : 'text-gray-400'}>· {shortDate(d)}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {petFee + petDeposit > 0 && (
                  <label
                    className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition-colors ${
                      petOptIn ? 'border-accent bg-accent/5' : 'border-gray-200'
                    }`}
                  >
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent/10 text-accent">
                      <PawPrint size={16} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="font-medium text-gray-900">{tp('bringingDog')}</span>
                        <span className="shrink-0 text-gray-900">{petOptIn ? `+${(petFee + petDeposit).toFixed(0)}€` : ''}</span>
                      </span>
                      <span className="block text-xs text-gray-500">
                        {tp('petHint', { fee: petFee, deposit: petDeposit })}
                      </span>
                    </span>
                    <input
                      type="checkbox"
                      checked={petOptIn}
                      onChange={(e) => setPetOptIn(e.target.checked)}
                      className="mt-2 h-4 w-4 shrink-0 cursor-pointer rounded accent-accent"
                    />
                  </label>
                )}
              </div>
            )}
            <div className="border-t border-gray-200 my-2" />
            <div className="flex justify-between font-semibold text-gray-900 text-base">
              <span>{tp('total')}</span>
              <span>{total.toFixed(0)}&euro;</span>
            </div>
          </div>

          <div className="mt-4 text-xs text-gray-400 text-center">
            {formatDateDisplay(range.checkIn!, locale)} → {formatDateDisplay(range.checkOut!, locale)}
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-5">
        {error && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-4 flex items-center gap-3">
            <AlertCircle size={18} className="text-red-500 shrink-0" />
            <p className="text-red-700 text-sm">{error}</p>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="name" className="block text-sm font-medium text-gray-700 mb-1.5">
              {t('name')} *
            </label>
            <input
              type="text"
              id="name"
              name="name"
              required
              placeholder={t('namePlaceholder')}
              className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:ring-2 focus:ring-accent/20 focus:border-accent outline-none transition-all bg-white"
            />
          </div>
          <div>
            <label htmlFor="email" className="block text-sm font-medium text-gray-700 mb-1.5">
              {t('email')} *
            </label>
            <input
              type="email"
              id="email"
              name="email"
              required
              placeholder={t('emailPlaceholder')}
              className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:ring-2 focus:ring-accent/20 focus:border-accent outline-none transition-all bg-white"
            />
          </div>
        </div>

        <div>
          <label htmlFor="country" className="block text-sm font-medium text-gray-700 mb-1.5">
            {locale === 'pt' ? 'País' : locale === 'es' ? 'País' : locale === 'de' ? 'Land' : 'Country'}
          </label>
          <select
            id="country"
            name="country"
            defaultValue=""
            className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:ring-2 focus:ring-accent/20 focus:border-accent outline-none transition-all bg-white"
          >
            <option value="">—</option>
            {COUNTRIES.map((c) => (
              <option key={c.code} value={c.code}>
                {c.flag} {c.name_pt}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="phone" className="block text-sm font-medium text-gray-700 mb-1.5">
              {t('phone')}
            </label>
            <input
              type="tel"
              id="phone"
              name="phone"
              placeholder={t('phonePlaceholder')}
              className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:ring-2 focus:ring-accent/20 focus:border-accent outline-none transition-all bg-white"
            />
          </div>
          <div>
            <label htmlFor="guests" className="block text-sm font-medium text-gray-700 mb-1.5">
              {t('guests')} *
            </label>
            <select
              id="guests"
              name="guests"
              required
              defaultValue="2"
              className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:ring-2 focus:ring-accent/20 focus:border-accent outline-none transition-all bg-white"
            >
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Crib option */}
        <div className="bg-accent/5 border border-accent/20 rounded-xl p-4">
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              name="crib"
              className="mt-0.5 w-4 h-4 accent-accent rounded cursor-pointer"
            />
            <div>
              <span className="text-sm font-medium text-gray-900 block">
                👶 {t('cribLabel')}
              </span>
              <span className="text-xs text-gray-500">{t('cribDesc')}</span>
            </div>
          </label>
        </div>

        <div>
          <label htmlFor="message" className="block text-sm font-medium text-gray-700 mb-1.5">
            {t('message')}
          </label>
          <textarea
            id="message"
            name="message"
            rows={4}
            placeholder={t('messagePlaceholder')}
            className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:ring-2 focus:ring-accent/20 focus:border-accent outline-none transition-all bg-white resize-none"
          />
        </div>

        {/* Cancellation policy summary */}
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 flex items-start gap-3">
          <ShieldCheck size={18} className="text-blue-600 shrink-0 mt-0.5" />
          <div className="text-sm text-blue-900">
            <p className="font-medium">{t('cancellationTitle')}</p>
            <p className="text-blue-700 text-xs mt-0.5">{t('cancellationDesc')}</p>
          </div>
        </div>

        {/* Payment deadline notice */}
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-start gap-3">
          <span className="text-amber-600 shrink-0 mt-0.5 text-lg">⏰</span>
          <div className="text-sm text-amber-900">
            <p className="font-medium">{t('paymentDeadlineTitle')}</p>
            <p className="text-amber-700 text-xs mt-0.5">{t('paymentDeadlineDesc')}</p>
          </div>
        </div>

        {/* Terms acceptance */}
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-4">
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={termsAccepted}
              onChange={(e) => setTermsAccepted(e.target.checked)}
              required
              className="mt-0.5 w-4 h-4 accent-accent rounded cursor-pointer shrink-0"
            />
            <span className="text-xs text-gray-700 leading-relaxed">
              {t.rich('acceptTerms', {
                terms: (chunks) => (
                  <a
                    href={`/${locale}/legal/terms`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent underline hover:no-underline font-medium"
                  >
                    {chunks}
                  </a>
                ),
                privacy: (chunks) => (
                  <a
                    href={`/${locale}/legal/privacy`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent underline hover:no-underline font-medium"
                  >
                    {chunks}
                  </a>
                ),
              })}
            </span>
          </label>
        </div>

        <TrustStrip />

        <button
          type="submit"
          disabled={!canSubmit}
          className="w-full py-3.5 bg-accent text-white font-semibold rounded-xl hover:bg-accent-hover transition-colors shadow-sm disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2"
        >
          {loading ? (
            t('sending')
          ) : (
            <>
              <Send size={18} />
              {datesComplete ? tp('proceedBooking') : t('submit')}
            </>
          )}
        </button>
      </form>
    </div>
  );
}
