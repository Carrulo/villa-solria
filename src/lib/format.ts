// Locale-aware money and dates for the public site. Dates are plain
// YYYY-MM-DD strings read in UTC, so a guest in New York sees the same day
// as one in Lisbon.

const TAGS: Record<string, string> = { pt: 'pt-PT', en: 'en-GB', es: 'es-ES', de: 'de-DE' };

export function localeTag(locale: string): string {
  return TAGS[locale] || 'en-GB';
}

/** €1,002 in English, 1002 € in Portuguese. */
export function money(amount: number, locale: string, currency: 'EUR' | 'GBP' = 'EUR'): string {
  return new Intl.NumberFormat(localeTag(locale), {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(amount);
}

export function addDaysISO(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function nightsBetween(checkIn: string, checkOut: string): number {
  return Math.max(0, Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / 86_400_000));
}

export function dateLabel(
  iso: string,
  locale: string,
  options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }
): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString(localeTag(locale), {
    ...options,
    timeZone: 'UTC',
  });
}
