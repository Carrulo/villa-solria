import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase-server';
import { formatPtDate } from '@/lib/cleaning-message';
import { queueWhatsApp } from '@/lib/whatsapp-outbox';
import { sendTelegramNotification } from '@/lib/telegram';
import { lisbonToday, loadCleanerSettings, loadCleaningSchedule } from '@/lib/cleaning-schedule';
import { parseCleanerReply } from '@/lib/cleaning-confirm-parse';
import { listDates, lisbonInstant, loadConfirmations, type ConfirmRow } from '@/lib/cleaning-confirm';
import { normalisePhone } from '@/lib/mcp/villa-tools';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const CURSOR_KEY = 'cleaner_confirm_cursor';
const HOUR = 3_600_000;
/** A day asked less than this long ago gets no reminder/alert yet. */
const GRACE_MS = 3 * HOUR;

/**
 * Every 5 min (pg_cron, migration 050):
 *  1. reads Leonor's new messages on the Villa WhatsApp and records her
 *     answer per cleaning day — "1" confirms what she was asked, "não posso
 *     dia 24" refuses that day and alerts Bruno at once; anything else is
 *     forwarded to Bruno untouched;
 *  2. turnovers still pending 48 h before 11:00 get the request once more;
 *     still pending 24 h before, Bruno is told.
 * `?dry=1` writes and sends nothing; `?simulate=<text>` only shows how a
 * reply would be read. Guarded by CRON_SECRET (it can message her).
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const url = new URL(request.url);
  const dry = url.searchParams.get('dry') === '1';
  const simulate = url.searchParams.get('simulate');

  const supabase = createServerClient();
  const today = lisbonToday();
  const [schedule, cleaner, confirmations, { data: cursorRow }] = await Promise.all([
    loadCleaningSchedule(supabase, today),
    loadCleanerSettings(supabase),
    loadConfirmations(supabase, today),
    supabase.from('settings').select('value').eq('key', CURSOR_KEY).maybeSingle(),
  ]);
  const name = cleaner.name || 'A empregada';
  const hi = cleaner.name ? `Olá ${cleaner.name} 👋` : 'Olá 👋';
  const thanks = cleaner.name ? `Obrigado ${cleaner.name}` : 'Obrigado';
  const upcoming = schedule.filter((c) => !c.done);
  const byDate = new Map(upcoming.map((c) => [c.cleaning_date, c]));
  const actions: string[] = [];
  const now = new Date();

  const pendingAskedBy = (when: string) =>
    [...confirmations.values()]
      .filter((r) => r.status === 'pending' && r.asked_at && r.asked_at <= when && byDate.has(r.cleaning_date))
      .map((r) => r.cleaning_date)
      .sort();

  if (simulate !== null) {
    const asked = pendingAskedBy(now.toISOString());
    return NextResponse.json({
      ok: true,
      asked,
      intent: parseCleanerReply(simulate, asked),
      declineCandidates: upcoming.map((c) => c.cleaning_date),
      declineIntent: parseCleanerReply(simulate, upcoming.map((c) => c.cleaning_date)),
    });
  }

  const update = async (date: string, patch: Partial<ConfirmRow>) => {
    const row = { ...(confirmations.get(date) || { cleaning_date: date, status: 'pending' }), ...patch } as ConfirmRow;
    confirmations.set(date, row);
    if (!dry) {
      await supabase
        .from('cleaning_confirmations')
        .upsert({ ...row, updated_at: new Date().toISOString() }, { onConflict: 'cleaning_date' });
    }
  };
  const tellCleaner = async (text: string) => {
    actions.push(`→ ${name}: ${text.split('\n')[0]}`);
    if (!dry) await queueWhatsApp(cleaner.phone, text);
  };
  const tellBruno = async (text: string) => {
    actions.push(`→ Bruno: ${text.split('\n')[0]}`);
    if (!dry) await sendTelegramNotification(text);
  };

  // 1. Her replies -------------------------------------------------------
  const cursor = Number(cursorRow?.value ?? 0) || 0;
  const cleanerPhone = normalisePhone(cleaner.phone);
  const { data: msgs } = await supabase
    .from('whatsapp_messages')
    .select('id, phone, direction, kind, body, sent_at')
    .gt('id', cursor)
    .order('id', { ascending: true })
    .limit(200);
  let last = cursor;
  for (const m of msgs || []) {
    last = Math.max(last, m.id);
    if (m.direction !== 'in' || !cleanerPhone || normalisePhone(m.phone || '') !== cleanerPhone) continue;
    const body = String(m.body || '').trim();
    const asked = pendingAskedBy(m.sent_at);
    const intent =
      m.kind === 'text' ? parseCleanerReply(body, asked) : ({ kind: 'unclear' } as const);
    const answered = { answered_at: m.sent_at, answered_by: cleaner.name || null, reply_text: body.slice(0, 500), reply_msg_id: m.id };

    if (intent.kind === 'confirm' && asked.length) {
      for (const d of asked) await update(d, { status: 'confirmed', ...answered });
      await tellCleaner(`${thanks}! ✅ Ficam confirmadas: ${listDates(asked)}.`);
      await tellBruno(`✅ ${name} confirmou as limpezas: ${listDates(asked)}.`);
      continue;
    }

    // A refusal can name any upcoming day, even one she had confirmed before.
    const refusal = intent.kind === 'unclear' && m.kind === 'text'
      ? parseCleanerReply(body, upcoming.map((c) => c.cleaning_date))
      : intent;
    if (refusal.kind === 'decline') {
      for (const d of refusal.dates) await update(d, { status: 'declined', ...answered });
      const rest = refusal.confirmRest ? asked.filter((d) => !refusal.dates.includes(d)) : [];
      for (const d of rest) await update(d, { status: 'confirmed', ...answered });
      const turnNote = refusal.dates
        .map((d) => (byDate.get(d)?.isTurn ? `${formatPtDate(d)} (troca, entra gente às 16h)` : formatPtDate(d)))
        .join('; ');
      await tellBruno(
        `🚨 ${name} NÃO pode fazer a limpeza de ${turnNote}.\nResposta dela: «${body.slice(0, 300)}»` +
          (rest.length ? `\nConfirmou as outras: ${listDates(rest)}.` : '') +
          '\nÉ preciso arranjar outra pessoa ou combinar com ela.'
      );
      await tellCleaner(`${thanks}. Já avisei o Bruno que não pode a ${listDates(refusal.dates)}.`);
      continue;
    }

    // Anything else: Bruno reads it — nothing is marked.
    await tellBruno(
      `💬 ${name} escreveu no WhatsApp da Villa:\n«${body.slice(0, 600)}»\n` +
        (asked.length ? `(Não percebi se confirma. Por confirmar: ${listDates(asked)}.)` : '')
    );
  }
  if (last !== cursor && !dry) {
    await supabase.from('settings').upsert({ key: CURSOR_KEY, value: last }, { onConflict: 'key' });
  }

  // 2. Reminders for turnovers ------------------------------------------
  for (const c of upcoming) {
    if (!c.isTurn) continue;
    const row = confirmations.get(c.cleaning_date);
    if (row && row.status !== 'pending') continue;
    const hoursLeft = (lisbonInstant(c.cleaning_date, 11).getTime() - now.getTime()) / HOUR;
    if (hoursLeft <= 0 || hoursLeft > 48) continue;
    const askedAgo = row?.asked_at ? now.getTime() - new Date(row.asked_at).getTime() : Infinity;
    const people = c.nextGuests ? `, entram ${c.nextGuests} pessoas` : '';

    if (!row?.reminder_sent_at && askedAgo > GRACE_MS) {
      await tellCleaner(
        [
          hi,
          '',
          `🧹 Lembrete: *${formatPtDate(c.cleaning_date)}* há troca — sai e entra gente no mesmo dia${people}. Tem de ficar feita entre as 11h e as 16h.`,
          '',
          '👉 *Pode confirmar?* Responda *aqui* com *1*.',
          `Se não puder, escreva «não posso dia ${Number(c.cleaning_date.slice(8))}».`,
        ].join('\n')
      );
      await update(c.cleaning_date, {
        status: 'pending',
        asked_turn: true,
        asked_at: now.toISOString(),
        reminder_sent_at: now.toISOString(),
      });
      continue;
    }

    const lastAsk = Math.min(askedAgo, row?.reminder_sent_at ? now.getTime() - new Date(row.reminder_sent_at).getTime() : Infinity);
    if (hoursLeft <= 24 && !row?.alerted_at && lastAsk > GRACE_MS) {
      await tellBruno(
        `⚠️ ${name} ainda não confirmou no WhatsApp da Villa a limpeza de troca de ${formatPtDate(c.cleaning_date)} (11h–16h${people}).\n` +
          'Pode ter-te respondido no teu WhatsApp pessoal — confirma com ela.'
      );
      await update(c.cleaning_date, { alerted_at: now.toISOString() });
    }
  }

  return NextResponse.json({
    ok: true,
    dry,
    cursor: { from: cursor, to: last },
    pending: [...confirmations.values()].filter((r) => r.status === 'pending' && byDate.has(r.cleaning_date)).map((r) => r.cleaning_date),
    actions,
  });
}
