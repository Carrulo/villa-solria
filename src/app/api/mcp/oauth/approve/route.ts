// The owner pressed "Autorizar" on /mcp/autorizar. Only the one Supabase
// account in MCP_OWNER_USER_ID may do this — requireAdmin() would let any
// signed-in non-cleaner through, and signup is still open.
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase-server';
import { ISSUER, checkAuthorize, issueCode, oauthConfigured, ownerUserId } from '@/lib/mcp/oauth';

export async function POST(request: Request) {
  if (!oauthConfigured()) return NextResponse.json({ error: 'Não configurado' }, { status: 503 });

  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 });
  const supabase = createServerClient();
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) return NextResponse.json({ error: 'Sessão inválida' }, { status: 401 });
  if (data.user.id !== ownerUserId()) {
    return NextResponse.json({ error: 'Esta conta não pode autorizar o assistente.' }, { status: 403 });
  }

  const body = (await request.json().catch(() => ({}))) as { query?: string; deny?: boolean };
  const q = new URLSearchParams(body.query || '');
  const check = checkAuthorize(q);
  if (!check.ok) {
    return NextResponse.json({ error: check.error, redirect: check.redirect || null }, { status: 400 });
  }

  const back = new URL(check.params.redirect_uri);
  if (body.deny) {
    back.searchParams.set('error', 'access_denied');
  } else {
    back.searchParams.set('code', issueCode(check.params, data.user.id));
  }
  if (check.params.state) back.searchParams.set('state', check.params.state);
  back.searchParams.set('iss', ISSUER);
  return NextResponse.json({ redirect: back.toString() });
}
