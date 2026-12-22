// Stay rules per season, in one place so the form and the API agree.
//
// High season is sold Saturday to Saturday, seven nights. The form
// enforced the minimum, but the API enforced nothing: a request posted
// straight to it booked a single Friday night in August. Anything the
// UI merely hides has to be refused here as well.

export interface StayRuleSeason {
  name?: string | null;
  /** When false the season sells with no length or weekday restriction. */
  enforce_stay_rules?: boolean | null;
  min_nights: number | null;
  /** 0 = Sunday … 6 = Saturday. Empty/null means any day. */
  allowed_checkin_days: number[] | null;
}

export type StayRuleViolation =
  | { code: 'min_nights'; required: number; got: number }
  | { code: 'checkin_day'; allowed: number[]; got: number }
  | { code: 'checkout_day'; allowed: number[]; got: number };

/** Weekday of a YYYY-MM-DD date, read in UTC to dodge timezone drift. */
export function weekdayOf(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1)).getUTCDay();
}

type Lang = 'pt' | 'en' | 'es' | 'de';

const WEEKDAY_NAMES: Record<Lang, string[]> = {
  pt: ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  es: ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'],
  de: ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'],
};

const REASONS: Record<
  Lang,
  { or: string; min: (n: number, got: number) => string; in: (d: string, got: string) => string; out: (d: string, got: string) => string }
> = {
  pt: {
    or: ' ou ',
    min: (n, got) => `Esta época exige um mínimo de ${n} noite${n === 1 ? '' : 's'} (pediu ${got}).`,
    in: (d, got) => `Nesta época a entrada é só ao ${d} (pediu ${got}).`,
    out: (d, got) => `Nesta época a saída é só ao ${d} (pediu ${got}).`,
  },
  en: {
    or: ' or ',
    min: (n, got) => `These dates need a stay of at least ${n} night${n === 1 ? '' : 's'} (you picked ${got}).`,
    in: (d, got) => `In this season arrivals are on ${d} only (you picked ${got}).`,
    out: (d, got) => `In this season departures are on ${d} only (you picked ${got}).`,
  },
  es: {
    or: ' o ',
    min: (n, got) => `Estas fechas exigen un mínimo de ${n} noche${n === 1 ? '' : 's'} (ha elegido ${got}).`,
    in: (d, got) => `En esta temporada la entrada es solo en ${d} (ha elegido ${got}).`,
    out: (d, got) => `En esta temporada la salida es solo en ${d} (ha elegido ${got}).`,
  },
  de: {
    or: ' oder ',
    min: (n, got) => `Für diese Daten gilt ein Mindestaufenthalt von ${n} ${n === 1 ? 'Nacht' : 'Nächten'} (gewählt: ${got}).`,
    in: (d, got) => `In dieser Saison ist die Anreise nur am ${d} möglich (gewählt: ${got}).`,
    out: (d, got) => `In dieser Saison ist die Abreise nur am ${d} möglich (gewählt: ${got}).`,
  },
};

function lang(locale: string): Lang {
  return locale in REASONS ? (locale as Lang) : 'en';
}

export function weekdayName(day: number, locale = 'pt'): string {
  return WEEKDAY_NAMES[lang(locale)][day] ?? String(day);
}

/**
 * Checks a stay against the season the guest arrives in. Returns null
 * when the stay is allowed.
 *
 * When a season restricts arrivals to particular days, departures are
 * held to the same days: that is what makes a seven-night season run
 * Saturday to Saturday instead of leaving four-night orphans behind.
 */
export function checkStayRules(
  season: StayRuleSeason,
  checkIn: string,
  checkOut: string,
  nights: number
): StayRuleViolation | null {
  // The host can switch the rules off for a season — to sell a gap week,
  // or a shoulder period where any stay is welcome.
  if (season.enforce_stay_rules === false) return null;

  const minNights = Number(season.min_nights) || 1;
  if (nights < minNights) {
    return { code: 'min_nights', required: minNights, got: nights };
  }

  const allowed = Array.isArray(season.allowed_checkin_days)
    ? season.allowed_checkin_days
    : [];
  const restricted = allowed.length > 0 && allowed.length < 7;
  if (!restricted) return null;

  const inDay = weekdayOf(checkIn);
  if (!allowed.includes(inDay)) {
    return { code: 'checkin_day', allowed, got: inDay };
  }

  const outDay = weekdayOf(checkOut);
  if (!allowed.includes(outDay)) {
    return { code: 'checkout_day', allowed, got: outDay };
  }

  return null;
}

/** Human-readable reason. Portuguese unless a guest's language is given. */
export function describeViolation(v: StayRuleViolation, locale = 'pt'): string {
  const r = REASONS[lang(locale)];
  if (v.code === 'min_nights') return r.min(v.required, v.got);
  const days = v.allowed.map((d) => weekdayName(d, locale)).join(r.or);
  const got = weekdayName(v.got, locale);
  return v.code === 'checkin_day' ? r.in(days, got) : r.out(days, got);
}
