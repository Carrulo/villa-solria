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

/** POST a /v3 endpoint (form-encoded) with clientId, accessToken and date added. */
export async function ttlockPost<T = Record<string, unknown>>(path: string, params: Record<string, string | number>): Promise<T> {
  const token = await ttlockToken();
  const body = new URLSearchParams({
    clientId: process.env.TTLOCK_CLIENT_ID!,
    accessToken: token,
    date: String(Date.now()),
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
  });
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    cache: 'no-store',
  });
  const j = (await res.json().catch(() => ({}))) as T & { errcode?: number; errmsg?: string };
  if (j.errcode && j.errcode !== 0) throw new Error(`TTLock ${path}: ${j.errmsg || j.errcode}`);
  return j;
}

/** Epoch ms of a Lisbon wall-clock time (handles summer time). */
export function lisbonMs(date: string, hour: number): number {
  const [y, m, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, hour);
  const lisbonHour = Number(
    new Date(guess).toLocaleString('en-GB', { timeZone: 'Europe/Lisbon', hour: '2-digit', hour12: false })
  );
  return guess - (lisbonHour - hour) * 3600_000;
}

/** Custom period passcode, sent to the lock through the gateway. */
export async function ttlockAddPasscode(lockId: number, code: string, name: string, startMs: number, endMs: number): Promise<number> {
  const j = await ttlockPost<{ keyboardPwdId?: number }>('/v3/keyboardPwd/add', {
    lockId,
    keyboardPwd: code,
    keyboardPwdName: name.slice(0, 50),
    keyboardPwdType: 3,
    startDate: startMs,
    endDate: endMs,
    addType: 2,
  });
  if (!j.keyboardPwdId) throw new Error('TTLock não devolveu o id do código');
  return j.keyboardPwdId;
}

export async function ttlockDeletePasscode(lockId: number, keyboardPwdId: number): Promise<void> {
  await ttlockPost('/v3/keyboardPwd/delete', { lockId, keyboardPwdId, deleteType: 2 });
}

/** The villa has one lock; TTLOCK_LOCK_ID pins it if more ever appear. */
export async function ttlockVillaLockId(): Promise<number> {
  if (process.env.TTLOCK_LOCK_ID) return Number(process.env.TTLOCK_LOCK_ID);
  const locks = await ttlockListLocks();
  if (locks.length !== 1) throw new Error(`Esperava 1 fechadura na conta TTLock, há ${locks.length}`);
  return locks[0].lockId;
}

export interface TTLockRecord {
  recordType: number;
  success: boolean;
  keyboardPwd: string | null;
  username: string | null;
  lockDate: number;
}

/** Unlock/lock history (newest first), up to 300 rows in the window. */
export async function ttlockRecords(lockId: number, startMs: number, endMs: number): Promise<TTLockRecord[]> {
  const out: TTLockRecord[] = [];
  for (let page = 1; page <= 3; page++) {
    const j = await ttlockGet<{ list?: Array<Record<string, unknown>>; pages?: number }>('/v3/lockRecord/list', {
      lockId,
      startDate: startMs,
      endDate: endMs,
      pageNo: page,
      pageSize: 100,
    });
    for (const r of j.list || []) {
      out.push({
        recordType: Number(r.recordType),
        success: Number(r.success) === 1,
        keyboardPwd: r.keyboardPwd != null ? String(r.keyboardPwd) : null,
        username: r.username != null ? String(r.username) : null,
        lockDate: Number(r.lockDate),
      });
    }
    if (!j.pages || page >= j.pages) break;
  }
  return out.sort((a, b) => b.lockDate - a.lockDate);
}

/** Gateways on the account and whether each is online. */
export async function ttlockGateways(): Promise<Array<{ name: string; online: boolean }>> {
  const j = await ttlockGet<{ list?: Array<Record<string, unknown>> }>('/v3/gateway/list', { pageNo: 1, pageSize: 20 });
  return (j.list || []).map((g) => ({ name: String(g.gatewayName || g.networkName || g.gatewayId || ''), online: Number(g.isOnline) === 1 }));
}
