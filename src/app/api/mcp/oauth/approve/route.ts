// The owner pressed "Autorizar" on /mcp/autorizar. Two locks:
//   1. the Supabase session must be the one account in MCP_OWNER_USER_ID
//      (requireAdmin() would let any signed-in non-cleaner through);
//   2. a one-time code sent to the owner's Telegram must be typed back
//      (Bruno, 29 Nov: "sem aquele código não usam"). Without it, someone
//      who got hold of the admin password still cannot connect a Claude.
//
// Step 1 (no `code`): send the code, answer { challenge }.
// Step 2 (`challenge` + `code`): check it, answer { redirect } with the
// OAuth code for claude.ai.
import { NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { createServerClient } from '@/lib/supabase-server';
import { sendTelegramNotification } from '@/lib/telegram';
import {
  ISSUER,
  TELEGRAM_CODE_TRIES,
  TELEGRAM_CODE_TTL,
  checkAuthorize,
  hashTelegramCode,
  issueCode,
  newTelegramCode,
  oauthConfigured,
  ownerUserId,
} from '@/lib/mcp/oauth';

const lisbonTime = (d: Date) =>
  d.toLocaleString('pt-PT', { timeZone: 'Europe/Lisbon', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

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

  const body = (await request.json().catch(() => ({}))) as {
    query?: string;
    deny?: boolean;
    challenge?: string;
    code?: string;
  };
  const q = new URLSearchParams(body.query || '');
  const check = checkAuthorize(q);
  if (!check.ok) {
    return NextResponse.json({ error: check.error, redirect: check.redirect || null }, { status: 400 });
  }
  const p = check.params;
  const back = new URL(p.redirect_uri);
  if (p.state) back.searchParams.set('state', p.state);
  back.searchParams.set('iss', ISSUER);

  if (body.deny) {
    back.searchParams.set('error', 'access_denied');
    return NextResponse.json({ redirect: back.toString() });
  }

  const ip = (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'desconhecido';

  // Step 1 — send the code.
  if (!body.code) {
    // A burst of requests should not turn into a burst of Telegram messages.
    const { count } = await supabase
      .from('mcp_oauth_challenges')
      .select('id', { count: 'exact', head: true })
      .gte('created_at', new Date(Date.now() - 15 * 60_000).toISOString());
    if ((count ?? 0) >= 5) {
      return NextResponse.json({ error: 'Demasiados códigos pedidos. Espera 15 minutos.' }, { status: 429 });
    }

    const code = newTelegramCode();
    const expires = new Date(Date.now() + TELEGRAM_CODE_TTL * 1000);
    const { data: row, error: insErr } = await supabase
      .from('mcp_oauth_challenges')
      .insert({ code_hash: hashTelegramCode(code), pkce: p.code_challenge, expires_at: expires.toISOString() })
      .select('id')
      .single();
    if (insErr || !row) return NextResponse.json({ error: 'Não consegui criar o código.' }, { status: 500 });

    const sent = await sendTelegramNotification(
      `🔐 *Ligar o Claude à Villa Solria*\n\nCódigo: \`${code}\`\nVálido até às ${lisbonTime(expires).split(' ').pop()} · uso único.\n\nSe não foste tu a pedir, não escrevas o código em lado nenhum e muda a palavra-passe do admin.\nIP ${ip}`,
      { secret: true }
    );
    if (!sent) {
      await supabase.from('mcp_oauth_challenges').update({ used_at: new Date().toISOString() }).eq('id', row.id);
      return NextResponse.json({ error: 'Não consegui enviar o código para o Telegram.' }, { status: 502 });
    }
    return NextResponse.json({ challenge: row.id, expires_in: TELEGRAM_CODE_TTL });
  }

  // Step 2 — check it.
  if (!body.challenge || !/^[0-9a-f-]{36}$/.test(body.challenge)) {
    return NextResponse.json({ error: 'Pede um código novo.' }, { status: 400 });
  }
  const { data: ch } = await supabase
    .from('mcp_oauth_challenges')
    .select('id, code_hash, pkce, attempts, expires_at, used_at')
    .eq('id', body.challenge)
    .maybeSingle();
  const dead =
    !ch || ch.used_at || ch.pkce !== p.code_challenge || ch.attempts >= TELEGRAM_CODE_TRIES || new Date(ch.expires_at) < new Date();
  if (dead) return NextResponse.json({ error: 'Código expirado ou já usado. Pede um novo.', expired: true }, { status: 400 });

  const given = Buffer.from(hashTelegramCode(body.code));
  const expected = Buffer.from(ch.code_hash);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    const attempts = ch.attempts + 1;
    await supabase.from('mcp_oauth_challenges').update({ attempts }).eq('id', ch.id);
    const left = TELEGRAM_CODE_TRIES - attempts;
    return NextResponse.json(
      left > 0
        ? { error: `Código errado. ${left === 1 ? 'Resta 1 tentativa' : `Restam ${left} tentativas`}.` }
        : { error: 'Código errado três vezes. Pede um novo.', expired: true },
      { status: 400 }
    );
  }

  // Spend it — conditional, so two simultaneous submits cannot both pass.
  const { data: spent } = await supabase
    .from('mcp_oauth_challenges')
    .update({ used_at: new Date().toISOString() })
    .eq('id', ch.id)
    .is('used_at', null)
    .select('id');
  if (!spent || spent.length === 0) {
    return NextResponse.json({ error: 'Código já usado. Pede um novo.', expired: true }, { status: 400 });
  }

  await sendTelegramNotification(
    `✅ *Claude ligado à Villa Solria*\n${lisbonTime(new Date())} · IP ${ip}\n\nSe não foste tu: subir \`mcp_token_version\` nas definições corta o acesso.`,
    { secret: true }
  );
  back.searchParams.set('code', issueCode(p, data.user.id));
  return NextResponse.json({ redirect: back.toString() });
}
