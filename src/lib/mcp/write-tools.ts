// Phase 2 of the voice assistant: tools that change things.
// (docs/mcp-villa.md, Bruno's go-ahead 29 Nov.)
//
// Every write happens in two calls, like a person would do it on the
// phone: the first call changes nothing and answers with a summary plus a
// confirmation code; Claude reads the summary aloud, waits for Bruno's
// yes, then calls again with the same arguments and that code. The code
// is signed over the exact arguments, expires in 10 minutes and works
// once — a different text, other dates or a replay are refused. Each
// confirmed write sends Bruno a Telegram line, so a mistake is seen in
// seconds rather than at check-in.

import { createHash, randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sign, spend, verify } from '@/lib/mcp/oauth';
import { findAvailabilityConflict } from '@/lib/availability';
import { createManualBooking } from '@/lib/manual-booking';
import { priceStay } from '@/lib/pricing';
import { sendTelegramNotification } from '@/lib/telegram';
import { MAX_GUESTS } from '@/lib/villa-rooms';
import { addDays, isIsoDate, normalisePhone, spokenDate } from '@/lib/mcp/villa-tools';

const CONFIRM_TTL = 10 * 60;

/** Who may receive a WhatsApp from the assistant without having written first. */
const WA_REPLY_WINDOW_DAYS = 7;
const WA_DAILY_LIMIT = 20;

function argsHash(tool: string, args: Record<string, unknown>): string {
  const clean = Object.fromEntries(
    Object.entries(args)
      .filter(([k, v]) => k !== 'confirmacao' && v !== undefined && v !== null && v !== '')
      .sort(([a], [b]) => a.localeCompare(b))
  );
  return createHash('sha256').update(`${tool}:${JSON.stringify(clean)}`).digest('base64url');
}

function confirmationFor(tool: string, args: Record<string, unknown>): string {
  return sign('confirm', {
    t: tool,
    h: argsHash(tool, args),
    jti: randomBytes(12).toString('base64url'),
    exp: Math.floor(Date.now() / 1000) + CONFIRM_TTL,
  });
}

/** Null when the code is good (and now spent), else the reason to give. */
async function checkConfirmation(
  supabase: SupabaseClient,
  tool: string,
  args: Record<string, unknown>,
  code: string
): Promise<string | null> {
  const c = verify<{ t: string; h: string; jti: string }>('confirm', code);
  if (!c || c.t !== tool) return 'O código de confirmação não é válido ou expirou (10 minutos). Faz o pedido outra vez sem confirmacao.';
  if (c.h !== argsHash(tool, args)) {
    return 'Os dados mudaram desde o resumo. Faz o pedido outra vez sem confirmacao, lê o novo resumo e confirma esse.';
  }
  if (!(await spend(supabase, `confirm-${tool}:${c.jti}`))) return 'Este pedido já foi executado. Não repeti.';
  return null;
}

const ASK = (code: string) =>
  `\n\nNada foi feito ainda. Lê este resumo ao Bruno e só se ele disser que sim, chama a mesma ferramenta com os mesmos dados e confirmacao="${code}".`;

const audit = (line: string) => sendTelegramNotification(`🤖 *Assistente de voz*\n${line}`, { secret: true });

async function settingsMap(supabase: SupabaseClient, keys: string[]): Promise<Record<string, string>> {
  const { data } = await supabase.from('settings').select('key, value').in('key', keys);
  const out: Record<string, string> = {};
  for (const r of data || []) out[r.key] = typeof r.value === 'string' ? r.value : String(r.value ?? '');
  return out;
}

// ---------------------------------------------------------------------------
// whatsapp_enviar

interface Recipient {
  phone: string;
  label: string;
  /** Why this number may be written to. Null = not allowed. */
  allowedBecause: string | null;
}

