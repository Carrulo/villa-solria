// OAuth token endpoint: code → tokens (with PKCE), refresh → new tokens.
// Codes and refresh tokens are single-use (mcp_oauth_used); refresh tokens
// rotate, as the spec asks for public clients.
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase-server';
import { issueTokens, oauthConfigured, ownerUserId, pkceMatches, readClient, spend, tokenVersion, verify } from '@/lib/mcp/oauth';

const HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Cache-Control': 'no-store',
};
const fail = (error: string, description: string, status = 400) =>
  NextResponse.json({ error, error_description: description }, { status, headers: HEADERS });

export async function POST(request: Request) {
  if (!oauthConfigured()) return fail('temporarily_unavailable', 'Não configurado', 503);

  const type = request.headers.get('content-type') || '';
  let form: URLSearchParams;
  if (type.includes('application/json')) {
    const j = (await request.json().catch(() => ({}))) as Record<string, string>;
    form = new URLSearchParams(j);
  } else {
    form = new URLSearchParams(await request.text());
  }

  const supabase = createServerClient();
  const grant = form.get('grant_type');
  const clientId = form.get('client_id');

  if (grant === 'authorization_code') {
    const code = verify<{ cid: string; ru: string; cc: string; sub: string; jti: string }>('code', form.get('code'));
    if (!code) return fail('invalid_grant', 'Código inválido ou expirado.');
    if (clientId && clientId !== code.cid) return fail('invalid_grant', 'Cliente diferente.');
    if (!readClient(code.cid)) return fail('invalid_client', 'Cliente desconhecido.');
    if (form.get('redirect_uri') && form.get('redirect_uri') !== code.ru) return fail('invalid_grant', 'redirect_uri diferente.');
    if (!pkceMatches(form.get('code_verifier') || '', code.cc)) return fail('invalid_grant', 'PKCE falhou.');
    if (code.sub !== ownerUserId()) return fail('invalid_grant', 'Conta sem permissão.');
    if (!(await spend(supabase, `code:${code.jti}`))) return fail('invalid_grant', 'Código já usado.');
    return NextResponse.json(issueTokens(code.cid, code.sub, await tokenVersion(supabase)), { headers: HEADERS });
  }

  if (grant === 'refresh_token') {
    const r = verify<{ cid: string; sub: string; ver: number; jti: string }>('refresh', form.get('refresh_token'));
    if (!r) return fail('invalid_grant', 'Sessão expirada; volta a autorizar.');
    if (clientId && clientId !== r.cid) return fail('invalid_grant', 'Cliente diferente.');
    if (r.sub !== ownerUserId()) return fail('invalid_grant', 'Conta sem permissão.');
    const ver = await tokenVersion(supabase);
    if (r.ver !== ver) return fail('invalid_grant', 'Acesso revogado; volta a autorizar.');
    if (!(await spend(supabase, `refresh:${r.jti}`))) return fail('invalid_grant', 'Sessão já usada; volta a autorizar.');
    return NextResponse.json(issueTokens(r.cid, r.sub, ver), { headers: HEADERS });
  }

  return fail('unsupported_grant_type', 'Só authorization_code e refresh_token.');
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: { ...HEADERS, 'Access-Control-Allow-Methods': 'POST, OPTIONS' } });
}
