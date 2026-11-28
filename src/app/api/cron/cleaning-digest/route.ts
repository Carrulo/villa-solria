import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase-server';
import { buildUpcomingMessage, type UpcomingCleaning } from '@/lib/cleaning-message';
import { queueWhatsApp } from '@/lib/whatsapp-outbox';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Sends the cleaner her list of cleanings by WhatsApp — the same text as the
 * "Próximas limpezas" button in /admin/cleaning. Called by pg_cron
 * (migration 028): `?scope=week` on Monday mornings, `?scope=month` on the
 * 1st. Guarded by CRON_SECRET, since anyone who could call it could message
 * her.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const scope = new URL(request.url).searchParams.get('scope') === 'month' ? 'month' : 'week';
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Lisbon' });
  const [y, m, d] = today.split('-').map(Number);
  const until =
    scope === 'month'
      ? new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
      : new Date(Date.UTC(y, m - 1, d + 6)).toISOString().slice(0, 10);

  const supabase = createServerClient();
  const [{ data: tasks }, { data: settingRows }] = await Promise.all([
    supabase
      .from('cleaning_tasks')
      .select('cleaning_date, checkin_date, num_guests, cleaning_done')
      .is('linked_to_booking_id', null)
      .is('linked_to_external_ref', null)
      // No upper bound: a guest arriving inside the window may leave well
      // after it, and that arrival is what makes a cleaning a turnover.
      .gte('cleaning_date', today),
    supabase.from('settings').select('key, value').in('key', ['cleaner_phone', 'cleaner_name']),
  ]);

  const settings: Record<string, string> = {};
  for (const r of settingRows || []) settings[r.key] = typeof r.value === 'string' ? r.value : String(r.value ?? '');
  if (!settings.cleaner_phone) return NextResponse.json({ ok: false, error: 'cleaner_phone not set' });

  const rows = (tasks || []) as Array<{
    cleaning_date: string;
    checkin_date: string | null;
    num_guests: number | null;
    cleaning_done: boolean | null;
  }>;
  // Same-day turnover = someone checks in on the cleaning day, as in the admin.
  const arrivals = new Map<string, number | null>();
  for (const t of rows) if (t.checkin_date) arrivals.set(t.checkin_date, t.num_guests ?? null);
  const upcoming: UpcomingCleaning[] = rows
    .filter((t) => !t.cleaning_done && t.cleaning_date <= until)
    .sort((a, b) => a.cleaning_date.localeCompare(b.cleaning_date))
    .map((t) => ({
      cleaning_date: t.cleaning_date,
      isTurn: arrivals.has(t.cleaning_date),
      nextGuests: arrivals.get(t.cleaning_date) ?? null,
    }));

  // A quiet week needs no message; the monthly one always goes.
  if (scope === 'week' && upcoming.length === 0) return NextResponse.json({ ok: true, sent: false });

  await queueWhatsApp(settings.cleaner_phone, buildUpcomingMessage(upcoming, settings.cleaner_name));
  return NextResponse.json({ ok: true, sent: true, scope, cleanings: upcoming.length });
}
