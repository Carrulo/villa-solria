// OAuth 2.1 for the voice-assistant connector (docs/mcp-villa.md).
//
// claude.ai custom connectors cannot send a fixed secret header on a
// personal account, so the MCP endpoint is protected the way the MCP spec
// expects: claude.ai registers itself (DCR), sends Bruno to an approval
// page on this site, and gets a short-lived bearer token. Approval needs
// the site's admin login AND the one owner account (MCP_OWNER_USER_ID) —
// any other Supabase user, even a signed-in one, is refused.
//
// Everything is a signed blob (HMAC-SHA256 with MCP_OAUTH_SECRET), so the
// only storage is `mcp_oauth_used`, which makes codes and refresh tokens
// single-use. `settings.mcp_token_version` is the kill switch: bump it and
// every token stops working.
//
// Fails closed: without the env vars nothing is issued or accepted.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

/** Public origin. Fixed, not derived from headers (the www redirect is not in place). */
export const ISSUER = (process.env.MCP_PUBLIC_ORIGIN || 'https://villasolria.com').replace(/\/$/, '');
export const RESOURCE = `${ISSUER}/api/mcp`;
export const SCOPE = 'villa';

export const ACCESS_TTL = 60 * 60; // 1 h
const REFRESH_TTL = 90 * 24 * 60 * 60; // 90 days
const CODE_TTL = 5 * 60;

function secret(): Buffer | null {
  const s = process.env.MCP_OAUTH_SECRET;
  return s && s.length >= 32 ? Buffer.from(s) : null;
}

export function ownerUserId(): string | null {
  return process.env.MCP_OWNER_USER_ID || null;
}

