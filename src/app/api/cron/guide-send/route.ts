// Hourly (pg_cron, migration 042). Sends each guest their guide from the
// Villa's WhatsApp, in their language, with the link and the door code
// (ticket #5, Bruno's rules of 5 Dec 2026):
// - 2 days before arrival at 18:00 Lisbon;
// - a booking made after that moment goes as soon as the house is ready:
//   cleaning marked done, Leonor's "casa limpa" (cleaner_signals), or 16:00
//   on the cleaning day — Bruno counts it clean by then, and says so if not;
// - only paid (site) / confirmed (channels) bookings, with a phone, a
//   language someone chose and a real door code (from the lock, or typed by
//   hand — never the general placeholder). Missing any of that → one alert to
//   Bruno (Telegram + his WhatsApp), repeated only if the reason changes.
// - Stays that exist only in the iCal feed (no booking row, so no phone) →
//   one alert asking for the guest's number.
// settings.notify_guide_auto must be 'on' to send; otherwise, and with
// ?dry=1, the route only returns the plan.
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase-server';
import { sendTelegramNotification } from '@/lib/telegram';
import { lisbonToday } from '@/lib/cleaning-schedule';
import { normalisePhone } from '@/lib/mcp/villa-tools';
import { requireAdmin } from '@/lib/admin-auth';
import { lisbonMs } from '@/lib/ttlock';
import { buildGuideMessage } from '@/lib/guide-message';
import { GUIDE_LANGS, guideUrl } from '@/lib/guide-url';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const SITE = 'https://villasolria.com';
const DAYS_BEFORE = 2;
const SEND_HOUR = 18;
const LANG_NAME: Record<string, string> = { pt: 'português', en: 'inglês', es: 'espanhol', de: 'alemão', fr: 'francês' };

function addDays(d: string, n: number): string {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10);
}
const ptDate = (d: string) => new Intl.DateTimeFormat('pt-PT', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));

