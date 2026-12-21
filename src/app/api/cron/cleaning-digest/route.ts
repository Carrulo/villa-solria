import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase-server';
import { buildUpcomingMessage } from '@/lib/cleaning-message';
import { queueWhatsApp } from '@/lib/whatsapp-outbox';
import { CONFIRM_FOOTER, confirmedSet, loadConfirmations, markAsked } from '@/lib/cleaning-confirm';
import { lisbonToday, loadCleanerSettings, loadCleaningSchedule } from '@/lib/cleaning-schedule';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Sends the cleaner her list of cleanings by WhatsApp. Called by pg_cron
 * (migration 028): `?scope=week` on Monday mornings (the next 7 days), and
 * `?scope=month` on the 1st — which sends *every* cleaning on the books,
 * because she organises her work from the whole picture. Changes in between
 * go out from /api/cron/cleaning-changes. Guarded by CRON_SECRET, since
 * anyone who could call it could message her.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const scope = new URL(request.url).searchParams.get('scope') === 'month' ? 'month' : 'week';
  const today = lisbonToday();
  const [y, m, d] = today.split('-').map(Number);
  const until = scope === 'month' ? '9999-12-31' : new Date(Date.UTC(y, m - 1, d + 6)).toISOString().slice(0, 10);

  const supabase = createServerClient();
  const [schedule, cleaner] = await Promise.all([
    loadCleaningSchedule(supabase, today),
    loadCleanerSettings(supabase),
  ]);
  if (!cleaner.phone) return NextResponse.json({ ok: false, error: 'cleaner_phone not set' });

  const upcoming = schedule.filter((c) => !c.done && c.cleaning_date <= until);

  // A quiet week needs no message; the full list always goes.
  if (scope === 'week' && upcoming.length === 0) return NextResponse.json({ ok: true, sent: false });

  // Ask her to confirm (migration 050) unless every day listed is already confirmed.
  const confirmations = await loadConfirmations(supabase, today);
  const confirmed = confirmedSet(upcoming, confirmations);
  const ask = upcoming.some((u) => !confirmed.has(u.cleaning_date));
  await queueWhatsApp(
    cleaner.phone,
    buildUpcomingMessage(upcoming, cleaner.name, { confirmed, footer: ask ? CONFIRM_FOOTER : undefined })
  );
  if (ask) await markAsked(supabase, upcoming, confirmations);
  return NextResponse.json({ ok: true, sent: true, scope, cleanings: upcoming.length });
}
