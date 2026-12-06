// Real state of the Villa's WhatsApp (Mac mini heartbeat, migration 044)
// and of each queued message, for the assistant's answers (ticket #9):
// "enviada" only when the Mac mini really sent it.
import type { SupabaseClient } from '@supabase/supabase-js';

const TZ = 'Europe/Lisbon';
const hm = (iso: string) =>
  new Intl.DateTimeFormat('pt-PT', { timeZone: TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

export interface WaStatus {
  up: boolean;
  /** One sentence for Bruno, in Portuguese. */
  text: string;
}

export async function whatsappStatus(supabase: SupabaseClient): Promise<WaStatus> {
  const { data: s } = await supabase.from('whatsapp_status').select('state, code, since, heartbeat_at').eq('id', 1).maybeSingle();
  if (!s) return { up: false, text: 'Não sei o estado do WhatsApp da Villa (sem registo do Mac mini).' };
  const stale = !s.heartbeat_at || Date.now() - Date.parse(s.heartbeat_at) > 2 * 60_000;
  if (stale) {
    return {
      up: false,
      text: `WhatsApp da Villa DESLIGADO: o Mac mini não dá sinal desde ${s.heartbeat_at ? hm(s.heartbeat_at) : 'sempre'} (desligado, a dormir ou sem sessão).`,
    };
  }
  if (s.state === 'connected') return { up: true, text: `WhatsApp da Villa ligado${s.since ? ` desde ${hm(s.since)}` : ''}.` };
  if (s.state === 'pairing') {
    const { data: p } = await supabase.from('whatsapp_status').select('pair_code, pair_code_at').eq('id', 1).maybeSingle();
    const fresh = p?.pair_code && p.pair_code_at && Date.now() - Date.parse(p.pair_code_at) < 3 * 60_000;
    return {
      up: false,
      text: `WhatsApp da Villa à espera de emparelhamento (o 965 671 411 não está ligado ao Mac mini).${
        fresh ? ` Código actual: ${p!.pair_code} — escrever no iPhone em Dispositivos ligados → Ligar com número de telefone.` : ' Usa whatsapp_ligar com acao emparelhar para ter um código.'
      }`,
    };
  }
  return {
    up: false,
    text: `WhatsApp da Villa DESLIGADO desde ${s.since ? hm(s.since) : '?'}${s.code ? ` (erro ${s.code})` : ''}; o Mac mini está a tentar religar.`,
  };
}

export interface OutboxRow {
  id: number;
  to_phone: string;
  status: string;
  error: string | null;
  created_at: string;
  sent_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
  copy_owner_label: string | null;
  body: string;
  drive_name: string | null;
}

export const OUTBOX_COLS = 'id, to_phone, status, error, created_at, sent_at, delivered_at, read_at, copy_owner_label, body, drive_name';

export function outboxState(r: OutboxRow): string {
  switch (r.status) {
    case 'pending':
      return `em fila desde ${hm(r.created_at)}`;
    case 'held':
      return 'retida (esteve em fila com o WhatsApp em baixo; não sai sem o Bruno)';
    case 'cancelled':
      return 'cancelada';
    case 'failed':
      return `falhou${r.error ? ` (${r.error})` : ''}`;
    default:
      if (r.read_at) return `lida ${hm(r.read_at)}`;
      if (r.delivered_at) return `entregue ${hm(r.delivered_at)}`;
      return `enviada ${r.sent_at ? hm(r.sent_at) : ''}`.trim();
  }
}

/** Wait (up to `ms`) for the Mac mini to pick the row up; returns its final row. */
export async function waitForSend(supabase: SupabaseClient, id: number, ms = 20_000): Promise<OutboxRow | null> {
  const until = Date.now() + ms;
  let row: OutboxRow | null = null;
  while (Date.now() < until) {
    const { data } = await supabase.from('whatsapp_outbox').select(OUTBOX_COLS).eq('id', id).maybeSingle();
    row = (data as OutboxRow) || null;
    if (!row || row.status !== 'pending') return row;
    await new Promise((r) => setTimeout(r, 2_000));
  }
  return row;
}

/** The truthful ending of a send tool's answer. */
export async function sendOutcome(supabase: SupabaseClient, id: number, who: string, isGuest: boolean): Promise<string> {
  const row = await waitForSend(supabase, id);
  if (row?.status === 'sent') {
    return `Enviada: a mensagem para ${who} saiu do WhatsApp da Villa (n.º ${id}).${isGuest ? ' Recebes uma cópia no teu WhatsApp.' : ''}`;
  }
  if (row?.status === 'failed') {
    return `NÃO foi enviada: falhou${row.error ? ` (${row.error})` : ''} (n.º ${id}). Reenvia do teu telemóvel.`;
  }
  const st = await whatsappStatus(supabase);
  return `AINDA NÃO SAIU (n.º ${id}, em fila). ${st.text} ${
    st.up ? 'Pode estar só atrasada; vê com whatsapp_estado daqui a um minuto.' : 'Sai sozinha quando ligar, se for nos próximos 10 min; depois fica retida.'
  } Se for urgente, dá o texto ao Bruno para enviar do WhatsApp pessoal, e cancela esta com whatsapp_fila para não sair mais tarde. O Bruno recebe aviso no Telegram se não sair em 2 min.`;
}

/**
 * Ask the Mac mini something only it can answer (OS #34/#35, migration 048):
 * open an attachment it keeps, or find a file in the Drive. It answers within
 * a few seconds when it is on; the row is deleted once read.
 */
export async function askMacMini<T = Record<string, unknown>>(
  supabase: SupabaseClient,
  kind: 'open_attachment' | 'drive_lookup',
  arg: string,
  ms = 30_000
): Promise<{ ok: true; result: T } | { ok: false; error: string }> {
  const { data: req, error } = await supabase.from('whatsapp_requests').insert({ kind, arg }).select('id').single();
  if (error || !req) return { ok: false, error: `Não consegui fazer o pedido ao Mac mini (${error?.message || 'sem id'}).` };
  const until = Date.now() + ms;
  try {
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 1_500));
      const { data } = await supabase.from('whatsapp_requests').select('status, result').eq('id', req.id).maybeSingle();
      if (data && data.status !== 'pending') {
        const res = (data.result || {}) as Record<string, unknown>;
        return data.status === 'done' ? { ok: true, result: res as T } : { ok: false, error: String(res.error || 'O Mac mini não conseguiu.') };
      }
    }
    const st = await whatsappStatus(supabase);
    return { ok: false, error: `O Mac mini não respondeu em ${Math.round(ms / 1000)} s. ${st.text}` };
  } finally {
    await supabase.from('whatsapp_requests').delete().eq('id', req.id);
  }
}
