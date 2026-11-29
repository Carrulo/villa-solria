// OAuth authorisation endpoint. Checks the request and hands the browser to
// the approval page, which needs the owner's admin login.
import { NextResponse } from 'next/server';
import { ISSUER, checkAuthorize, oauthConfigured } from '@/lib/mcp/oauth';

export async function GET(request: Request) {
  if (!oauthConfigured()) {
    return new Response('Assistente de voz não configurado no servidor.', { status: 503 });
  }
  const q = new URL(request.url).searchParams;
  const check = checkAuthorize(q);
  if (!check.ok) {
    if (check.redirect) return NextResponse.redirect(check.redirect, 302);
    return new Response(check.error, { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  return NextResponse.redirect(`${ISSUER}/mcp/autorizar?${q.toString()}`, 302);
}