async function resolveRecipient(supabase: SupabaseClient, contacto: string): Promise<Recipient | string> {
  const s = await settingsMap(supabase, ['notify_owner_whatsapp', 'cleaner_phone', 'cleaner_name']);
  const owner = s.notify_owner_whatsapp ? normalisePhone(s.notify_owner_whatsapp) : '';
  const cleaner = s.cleaner_phone ? normalisePhone(s.cleaner_phone) : '';
  const lower = contacto.toLowerCase().trim();

  let phone = '';
  let label = contacto;
  if (/\d{6,}/.test(contacto.replace(/\s/g, ''))) {
    phone = normalisePhone(contacto);
  } else if (cleaner && (lower.includes('limpeza') || lower.includes('empregada') || (s.cleaner_name && lower.includes(s.cleaner_name.toLowerCase())))) {
    phone = cleaner;
    label = s.cleaner_name || 'empregada de limpeza';
  } else if (owner && ['bruno', 'eu', 'mim', 'para mim'].includes(lower)) {
    phone = owner;
    label = 'Bruno (pessoal)';
  } else {
    const needle = contacto.replace(/[%_]/g, '');
    const { data: b } = await supabase
      .from('bookings')
      .select('guest_name, guest_phone')
      .ilike('guest_name', `%${needle}%`)
      .not('guest_phone', 'is', null)
      .order('checkin_date', { ascending: false })
      .limit(1);
    if (b && b[0]?.guest_phone) {
      phone = normalisePhone(b[0].guest_phone);
      label = b[0].guest_name;
    } else {
      const { data: p } = await supabase
        .from('whatsapp_messages')
        .select('phone, push_name')
        .ilike('push_name', `%${needle}%`)
        .not('phone', 'is', null)
        .order('sent_at', { ascending: false })
        .limit(1);
      if (p && p[0]?.phone) {
        phone = p[0].phone;
        label = p[0].push_name || contacto;
      }
    }
  }
  if (!phone || phone.length < 8) return `Não encontrei o número de ${contacto}. Diz-me o número.`;

  let allowedBecause: string | null = null;
  if (phone === owner) allowedBecause = 'é o teu número pessoal';
  else if (phone === cleaner) allowedBecause = 'é a empregada de limpeza';
  else {
    const since = new Date(Date.now() - WA_REPLY_WINDOW_DAYS * 86_400_000).toISOString();
    const { data: wrote } = await supabase
      .from('whatsapp_messages')
      .select('push_name, sent_at')
      .eq('phone', phone)
      .eq('direction', 'in')
      .gte('sent_at', since)
      .order('sent_at', { ascending: false })
      .limit(1);
    if (wrote && wrote[0]) {
      allowedBecause = `escreveu à Villa ${spokenDate(wrote[0].sent_at.slice(0, 10), false)}`;
      if (label === contacto && wrote[0].push_name) label = wrote[0].push_name;
    }
  }
  return { phone, label, allowedBecause };
}

export async function toolWhatsappEnviar(
  supabase: SupabaseClient,
  args: { contacto: string; texto: string; confirmacao?: string }
): Promise<string> {
  const texto = (args.texto || '').trim();
  if (!texto) return 'Falta o texto da mensagem.';
  if (texto.length > 2000) return 'Mensagem demasiado longa (máximo 2000 caracteres).';

  const r = await resolveRecipient(supabase, args.contacto || '');
  if (typeof r === 'string') return r;
  if (!r.allowedBecause) {
    return `Não envio para ${r.label} (+${r.phone}): não escreveu ao WhatsApp da Villa nos últimos ${WA_REPLY_WINDOW_DAYS} dias. Mandar mensagens a quem não iniciou conversa aumenta o risco de o WhatsApp bloquear o número da Villa (a ligação é não oficial). Pede ao hóspede que escreva primeiro para o 965 671 411, ou envia tu do teu telemóvel.`;
  }

  const today = new Date().toISOString().slice(0, 10);
  const { count } = await supabase
    .from('mcp_oauth_used')
    .select('jti', { count: 'exact', head: true })
    .like('jti', 'confirm-whatsapp_enviar:%')
    .gte('used_at', `${today}T00:00:00Z`);
  if ((count ?? 0) >= WA_DAILY_LIMIT) {
    return `Já enviei ${WA_DAILY_LIMIT} mensagens hoje pelo assistente; é o limite diário, para proteger o número da Villa.`;
  }

  const canonical = { contacto: r.phone, texto };
  if (!args.confirmacao) {
    return `Vou enviar do WhatsApp da Villa para ${r.label} (+${r.phone}; ${r.allowedBecause}):\n«${texto}»${ASK(confirmationFor('whatsapp_enviar', canonical))}`;
  }
  const bad = await checkConfirmation(supabase, 'whatsapp_enviar', canonical, args.confirmacao);
  if (bad) return bad;

  const { error } = await supabase.from('whatsapp_outbox').insert({ to_phone: r.phone, body: texto });
  if (error) return `Não consegui pôr a mensagem na fila: ${error.message}`;
  await audit(`Enviou WhatsApp a ${r.label} (+${r.phone}):\n${texto}`);
  return `Feito: a mensagem para ${r.label} foi para a fila e sai do WhatsApp da Villa nos próximos segundos.`;
}

