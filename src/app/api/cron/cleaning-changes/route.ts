import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase-server';
import { buildUpcomingMessage, formatPtDate } from '@/lib/cleaning-message';
import { queueWhatsApp } from '@/lib/whatsapp-outbox';
import { CONFIRM_FOOTER, confirmedSet, loadConfirmations, markAsked } from '@/lib/cleaning-confirm';
import { lisbonToday, loadCleanerSettings, loadCleaningSchedule } from '@/lib/cleaning-schedule';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** What she was told about one cleaning day: [date, turnover, people arriving]. */
type Entry = [string, boolean, number | null];

const SENT_KEY = 'notify_cleaner_list_sent';
const PENDING_KEY = 'notify_cleaner_list_pending';
/** How long the list must stay unchanged before it goes out. */
const SETTLE_MS = 10 * 60 * 1000;

/**
 * Whenever her cleanings change — a booking from any channel, a
 * cancellation, a Booking block split in the admin — the cleaner gets the
 * whole updated list with the change marked, not just the delta: she plans
 * her work from the full picture.
 *
 * Diffs the schedule against the last list she was sent instead of hooking
 * every write path, so nothing that creates or moves a cleaning can forget
 * to tell her. Called every 10 min by pg_cron (migration 030). A change has
 * to sit still for SETTLE_MS before it goes out, so a split done in three
 * clicks in the admin is one message, not three.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const supabase = createServerClient();
  const today = lisbonToday();
  const [schedule, cleaner, { data: stateRows }] = await Promise.all([
    loadCleaningSchedule(supabase, today),
    loadCleanerSettings(supabase),
    supabase.from('settings').select('key, value').in('key', [SENT_KEY, PENDING_KEY]),
  ]);
  if (!cleaner.phone) return NextResponse.json({ ok: false, error: 'cleaner_phone not set' });

  const state: Record<string, unknown> = {};
  for (const r of stateRows || []) state[r.key] = r.value;

  // Marking a cleaning done is not a change to her plan, so `done` stays out.
  const current: Entry[] = schedule.map((c) => [c.cleaning_date, c.isTurn, c.nextGuests ?? null]);
  const save = (key: string, value: unknown) =>
    supabase.from('settings').upsert({ key, value }, { onConflict: 'key' });

  const sentRaw = state[SENT_KEY] as Entry[] | undefined;
  if (!Array.isArray(sentRaw)) {
    // First run: take the current schedule as what she already knows.
    await save(SENT_KEY, current);
    return NextResponse.json({ ok: true, initialised: true });
  }
  // Days that have gone by drop out of both sides on their own.
  const sent = sentRaw.filter((e) => e[0] >= today);
  const key = (list: Entry[]) => JSON.stringify(list);

  if (key(sent) === key(current)) {
    if (state[PENDING_KEY]) await supabase.from('settings').delete().eq('key', PENDING_KEY);
    return NextResponse.json({ ok: true, changed: false });
  }

  const pending = state[PENDING_KEY] as { list: Entry[]; since: string } | undefined;
  if (!pending || key(pending.list) !== key(current)) {
    await save(PENDING_KEY, { list: current, since: new Date().toISOString() });
    return NextResponse.json({ ok: true, changed: true, waiting: true });
  }
  if (Date.now() - new Date(pending.since).getTime() < SETTLE_MS) {
    return NextResponse.json({ ok: true, changed: true, waiting: true });
  }

  const { intro, marks } = describeChanges(sent, current, today);
  const upcoming = schedule.filter((c) => !c.done);
  // New or changed days (🆕/✏️) must be confirmed again; the rest keep their ✅.
  const reset = new Set(marks.keys());
  const confirmations = await loadConfirmations(supabase, today);
  const confirmed = confirmedSet(upcoming, confirmations);
  for (const d of reset) confirmed.delete(d);
  const ask = upcoming.some((u) => !confirmed.has(u.cleaning_date));
  await queueWhatsApp(
    cleaner.phone,
    buildUpcomingMessage(upcoming, cleaner.name, { intro, marks, confirmed, footer: ask ? CONFIRM_FOOTER : undefined })
  );
  if (ask) await markAsked(supabase, upcoming, confirmations, reset);
  await save(SENT_KEY, current);
  await supabase.from('settings').delete().eq('key', PENDING_KEY);
  return NextResponse.json({ ok: true, sent: true, intro });
}

function describeChanges(sent: Entry[], current: Entry[], today: string) {
  const before = new Map(sent.map((e) => [e[0], e]));
  const after = new Map(current.map((e) => [e[0], e]));
  const added = current.filter((e) => !before.has(e[0]));
  const removed = sent.filter((e) => !after.has(e[0]));
  const changed = current.filter((e) => {
    const b = before.get(e[0]);
    return b && (b[1] !== e[1] || b[2] !== e[2]);
  });

  const tomorrow = (() => {
    const [y, m, d] = today.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  })();
  const when = (date: string) =>
    date === today ? `*HOJE* (${formatPtDate(date)})` : date === tomorrow ? `*AMANHÃ* (${formatPtDate(date)})` : formatPtDate(date);
  const turnText = (e: Entry) =>
    e[1] ? `entra gente no mesmo dia${e[2] ? ` (${e[2]} pessoas)` : ''}` : 'já não entra ninguém no mesmo dia';

  const lines: string[] = [];
  const marks = new Map<string, string>();

  // A Booking block that grew shows up as one cleaning leaving a day and
  // another appearing: say it moved rather than cancelled-plus-new.
  if (added.length === 1 && removed.length === 1) {
    lines.push(`📅 A limpeza de ${formatPtDate(removed[0][0])} passou para ${when(added[0][0])}`);
    marks.set(added[0][0], '🆕');
  } else {
    for (const e of added) {
      lines.push(`🆕 Nova limpeza: ${when(e[0])}`);
      marks.set(e[0], '🆕');
    }
    for (const e of removed) lines.push(`❌ Já não há limpeza a ${formatPtDate(e[0])}`);
  }
  for (const e of changed) {
    lines.push(`✏️ ${when(e[0])}: ${turnText(e)}`);
    marks.set(e[0], '✏️');
  }

  const urgent = [...added, ...changed].some((e) => e[0] === today || e[0] === tomorrow);
  const header = urgent ? '⚠️ *Mudança nas limpezas — atenção, é para breve*' : '📅 *Mudança nas limpezas*';
  return { intro: [header, ...lines, '', 'Lista completa actualizada:'], marks };
}
