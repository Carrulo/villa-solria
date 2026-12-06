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
import { deleteBookingCascade } from '@/lib/delete-booking';
import { sendVillaEmail, villaEmailSettings } from '@/lib/villa-email';
import { priceStay } from '@/lib/pricing';
import { sendTelegramNotification } from '@/lib/telegram';
import { MAX_GUESTS } from '@/lib/villa-rooms';
import { buildGuideMessage } from '@/lib/guide-message';
import { guideUrl } from '@/lib/guide-url';
import { displayGuestName } from '@/lib/cleaning-message';
import { addDays, isIsoDate, normalisePhone, spokenDate } from '@/lib/mcp/villa-tools';
import { OUTBOX_COLS, askMacMini, outboxState, sendOutcome, whatsappStatus, type OutboxRow } from '@/lib/whatsapp-status';

const CONFIRM_TTL = 10 * 60;

/** Who may receive a WhatsApp from the assistant without having written first. */
const WA_REPLY_WINDOW_DAYS = 7;
const WA_DAILY_LIMIT = 20;
/** A guest whose stay starts within this many days may be written to first. */
const GUEST_WINDOW_DAYS = 60;

/** Current or upcoming (≤ GUEST_WINDOW_DAYS) confirmed stay with this phone. */
async function guestWithStay(supabase: SupabaseClient, phone: string) {
  const today = new Date().toISOString().slice(0, 10);
  const { data } = await supabase
    .from('bookings')
    .select('guest_name, guest_phone, checkin_date, checkout_date')
    .eq('status', 'confirmed')
    .gte('checkout_date', today)
    .lte('checkin_date', addDays(today, GUEST_WINDOW_DAYS))
    .not('guest_phone', 'is', null);
  return (data || []).find((b) => normalisePhone(b.guest_phone || '') === phone) || null;
}

/** Messages the assistant sent today, across both sending tools. */
async function sentToday(supabase: SupabaseClient): Promise<number> {
  const today = new Date().toISOString().slice(0, 10);
  const { count } = await supabase
    .from('mcp_oauth_used')
    .select('jti', { count: 'exact', head: true })
    .or('jti.like.confirm-whatsapp_enviar:%,jti.like.confirm-enviar_guia:%')
    .gte('used_at', `${today}T00:00:00Z`);
  return count ?? 0;
}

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
  /** Guests get a copy of what was sent on Bruno's WhatsApp. */
  kind: 'owner' | 'cleaner' | 'guest';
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
    } else {
      const guest = await guestWithStay(supabase, phone);
      if (guest) {
        allowedBecause = `é hóspede, ${spokenDate(guest.checkin_date, false)} a ${spokenDate(guest.checkout_date, false)}`;
        if (label === contacto) label = guest.guest_name;
      }
    }
  }
  const kind = phone === owner ? 'owner' : phone === cleaner ? 'cleaner' : 'guest';
  return { phone, label, allowedBecause, kind };
}