// ---------------------------------------------------------------------------
// criar_reserva

export interface CriarReservaArgs {
  nome: string;
  entrada: string;
  saida: string;
  pessoas: number;
  total: number;
  telefone?: string;
  email?: string;
  lingua?: string;
  pais?: string;
  sinal?: number;
  notas?: string;
  confirmacao?: string;
}

export async function toolCriarReserva(supabase: SupabaseClient, args: CriarReservaArgs): Promise<string> {
  const nome = (args.nome || '').trim();
  if (!nome) return 'Falta o nome do hóspede.';
  if (!isIsoDate(args.entrada) || !isIsoDate(args.saida) || args.saida <= args.entrada) {
    return 'Datas inválidas. Usa AAAA-MM-DD, com a saída depois da entrada.';
  }
  if (!(args.pessoas >= 1)) return 'Falta o número de pessoas.';
  if (!(args.total >= 0)) return 'Falta o total combinado.';
  const lingua = (args.lingua || 'pt').toLowerCase();
  if (!['pt', 'en', 'es', 'de', 'fr'].includes(lingua)) return 'Língua tem de ser pt, en, es, de ou fr.';

  const conflict = await findAvailabilityConflict(supabase, args.entrada, args.saida);
  if (conflict) {
    const [day, source] = conflict.detail.split(' · ');
    return conflict.kind === 'blocked'
      ? `Não dá: ${spokenDate(day)} já está fechado (${source}). Se for uma reserva de uma plataforma a que queres dar nome, faz isso no admin, em "Reserva importada do calendário".`
      : `Não dá: já há reserva nessas datas — ${conflict.detail}.`;
  }

  const nights = Math.round((Date.parse(`${args.saida}T00:00:00Z`) - Date.parse(`${args.entrada}T00:00:00Z`)) / 86_400_000);
  const canonical: Record<string, unknown> = { ...args, nome, lingua };
  delete canonical.confirmacao;

  if (!args.confirmacao) {
    const site = await priceStay(supabase, args.entrada, args.saida);
    const lines = [
      `Vou criar uma reserva directa: ${nome}, ${args.pessoas} ${args.pessoas === 1 ? 'pessoa' : 'pessoas'}, de ${spokenDate(args.entrada)} a ${spokenDate(args.saida)} (${nights} noites), total combinado ${Math.round(args.total)} €${args.sinal ? `, sinal já pago ${Math.round(args.sinal)} €` : ''}.`,
    ];
    if (site.ok) lines.push(`Para comparar: ao preço do site seria ${Math.round(site.quote.totalPrice)} €.`);
    if (args.pessoas > MAX_GUESTS) lines.push(`Atenção: são mais de ${MAX_GUESTS} pessoas, a lotação da casa.`);
    lines.push('Fica confirmada e paga no admin; as datas fecham no site já e no Booking, Airbnb e VRBO na próxima leitura do nosso calendário (até cerca de meia hora).');
    lines.push('Cria a limpeza de saída e o link do guia, com o código da porta actual.');
    if (args.email) lines.push(`Envia email de confirmação ao hóspede para ${args.email}.`);
    if (args.telefone) lines.push(`Telefone ${args.telefone}.`);
    return lines.join('\n') + ASK(confirmationFor('criar_reserva', canonical));
  }
  const bad = await checkConfirmation(supabase, 'criar_reserva', canonical, args.confirmacao);
  if (bad) return bad;

  const result = await createManualBooking(supabase, {
    guest_name: nome,
    guest_phone: args.telefone,
    guest_email: args.email,
    checkin_date: args.entrada,
    checkout_date: args.saida,
    num_guests: args.pessoas,
    total_price: args.total,
    deposit_paid: args.sinal,
    language: lingua,
    country: args.pais || null,
    notes: [args.notas, 'Criada pelo assistente de voz'].filter(Boolean).join('\n'),
  });
  if (result.status !== 200) return `Não consegui criar a reserva: ${String(result.body.error || result.status)}`;

  const ref = String(result.body.reference);
  await audit(`Criou reserva ${ref}: ${nome}, ${args.entrada} → ${args.saida}, ${args.pessoas}p, ${Math.round(args.total)} €`);
  return `Feito: reserva ${ref} criada para ${nome}, de ${spokenDate(args.entrada)} a ${spokenDate(args.saida)}. As plataformas fecham as datas na próxima sincronização.`;
}

