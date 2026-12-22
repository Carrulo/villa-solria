import { localizedCountry } from './countries';
import type { Review } from './supabase';

const SOURCES: Record<string, string> = {
  booking: 'Booking.com', airbnb: 'Airbnb', vrbo: 'Vrbo', facebook: 'Facebook', google: 'Google',
};

/** A stored review as a visitor should read it: their language, labelled. */
export function reviewForLocale(
  review: Review,
  locale: string,
  labels: { verified: string; translated: string }
) {
  const translated = review.translations?.lang !== locale ? review.translations?.[locale] : undefined;
  const { flag, name } = localizedCountry(review.guest_country || '', locale);
  return {
    name: review.guest_name,
    country: name,
    flag,
    text: translated || review.comment,
    translatedLabel: translated ? labels.translated : undefined,
    rating: String(Number(review.rating)),
    source: SOURCES[(review.source || '').toLowerCase()] ?? review.source,
    verifiedLabel: review.verified ? labels.verified : undefined,
  };
}
