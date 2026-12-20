// Origem de uma visita (UTM, referrer, click id), sem cookies nem identificadores.
// Partilhado entre o browser (Analytics.tsx), /api/track/visit e /api/checkout/session.

export interface Attribution {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  referrer_host?: string;
  landing_path?: string;
  click_id?: 'fbclid' | 'gclid' | 'msclkid' | 'ttclid';
}

const KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'referrer_host', 'landing_path'] as const;
const CLICK_IDS = ['fbclid', 'gclid', 'msclkid', 'ttclid'] as const;

/** Keeps only known keys, short printable strings. Null when nothing is left. */
export function cleanAttribution(raw: unknown): Attribution | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const out: Attribution = {};
  for (const k of KEYS) {
    const v = r[k];
    if (typeof v === 'string') {
      const s = v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, k === 'landing_path' ? 200 : 120);
      if (s) out[k] = k === 'landing_path' ? s : s.toLowerCase();
    }
  }
  if (typeof r.click_id === 'string' && (CLICK_IDS as readonly string[]).includes(r.click_id)) {
    out.click_id = r.click_id as Attribution['click_id'];
  }
  return Object.keys(out).length ? out : null;
}

/** Read in the browser from the landing URL + document.referrer. */
export function attributionFromLocation(href: string, referrer: string): Attribution {
  const u = new URL(href);
  const a: Attribution = { landing_path: u.pathname };
  for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const) {
    const v = u.searchParams.get(k);
    if (v) a[k] = v;
  }
  const click = CLICK_IDS.find((c) => u.searchParams.get(c));
  if (click) a.click_id = click;
  if (referrer) {
    try {
      const host = new URL(referrer).hostname.replace(/^www\./, '');
      if (host && host !== u.hostname.replace(/^www\./, '')) a.referrer_host = host;
    } catch {
      /* ignore */
    }
  }
  return a;
}

/** Human label for a visit/booking origin, used by trafego_resumo. */
export function originLabel(a: Attribution | null | undefined): string {
  if (!a) return 'sem dados';
  if (a.utm_source) return `${a.utm_source}${a.utm_medium ? ' / ' + a.utm_medium : ''}`;
  if (a.click_id === 'fbclid') return 'meta (fbclid, sem utm)';
  if (a.click_id === 'gclid') return 'google ads (gclid, sem utm)';
  if (a.click_id) return `${a.click_id} (sem utm)`;
  if (a.referrer_host) return `${a.referrer_host} (referral)`;
  return 'directo';
}
