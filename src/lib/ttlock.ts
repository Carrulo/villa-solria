// TTLock Open Platform (euopen.ttlock.com, app "Villa Solria"). Credentials
// live only in Vercel env (TTLOCK_CLIENT_ID / _CLIENT_SECRET / _USERNAME /
// _PASSWORD, Sensitive). The API wants the account password as lowercase MD5.
import { createHash } from 'node:crypto';

const API = process.env.TTLOCK_API_BASE || 'https://euapi.ttlock.com';

export function ttlockConfigured(): boolean {
  return Boolean(
    process.env.TTLOCK_CLIENT_ID && process.env.TTLOCK_CLIENT_SECRET && process.env.TTLOCK_USERNAME && process.env.TTLOCK_PASSWORD
  );
}

let cached: { token: string; exp: number } | null = null;

export async function ttlockToken(): Promise<string> {
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  if (!ttlockConfigured()) throw new Error('TTLock não configurada (variáveis TTLOCK_* em falta na Vercel)');
  const body = new URLSearchParams({
    clientId: process.env.TTLOCK_CLIENT_ID!,
    clientSecret: process.env.TTLOCK_CLIENT_SECRET!,
    username: process.env.TTLOCK_USERNAME!,
    password: createHash('md5').update(process.env.TTLOCK_PASSWORD!).digest('hex'),
  });
  const res = await fetch(`${API}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    cache: 'no-store',
  });
  const j = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; errcode?: number; errmsg?: string; description?: string };
  if (!j.access_token) throw new Error(`TTLock login falhou: ${j.errmsg || j.description || j.errcode || res.status}`);
  cached = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return j.access_token;
}

/** GET a /v3 endpoint with clientId, accessToken and date added. */
export async function ttlockGet<T = Record<string, unknown>>(path: string, params: Record<string, string | number> = {}): Promise<T> {
  const token = await ttlockToken();
  const q = new URLSearchParams({
    clientId: process.env.TTLOCK_CLIENT_ID!,
    accessToken: token,
    date: String(Date.now()),
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
  });
  const res = await fetch(`${API}${path}?${q}`, { cache: 'no-store' });
  const j = (await res.json().catch(() => ({}))) as T & { errcode?: number; errmsg?: string };
  if (j.errcode && j.errcode !== 0) throw new Error(`TTLock ${path}: ${j.errmsg || j.errcode}`);
  return j;
}

export interface TTLockSummary {
  lockId: number;
  name: string;
  battery: number | null;
  hasGateway: boolean;
}

export async function ttlockListLocks(): Promise<TTLockSummary[]> {
  const j = await ttlockGet<{ list?: Array<Record<string, unknown>> }>('/v3/lock/list', { pageNo: 1, pageSize: 20 });
  return (j.list || []).map((l) => ({
    lockId: Number(l.lockId),
    name: String(l.lockAlias || l.lockName || ''),
    battery: typeof l.electricQuantity === 'number' ? l.electricQuantity : null,
    hasGateway: Number(l.hasGateway) === 1,
  }));
}
