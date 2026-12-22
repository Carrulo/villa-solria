'use client';

import { useMemo, useState } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { getHolidays, localeToCountry } from '@/lib/holidays';
import { addDaysISO, dateLabel, localeTag, money } from '@/lib/format';
import { seasonFor, useBooking } from './BookingProvider';

/** Six weeks, always: a month's grid must not change height as you page. */
const CELLS = 42;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function monthStart(iso: string, delta: number): string {
  const d = new Date(`${iso.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + delta);
  return d.toISOString().slice(0, 10);
}

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Diagonal hatch, so "taken" does not rely on colour alone. */
const HATCH = {
  backgroundImage:
    'repeating-linear-gradient(135deg, #e5e7eb 0 2px, transparent 2px 7px)',
} as const;

export default function AvailabilityCalendar({
  viewMonth,
  onViewMonthChange,
}: {
  /** First day of the month on the left, YYYY-MM-01. */
  viewMonth: string;
  onViewMonthChange: (month: string) => void;
}) {
  const t = useTranslations('calendar');
  const locale = useLocale();
  const { range, setRange, seasons, blocked, openUntil, loading } = useBooking();
  const { checkIn, checkOut } = range;
  const [hoverDate, setHoverDate] = useState<string | null>(null);
  const today = localToday();

  const holidays = useMemo(() => {
    const country = localeToCountry(locale);
    const years = new Set([viewMonth, monthStart(viewMonth, 1)].map((m) => Number(m.slice(0, 4))));
    const map = new Map<string, string>();
    for (const y of years) for (const [k, v] of getHolidays(y, country)) map.set(k, v);
    return map;
  }, [locale, viewMonth]);

  const weekdays = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) =>
        new Date(Date.UTC(2024, 0, i + 1))
          .toLocaleDateString(localeTag(locale), { weekday: 'short', timeZone: 'UTC' })
          .slice(0, 3)
      ),
    [locale]
  );

  // The first taken night after check-in. Leaving that morning is fine — the
  // next guest only arrives in the afternoon — but no later than that.
  const lastCheckout = useMemo(() => {
    if (!checkIn || checkOut) return null;
    for (let i = 1, iso = addDaysISO(checkIn, 1); i < 400; i++, iso = addDaysISO(iso, 1)) {
      if (blocked.has(iso)) return iso;
    }
    return null;
  }, [checkIn, checkOut, blocked]);

  const handleDayClick = (iso: string) => {
    const extends_ = checkIn && !checkOut && iso > checkIn && (!lastCheckout || iso <= lastCheckout);
    setRange(extends_ ? { checkIn, checkOut: iso } : { checkIn: iso, checkOut: null });
  };

  const renderMonth = (month: string) => {
    const offset = (new Date(`${month}T00:00:00Z`).getUTCDay() + 6) % 7;
    const first = addDaysISO(month, -offset);

    return (
      <div className="min-w-0">
        <div className="mb-3 text-center text-base font-bold text-gray-900 first-letter:uppercase">
          {dateLabel(month, locale, { month: 'long', year: 'numeric' })}
        </div>

        <div className="mb-1 grid grid-cols-7">
          {weekdays.map((w, i) => (
            <div key={i} className="py-2 text-center text-xs font-semibold text-gray-500">
              {w}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-px overflow-hidden rounded-xl border border-gray-200 bg-gray-100">
          {Array.from({ length: CELLS }, (_, i) => {
            const iso = addDaysISO(first, i);
            if (iso.slice(0, 7) !== month.slice(0, 7)) {
              return <div key={i} className="aspect-square min-h-11 bg-white" />;
            }
            const isTaken = blocked.has(iso);
            const canCheckOut = iso === lastCheckout;
            const closed = iso < today || (!!openUntil && iso > openUntil);
            const disabled = closed || (isTaken && !canCheckOut);
            const isEnd = iso === checkIn || iso === checkOut;
            const until = checkOut ?? hoverDate;
            const inRange =
              !!checkIn && !!until && iso > checkIn && iso < until && !disabled &&
              (!lastCheckout || iso < lastCheckout);
            const season = disabled || isTaken ? null : seasonFor(seasons, iso);
            const holiday = holidays.get(iso);

            let look = 'bg-white text-gray-900 hover:bg-blue-50';
            if (closed) look = 'bg-white text-gray-400';
            else if (disabled) look = 'bg-gray-100 text-gray-500 line-through';
            else if (isEnd) look = 'bg-accent font-bold text-white';
            else if (inRange) look = 'bg-blue-100 font-semibold text-accent-hover';

            const label = [
              dateLabel(iso, locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
              isTaken && !canCheckOut ? t('unavailable') : null,
              canCheckOut ? t('checkoutOnly') : null,
              season ? `${money(season.price_per_night, locale)} ${t('perNight')}` : null,
              holiday,
            ]
              .filter(Boolean)
              .join(', ');

            return (
              <button
                key={i}
                type="button"
                disabled={disabled}
                aria-label={label}
                aria-pressed={isEnd}
                title={canCheckOut ? t('checkoutOnly') : holiday}
                onClick={() => handleDayClick(iso)}
                onMouseEnter={() => setHoverDate(iso)}
                onMouseLeave={() => setHoverDate(null)}
                style={isTaken && !canCheckOut && !closed ? HATCH : undefined}
                className={`relative flex aspect-square min-h-11 flex-col items-center justify-center gap-0.5 transition-colors focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed ${look}`}
              >
                <span className="text-sm leading-none">{Number(iso.slice(8))}</span>
                {season && (
                  <span
                    className={`text-[10px] font-medium leading-none tabular-nums ${
                      isEnd ? 'text-white' : inRange ? 'text-accent-hover' : 'text-gray-600'
                    }`}
                  >
                    {money(season.price_per_night, locale)}
                  </span>
                )}
                {holiday && !disabled && (
                  <span
                    aria-hidden
                    className={`absolute right-1 top-1 h-1.5 w-1.5 rounded-full ${isEnd ? 'bg-white' : 'bg-amber-500'}`}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const navButton =
    'flex h-11 w-11 items-center justify-center rounded-full text-gray-700 transition-colors hover:bg-gray-100 disabled:opacity-30';

  return (
    <div aria-busy={loading}>
      <div className="relative">
        <div className="absolute inset-x-0 -top-2.5 z-10 flex justify-between">
          <button
            type="button"
            disabled={viewMonth <= `${today.slice(0, 7)}-01`}
            onClick={() => onViewMonthChange(monthStart(viewMonth, -1))}
            className={navButton}
            aria-label={t('previousMonth')}
          >
            <ChevronLeft size={22} />
          </button>
          <button
            type="button"
            disabled={!!openUntil && monthStart(viewMonth, 1) > openUntil}
            onClick={() => onViewMonthChange(monthStart(viewMonth, 1))}
            className={navButton}
            aria-label={t('nextMonth')}
          >
            <ChevronRight size={22} />
          </button>
        </div>
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          {renderMonth(viewMonth)}
          <div className="hidden min-w-0 md:block">{renderMonth(monthStart(viewMonth, 1))}</div>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-gray-600">
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="h-4 w-4 rounded border border-gray-300 bg-white" />
          {t('available')}
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="h-4 w-4 rounded border border-gray-300 bg-gray-100" style={HATCH} />
          {t('unavailable')}
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="h-4 w-4 rounded bg-accent" />
          {t('yourDates')}
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="h-2 w-2 rounded-full bg-amber-500" />
          {t('holiday')}
        </span>
      </div>
      <p className="mt-2 text-center text-xs text-gray-500">{t('priceNote')}</p>
    </div>
  );
}
