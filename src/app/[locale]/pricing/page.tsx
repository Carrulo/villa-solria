import { pageMetadata } from '@/lib/seo';
import { getTranslations } from 'next-intl/server';
import { getChannelRatings } from '@/lib/channel-ratings';
import {
  Calendar,
  Star,
  Shield,
  Clock,
  Check,
  BadgePercent,
  MapPin,
  Users,
  Info,
  Sparkles,
} from 'lucide-react';
import BookingForm from '@/components/BookingForm';
import MobileBookingBar from '@/components/MobileBookingBar';
import { createServerClient } from '@/lib/supabase-server';
import type { Season } from '@/lib/supabase';
import { dateLabel, money } from '@/lib/format';
import { getFromPrice } from '@/lib/from-price';

type Props = {
  params: Promise<{ locale: string }>;
};

export async function generateMetadata({ params }: Props) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'meta' });
  return pageMetadata(locale, '/pricing', t('pricingTitle'), t('pricingDescription'));
}

// Translate common season names based on locale
const seasonNameTranslations: Record<string, Record<string, string>> = {
  pt: {
    'Low Season': 'Epoca Baixa',
    'Mid Season': 'Epoca Media',
    'High Season': 'Epoca Alta',
    'Low Season Winter': 'Epoca Baixa (Inverno)',
    'Mid Season Autumn': 'Epoca Media (Outono)',
    'Peak August': 'Epoca Alta (Agosto)',
    'Peak July': 'Epoca Alta (Julho)',
    'High Season September': 'Epoca Alta (Setembro)',
  },
  en: {
    'Low Season': 'Low Season',
    'Mid Season': 'Mid Season',
    'High Season': 'High Season',
    'Low Season Winter': 'Low Season (Winter)',
    'Mid Season Autumn': 'Mid Season (Autumn)',
    'Peak August': 'Peak Season (August)',
    'Peak July': 'Peak Season (July)',
    'High Season September': 'High Season (September)',
  },
  es: {
    'Low Season': 'Temporada Baja',
    'Mid Season': 'Temporada Media',
    'High Season': 'Temporada Alta',
    'Low Season Winter': 'Temporada Baja (Invierno)',
    'Mid Season Autumn': 'Temporada Media (Otono)',
    'Peak August': 'Temporada Alta (Agosto)',
    'Peak July': 'Temporada Alta (Julio)',
    'High Season September': 'Temporada Alta (Septiembre)',
  },
  de: {
    'Low Season': 'Nebensaison',
    'Mid Season': 'Zwischensaison',
    'High Season': 'Hauptsaison',
    'Low Season Winter': 'Nebensaison (Winter)',
    'Mid Season Autumn': 'Zwischensaison (Herbst)',
    'Peak August': 'Hauptsaison (August)',
    'Peak July': 'Hauptsaison (Juli)',
    'High Season September': 'Hauptsaison (September)',
  },
};

function translateSeasonName(name: string, locale: string): string {
  const localeMap = seasonNameTranslations[locale] || seasonNameTranslations.en;
  // A season named "High Season 2027" in the admin is still High Season:
  // an untranslated name would otherwise reach the guest in English on
  // the Portuguese, Spanish and German pages.
  const base = (name || '').replace(/\s*(19|20)\d{2}\s*$/, '').trim();
  return localeMap[name] || localeMap[base] || base || name;
}

function formatDate(dateStr: string, locale: string, withYear = false) {
  return new Date(dateStr).toLocaleDateString(
    locale === 'pt' ? 'pt-PT' : locale === 'es' ? 'es-ES' : locale === 'de' ? 'de-DE' : 'en-GB',
    withYear
      ? { day: 'numeric', month: 'short', year: 'numeric' }
      : { day: 'numeric', month: 'short' },
  );
}

// Classify seasons into 3 visual tiers based on unique price points
type SeasonTier = 'low' | 'mid' | 'high';

function isSeasonActive(s: { start_date: string; end_date: string }): boolean {
  const today = new Date().toISOString().substring(0, 10);
  return s.start_date <= today && today <= s.end_date;
}

