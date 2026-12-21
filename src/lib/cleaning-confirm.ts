import type { SupabaseClient } from '@supabase/supabase-js';
import { formatPtDate } from '@/lib/cleaning-message';

/**
 * Leonor confirms her cleanings by answering on the Villa WhatsApp
 * (migration 050). The lists she gets end with CONFIRM_FOOTER; her reply is
 * read by /api/cron/cleaning-confirm. One row per cleaning day.
 *
 * The Villa number is linked over WhatsApp Web (Baileys), where interactive
 * buttons are not reliable, so it is a text answer: "1", or the day she
 * cannot do.
 */

export type ConfirmStatus = 'pending' | 'confirmed' | 'declined';

export interface ConfirmRow {
  cleaning_date: string;
  status: ConfirmStatus;
  asked_turn: boolean | null;
  asked_at: string | null;
  answered_at: string | null;
  answered_by: string | null;
  reply_text: string | null;
  reply_msg_id: number | null;
  reminder_sent_at: string | null;
  alerted_at: string | null;
}

export const CONFIRM_FOOTER = [
  '👉 *Pode confirmar?* Responda *aqui* com *1* para confirmar todas.',
  'Se não puder algum dia, escreva qual (ex.: «não posso dia 24»).',
];

export async function loadConfirmations(
  supabase: SupabaseClient,
  fromDate: string
): Promise<Map<string, ConfirmRow>> {
  const { data } = await supabase
    .from('cleaning_confirmations')
    .select('*')
    .gte('cleaning_date', fromDate);
  return new Map(((data || []) as ConfirmRow[]).map((r) => [r.cleaning_date, r]));
}

/**
 * Called right after a list goes out to her with CONFIRM_FOOTER: every day
 * in it that is not settled becomes "pending, asked now". A day she already
 * confirmed stays confirmed — unless it changed (`reset`, e.g. ✏️/🆕 in the
 * changes message) or went from a plain checkout to a turnover.
 */
export async function markAsked(
  supabase: SupabaseClient,
  items: Array<{ cleaning_date: string; isTurn: boolean }>,
  existing: Map<string, ConfirmRow>,
  reset: Set<string> = new Set()
): Promise<void> {
  const now = new Date().toISOString();
  const rows = [];
  for (const it of items) {
    const prev = existing.get(it.cleaning_date);
    const changed = reset.has(it.cleaning_date) || (prev?.asked_turn === false && it.isTurn);
    if (prev && prev.status !== 'pending' && !changed) continue; // settled — leave it
    rows.push({
      cleaning_date: it.cleaning_date,
      status: 'pending',
      asked_turn: it.isTurn,
      asked_at: now,
      answered_at: null,
      answered_by: null,
      reply_text: null,
      reply_msg_id: null,
      // a changed day gets its own reminder and alert again
      reminder_sent_at: changed ? null : prev?.reminder_sent_at ?? null,
      alerted_at: changed ? null : prev?.alerted_at ?? null,
      updated_at: now,
    });
  }
  if (rows.length) await supabase.from('cleaning_confirmations').upsert(rows, { onConflict: 'cleaning_date' });
}

/** Days already confirmed for what they are now — shown with ✅ in her lists. */
export function confirmedSet(
  items: Array<{ cleaning_date: string; isTurn: boolean }>,
  rows: Map<string, ConfirmRow>
): Set<string> {
  const s = new Set<string>();
  for (const it of items) {
    const r = rows.get(it.cleaning_date);
    if (r?.status === 'confirmed' && !(r.asked_turn === false && it.isTurn)) s.add(it.cleaning_date);
  }
  return s;
}

/** UTC instant of HH:00 on a Lisbon calendar day (DST-safe). */
export function lisbonInstant(date: string, hour: number): Date {
  const guess = new Date(`${date}T${String(hour).padStart(2, '0')}:00:00Z`);
  const lis = new Date(guess.toLocaleString('en-US', { timeZone: 'Europe/Lisbon' }));
  const utc = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
  return new Date(guess.getTime() - (lis.getTime() - utc.getTime()));
}

/** "21/12 às 09:14" in Lisbon time. */
export function lisbonStamp(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString('pt-PT', { timeZone: 'Europe/Lisbon', day: '2-digit', month: '2-digit' });
  const time = d.toLocaleTimeString('pt-PT', { timeZone: 'Europe/Lisbon', hour: '2-digit', minute: '2-digit' });
  return `${date} às ${time}`;
}

export const listDates = (dates: string[]) => dates.map(formatPtDate).join('; ');