type Row = {
  id: string; reference: string; guest_name: string; guest_phone: string | null; checkin_date: string; checkout_date: string;
  source: string; language: string | null; language_set: boolean; door_code: string | null; ttlock_pwd_id: number | null;
  payment_status: string | null; guide_token: string | null; created_at: string; guide_alert_reason: string | null;
};

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    const denied = await requireAdmin(request);
    if (denied) return denied;
  }
  const supabase = createServerClient();
  const { data: sw } = await supabase.from('settings').select('value').eq('key', 'notify_guide_auto').maybeSingle();
  const on = sw?.value === 'on';
  const dry = new URL(request.url).searchParams.get('dry') === '1' || !on;
  const today = lisbonToday();
  const now = Date.now();
  const plan: string[] = [];

  const { data: g } = await supabase.from('settings').select('value').eq('key', 'guide_door_code').maybeSingle();
  const generalCode = typeof g?.value === 'string' ? g.value.trim() : '';

  const { data: rows } = await supabase
    .from('bookings')
    .select('id, reference, guest_name, guest_phone, checkin_date, checkout_date, source, language, language_set, door_code, ttlock_pwd_id, payment_status, guide_token, created_at, guide_alert_reason')
    .eq('status', 'confirmed')
    .eq('is_test', false)
    .is('guide_sent_at', null)
    .gte('checkin_date', today)
    .lte('checkin_date', addDays(today, DAYS_BEFORE))
    .order('checkin_date');

  const { data: openCleanings } = await supabase
    .from('cleaning_tasks')
    .select('cleaning_date')
    .eq('cleaning_done', false)
    .is('linked_to_booking_id', null)
    .is('linked_to_external_ref', null)
    .gte('cleaning_date', addDays(today, -1))
    .lte('cleaning_date', addDays(today, DAYS_BEFORE));
  // Leonor's "casa limpa" on Bruno's personal WhatsApp, as a bare time
  // (Mac mini, scripts/mac-mini/leonor.mjs → migration 043).
  const { data: signals } = await supabase
    .from('cleaner_signals')
    .select('at')
    .gte('at', new Date(now - 3 * 86400000).toISOString());
  // Bruno's rule (5 Dec): the house is always clean by 16:00 on the cleaning
  // day; if not, he says so and blocks the dates. Leonor's message or the
  // cleaning marked done only make it earlier.
  const cleanedOn = (date: string) => now >= lisbonMs(date, 16) || (signals || []).some((x) => Date.parse(x.at) >= lisbonMs(date, 10));

  for (const b of (rows || []) as Row[]) {
    const sendAt = lisbonMs(addDays(b.checkin_date, -DAYS_BEFORE), SEND_HOUR);
    if (now < sendAt) continue;
    const who = `${b.guest_name} (${ptDate(b.checkin_date)}→${ptDate(b.checkout_date)}, ${b.source})`;

    const missing: string[] = [];
    if (b.source === 'website' && b.payment_status !== 'paid') missing.push('pagamento por confirmar');
    const phone = normalisePhone(b.guest_phone || '');
    if (phone.length < 8) missing.push('sem telefone');
    const lang = (GUIDE_LANGS as readonly string[]).includes(b.language || '') ? (b.language as string) : '';
    if (!lang || !(b.language_set || b.source === 'website')) missing.push(`língua por confirmar (está ${LANG_NAME[lang] || b.language || 'vazia'})`);
    const code = (b.door_code || '').trim();
    if (!b.ttlock_pwd_id && (!code || code === generalCode)) missing.push('sem código da porta próprio');
    if (!b.guide_token) missing.push('sem link do guia');

    // Booked after the send time (often the same day): only once the house
    // is ready — no cleaning still to do up to the arrival.
    const late = Date.parse(b.created_at) > sendAt;
    if (late && (openCleanings || []).some((c) => c.cleaning_date <= b.checkin_date && !cleanedOn(c.cleaning_date))) {
      plan.push(`⏳ ${who}: à espera das 16h (ou do aviso da Leonor) para a casa estar limpa`);
      continue;
    }

    if (missing.length) {
      const reason = missing.join('; ');
      plan.push(`⏸ ${who}: ${reason}`);
      if (!dry && b.guide_alert_reason !== reason) {
        await sendTelegramNotification(
          `📘 Guia de ${who} não enviado: ${reason}.\nCompleta no admin ("Partilhar guia") ou diz ao assistente; o guia sai sozinho na hora seguinte.`
        );
        await supabase.from('bookings').update({ guide_alerted_at: new Date().toISOString(), guide_alert_reason: reason }).eq('id', b.id);
      }
      continue;
    }

    const { message } = buildGuideMessage({
      lang,
      url: guideUrl(SITE, lang, b.guide_token as string),
      guestName: b.guest_name,
      checkin: b.checkin_date,
      checkout: b.checkout_date,
      doorCode: code,
    });
    plan.push(`📤 ${who}: guia em ${LANG_NAME[lang]} para +${phone}, código ${code}`);
    if (dry) continue;
    // Claim first, so two overlapping runs can't both send.
    const { data: claimed } = await supabase
      .from('bookings')
      .update({ guide_sent_at: new Date().toISOString() })
      .eq('id', b.id)
      .is('guide_sent_at', null)
      .select('id');
    if (!claimed?.length) continue;
    const { error } = await supabase.from('whatsapp_outbox').insert({ to_phone: phone, body: message, copy_owner_label: b.guest_name });
    if (error) {
      await supabase.from('bookings').update({ guide_sent_at: null }).eq('id', b.id);
      await sendTelegramNotification(`⚠️ Não consegui pôr na fila o guia de ${who}: ${error.message}`);
    }
  }

  // Channel stays with no booking row: no phone, no guide. Ask once.
  const { data: feed } = await supabase
    .from('cleaning_tasks')
    .select('external_source, external_ref, checkin_date, stay_checkout_date, guest_name')
    .in('external_source', ['booking_ical', 'airbnb_ical', 'vrbo_ical'])
    .is('booking_id', null)
    .is('linked_to_booking_id', null)
    .is('linked_to_external_ref', null)
    .gte('checkin_date', today)
    .lte('checkin_date', addDays(today, DAYS_BEFORE));
  for (const t of feed || []) {
    if (now < lisbonMs(addDays(t.checkin_date, -DAYS_BEFORE), SEND_HOUR)) continue;
    const channel = t.external_source.replace('_ical', '');
    const name = t.guest_name && !/not available|reserved/i.test(t.guest_name) ? t.guest_name : 'hóspede sem nome';
    const tag = `${channel} ${t.checkin_date} ${t.external_ref}`;
    plan.push(`⏸ ${name} (${ptDate(t.checkin_date)}, ${channel}): só no calendário, sem ficha nem telefone`);
    if (dry) continue;
    const { data: seen } = await supabase.from('notifications').select('id').eq('type', 'guide_missing_phone').eq('body', tag).limit(1);
    if (seen?.length) continue;
    await sendTelegramNotification(
      `📘 ${name} entra a ${ptDate(t.checkin_date)} (${channel}) e não tenho o telefone: o guia e o código da porta não saem. Manda-me o número e a língua (assistente: "Preparar guia") ou cria a ficha no admin.`
    );
    await supabase.from('notifications').insert({ type: 'guide_missing_phone', title: `Falta telefone — ${name}`, body: tag, link: '/admin/bookings' });
  }

  return NextResponse.json({ ok: true, on, dry, plan });
}
