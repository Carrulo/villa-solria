'use client';

import { useTranslations, useLocale } from 'next-intl';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CalendarX2,
  Check,
  CreditCard,
  Landmark,
  Lock,
  PawPrint,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { describeViolation } from '@/lib/stay-rules';
import { MAX_PETS } from '@/lib/pricing';
import { countryOptions } from '@/lib/countries';
import { addDaysISO, dateLabel, money } from '@/lib/format';
import AvailabilityCalendar from './AvailabilityCalendar';
import { seasonFor, useBooking } from './BookingProvider';
import { getAttribution, trackGA4Event, trackMetaEvent } from './Analytics';
import TrustStrip from './TrustStrip';

const FIELD =
  'w-full px-4 py-3 border border-gray-300 rounded-xl text-base sm:text-sm focus:ring-2 focus:ring-accent/20 focus:border-accent outline-none transition-colors bg-white';
const LABEL = 'block text-sm font-medium text-gray-700 mb-1.5';

/** Free until 14 days before arrival, half until 7, nothing after: Terms §3. */
function cancellation(checkIn: string) {
  const today = new Date().toISOString().slice(0, 10);
  const free = addDaysISO(checkIn, -14);
  const half = addDaysISO(checkIn, -7);
  if (free >= today) return { kind: 'free' as const, until: free };
  if (half >= today) return { kind: 'half' as const, until: half };
  return { kind: 'none' as const, until: null };
}

const isInternational = (phone: string) => /^\s*(\+|00)/.test(phone);

/** "07700 900123" with the UK chosen → "+44 7700 900123". */
function fullPhone(typed: string, dial: string, country: string): string {
  const phone = typed.trim();
  if (!phone) return '';
  if (isInternational(phone)) return phone.replace(/^00/, '+');
  if (!dial) return phone;
  // Italian numbers keep their leading zero abroad; everyone else drops it.
  return `${dial} ${country === 'IT' ? phone : phone.replace(/^0/, '')}`;
}

