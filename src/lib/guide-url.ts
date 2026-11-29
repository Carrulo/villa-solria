// Links into the guest's private guide and review page. The guide speaks
// French, the rest of the site doesn't (next-intl routes pt/en/es/de
// only), so a French guide lives at /en/guia/<token>?lang=fr.

export const GUIDE_LANGS = ['pt', 'en', 'es', 'de', 'fr'] as const;

export function guideUrl(origin: string, lang: string, token: string): string {
  return lang === 'fr' ? `${origin}/en/guia/${token}?lang=fr` : `${origin}/${lang}/guia/${token}`;
}

/** Where the guest reviews the stay — same private token as the guide. */
export function reviewUrl(origin: string, lang: string, token: string): string {
  return lang === 'fr' ? `${origin}/en/avaliar/${token}?lang=fr` : `${origin}/${lang}/avaliar/${token}`;
}