interface DriveFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  md5: string;
}
const kb = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export async function toolWhatsappEnviar(
  supabase: SupabaseClient,
  args: { contacto: string; texto?: string; anexo_drive?: string; confirmacao?: string }
): Promise<string> {
  const texto = (args.texto || '').trim();
  const anexo = (args.anexo_drive || '').trim();
  if (!texto && !anexo) return 'Falta o texto da mensagem.';
  if (texto.length > 2000) return 'Mensagem demasiado longa (máximo 2000 caracteres).';

  const r = await resolveRecipient(supabase, args.contacto || '');
  if (typeof r === 'string') return r;
  if (!r.allowedBecause) {
    return `Não envio para ${r.label} (+${r.phone}): não escreveu ao WhatsApp da Villa nos últimos ${WA_REPLY_WINDOW_DAYS} dias nem é hóspede com estadia nos próximos ${GUEST_WINDOW_DAYS} dias. Mandar mensagens a quem não iniciou conversa aumenta o risco de o WhatsApp bloquear o número da Villa (a ligação é não oficial). Se for um hóspede com reserva confirmada, grava primeiro o telefone na ficha (definir_codigo_porta com telefone) — a partir daí pode receber mensagens e o guia (enviar_guia). Senão, pede-lhe que escreva primeiro para o 965 671 411, ou envia tu do teu telemóvel.`;
  }

  if ((await sentToday(supabase)) >= WA_DAILY_LIMIT) {
    return `Já enviei ${WA_DAILY_LIMIT} mensagens hoje pelo assistente; é o limite diário, para proteger o número da Villa.`;
  }

  // OS #35: one file from bruno@kontrolsat.com's Drive, found by the Mac mini
  // (read-only). The code is bound to its id, size and md5, so a file that
  // changes between the two steps needs a new "sim"; the Mac mini checks
  // them again before sending.
  let file: DriveFile | null = null;
  if (anexo) {
    const found = await askMacMini<DriveFile>(supabase, 'drive_lookup', anexo, 25_000);
    if (!found.ok) return `Não anexo nada: ${found.error}`;
    file = found.result;
  }
  const canonical: Record<string, unknown> = { contacto: r.phone, texto };
  if (file) canonical.drive = { id: file.id, size: file.size, md5: file.md5 };
  if (!args.confirmacao) {
    const st = await whatsappStatus(supabase);
    const warn = st.up ? '' : `\n⚠️ ${st.text} A mensagem ficaria em fila; se for urgente, é melhor o Bruno enviar do pessoal.`;
    const att = file ? `\nAnexo (da Drive bruno@kontrolsat.com): «${file.name}» — ${kb(file.size)}, ${file.mime}` : '';
    return `Vou enviar do WhatsApp da Villa para ${r.label} (+${r.phone}; ${r.allowedBecause}):\n«${texto || '(sem texto)'}»${att}${warn}${ASK(confirmationFor('whatsapp_enviar', canonical))}`;
  }
  const bad = await checkConfirmation(supabase, 'whatsapp_enviar', canonical, args.confirmacao);
  if (bad) return bad;

  // Guests (not Bruno, not the cleaner): a copy goes to Bruno's own
  // WhatsApp once the Mac mini has sent it — or a "reenvia do teu" if it
  // could not (trigger in migration 038).
  const isGuest = r.kind === 'guest';
  const { data: q, error } = await supabase
    .from('whatsapp_outbox')
    .insert({
      to_phone: r.phone,
      body: texto,
      copy_owner_label: isGuest ? r.label : null,
      ...(file ? { drive_id: file.id, drive_name: file.name, drive_mime: file.mime, drive_size: file.size, drive_md5: file.md5 } : {}),
    })
    .select('id')
    .single();
  if (error || !q) return `Não consegui pôr a mensagem na fila: ${error?.message || 'sem id'}`;
  await audit(`Enviou WhatsApp a ${r.label} (+${r.phone}):\n${texto}${file ? `\n📎 ${file.name}` : ''}`);
  return sendOutcome(supabase, q.id, r.label, isGuest);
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
  /** Test booking (migration 039): site only, no cleaning, no notifications, not counted. */
  teste?: boolean;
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
      `Vou criar uma reserva ${args.teste ? 'de TESTE' : 'directa'}: ${nome}, ${args.pessoas} ${args.pessoas === 1 ? 'pessoa' : 'pessoas'}, de ${spokenDate(args.entrada)} a ${spokenDate(args.saida)} (${nights} noites), total combinado ${Math.round(args.total)} €${args.sinal ? `, sinal já pago ${Math.round(args.sinal)} €` : ''}.`,
    ];
    if (site.ok) lines.push(`Para comparar: ao preço do site seria ${Math.round(site.quote.totalPrice)} €.`);
    if (args.pessoas > MAX_GUESTS) lines.push(`Atenção: são mais de ${MAX_GUESTS} pessoas, a lotação da casa.`);
    if (args.teste) {
      lines.push('Por ser de teste: fecha as datas só no site (não vai para o Booking, Airbnb nem VRBO), não cria limpeza nem avisa a Leonor, não aparece como reserva nova nem nas contas. Cria o link do guia. Apaga-se depois com apagar_reserva.');
    } else {
      lines.push('Fica confirmada e paga no admin; as datas fecham no site já e no Booking, Airbnb e VRBO na próxima leitura do nosso calendário (até cerca de meia hora).');
      lines.push('Cria a limpeza de saída e o link do guia, com o código da porta actual.');
    }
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
    notes: [args.notas, args.teste ? 'TESTE — criada pelo assistente de voz' : 'Criada pelo assistente de voz'].filter(Boolean).join('\n'),
    is_test: args.teste === true,
  });
  if (result.status !== 200) return `Não consegui criar a reserva: ${String(result.body.error || result.status)}`;

  const ref = String(result.body.reference);
  await audit(`Criou reserva ${args.teste ? 'de TESTE ' : ''}${ref}: ${nome}, ${args.entrada} → ${args.saida}, ${args.pessoas}p, ${Math.round(args.total)} €`);
  return args.teste
    ? `Feito: reserva de teste ${ref} criada para ${nome}. Só fecha o site; quando acabares o teste, pede para a apagar.`
    : `Feito: reserva ${ref} criada para ${nome}, de ${spokenDate(args.entrada)} a ${spokenDate(args.saida)}. As plataformas fecham as datas na próxima sincronização.`;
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

// ---------------------------------------------------------------------------
// definir_codigo_porta / enviar_guia — the guest's guide, by voice.
// Same text as the admin's "Partilhar guia" (src/lib/guide-message.ts).

const SITE = 'https://villasolria.com';
const GUIDE_LANGS = ['pt', 'en', 'es', 'de', 'fr'] as const;
const LANG_NAME: Record<string, string> = { pt: 'português', en: 'inglês', es: 'espanhol', de: 'alemão', fr: 'francês' };


interface BookingRow {
  id: string;
  reference: string | null;
  guest_name: string;
  guest_phone: string | null;
  checkin_date: string;
  checkout_date: string;
  num_guests: number | null;
  language: string | null;
  guide_token: string | null;
  door_code: string | null;
}