export function oauthConfigured(): boolean {
  return !!secret() && !!ownerUserId();
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

type Typ = 'client' | 'code' | 'access' | 'refresh' | 'confirm';

export function sign(typ: Typ, payload: Record<string, unknown>): string {
  const key = secret();
  if (!key) throw new Error('MCP_OAUTH_SECRET em falta');
  const body = b64(JSON.stringify({ ...payload, typ }));
  const mac = createHmac('sha256', key).update(`${typ}.${body}`).digest();
  return `${body}.${b64(mac)}`;
}

export function verify<T extends Record<string, unknown>>(typ: Typ, token: string | null | undefined): T | null {
  const key = secret();
  if (!key || !token) return null;
  const [body, mac, extra] = token.split('.');
  if (!body || !mac || extra !== undefined) return null;
  const expected = createHmac('sha256', key).update(`${typ}.${body}`).digest();
  const given = Buffer.from(mac, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString()) as T & { typ?: string; exp?: number };
    if (payload.typ !== typ) return null;
    if (typeof payload.exp === 'number' && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

/**
 * Where a client may send Bruno back after approval. Exact claude.ai
 * callback, the Muse (Meta AI) callback, or a loopback address (Claude Code / MCP Inspector on this
 * machine). Anything else is refused at registration and at authorise.
 */
export function redirectAllowed(uri: string): boolean {
  if (uri === 'https://claude.ai/api/mcp/auth_callback') return true;
  if (uri === 'https://claude.com/api/mcp/auth_callback') return true;
  // Muse (Meta AI), pedido do Bruno a 20/12/2026. O login de admin e o código VS- no Telegram continuam a proteger.
  if (uri === 'https://agent.meta.ai/api/hatch/oauth/callback') return true;
  try {
    const u = new URL(uri);
    return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && !u.username && !u.password;
  } catch {
    return false;
  }
}

export interface ClientInfo {
  redirect_uris: string[];
  client_name?: string;
}

export function readClient(clientId: string | null): ClientInfo | null {
  const c = verify<{ redirect_uris?: unknown; client_name?: unknown }>('client', clientId);
  if (!c || !Array.isArray(c.redirect_uris)) return null;
  const uris = c.redirect_uris.filter((u): u is string => typeof u === 'string' && redirectAllowed(u));
  if (uris.length === 0) return null;
  return { redirect_uris: uris, client_name: typeof c.client_name === 'string' ? c.client_name : undefined };
}

export interface AuthorizeParams {
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  state: string | null;
  scope: string | null;
  resource: string | null;
}

/** Validates an authorisation request. Returns the error text, or the parsed params. */
export function checkAuthorize(q: URLSearchParams): { ok: true; params: AuthorizeParams; client: ClientInfo } | { ok: false; error: string; redirect?: string } {
  const client = readClient(q.get('client_id'));
  if (!client) return { ok: false, error: 'Cliente desconhecido. Remove o conector no Claude e adiciona-o de novo.' };
  const redirect = q.get('redirect_uri') || (client.redirect_uris.length === 1 ? client.redirect_uris[0] : '');
  if (!redirect || !client.redirect_uris.includes(redirect)) {
    return { ok: false, error: 'Endereço de retorno não autorizado.' };
  }
  // From here on errors go back to the client, as OAuth asks.
  const back = (code: string, description: string) => {
    const u = new URL(redirect);
    u.searchParams.set('error', code);
    u.searchParams.set('error_description', description);
    if (q.get('state')) u.searchParams.set('state', q.get('state')!);
    return { ok: false as const, error: description, redirect: u.toString() };
  };
  if (q.get('response_type') !== 'code') return back('unsupported_response_type', 'Só response_type=code.');
  const challenge = q.get('code_challenge');
  if (!challenge || q.get('code_challenge_method') !== 'S256') return back('invalid_request', 'PKCE S256 obrigatório.');
  const resource = q.get('resource');
  if (resource && resource.replace(/\/$/, '') !== RESOURCE) return back('invalid_target', 'Recurso desconhecido.');
  return {
    ok: true,
    client,
    params: { client_id: q.get('client_id')!, redirect_uri: redirect, code_challenge: challenge, state: q.get('state'), scope: q.get('scope'), resource },
  };
}

export function issueCode(p: AuthorizeParams, sub: string): string {
  return sign('code', {
    cid: p.client_id,
    ru: p.redirect_uri,
    cc: p.code_challenge,
    sub,
    jti: b64(randomBytes(16)),
    exp: Math.floor(Date.now() / 1000) + CODE_TTL,
  });
}

export async function tokenVersion(supabase: SupabaseClient): Promise<number> {
  const { data } = await supabase.from('settings').select('value').eq('key', 'mcp_token_version').maybeSingle();
  return Number(data?.value) || 1;
}

/** Marks a code / refresh token as spent. False if it already was. */
export async function spend(supabase: SupabaseClient, jti: string): Promise<boolean> {
  const { error } = await supabase.from('mcp_oauth_used').insert({ jti });
  return !error;
}

export function issueTokens(cid: string, sub: string, ver: number) {
  const now = Math.floor(Date.now() / 1000);
  return {
    // app = the client's registered name (e.g. "Claude", the Muse), for the audit trail.
    access_token: sign('access', { sub, ver, aud: RESOURCE, exp: now + ACCESS_TTL, app: (readClient(cid)?.client_name || '').slice(0, 40) || undefined }),
    refresh_token: sign('refresh', { cid, sub, ver, jti: b64(randomBytes(16)), exp: now + REFRESH_TTL }),
    token_type: 'Bearer',
    expires_in: ACCESS_TTL,
    scope: SCOPE,
  };
}

export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  return b64(createHash('sha256').update(verifier).digest()) === challenge;
}

export function authorizationServerMetadata() {
  return {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/api/mcp/oauth/authorize`,
    token_endpoint: `${ISSUER}/api/mcp/oauth/token`,
    registration_endpoint: `${ISSUER}/api/mcp/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [SCOPE],
  };
}

// ---------------------------------------------------------------------------
// Telegram code — second factor after the admin login (migration 036).

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
export const TELEGRAM_CODE_TTL = 5 * 60;
export const TELEGRAM_CODE_TRIES = 3;

/** "VS-7KQ2-M9XD": groups of four, easy to read off the phone. */
export function newTelegramCode(): string {
  const bytes = randomBytes(8);
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return `VS-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

/** Hash of the code as typed: case, spaces, dashes and the "VS" prefix don't matter. */
export function hashTelegramCode(raw: string): string {
  const key = secret();
  if (!key) throw new Error('MCP_OAUTH_SECRET em falta');
  const canon = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^VS/, '');
  return createHmac('sha256', key).update(`tgcode.${canon}`).digest('hex');
}
