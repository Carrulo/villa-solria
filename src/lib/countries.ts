// Curated list of likely guest origins for Villa Solria (Algarve).
// Ordered roughly by expected volume. `lang` is the default email
// language to use for guests from that country — the admin can always
// override on the booking row.

export type CountryCode =
  | 'PT' | 'ES' | 'FR' | 'DE' | 'GB' | 'IE' | 'NL' | 'BE' | 'IT' | 'CH'
  | 'AT' | 'LU' | 'DK' | 'SE' | 'NO' | 'FI' | 'PL' | 'CZ' | 'US' | 'CA'
  | 'BR' | 'AR' | 'MX' | 'AU' | 'NZ' | 'ZA' | 'OTHER';

export interface CountryInfo {
  code: CountryCode;
  name_pt: string;
  lang: 'pt' | 'en' | 'es' | 'de';
  flag: string;
  /** International dialling code; absent for OTHER. */
  dial?: string;
}

export const COUNTRIES: CountryInfo[] = [
  { code: 'PT', name_pt: 'Portugal', lang: 'pt', flag: '🇵🇹', dial: '+351' },
  { code: 'ES', name_pt: 'Espanha', lang: 'es', flag: '🇪🇸', dial: '+34' },
  { code: 'FR', name_pt: 'França', lang: 'en', flag: '🇫🇷', dial: '+33' },
  { code: 'DE', name_pt: 'Alemanha', lang: 'de', flag: '🇩🇪', dial: '+49' },
  { code: 'GB', name_pt: 'Reino Unido', lang: 'en', flag: '🇬🇧', dial: '+44' },
  { code: 'IE', name_pt: 'Irlanda', lang: 'en', flag: '🇮🇪', dial: '+353' },
  { code: 'NL', name_pt: 'Países Baixos', lang: 'en', flag: '🇳🇱', dial: '+31' },
  { code: 'BE', name_pt: 'Bélgica', lang: 'en', flag: '🇧🇪', dial: '+32' },
  { code: 'IT', name_pt: 'Itália', lang: 'en', flag: '🇮🇹', dial: '+39' },
  { code: 'CH', name_pt: 'Suíça', lang: 'de', flag: '🇨🇭', dial: '+41' },
  { code: 'AT', name_pt: 'Áustria', lang: 'de', flag: '🇦🇹', dial: '+43' },
  { code: 'LU', name_pt: 'Luxemburgo', lang: 'en', flag: '🇱🇺', dial: '+352' },
  { code: 'DK', name_pt: 'Dinamarca', lang: 'en', flag: '🇩🇰', dial: '+45' },
  { code: 'SE', name_pt: 'Suécia', lang: 'en', flag: '🇸🇪', dial: '+46' },
  { code: 'NO', name_pt: 'Noruega', lang: 'en', flag: '🇳🇴', dial: '+47' },
  { code: 'FI', name_pt: 'Finlândia', lang: 'en', flag: '🇫🇮', dial: '+358' },
  { code: 'PL', name_pt: 'Polónia', lang: 'en', flag: '🇵🇱', dial: '+48' },
  { code: 'CZ', name_pt: 'República Checa', lang: 'en', flag: '🇨🇿', dial: '+420' },
  { code: 'US', name_pt: 'Estados Unidos', lang: 'en', flag: '🇺🇸', dial: '+1' },
  { code: 'CA', name_pt: 'Canadá', lang: 'en', flag: '🇨🇦', dial: '+1' },
  { code: 'BR', name_pt: 'Brasil', lang: 'pt', flag: '🇧🇷', dial: '+55' },
  { code: 'AR', name_pt: 'Argentina', lang: 'es', flag: '🇦🇷', dial: '+54' },
  { code: 'MX', name_pt: 'México', lang: 'es', flag: '🇲🇽', dial: '+52' },
  { code: 'AU', name_pt: 'Austrália', lang: 'en', flag: '🇦🇺', dial: '+61' },
  { code: 'NZ', name_pt: 'Nova Zelândia', lang: 'en', flag: '🇳🇿', dial: '+64' },
  { code: 'ZA', name_pt: 'África do Sul', lang: 'en', flag: '🇿🇦', dial: '+27' },
  { code: 'OTHER', name_pt: 'Outro / Other', lang: 'en', flag: '🌍' },
];