export default function BookingForm() {
  const t = useTranslations('form');
  const tp = useTranslations('priceBreakdown');
  const tb = useTranslations('payBox');
  const tc = useTranslations('calendar');
  const td = useTranslations('discounts');
  const locale = useLocale();
  const uid = useId();
  const detailsRef = useRef<HTMLFormElement>(null);

  const {
    range, guests, setGuests, pets, setPets, toggleMidStay, petFee, petDeposit, depositPercent,
    seasons, loading: ratesLoading, gbpRate, stay, load,
  } = useBooking();
  useEffect(load, [load]);

  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [country, setCountry] = useState('');
  const [phone, setPhone] = useState('');
  const [viewMonth, setViewMonth] = useState(() => {
    const d = range.checkIn ?? new Date().toISOString();
    return `${d.slice(0, 7)}-01`;
  });

  const countries = useMemo(() => countryOptions(locale), [locale]);
  const dialOf = (code: string) =>
    [...countries.first, ...countries.rest].find((c) => c.code === code)?.dial ?? '';

  const eur = (n: number) => money(n, locale);
  const nightsLabel = (n: number) => tc('nightsCount', { count: n });

  // The discounts that apply to what is on screen: the chosen arrival, or the
  // month being looked at.
  const shownSeason = seasonFor(seasons, range.checkIn ?? viewMonth);
  const discountPills = shownSeason
    ? [
        { nights: 7, percent: Number(shownSeason.weekly_discount) || 0 },
        { nights: 14, percent: Number(shownSeason.biweekly_discount) || 0 },
        { nights: 28, percent: Number(shownSeason.monthly_discount) || 0 },
      ].filter((p) => p.percent > 0)
    : [];

  // If a few more nights unlock a bigger discount, say so.
  const nudge = useMemo(() => {
    const s = stay?.arrivalSeason;
    if (!stay || !s) return null;
    const rate = Number(s.price_per_night) || 0;
    const next = [
      { at: 7, percent: Number(s.weekly_discount) || 0 },
      { at: 14, percent: Number(s.biweekly_discount) || 0 },
      { at: 28, percent: Number(s.monthly_discount) || 0 },
    ].find((c) => c.at > stay.nights && c.at - stay.nights <= 4 && c.percent > stay.discountPercent);
    if (!next) return null;
    const savings = Math.round(rate * next.at * (next.percent / 100)) - stay.discountAmount;
    return savings > 0 ? { extra: next.at - stay.nights, percent: next.percent, savings } : null;
  }, [stay]);

  const priced = !!stay && !stay.unpriced && !ratesLoading;
  const bookable = priced && !stay.violation;
  const canSubmit = bookable && termsAccepted && !sending;
  const dueToday = stay ? Math.round(stay.total * depositPercent) / 100 : 0;
  const cancel = range.checkIn ? cancellation(range.checkIn) : null;

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canSubmit || !stay || !range.checkIn || !range.checkOut) return;
    setSending(true);
    setError(null);

    const fail = (status: number, message?: string) => {
      const known =
        message === 'Dates not open yet' || message === 'Dates not priced yet'
          ? 'errorNotOpen'
          : status === 409
            ? 'errorTaken'
            : 'errorGeneric';
      setError(t(known));
      setSending(false);
    };

    const formData = new FormData(e.currentTarget);
    const cribRequested = formData.get('crib') === 'on';
    const userMessage = (formData.get('message') as string) || '';
    const cribNote = `[${t('cribRequested')}]`;
    const phoneValue = fullPhone(phone, dialOf(country), country);

    try {
      // 1. Create booking (pending). The server prices it again.
      const res = await fetch('/api/booking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: formData.get('name'),
          email: formData.get('email'),
          phone: phoneValue,
          country: country || null,
          locale,
          checkIn: range.checkIn,
          checkOut: range.checkOut,
          guests: String(guests),
          message: cribRequested ? [userMessage, cribNote].filter(Boolean).join('\n\n') : userMessage,
          needsCrib: cribRequested,
          midStayDates: stay.midStayDates,
          pets,
        }),
      });
      const result = await res.json();
      const bookingId = result.booking?.id;
      if (!res.ok || !bookingId) return fail(res.status, result.error);

      // 2. Create Stripe Checkout Session and redirect
      const checkoutRes = await fetch('/api/checkout/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookingId, locale, attribution: getAttribution() }),
      });
      const checkout = await checkoutRes.json();
      if (!checkoutRes.ok || !checkout.url) return fail(checkoutRes.status, checkout.error);

      trackGA4Event('begin_checkout', {
        currency: 'EUR',
        value: stay.total,
        items: [
          { item_name: 'Villa Solria Booking', quantity: stay.nights, price: stay.averageNightly },
        ],
      });
      // event_id MUST match server-side (lib/meta-capi.ts -> eventIdFor.initiateCheckout)
      // so that the browser Pixel and the CAPI server event deduplicate.
      trackMetaEvent('InitiateCheckout', {
        currency: 'EUR',
        value: stay.total,
        num_items: 1,
        eventID: `checkout_${bookingId}`,
      });

      window.location.href = checkout.url;
    } catch {
      fail(0);
    }
  };

  const dateTile = (label: string, iso: string | null) => (
    <div
      className={`rounded-xl border px-2 py-2.5 text-center ${iso ? 'border-accent bg-accent/5' : 'border-gray-300 bg-white'}`}
    >
      <div className="text-xs font-medium text-gray-600">{label}</div>
      <div className={`mt-0.5 text-sm font-bold ${iso ? 'text-accent' : 'text-gray-500'}`}>
        {iso ? dateLabel(iso, locale, { day: 'numeric', month: 'short', year: '2-digit' }) : '—'}
      </div>
    </div>
  );

  const warning = (text: string) => (
    <div className="mb-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3">
      <AlertCircle size={16} className="mt-0.5 shrink-0 text-amber-700" />
      <p className="text-sm text-amber-900">{text}</p>
    </div>
  );

  return (
    <div className="space-y-6">
      {discountPills.length > 0 && (
        <div className="flex flex-wrap items-center justify-center gap-2 text-sm">
          <span className="font-semibold text-gray-900">
            {td('forMonth', { month: dateLabel(range.checkIn ?? viewMonth, locale, { month: 'long' }) })}
          </span>
          {discountPills.map((p) => (
            <span
              key={p.nights}
              className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-white px-2.5 py-1 text-gray-700"
            >
              <span className="font-bold text-accent">−{p.percent}%</span>
              {td('fromNights', { nights: p.nights })}
            </span>
          ))}
        </div>
      )}

      <div className="mx-auto grid max-w-lg grid-cols-3 gap-2">
        {dateTile(tc('checkIn'), range.checkIn)}
        {dateTile(tc('checkOut'), range.checkOut)}
        <label className="relative rounded-xl border border-gray-300 bg-white px-2 py-2.5 text-center focus-within:border-accent">
          <span className="block text-xs font-medium text-gray-600">{t('guestsShort')}</span>
          <select
            value={guests}
            onChange={(e) => setGuests(Number(e.target.value))}
            aria-label={t('guests')}
            className="mt-0.5 w-full cursor-pointer bg-transparent text-center text-sm font-bold text-accent outline-none [text-align-last:center]"
          >
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>

      <AvailabilityCalendar viewMonth={viewMonth} onViewMonthChange={setViewMonth} />

      {stay && ratesLoading && (
        <div className="h-48 animate-pulse rounded-2xl border border-gray-200 bg-gray-100" />
      )}

      {stay && !ratesLoading && (
        <section className="rounded-2xl border border-gray-200 bg-white p-5 sm:p-6">
          <h3 className="mb-4 text-lg font-semibold text-gray-900">{tp('title')}</h3>
          {stay.unpriced && warning(t('unpriced'))}
          {stay.violation && warning(describeViolation(stay.violation, locale))}

          {!stay.unpriced && (
            <div className="space-y-2 text-sm tabular-nums">
              <div className="flex justify-between gap-4 text-gray-700">
                <span>
                  {nightsLabel(stay.nights)} × {eur(stay.averageNightly)}
                </span>
                <span>{eur(stay.subTotal)}</span>
              </div>
              {stay.discountPercent > 0 && (
                <div className="flex justify-between gap-4 text-green-700">
                  <span>{tp('discount', { percent: stay.discountPercent })}</span>
                  <span>−{eur(stay.discountAmount)}</span>
                </div>
              )}
              {nudge && (
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  {td('addNightsNudge', {
                    count: nudge.extra,
                    percent: nudge.percent,
                    amount: eur(nudge.savings),
                  })}
                </p>
              )}
              <div className="flex justify-between gap-4 text-gray-700">
                <span>{tp('cleaningFee')}</span>
                <span>+{eur(stay.cleaningFee)}</span>
              </div>

              {(stay.midStayOffered.length > 0 || petFee + petDeposit > 0) && (
                <div className="space-y-2.5 pt-3">
                  <p className="text-sm font-semibold text-gray-900">{tp('extras')}</p>

                  {stay.midStayOffered.length > 0 && (
                    <div className="flex items-start gap-3 rounded-xl border border-gray-200 p-3.5">
                      <Sparkles size={18} className="mt-0.5 shrink-0 text-accent" aria-hidden />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2 text-gray-900">
                          <p className="font-medium">{tp('midStayTitle')}</p>
                          {stay.midStayTotal > 0 && <span>+{eur(stay.midStayTotal)}</span>}
                        </div>
                        <p className="text-xs text-gray-600">
                          {tp('midStayHint', { price: eur(stay.midStayFee) })}
                        </p>
                        <div className="mt-2.5 flex flex-wrap gap-2">
                          {stay.midStayOffered.map((d, i) => {
                            const on = stay.midStayDates.includes(d);
                            return (
                              <button
                                key={d}
                                type="button"
                                onClick={() => toggleMidStay(d)}
                                aria-pressed={on}
                                className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-xs transition-colors ${
                                  on
                                    ? 'border-accent bg-accent text-white'
                                    : 'border-gray-300 bg-white text-gray-700 hover:border-accent'
                                }`}
                              >
                                {on && <Check size={12} />}
                                <span className="font-medium">{tp('weekN', { n: i + 1 })}</span>
                                <span>
                                  · {dateLabel(d, locale, { weekday: 'short', day: 'numeric', month: 'short' })}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}

                  {petFee + petDeposit > 0 && (
                    <div
                      className={`flex items-start gap-3 rounded-xl border p-3.5 transition-colors ${
                        pets > 0 ? 'border-accent bg-accent/5' : 'border-gray-200'
                      }`}
                    >
                      <PawPrint size={18} className="mt-0.5 shrink-0 text-accent" aria-hidden />
                      <div className="min-w-0 flex-1">
                        <label htmlFor={`${uid}pets`} className="flex items-baseline justify-between gap-2 text-gray-900">
                          <span className="font-medium">{tp('dogs')}</span>
                          {pets > 0 && <span>+{eur(petFee * pets + petDeposit)}</span>}
                        </label>
                        <p className="text-xs text-gray-600">
                          {tp('petHint', { fee: eur(petFee), deposit: eur(petDeposit) })}
                        </p>
                      </div>
                      <select
                        id={`${uid}pets`}
                        value={pets}
                        onChange={(e) => setPets(Number(e.target.value))}
                        className="min-h-11 shrink-0 rounded-xl border border-gray-300 bg-white px-3 text-base"
                      >
                        {Array.from({ length: MAX_PETS + 1 }, (_, n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              <div className="mt-3 flex justify-between gap-4 border-t border-gray-200 pt-3 text-base font-semibold text-gray-900">
                <span>{tp('total')}</span>
                <span>{eur(stay.total)}</span>
              </div>
            </div>
          )}
        </section>
      )}

      {/* What the guest commits to, before being asked for anything. */}
      {bookable && cancel && (
        <section className="rounded-2xl border border-gray-200 bg-white p-5 sm:p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h3 className="text-lg font-semibold text-gray-900">{tb('dueToday')}</h3>
            <p className="text-2xl font-bold tabular-nums text-gray-900">{eur(dueToday)}</p>
          </div>
          <p className="mt-1 text-sm text-gray-600">
            {depositPercent === 100 ? tb('paidInFull') : tb('restLater', { amount: eur(stay.total - dueToday) })}
            {gbpRate && locale === 'en' && (
              <> {tb('gbp', { amount: money(dueToday * gbpRate, locale, 'GBP') })}</>
            )}
          </p>

          <ul className="mt-4 space-y-3 text-sm text-gray-700">
            <li className="flex gap-3">
              {cancel.kind === 'none' ? (
                <CalendarX2 size={18} className="mt-0.5 shrink-0 text-amber-700" aria-hidden />
              ) : (
                <ShieldCheck size={18} className="mt-0.5 shrink-0 text-green-700" aria-hidden />
              )}
              <span>
                <strong className="font-semibold text-gray-900">
                  {cancel.until
                    ? tb(cancel.kind === 'free' ? 'freeUntil' : 'halfUntil', {
                        date: dateLabel(cancel.until, locale, { day: 'numeric', month: 'long', year: 'numeric' }),
                      })
                    : tb('noRefund')}
                </strong>{' '}
                {cancel.kind === 'free' && tb('afterFree')} {cancel.until && tb('refundTime')}
              </span>
            </li>
            <li className="flex gap-3">
              <Lock size={18} className="mt-0.5 shrink-0 text-gray-500" aria-hidden />
              <span>{pets > 0 && petDeposit > 0 ? tb('depositDog', { amount: eur(petDeposit) }) : tb('noDeposit')}</span>
            </li>
            <li className="flex gap-3">
              <Landmark size={18} className="mt-0.5 shrink-0 text-gray-500" aria-hidden />
              <span>{tb('touristTax')}</span>
            </li>
            <li className="flex gap-3">
              <CreditCard size={18} className="mt-0.5 shrink-0 text-gray-500" aria-hidden />
              <span>{tb('payment')}</span>
            </li>
          </ul>
        </section>
      )}

      <form ref={detailsRef} onSubmit={handleSubmit} className="scroll-mt-24 space-y-5">
        <h3 className="text-lg font-semibold text-gray-900">{t('yourDetails')}</h3>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={`${uid}name`} className={LABEL}>
              {t('name')} *
            </label>
            <input id={`${uid}name`} name="name" type="text" required autoComplete="name" placeholder={t('namePlaceholder')} className={FIELD} />
          </div>
          <div>
            <label htmlFor={`${uid}email`} className={LABEL}>
              {t('email')} *
            </label>
            <input id={`${uid}email`} name="email" type="email" required autoComplete="email" placeholder={t('emailPlaceholder')} className={FIELD} />
          </div>
          <div>
            <label htmlFor={`${uid}country`} className={LABEL}>
              {t('country')}
            </label>
            <select
              id={`${uid}country`}
              value={country}
              onChange={(e) => {
                const next = e.target.value;
                setCountry(next);
              }}
              className={FIELD}
            >
              <option value="">{t('countryPlaceholder')}</option>
              {countries.first.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.flag} {c.name}
                </option>
              ))}
              <option disabled>──────────</option>
              {countries.rest.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.flag} {c.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${uid}phone`} className={LABEL}>
              {t('phone')}
            </label>
            {/* The code sits beside the field, not in it: typed over or typed
                in front of, it used to end up in the wrong place. */}
            <div className="flex items-stretch gap-2">
              {dialOf(country) && !isInternational(phone) && (
                <span
                  id={`${uid}dial`}
                  className="flex items-center rounded-xl border border-gray-300 bg-gray-100 px-3 text-base text-gray-700 sm:text-sm"
                >
                  {dialOf(country)}
                </span>
              )}
              <input
                id={`${uid}phone`}
                type="tel"
                autoComplete="tel"
                aria-describedby={dialOf(country) && !isInternational(phone) ? `${uid}dial` : undefined}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder={dialOf(country) ? undefined : t('phonePlaceholder')}
                className={`${FIELD} min-w-0`}
              />
            </div>
          </div>
        </div>

        <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-gray-200 bg-white p-4">
          <input type="checkbox" name="crib" className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-accent" />
          <span>
            <span className="block text-sm font-medium text-gray-900">{t('cribLabel')}</span>
            <span className="text-xs text-gray-600">{t('cribDesc')}</span>
          </span>
        </label>

        <div>
          <label htmlFor={`${uid}message`} className={LABEL}>
            {t('message')}
          </label>
          <textarea id={`${uid}message`} name="message" rows={3} placeholder={t('messagePlaceholder')} className={`${FIELD} resize-none`} />
        </div>

        <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-gray-200 bg-white p-4">
          <input
            type="checkbox"
            checked={termsAccepted}
            onChange={(e) => setTermsAccepted(e.target.checked)}
            required
            className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-accent"
          />
          <span className="text-sm leading-relaxed text-gray-700">
            {t.rich('acceptTerms', {
              terms: (chunks) => (
                <a href={`/${locale}/legal/terms`} target="_blank" rel="noopener noreferrer" className="font-medium text-accent underline hover:no-underline">
                  {chunks}
                </a>
              ),
              privacy: (chunks) => (
                <a href={`/${locale}/legal/privacy`} target="_blank" rel="noopener noreferrer" className="font-medium text-accent underline hover:no-underline">
                  {chunks}
                </a>
              ),
            })}
          </span>
        </label>

        <TrustStrip />

        {error && (
          <div role="alert" className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4">
            <AlertCircle size={18} className="mt-0.5 shrink-0 text-red-600" />
            <p className="text-sm text-red-800">{error}</p>
          </div>
        )}

        <button
          type="submit"
          disabled={!canSubmit}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-accent py-3.5 font-semibold text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-gray-300 disabled:text-gray-700"
        >
          {sending
            ? t('sending')
            : bookable
              ? tp('payNow', { amount: eur(dueToday) })
              : t('chooseDates')}
        </button>
      </form>

      {/* Follows the guest through the whole form, then rests under it. */}
      <div className="sticky bottom-(--dock,0px) z-20 -mx-4 border-t border-gray-200 bg-white px-4 py-3 shadow-[0_-4px_16px_rgba(0,0,0,0.08)] sm:mx-0 sm:rounded-xl sm:border">
        <div className="flex items-center justify-between gap-3" aria-live="polite">
          <div className="min-w-0 text-sm text-gray-600">
            {range.checkIn ? (
              <>
                <p className="truncate font-medium text-gray-900">
                  {dateLabel(range.checkIn, locale, { day: 'numeric', month: 'short' })} –{' '}
                  {range.checkOut ? dateLabel(range.checkOut, locale) : '…'}
                </p>
                <p className="truncate">
                  {stay ? `${nightsLabel(stay.nights)} · ` : ''}
                  {t('guestsCount', { count: guests })}
                </p>
              </>
            ) : (
              <p className="font-medium text-gray-900">{t('chooseDates')}</p>
            )}
          </div>
          {priced && (
            <div className="flex shrink-0 items-center gap-3">
              <div className="text-right">
                <p className="text-xs text-gray-600">{tp('total')}</p>
                <p className="text-lg font-bold leading-tight tabular-nums text-gray-900">{eur(stay.total)}</p>
              </div>
              {bookable && (
                <button
                  type="button"
                  onClick={() => detailsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                  className="min-h-11 rounded-full bg-accent px-4 text-sm font-semibold text-white transition-colors hover:bg-accent-hover"
                >
                  {t('continue')}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