interface FeedStay {
  external_source: string;
  external_ref: string;
  checkin_date: string;
  checkout: string;
  name: string | null;
  guests: number | null;
}

/** The booking row for "the Erzsébet stay", or the feed-only stay if there is no row yet. */
async function findStay(
  supabase: SupabaseClient,
  reserva: string,
  entrada?: string
): Promise<{ booking: BookingRow } | { feed: FeedStay } | string> {
  const today = new Date().toISOString().slice(0, 10);
  const q = reserva.trim();
  const needle = q.replace(/[%_,()]/g, '');
  let query = supabase
    .from('bookings')
    .select('id, reference, guest_name, guest_phone, checkin_date, checkout_date, num_guests, language, guide_token, door_code')
    .eq('status', 'confirmed')
    .gte('checkout_date', today)
    .order('checkin_date');
  // One house: an arrival date names the stay on its own.
  if (entrada) query = query.eq('checkin_date', entrada);
  else if (/^VS-/i.test(q)) query = query.eq('reference', q.toUpperCase());
  else if (needle.length >= 2) query = query.ilike('guest_name', `%${needle}%`);
  else return 'Diz-me o nome do hóspede ou a data de entrada.';
  const { data } = await query.limit(5);
  if (data && data.length === 1) return { booking: data[0] as BookingRow };
  if (data && data.length > 1) {
    return `Há ${data.length} reservas para "${q}": ${data.map((b) => `${b.guest_name} a ${spokenDate(b.checkin_date, false)}`).join(', ')}. Diz-me a data de entrada.`;
  }

  // No booking row: a channel stay that only exists in the iCal feed.
  let tq = supabase
    .from('cleaning_tasks')
    .select('external_source, external_ref, checkin_date, stay_checkout_date, cleaning_date, guest_name, num_guests')
    .is('booking_id', null)
    .not('external_ref', 'is', null)
    .gte('cleaning_date', today)
    .order('checkin_date');
  tq = entrada ? tq.eq('checkin_date', entrada) : tq.ilike('guest_name', `%${needle}%`);
  if (!entrada && /^VS-/i.test(q)) return `Não encontrei a reserva ${q}.`;
  const { data: tasks } = await tq.limit(5);
  if (!tasks || tasks.length === 0) {
    return `Não encontrei nenhuma estadia futura de "${q}"${entrada ? ` a entrar a ${spokenDate(entrada)}` : ''}. Se for uma reserva do Booking sem nome, diz-me a data de entrada.`;
  }
  if (tasks.length > 1) return `Há várias estadias possíveis; diz-me a data de entrada.`;
  const t = tasks[0];
  let name = displayGuestName(t.guest_name);
  if (!name) {
    const { data: e } = await supabase
      .from('channel_reservations')
      .select('guest_name')
      .eq('checkin', t.checkin_date)
      .eq('status', 'confirmed')
      .limit(1);
    name = displayGuestName(e?.[0]?.guest_name);
  }
  return {
    feed: {
      external_source: t.external_source,
      external_ref: t.external_ref,
      checkin_date: t.checkin_date,
      checkout: t.stay_checkout_date || t.cleaning_date,
      name,
      guests: t.num_guests,
    },
  };
}