export default async function PricingPage({ params }: Props) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'pricing' });
  const tRatings = await getTranslations({ locale, namespace: 'channelRatings' });
  // Booking is the channel with the most reviews, so it carries the badge.
  const bookingScore = (await getChannelRatings()).find((c) => c.name === 'Booking.com');
  const ratingLabel = bookingScore
    ? `${bookingScore.rating}/10 Booking.com${bookingScore.count ? ` · ${tRatings('reviews', { count: bookingScore.count })}` : ''}`
    : null;

  // Fetch seasons from Supabase
  const supabase = createServerClient();
  const { data: dbSeasons } = await supabase
    .from('seasons')
    .select('*')
    .order('price_per_night', { ascending: true });

  // Seasons that have already ended still price past stays and must stay
  // in the table, but showing a guest last spring's rate alongside next
  // year's is just noise — by September the page was listing twelve.
  const today = new Date().toISOString().slice(0, 10);
  const rawSeasons: Season[] = (dbSeasons || []).filter(
    (s: Season) => s.end_date >= today
  );
  const hasSeasons = rawSeasons.length > 0;

  const from = await getFromPrice();
  const fromMonth = from ? dateLabel(from.month, locale, { month: 'long' }) : '';

  // Build display set: group seasons by unique price (not index), show up to 3 tiers
  type DisplaySeason = {
    id: string;
    name: string;
    period: string;
    price: number;
    minNights: number;
    cleaningFee: number;
    saturdayOnly: boolean;
    tier: SeasonTier;
    isActive: boolean;
  };

  const displaySeasons: DisplaySeason[] = [];
  if (hasSeasons) {
    // Show ALL seasons individually with their real names
    const sorted = [...rawSeasons].sort((a, b) => {
      const aStart = new Date(a.start_date).getTime();
      const bStart = new Date(b.start_date).getTime();
      return aStart - bStart;
    });

    const spansYears =
      new Set(sorted.map((s) => s.start_date.slice(0, 4))).size > 1;

    const minPrice = Math.min(...sorted.map((s) => s.price_per_night));
    const maxPrice = Math.max(...sorted.map((s) => s.price_per_night));

    sorted.forEach((s) => {
      // Assign tier color based on price position
      let tier: SeasonTier;
      if (s.price_per_night === minPrice) tier = 'low';
      else if (s.price_per_night === maxPrice) tier = 'high';
      else tier = 'mid';

      const translatedName = translateSeasonName(s.name, locale);
      // With next year's rates alongside this year's, "16 set - 31 out"
      // shows up twice and means two different things. Years only appear
      // once the list actually spans more than one.
      const period = `${formatDate(s.start_date, locale, spansYears)} - ${formatDate(
        s.end_date,
        locale,
        spansYears
      )}`;

      displaySeasons.push({
        id: s.id,
        name: translatedName,
        period,
        price: s.price_per_night,
        minNights: s.enforce_stay_rules === false ? 1 : s.min_nights || 1,
        cleaningFee: Number(s.cleaning_fee) || 0,
        saturdayOnly:
          s.enforce_stay_rules !== false &&
          (s.allowed_checkin_days?.length ?? 7) > 0 &&
          (s.allowed_checkin_days?.length ?? 7) < 7,
        tier,
        isActive: isSeasonActive(s),
      });
    });
  }

  const tierColors: Record<SeasonTier, { dot: string; text: string; bg: string }> = {
    low: { dot: 'bg-emerald-400', text: 'text-emerald-700', bg: 'bg-emerald-50' },
    mid: { dot: 'bg-amber-400', text: 'text-amber-700', bg: 'bg-amber-50' },
    high: { dot: 'bg-red-400', text: 'text-red-700', bg: 'bg-red-50' },
  };

  const maxDiscountPercent = from
    ? Math.max(
        Number(from.season.weekly_discount) || 0,
        Number(from.season.biweekly_discount) || 0,
        Number(from.season.monthly_discount) || 0
      )
    : 0;

  return (
    <div className="pb-24 lg:pb-12">
      {/* ---- SECTION 1: COMPACT HERO ---- */}
      <section className="border-b border-gray-100 bg-white">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 lg:py-10 text-center">
          <p className="text-xs font-semibold uppercase tracking-wider text-accent mb-2">
            {t('brand')}
          </p>
          <h1 className="text-3xl sm:text-4xl font-bold text-gray-900 mb-1">
            {from ? (
              <>
                {t('startingIn', { month: fromMonth })}{' '}
                <span className="text-accent">{money(from.price, locale)}</span>
                <span className="text-gray-500 text-xl sm:text-2xl font-medium">{t('perNight')}</span>
              </>
            ) : (
              t('title')
            )}
          </h1>
          {from && from.cleaningFee > 0 && (
            <p className="text-gray-600">{t('cleaningFee', { fee: money(from.cleaningFee, locale) })}</p>
          )}
          {maxDiscountPercent > 0 && (
            <a
              href="#booking-form-section"
              className="inline-flex items-center gap-1.5 mt-2 text-sm font-medium text-emerald-700 hover:text-emerald-800 hover:underline"
            >
              <BadgePercent size={14} />
              {t('heroLongStayHint', { percent: maxDiscountPercent })}
            </a>
          )}
          <div className="flex items-center justify-center gap-3 mt-3 text-sm text-gray-500">
            {ratingLabel && (
              <>
                <span className="inline-flex items-center gap-1">
                  <Star size={14} className="fill-amber-400 text-amber-400" />
                  {ratingLabel}
                </span>
                <span className="text-gray-300">|</span>
              </>
            )}
            <span className="inline-flex items-center gap-1">
              <MapPin size={14} />
              {t('pillLocation')}
            </span>
            <span className="text-gray-300">|</span>
            <span className="inline-flex items-center gap-1">
              <Users size={14} />
              {t('pillGuests')}
            </span>
          </div>
          {/* Mobile only: scroll to booking form */}
          <a
            href="#booking-form-section"
            className="lg:hidden inline-flex items-center justify-center gap-2 bg-accent hover:bg-accent/90 text-white font-semibold rounded-full px-8 py-3.5 text-sm shadow-lg shadow-accent/25 transition-all hover:scale-[1.02] mt-5"
          >
            <Calendar size={16} />
            {t('checkAvailability')}
          </a>
        </div>
      </section>

      {/* ---- SECTION 2: BOOKING FORM (full width, the star) ---- */}
      <section id="booking-form-section" className="scroll-mt-20 border-b border-gray-100">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 py-6 lg:py-10">
          <BookingForm />
          <div className="mt-3 flex items-start gap-2 bg-accent/5 rounded-lg p-3">
            <Info size={14} className="text-accent shrink-0 mt-0.5" />
            <p className="text-xs text-gray-500">{t('availabilityNote')}</p>
          </div>

        </div>
      </section>

      {/* ---- SECTION 3: SEASON PRICING (compact horizontal cards) ---- */}
      <section className="bg-white border-b border-gray-100">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-14">
          <div className="text-center mb-8">
            <h2 className="text-2xl lg:text-3xl font-bold text-gray-900 mb-1">
              {t('pricingTableTitle')}
            </h2>
            <p className="text-gray-600 text-sm">{t('pricingTableSubtitle')}</p>
          </div>

          {/* Season cards - horizontal scroll carousel */}
          <div className="flex gap-4 overflow-x-auto pt-4 pb-4 snap-x snap-mandatory scrollbar-hide -mx-4 px-4 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
            {displaySeasons.map((season) => {
              const colors = tierColors[season.tier];
              const isActive = season.isActive;
              const minLabel =
                season.minNights === 1
                  ? t('minNightsShort', { count: season.minNights })
                  : t('minNightsShortPlural', { count: season.minNights });
              const checkInLabel =
                season.saturdayOnly ? t('checkInSaturday') : t('checkInFlexible');

              return (
                <div
                  key={season.id}
                  className={`relative rounded-xl border p-5 transition-all snap-start shrink-0 w-[260px] sm:w-[280px] ${
                    isActive
                      ? 'border-accent bg-accent/[0.02] ring-1 ring-accent/20 shadow-md'
                      : 'border-gray-150 bg-white hover:shadow-sm'
                  }`}
                >
                  {isActive && (
                    <span className="absolute -top-2.5 left-4 bg-accent text-white text-[10px] font-bold uppercase tracking-wider px-3 py-1 rounded-full">
                      {t('currentSeasonBadge')}
                    </span>
                  )}
                  <div className="flex items-center gap-2 mb-3">
                    <span className={`w-2.5 h-2.5 rounded-full ${colors.dot}`} />
                    <h3 className="font-semibold text-gray-900 text-sm">{season.name}</h3>
                  </div>
                  <div className="mb-3">
                    <span className="text-3xl font-bold text-gray-900">{money(season.price, locale)}</span>
                    <span className="text-gray-400 text-sm ml-1">{t('perNight')}</span>
                  </div>
                  <p className={`text-xs ${colors.text} ${colors.bg} rounded-md px-2 py-1 inline-block mb-3`}>
                    {season.period}
                  </p>
                  <div className="space-y-1.5 text-xs text-gray-500 border-t border-gray-100 pt-3">
                    <div className="flex items-center gap-1.5">
                      <Calendar size={12} className="text-gray-400" />
                      <span>{minLabel}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Clock size={12} className="text-gray-400" />
                      <span>{checkInLabel}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Sparkles size={12} className="text-gray-400" />
                      <span>{t('cleaningFee', { fee: money(season.cleaningFee, locale) })}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

        </div>
      </section>

      {/* ---- SECTION 4: TRUST SIGNALS (compact footer strip) ---- */}
      <section className="bg-gray-50/50">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
          <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm text-gray-500">
            <span className="inline-flex items-center gap-1.5">
              <Shield size={15} className="text-emerald-500" />
              {t('trustSecure')}
            </span>
            <span className="hidden sm:inline text-gray-200">|</span>
            <span className="inline-flex items-center gap-1.5">
              <Check size={15} className="text-sky-500" />
              {t('trustInstant')}
            </span>
            <span className="hidden sm:inline text-gray-200">|</span>
            {ratingLabel && (
              <>
                <span className="inline-flex items-center gap-1.5">
                  <Star size={15} className="text-amber-400 fill-amber-400" />
                  {ratingLabel}
                </span>
                <span className="hidden sm:inline text-gray-200">|</span>
              </>
            )}
            <span className="inline-flex items-center gap-1.5">
              <Clock size={15} className="text-violet-500" />
              {t('trustSupport')}
            </span>
          </div>
        </div>
      </section>

      {/* ---- STICKY MOBILE BOOK BAR ---- */}
      {from && (
        <MobileBookingBar price={from.price} cleaningFee={from.cleaningFee} month={from.month} />
      )}
    </div>
  );
}