// ---------------------------------------------------------------------------
// bloquear_datas / desbloquear_datas

function nightsOf(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d < to; d = addDays(d, 1)) out.push(d);
  return out;
}

export async function toolBloquearDatas(
  supabase: SupabaseClient,
  args: { inicio: string; fim: string; motivo?: string; confirmacao?: string }
): Promise<string> {
  if (!isIsoDate(args.inicio) || !isIsoDate(args.fim) || args.fim <= args.inicio) {
    return 'Datas inválidas. Usa AAAA-MM-DD; fim é o dia em que a casa volta a estar livre.';
  }
  const nights = nightsOf(args.inicio, args.fim);
  if (nights.length > 120) return 'No máximo 120 noites de cada vez.';
  const conflict = await findAvailabilityConflict(supabase, args.inicio, args.fim);
  if (conflict) return `Algumas destas noites já estão fechadas (${conflict.detail}). Pede só o intervalo que está livre.`;

  const canonical = { inicio: args.inicio, fim: args.fim, motivo: (args.motivo || '').trim() };
  if (!args.confirmacao) {
    return `Vou fechar ${nights.length} ${nights.length === 1 ? 'noite' : 'noites'}, de ${spokenDate(args.inicio)} a ${spokenDate(args.fim)}${canonical.motivo ? ` (${canonical.motivo})` : ''}, no site e — pelo nosso calendário — no Booking, Airbnb e VRBO, sem criar reserva nem limpeza.${ASK(confirmationFor('bloquear_datas', canonical))}`;
  }
  const bad = await checkConfirmation(supabase, 'bloquear_datas', canonical, args.confirmacao);
  if (bad) return bad;

  const note = `Bloqueio (assistente de voz)${canonical.motivo ? `: ${canonical.motivo}` : ''}`;
  const { error } = await supabase.from('blocked_dates').insert(nights.map((date) => ({ date, source: 'manual', note })));
  if (error) return `Não consegui bloquear: ${error.message}`;
  await audit(`Bloqueou ${args.inicio} → ${args.fim} (${nights.length} noites)${canonical.motivo ? `: ${canonical.motivo}` : ''}`);
  return `Feito: ${nights.length} noites fechadas. No site já; nas plataformas na próxima leitura do calendário (até cerca de meia hora).`;
}

export async function toolDesbloquearDatas(
  supabase: SupabaseClient,
  args: { inicio: string; fim: string; confirmacao?: string }
): Promise<string> {
  if (!isIsoDate(args.inicio) || !isIsoDate(args.fim) || args.fim <= args.inicio) {
    return 'Datas inválidas. Usa AAAA-MM-DD.';
  }
  const { data } = await supabase
    .from('blocked_dates')
    .select('date')
    .eq('source', 'manual')
    .gte('date', args.inicio)
    .lt('date', args.fim);
  const n = data?.length ?? 0;
  if (n === 0) {
    return 'Não há bloqueios manuais nessas datas. Só desbloqueio o que foi fechado à mão; reservas e calendários das plataformas não se mexem por aqui.';
  }
  const canonical = { inicio: args.inicio, fim: args.fim };
  if (!args.confirmacao) {
    return `Vou reabrir ${n} ${n === 1 ? 'noite bloqueada' : 'noites bloqueadas'} à mão entre ${spokenDate(args.inicio)} e ${spokenDate(args.fim)}. Reservas e bloqueios das plataformas ficam como estão.${ASK(confirmationFor('desbloquear_datas', canonical))}`;
  }
  const bad = await checkConfirmation(supabase, 'desbloquear_datas', canonical, args.confirmacao);
  if (bad) return bad;

  const { error } = await supabase
    .from('blocked_dates')
    .delete()
    .eq('source', 'manual')
    .gte('date', args.inicio)
    .lt('date', args.fim);
  if (error) return `Não consegui desbloquear: ${error.message}`;
  await audit(`Desbloqueou ${n} noites entre ${args.inicio} e ${args.fim}`);
  return `Feito: ${n} noites reabertas no site; nas plataformas na próxima leitura do calendário.`;
}