export async function toolDefinirCodigoPorta(
  supabase: SupabaseClient,
  args: {
    reserva?: string;
    codigo?: string;
    telefone?: string;
    lingua?: string;
    entrada?: string;
    nome?: string;
    confirmacao?: string;
  }
): Promise<string> {
  const codigo = (args.codigo || '').trim();
  if (codigo && !/^[0-9A-Za-z#*]{3,12}$/.test(codigo)) return 'O código tem de ter entre 3 e 12 dígitos ou letras.';
  const phone = args.telefone ? normalisePhone(args.telefone) : '';
  if (args.telefone && phone.length < 8) return 'Telefone inválido. Diz-me o número com o indicativo do país (ex.: +34 …).';
  const lingua = (args.lingua || '').trim().toLowerCase();
  if (lingua && !(GUIDE_LANGS as readonly string[]).includes(lingua)) return 'Língua do guia: pt, en, es, de ou fr.';
  if (!codigo && !phone && !lingua) return 'Diz-me o que gravar: código da porta, telefone do hóspede e/ou língua do guia.';
  if (args.entrada && !isIsoDate(args.entrada)) return 'Data de entrada inválida (AAAA-MM-DD).';
  const found = await findStay(supabase, args.reserva || '', args.entrada);
  if (typeof found === 'string') return found;

  const canonical = {
    reserva: (args.reserva || '').trim(),
    codigo,
    telefone: phone,
    lingua,
    entrada: args.entrada,
    nome: args.nome?.trim(),
  };
  const what = (oldCode?: string | null, oldPhone?: string | null, oldLang?: string | null) =>
    [
      codigo ? `código da porta ${codigo.split('').join(' ')}${oldCode && oldCode !== codigo ? ` (substitui o ${oldCode})` : ''}` : '',
      phone ? `telefone +${phone}${oldPhone && normalisePhone(oldPhone) !== phone ? ` (substitui o ${oldPhone})` : ''}` : '',
      lingua ? `guia em ${LANG_NAME[lingua]}${oldLang && oldLang !== lingua ? ` (era ${LANG_NAME[oldLang] || oldLang})` : ''}` : '',
    ]
      .filter(Boolean)
      .join(', ');

  if ('booking' in found) {
    const b = found.booking;
    if (!args.confirmacao) {
      return `Vou gravar na reserva de ${b.guest_name}, ${spokenDate(b.checkin_date)} a ${spokenDate(b.checkout_date)}: ${what(b.door_code, b.guest_phone, b.language)}. Nada é enviado ao hóspede.${ASK(confirmationFor('definir_codigo_porta', canonical))}`;
    }
    const bad = await checkConfirmation(supabase, 'definir_codigo_porta', canonical, args.confirmacao);
    if (bad) return bad;
    const patch: Record<string, string | boolean> = {};
    if (codigo) patch.door_code = codigo;
    if (phone) patch.guest_phone = `+${phone}`;
    if (lingua) {
      patch.language = lingua;
      patch.language_set = true; // the automatic guide (/api/cron/guide-send) waits for this
    }
    const { error } = await supabase.from('bookings').update(patch).eq('id', b.id);
    if (error) return `Não consegui gravar: ${error.message}`;
    await audit(`Guia de ${b.guest_name} (${b.checkin_date}) preparado: ${Object.keys(patch).join(', ')}`);
    let codeNote = '';
    if (phone && !codigo) {
      // The door code comes from the phone (/api/cron/door-codes): ask now
      // instead of waiting for the hourly run.
      try {
        if (process.env.CRON_SECRET) {
          await fetch(`${SITE}/api/cron/door-codes`, { headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` }, cache: 'no-store' });
        }
        const { data: row } = await supabase.from('bookings').select('door_code, ttlock_pwd_id').eq('id', b.id).maybeSingle();
        codeNote = row?.ttlock_pwd_id
          ? ` Código da porta criado na fechadura: ${String(row.door_code).split('').join(' ')} (16h da entrada às 11h da saída).`
          : ' O código da porta cria-se sozinho na fechadura 7 dias antes da entrada.';
      } catch {
        codeNote = ' O código da porta cria-se na próxima hora.';
      }
    }
    return `Feito: gravado na reserva de ${b.guest_name}.${codeNote} Queres que envie o guia (WhatsApp da Villa) ou que te dê a mensagem para enviares do teu?`;
  }

  // Channel stay with no booking row: create it, the way the admin's
  // "Reserva importada do calendário" does (createManualBooking + link).
  const f = found.feed;
  const name = canonical.nome || f.name;
  if (!name) {
    return `A estadia de ${spokenDate(f.checkin_date)} a ${spokenDate(f.checkout)} vem do calendário sem nome. Diz-me o nome do hóspede (parâmetro nome).`;
  }
  if (!args.confirmacao) {
    return `Essa estadia (${name}, ${spokenDate(f.checkin_date)} a ${spokenDate(f.checkout)}, ${f.external_source.replace('_ical', '')}) ainda não tem ficha. Vou criá-la, como no admin em "Reserva importada do calendário", com ${what()} e o link do guia. Preço fica a zero (é a plataforma que cobra).${ASK(confirmationFor('definir_codigo_porta', canonical))}`;
  }
  const bad = await checkConfirmation(supabase, 'definir_codigo_porta', canonical, args.confirmacao);
  if (bad) return bad;
  const result = await createManualBooking(supabase, {
    guest_name: name,
    checkin_date: f.checkin_date,
    checkout_date: f.checkout,
    num_guests: f.guests || 1,
    total_price: 0,
    door_code: codigo || undefined,
    guest_phone: phone ? `+${phone}` : undefined,
    language: lingua || undefined,
    link_external: { external_source: f.external_source, external_ref: f.external_ref },
    notes: 'Ficha criada pelo assistente de voz',
  });
  if (result.status !== 200) return `Não consegui criar a ficha: ${String(result.body.error || result.status)}`;
  await audit(`Ficha ${String(result.body.reference)} criada para ${name} (${f.checkin_date}) com dados do guia`);
  return `Feito: ficha ${String(result.body.reference)} criada para ${name}.${phone ? ' O guia está pronto para enviar.' : ' Para enviar o guia diz-me o telefone do hóspede.'}`;
}

export async function toolEnviarGuia(
  supabase: SupabaseClient,
  args: { reserva?: string; entrada?: string; telefone?: string; lingua?: string; via?: 'villa' | 'pessoal'; confirmacao?: string }
): Promise<string> {
  if (args.entrada && !isIsoDate(args.entrada)) return 'Data de entrada inválida (AAAA-MM-DD).';
  const lingua = (args.lingua || '').trim().toLowerCase();
  if (lingua && !(GUIDE_LANGS as readonly string[]).includes(lingua)) return 'Língua do guia: pt, en, es, de ou fr.';
  const found = await findStay(supabase, args.reserva || '', args.entrada);
  if (typeof found === 'string') return found;
  if (!('booking' in found)) {
    return 'Essa estadia ainda não tem ficha. Grava primeiro o telefone e o código da porta (definir_codigo_porta), que cria a ficha e o link do guia.';
  }
  const b = found.booking;
  if (!b.guide_token) return `A reserva de ${b.guest_name} não tem link de guia. Abre-a no admin.`;
  const phone = normalisePhone(args.telefone || b.guest_phone || '');
  if (phone.length < 8) return `Não tenho o telefone de ${b.guest_name}. Diz-me o número.`;

  const lang = lingua || ((GUIDE_LANGS as readonly string[]).includes(b.language || '') ? (b.language as string) : 'pt');
  const { message } = buildGuideMessage({
    lang,
    url: guideUrl(SITE, lang, b.guide_token),
    guestName: b.guest_name,
    checkin: b.checkin_date,
    checkout: b.checkout_date,
    doorCode: b.door_code,
  });
  const codeNote = b.door_code ? ` com o código da porta ${b.door_code.split('').join(' ')}` : ' SEM código da porta (o guia diz que é comunicado depois)';

  // From Bruno's own WhatsApp: this server can't send from it. Hand over the
  // exact text; nothing is sent or saved here.
  if (args.via === 'pessoal') {
    const link = `https://api.whatsapp.com/send?phone=${phone}&text=${encodeURIComponent(message)}`;
    return `Mensagem do guia para ${b.guest_name} (+${phone}), em ${LANG_NAME[lang]}${codeNote}. Daqui não envio do teu WhatsApp pessoal: usa a ferramenta do WhatsApp pessoal, se a tiveres ligada (2 passos, com o teu sim), ou abre este link no telemóvel e carrega em enviar.\nTexto:\n«${message}»\nLink: ${link}`;
  }

  if ((await sentToday(supabase)) >= WA_DAILY_LIMIT) {
    return `Já enviei ${WA_DAILY_LIMIT} mensagens hoje pelo assistente; é o limite diário, para proteger o número da Villa.`;
  }
  const canonical = { reserva: (args.reserva || '').trim(), entrada: args.entrada, telefone: phone, lingua: lang };
  if (!args.confirmacao) {
    const st = await whatsappStatus(supabase);
    const warn = st.up ? '' : `\n⚠️ ${st.text} Ficaria em fila; melhor via pessoal.`;
    return `Vou enviar do WhatsApp da Villa para ${b.guest_name} (+${phone}), em ${LANG_NAME[lang]}, a mensagem do guia${codeNote}:\n«${message}»${warn}${ASK(confirmationFor('enviar_guia', canonical))}`;
  }
  const bad = await checkConfirmation(supabase, 'enviar_guia', canonical, args.confirmacao);
  if (bad) return bad;

  // Copy to Bruno's WhatsApp once sent, or a "reenvia do teu" (migration 038).
  const { data: q, error } = await supabase
    .from('whatsapp_outbox')
    .insert({ to_phone: phone, body: message, copy_owner_label: b.guest_name })
    .select('id')
    .single();
  if (error || !q) return `Não consegui pôr a mensagem na fila: ${error?.message || 'sem id'}`;
  // guide_sent_at: the automatic guide (/api/cron/guide-send) won't resend.
  const patch: Record<string, string | boolean> = { guide_sent_at: new Date().toISOString() };
  if (args.telefone && normalisePhone(b.guest_phone || '') !== phone) patch.guest_phone = `+${phone}`;
  if (lingua) {
    patch.language = lingua;
    patch.language_set = true;
  }
  await supabase.from('bookings').update(patch).eq('id', b.id);
  await audit(`Enviou o guia a ${b.guest_name} (+${phone}, ${lang})${b.door_code ? ' com código da porta' : ''}`);
  return `Guia de ${b.guest_name}: ${await sendOutcome(supabase, q.id, b.guest_name, true)}`;
}

// ---------------------------------------------------------------------------
// apagar_reserva (ticket #1). Bruno's rule: only with his express yes, in
// two steps, never automatic — and only bookings the Villa made itself.
// Channel bookings are cancelled on the channel; site bookings were paid
// by card and need the refund flow in the admin.

export async function toolApagarReserva(
  supabase: SupabaseClient,
  args: { reserva?: string; entrada?: string; confirmacao?: string }
): Promise<string> {
  if (args.entrada && !isIsoDate(args.entrada)) return 'Data de entrada inválida (AAAA-MM-DD).';
  const q = (args.reserva || '').trim();
  let query = supabase
    .from('bookings')
    .select('id, reference, guest_name, checkin_date, checkout_date, source, total_price, is_test, status')
    .order('checkin_date', { ascending: false });
  if (args.entrada) query = query.eq('checkin_date', args.entrada);
  if (/^VS-/i.test(q)) query = query.eq('reference', q.toUpperCase());
  else if (q.length >= 2) query = query.ilike('guest_name', `%${q.replace(/[%_,()]/g, '')}%`);
  else if (!args.entrada) return 'Diz-me o nome, a referência ou a data de entrada da reserva.';
  const { data } = await query.limit(5);
  if (!data || data.length === 0) return `Não encontrei nenhuma reserva "${q || args.entrada}".`;
  if (data.length > 1) {
    return `Há ${data.length} reservas possíveis: ${data.map((b) => `${b.guest_name} a ${spokenDate(b.checkin_date, false)} (${b.reference})`).join(', ')}. Diz-me a referência ou a data de entrada.`;
  }
  const b = data[0];
  if (b.source !== 'manual') {
    return b.source === 'website'
      ? `Não apago a ${b.reference}: é uma reserva do site, paga com cartão. Cancela-se no admin, com o reembolso.`
      : `Não apago a ${b.reference}: vem do ${b.source === 'booking' ? 'Booking' : b.source === 'airbnb' ? 'Airbnb' : b.source === 'vrbo' ? 'VRBO' : b.source}. Cancela-se na plataforma; o calendário acompanha.`;
  }

  const canonical = { id: b.id };
  if (!args.confirmacao) {
    const lines = [
      `Vou apagar ${b.is_test ? 'a reserva de TESTE' : 'a reserva directa'} ${b.reference} de ${b.guest_name}, ${spokenDate(b.checkin_date)} a ${spokenDate(b.checkout_date)}${!b.is_test && Number(b.total_price) > 0 ? `, ${Math.round(Number(b.total_price))} €` : ''}.`,
      'Sai do admin, as datas reabrem no site já e nas plataformas na próxima leitura do calendário; apaga a limpeza dela e o link do guia deixa de funcionar.',
    ];
    if (!b.is_test && Number(b.total_price) > 0) lines.push('Atenção: não devolve dinheiro nenhum — se houve sinal ou pagamento, isso trata-se à parte.');
    return lines.join('\n') + ASK(confirmationFor('apagar_reserva', canonical));
  }
  const bad = await checkConfirmation(supabase, 'apagar_reserva', canonical, args.confirmacao);
  if (bad) return bad;
  const result = await deleteBookingCascade(supabase, b);
  if (!result.ok) return `Não consegui apagar: ${result.error}`;
  await audit(`Apagou ${b.is_test ? 'a reserva de TESTE ' : 'a reserva '}${b.reference}: ${b.guest_name}, ${b.checkin_date} → ${b.checkout_date}`);
  return `Feito: ${b.reference} apagada e datas reabertas.`;
}

// ---------------------------------------------------------------------------
// enviar_email (ticket #2): from the Villa's address, same Resend sender as
// the booking confirmations (src/lib/villa-email.ts).

const EMAIL_DAILY_LIMIT = 20;

export async function toolEnviarEmail(
  supabase: SupabaseClient,
  args: { para: string; assunto: string; texto: string; responder_a?: string; confirmacao?: string }
): Promise<string> {
  const para = (args.para || '').trim();
  const assunto = (args.assunto || '').trim();
  const texto = (args.texto || '').trim();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(para)) return 'Endereço de email inválido.';
  if (!assunto) return 'Falta o assunto.';
  if (!texto) return 'Falta o texto.';

  const today = new Date().toISOString().slice(0, 10);
  const { count } = await supabase
    .from('mcp_oauth_used')
    .select('jti', { count: 'exact', head: true })
    .like('jti', 'confirm-enviar_email:%')
    .gte('used_at', `${today}T00:00:00Z`);
  if ((count ?? 0) >= EMAIL_DAILY_LIMIT) return `Já enviei ${EMAIL_DAILY_LIMIT} emails hoje pelo assistente; é o limite diário.`;

  const cfg = await villaEmailSettings(supabase);
  // No blind copy when Bruno is the recipient himself (villa-email.ts skips it).
  if (cfg.ownerCopy.toLowerCase() === para.toLowerCase()) cfg.ownerCopy = '';
  const canonical = { para: para.toLowerCase(), assunto, texto, responder_a: (args.responder_a || '').trim() };
  if (!args.confirmacao) {
    return `Vou enviar um email da Villa Solria:\nDe: ${cfg.from}\nPara: ${para}\nAssunto: ${assunto}${canonical.responder_a ? '\n(Resposta no mesmo fio da mensagem original.)' : ''}\nAs respostas vêm para ${cfg.replyTo}, que te chega reencaminhado${cfg.ownerCopy ? `, e recebes uma cópia oculta em ${cfg.ownerCopy}` : ''}.\n\nTexto:\n«${texto}»${ASK(confirmationFor('enviar_email', canonical))}`;
  }
  const bad = await checkConfirmation(supabase, 'enviar_email', canonical, args.confirmacao);
  if (bad) return bad;
  const sent = await sendVillaEmail(supabase, { to: para, subject: assunto, text: texto, inReplyTo: canonical.responder_a || undefined });
  if (!sent.ok) return `O email não saiu: ${sent.error}`;
  await audit(`Enviou email a ${para}: ${assunto}`);
  // An answer to a site contact (ticket #7): mark it replied.
  await supabase.from('contact_messages').update({ replied_at: new Date().toISOString(), status: 'replied' }).eq('email', para.toLowerCase()).is('replied_at', null);
  return `Feito: email enviado para ${para}${cfg.ownerCopy ? '; tens uma cópia no teu email' : ''}.`;
}

// ---------------------------------------------------------------------------
// whatsapp_estado / whatsapp_fila (ticket #9): the real state of the Villa's
// WhatsApp and of each message, and a way to withdraw one that is no longer
// wanted (or let a held one go).

export async function toolWhatsappEstado(supabase: SupabaseClient, args: { contacto?: string }): Promise<string> {
  const st = await whatsappStatus(supabase);
  let q = supabase.from('whatsapp_outbox').select(OUTBOX_COLS).order('id', { ascending: false }).limit(25);
  let who = '';
  if (args.contacto?.trim()) {
    const r = await resolveRecipient(supabase, args.contacto);
    if (typeof r === 'string') return `${st.text}\n${r}`;
    q = q.eq('to_phone', r.phone);
    who = ` para ${r.label}`;
  }
  const { data } = await q;
  // Bruno's own copies ("📤 Enviado a …", "❌ Não foi possível …") only add noise.
  const rows = ((data || []) as OutboxRow[]).filter((r) => r.copy_owner_label || !/^(📤 Enviado a|❌ Não foi possível enviar a)/.test(r.body)).slice(0, 8);
  if (!rows.length) return `${st.text}\nSem mensagens${who} na fila do WhatsApp da Villa.`;
  const lines = rows.map((r) => {
    const preview = r.body.replace(/\s+/g, ' ').slice(0, 70);
    return `n.º ${r.id} → ${r.copy_owner_label || '+' + r.to_phone}: ${outboxState(r)} — «${preview}${r.body.length > 70 ? '…' : ''}»${r.drive_name ? ` 📎 ${r.drive_name}` : ''}`;
  });
  return `${st.text}\nÚltimas mensagens${who}:\n${lines.join('\n')}`;
}

export async function toolWhatsappFila(
  supabase: SupabaseClient,
  args: { acao: 'cancelar' | 'enviar'; numero?: number; contacto?: string; confirmacao?: string }
): Promise<string> {
  if (args.acao === 'cancelar') {
    // Withdrawing is the safe direction: one step, so it also works by voice.
    let q = supabase.from('whatsapp_outbox').update({ status: 'cancelled', error: 'cancelada pelo assistente' }).in('status', ['pending', 'held']);
    if (args.numero) q = q.eq('id', args.numero);
    else if (args.contacto?.trim()) {
      const r = await resolveRecipient(supabase, args.contacto);
      if (typeof r === 'string') return r;
      q = q.eq('to_phone', r.phone);
    } else return 'Diz-me o n.º da mensagem (whatsapp_estado mostra-o) ou para quem era.';
    const { data, error } = await q.select('id, copy_owner_label, to_phone');
    if (error) return `Não consegui cancelar: ${error.message}`;
    if (!data?.length) return 'Não havia nenhuma mensagem em fila ou retida com esses dados (pode já ter saído — vê whatsapp_estado).';
    await audit(`Cancelou no WhatsApp da Villa: ${data.map((d) => `n.º ${d.id} (${d.copy_owner_label || '+' + d.to_phone})`).join(', ')}`);
    return `Cancelada${data.length > 1 ? 's' : ''}: ${data.map((d) => `n.º ${d.id}`).join(', ')}. Já não sai${data.length > 1 ? 'em' : ''}.`;
  }

  // enviar: let a held message go now (it is going to a guest: two steps).
  if (!args.numero) return 'Diz-me o n.º da mensagem retida (whatsapp_estado mostra-o).';
  const { data: row } = await supabase.from('whatsapp_outbox').select(OUTBOX_COLS).eq('id', args.numero).maybeSingle();
  if (!row) return `Não encontrei a mensagem n.º ${args.numero}.`;
  const r = row as OutboxRow;
  if (r.status !== 'held') return `A mensagem n.º ${r.id} não está retida: ${outboxState(r)}.`;
  const st = await whatsappStatus(supabase);
  const canonical = { numero: r.id };
  if (!args.confirmacao) {
    return `Vou deixar sair agora a mensagem n.º ${r.id} para ${r.copy_owner_label || ''} (+${r.to_phone}), que estava retida desde ${r.created_at.slice(11, 16)} UTC:\n«${r.body}»${r.drive_name ? `\nAnexo: «${r.drive_name}»` : ''}${st.up ? '' : `\n⚠️ ${st.text}`}${ASK(confirmationFor('whatsapp_fila', canonical))}`;
  }
  const bad = await checkConfirmation(supabase, 'whatsapp_fila', canonical, args.confirmacao);
  if (bad) return bad;
  const { data: upd } = await supabase
    .from('whatsapp_outbox')
    .update({ status: 'pending', created_at: new Date().toISOString(), attempts: 0, error: null, alerted_at: null })
    .eq('id', r.id)
    .eq('status', 'held')
    .select('id');
  if (!upd?.length) return 'Entretanto a mensagem mudou de estado; vê whatsapp_estado.';
  await audit(`Libertou a mensagem retida n.º ${r.id} para ${r.copy_owner_label || '+' + r.to_phone}`);
  return sendOutcome(supabase, r.id, r.copy_owner_label || `+${r.to_phone}`, Boolean(r.copy_owner_label));
}

// ---------------------------------------------------------------------------
// whatsapp_ligar (Bruno, 6 Dec): bring the Villa's WhatsApp back from the
// chat. religar restarts the service on the Mac mini; emparelhar drops the
// session and returns the 8-letter code Bruno types on the 965 671 411
// (Dispositivos ligados → Ligar com número de telefone). Command table:
// migration 046, picked up by the Mac mini within ~10 s.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function toolWhatsappLigar(
  supabase: SupabaseClient,
  args: { acao: 'religar' | 'emparelhar'; confirmacao?: string }
): Promise<string> {
  const before = await whatsappStatus(supabase);
  const { data: s0 } = await supabase.from('whatsapp_status').select('heartbeat_at, state').eq('id', 1).maybeSingle();
  if (!s0?.heartbeat_at || Date.now() - Date.parse(s0.heartbeat_at) > 2 * 60_000) {
    return `${before.text} Daqui não consigo fazer nada: o Mac mini não responde. É preciso ligá-lo ou iniciar lá a sessão do Bruno.`;
  }

  if (args.acao === 'religar') {
    const t0 = new Date().toISOString();
    await supabase.from('whatsapp_status').update({ command: 'restart', command_at: t0 }).eq('id', 1);
    await audit('Pediu para religar o WhatsApp da Villa no Mac mini');
    // Service exits, launchd restarts it (≤30 s), it reconnects.
    for (let i = 0; i < 25; i++) {
      await sleep(2_000);
      const { data: s } = await supabase.from('whatsapp_status').select('state, since, command').eq('id', 1).maybeSingle();
      if (!s?.command && s?.state === 'connected' && s.since && s.since > t0) return 'Religado: o WhatsApp da Villa está ligado outra vez.';
      if (!s?.command && s?.state === 'pairing') return 'O serviço reiniciou mas o WhatsApp pede emparelhamento. Usa whatsapp_ligar com acao emparelhar.';
    }
    const after = await whatsappStatus(supabase);
    return `Pedi para religar, mas ao fim de 50 s ainda não confirmou. ${after.text} Vê de novo com whatsapp_estado daqui a um minuto.`;
  }

  // emparelhar: drops the current session — two steps.
  if (s0.state === 'connected' && before.up) {
    return 'O WhatsApp da Villa está ligado: não é preciso emparelhar (e fazê-lo desligava-o). Se as mensagens não saem, usa acao religar.';
  }
  if (!args.confirmacao) {
    return `Vou apagar a sessão do WhatsApp da Villa no Mac mini e pedir um código de emparelhamento novo para o 965 671 411. Depois tens de o escrever no iPhone desse número em poucos minutos.${ASK(confirmationFor('whatsapp_ligar', { acao: 'emparelhar' }))}`;
  }
  const bad = await checkConfirmation(supabase, 'whatsapp_ligar', { acao: 'emparelhar' }, args.confirmacao);
  if (bad) return bad;
  const t0 = new Date().toISOString();
  await supabase.from('whatsapp_status').update({ command: 'pair', command_at: t0, pair_code: null, pair_code_at: null }).eq('id', 1);
  await audit('Pediu um código de emparelhamento para o WhatsApp da Villa');
  for (let i = 0; i < 25; i++) {
    await sleep(2_000);
    const { data: s } = await supabase.from('whatsapp_status').select('pair_code, pair_code_at').eq('id', 1).maybeSingle();
    if (s?.pair_code && s.pair_code_at && s.pair_code_at > t0) {
      const code = s.pair_code.length === 8 ? `${s.pair_code.slice(0, 4)}-${s.pair_code.slice(4)}` : s.pair_code;
      return `Código de emparelhamento: ${code} (letra a letra: ${s.pair_code.split('').join(' ')}).\nNo iPhone do 965 671 411: WhatsApp → Definições → Dispositivos ligados → Ligar um dispositivo → "Ligar com número de telefone" → escrever o código. Faz já: expira em poucos minutos (se expirar, o Mac mini gera outro; pede-o com whatsapp_estado ou repete esta acção). Depois confirma com whatsapp_estado.`;
    }
  }
  return 'Pedi o código mas o Mac mini ainda não o devolveu ao fim de 50 s. Tenta whatsapp_ligar emparelhar outra vez daqui a um minuto.';
}