const BY_CODE = new Map(COUNTRIES.map((c) => [c.code, c]));

export function countryFlag(code: string | null | undefined): string {
  if (!code) return '';
  return BY_CODE.get(code.toUpperCase() as CountryCode)?.flag || '🌍';
}

export function countryToLanguage(
  code: string | null | undefined,
): 'pt' | 'en' | 'es' | 'de' {
  if (!code) return 'pt';
  return BY_CODE.get(code.toUpperCase() as CountryCode)?.lang || 'en';
}

export function countryName(code: string | null | undefined): string {
  if (!code) return '';
  return BY_CODE.get(code.toUpperCase() as CountryCode)?.name_pt || code;
}

/** Who books from each language of the site: these go first in the list. */
const FIRST_BY_LOCALE: Record<string, CountryCode[]> = {
  en: ['GB', 'IE'],
  pt: ['PT', 'BR'],
  es: ['ES'],
  de: ['DE', 'AT', 'CH'],
};

const OTHER_LABEL: Record<string, string> = { pt: 'Outro', en: 'Other', es: 'Otro', de: 'Andere' };

/** Countries for the guest's form: names in their language, likely ones on top. */
export function countryOptions(locale: string): { first: CountryOption[]; rest: CountryOption[] } {
  const names = new Intl.DisplayNames([locale], { type: 'region' });
  const all = COUNTRIES.map((c) => ({
    code: c.code,
    flag: c.flag,
    dial: c.dial,
    name: c.code === 'OTHER' ? OTHER_LABEL[locale] || OTHER_LABEL.en : names.of(c.code) || c.name_pt,
  }));
  const top = FIRST_BY_LOCALE[locale] || FIRST_BY_LOCALE.en;
  return {
    first: top.map((code) => all.find((c) => c.code === code)!),
    rest: all
      .filter((c) => !top.includes(c.code) && c.code !== 'OTHER')
      .sort((a, b) => a.name.localeCompare(b.name, locale))
      .concat(all.filter((c) => c.code === 'OTHER')),
  };
}

export type CountryOption = { code: CountryCode; flag: string; dial?: string; name: string };

// Reviews store the country as the guest or the channel wrote it.
const CODE_BY_NAME: Record<string, CountryCode> = {
  portugal: 'PT', alemanha: 'DE', germany: 'DE', deutschland: 'DE', eua: 'US', usa: 'US',
  'united states': 'US', 'estados unidos': 'US', espanha: 'ES', spain: 'ES', 'españa': 'ES', spanien: 'ES',
  'frança': 'FR', france: 'FR', 'reino unido': 'GB', 'united kingdom': 'GB', uk: 'GB', england: 'GB',
  inglaterra: 'GB', 'países baixos': 'NL', 'paises baixos': 'NL', holanda: 'NL', netherlands: 'NL',
  'bélgica': 'BE', belgica: 'BE', belgium: 'BE', 'itália': 'IT', italia: 'IT', italy: 'IT',
  brasil: 'BR', brazil: 'BR', irlanda: 'IE', ireland: 'IE', 'suíça': 'CH', suica: 'CH', switzerland: 'CH',
};

/** "Alemanha" → { flag: 🇩🇪, name: "Germany" } on the English site. */
export function localizedCountry(text: string, locale: string): { flag: string; name: string } {
  const key = text.trim().toLowerCase();
  const code = CODE_BY_NAME[key] ?? BY_CODE.get(text.trim().toUpperCase() as CountryCode)?.code;
  if (!code || code === 'OTHER') return { flag: '🌍', name: text };
  return {
    flag: countryFlag(code),
    name: new Intl.DisplayNames([locale], { type: 'region' }).of(code) || text,
  };
}
