// Hourly (pg_cron, migration 040). For each confirmed, non-test booking that
// arrives within LEAD_DAYS and has no personal door code yet (null, or the
// admin's general code that manual bookings copy as a placeholder): create on the TTLock
// lock a passcode = last 4 digits of the guest's phone, valid check-in 16:00
// → check-out 11:00 (Lisbon), and store it on the booking (the guide shows
// it). A code typed by hand (door_code without ttlock_pwd_id) is left alone.
// Cancelled bookings get their code deleted from the lock.
// No phone 1 day before arrival → one Telegram alert. ?dry=1 changes nothing.
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase-server';
import { sendTelegramNotification } from '@/lib/telegram';
import { lisbonToday } from '@/lib/cleaning-schedule';
import { normalisePhone } from '@/lib/mcp/villa-tools';
import { requireAdmin } from '@/lib/admin-auth';
import { createManualBooking } from '@/lib/manual-booking';
import { lisbonMs, ttlockAddPasscode, ttlockConfigured, ttlockDeletePasscode, ttlockRecords, ttlockVillaLockId } from '@/lib/ttlock';
import { codeOpenings } from '@/lib/mcp/lock-tools';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// The guide opens 7 days before arrival (guia/[token]/page.tsx): the code
// must already be there when the guest first opens it.
const LEAD_DAYS = 7;
const CHECKIN_HOUR = 16;
const CHECKOUT_HOUR = 11;

function addDays(d: string, n: number): string {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10);
}

export async function GET(request: Request) {
  // pg_cron (CRON_SECRET) or the admin's "Guardar telefone" (session).
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    const denied = await requireAdmin(request);
    if (denied) return denied;
  }
  if (!ttlockConfigured()) return NextResponse.json({ ok: false, error: 'TTLock não configurada' }, { status: 500 });
  const params = new URL(request.url).searchParams;
  const dry = params.get('dry') === '1';
  // ?selftest=1: add a code on the lock for a night in 2030 and delete it
  // straight away — proves add/delete through the gateway without touching
  // any booking.
  if (params.get('selftest') === '1') {
    const lock = await ttlockVillaLockId();
    try {
      const id = await ttlockAddPasscode(lock, '9137', 'TESTE Villa (apagar)', lisbonMs('2030-01-01', 16), lisbonMs('2030-01-02', 11));
      await ttlockDeletePasscode(lock, id);
      return NextResponse.json({ ok: true, selftest: 'criado e apagado', keyboardPwdId: id });
    } catch (e) {
      return NextResponse.json({ ok: false, selftest: e instanceof Error ? e.message : String(e) }, { status: 502 });
    }
  }
  const supabase = createServerClient();
  const today = lisbonToday();
  const log: string[] = [];
  const lockId = await ttlockVillaLockId();

  // 1. Cancelled bookings: take their code off the lock.
  const { data: cancelled } = await supabase
    .from('bookings')
    .select('id, reference, guest_name, ttlock_pwd_id')
    .neq('status', 'confirmed')
    .not('ttlock_pwd_id', 'is', null);
  for (const b of cancelled || []) {
    log.push(`apagar código de ${b.reference} (cancelada)`);
    if (dry) continue;
    try {
      await ttlockDeletePasscode(lockId, Number(b.ttlock_pwd_id));
      await supabase.from('bookings').update({ ttlock_pwd_id: null }).eq('id', b.id);
      await sendTelegramNotification(`🔐 Código da porta de ${b.guest_name} apagado da fechadura (reserva cancelada).`, { secret: true });
    } catch (e) {
      log.push(`  erro: ${e instanceof Error ? e.message : e}`);
    }
  }

  // 2. Channel stays that exist only in the iCal feed but whose booking email
  //    gave a phone (VRBO does; Airbnb and Booking don't): make the booking
  //    row, like the admin's "Reserva importada do calendário", so the stay
  //    gets a guide and, below, a door code.
  const { data: phones } = await supabase
    .from('channel_reservations')
    .select('source, channel_ref, checkin, checkout, guest_name, num_guests, guest_phone')
    .eq('status', 'confirmed')
    .not('guest_phone', 'is', null)
    .gte('checkin', today)
    .lte('checkin', addDays(today, LEAD_DAYS));
  for (const r of phones || []) {
    const { data: t } = await supabase
      .from('cleaning_tasks')
      .select('external_source, external_ref, checkin_date, stay_checkout_date, cleaning_date, guest_name, num_guests')
      .eq('external_source', `${r.source}_ical`)
      .eq('checkin_date', r.checkin)
      .is('booking_id', null)
      .is('linked_to_booking_id', null)
      .is('linked_to_external_ref', null)
      .limit(1);
    const task = t?.[0];
    if (!task || !r.guest_name) continue;
    log.push(`${r.source} ${r.checkin}: criar ficha com o telefone do email`);
    if (dry) continue;
    const res = await createManualBooking(supabase, {
      guest_name: r.guest_name,
      guest_phone: r.guest_phone,
      checkin_date: task.checkin_date,
      checkout_date: task.stay_checkout_date || task.cleaning_date || r.checkout,
      num_guests: r.num_guests || task.num_guests || 1,
      total_price: 0,
      door_code: null,
      link_external: { external_source: task.external_source, external_ref: task.external_ref },
      notes: `Ficha criada automaticamente (${r.source} ${r.channel_ref}) para o código da porta`,
    });
    if (res.status !== 200) log.push(`  erro: ${String(res.body.error || res.status)}`);
  }

  // Bookings without a phone whose channel email has one: copy it over.
  const { data: noPhone } = await supabase
    .from('bookings')
    .select('id, source, channel_ref, checkin_date')
    .eq('status', 'confirmed')
    .is('guest_phone', null)
    .in('source', ['vrbo', 'airbnb', 'booking'])
    .gte('checkin_date', today)
    .lte('checkin_date', addDays(today, LEAD_DAYS));
  for (const b of noPhone || []) {
    const r = (phones || []).find((p) => p.source === b.source && (p.channel_ref === b.channel_ref || p.checkin === b.checkin_date));
    if (!r) continue;
    log.push(`${b.source} ${b.checkin_date}: telefone do email copiado para a ficha`);
    if (!dry) await supabase.from('bookings').update({ guest_phone: r.guest_phone }).eq('id', b.id);
  }

  // 3. Arrivals in the next LEAD_DAYS days without a code.
  const { data: arriving } = await supabase
    .from('bookings')
    .select('id, reference, guest_name, guest_phone, checkin_date, checkout_date, door_code, ttlock_pwd_id, door_code_alerted_at')
    .eq('status', 'confirmed')
    .eq('is_test', false)
    .gte('checkout_date', today)
    .lte('checkin_date', addDays(today, LEAD_DAYS))
    .is('ttlock_pwd_id', null)
    .order('checkin_date');
  const { data: g } = await supabase.from('settings').select('value').eq('key', 'guide_door_code').maybeSingle();
  const generalCode = typeof g?.value === 'string' ? g.value.trim() : '';

  for (const b of arriving || []) {
    const current = (b.door_code || '').trim();
    if (current && current !== generalCode) continue; // typed by hand: leave it
    // The same guest staying on (a prolongation booked separately): they are
    // inside with the previous code, which ends at 11h. Don't guess; tell
    // Bruno. A different guest arriving the same day is a normal turnover.
    const { data: prev } = await supabase
      .from('bookings')
      .select('guest_name, guest_phone')
      .eq('status', 'confirmed')
      .eq('checkout_date', b.checkin_date)
      .neq('id', b.id)
      .limit(1);
    const p = prev?.[0];
    const samePhone = p && normalisePhone(p.guest_phone || '').length >= 8 && normalisePhone(p.guest_phone || '') === normalisePhone(b.guest_phone || '');
    const sameName = p && p.guest_name.trim().toLowerCase() === b.guest_name.trim().toLowerCase();
    if (samePhone || sameName) {
      log.push(`${b.reference} ${b.checkin_date}: prolongamento do mesmo hóspede — não gerado`);
      if (!dry && !b.door_code_alerted_at) {
        await sendTelegramNotification(
          `🔐 ${b.guest_name} (${b.checkin_date}) é prolongamento da estadia anterior: não gerei código novo. Prolonga o código dele na app da TTLock até ${b.checkout_date} às 11h.`
        );
        await supabase.from('bookings').update({ door_code_alerted_at: new Date().toISOString() }).eq('id', b.id);
      }
      continue;
    }
    const digits = normalisePhone(b.guest_phone || '');
    if (digits.length < 8) {
      log.push(`${b.reference} ${b.checkin_date}: sem telefone`);
      if (!dry && !b.door_code_alerted_at && b.checkin_date <= addDays(today, 1)) {
        await sendTelegramNotification(
          `🔐 ${b.guest_name} entra a ${b.checkin_date} e a reserva não tem telefone: o código da porta não foi gerado. Grava o telefone (admin ou assistente) e o código cria-se na hora seguinte.`
        );
        await supabase.from('bookings').update({ door_code_alerted_at: new Date().toISOString() }).eq('id', b.id);
      }
      continue;
    }
    const code = digits.slice(-4);
    const start = Math.max(lisbonMs(b.checkin_date, CHECKIN_HOUR), Date.now());
    const end = lisbonMs(b.checkout_date, CHECKOUT_HOUR);
    log.push(`${b.reference} ${b.checkin_date}→${b.checkout_date}: criar código (4 últimos do telefone)`);
    if (dry) continue;
    try {
      const pwdId = await ttlockAddPasscode(lockId, code, `${b.guest_name} ${b.checkin_date}`, start, end);
      await supabase.from('bookings').update({ door_code: code, ttlock_pwd_id: pwdId }).eq('id', b.id);
      await sendTelegramNotification(
        `🔐 Código da porta de ${b.guest_name} (${b.checkin_date} → ${b.checkout_date}) criado na fechadura: ${code}, válido das 16h da entrada às 11h da saída. Já aparece no guia.`,
        { secret: true }
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      log.push(`  erro: ${msg}`);
      await sendTelegramNotification(`⚠️ Não consegui criar o código da porta de ${b.guest_name} (${b.checkin_date}): ${msg}. Cria-o na app da TTLock.`);
    }
  }

  // 3. Check-in seen on the lock (ticket #8): first opening with the guest's
  // code → one Telegram line and bookings.checked_in_at (migration 045).
  const { data: checkingIn } = await supabase
    .from('bookings')
    .select('id, guest_name, checkin_date, door_code')
    .eq('status', 'confirmed')
    .eq('is_test', false)
    .is('checked_in_at', null)
    .not('door_code', 'is', null)
    .gte('checkin_date', addDays(today, -1))
    .lte('checkin_date', today);
  if (checkingIn?.length) {
    try {
      const records = await ttlockRecords(lockId, lisbonMs(addDays(today, -2), 0), Date.now());
      for (const b of checkingIn) {
        const o = codeOpenings(records, (b.door_code || '').trim());
        if (!o.first || o.first < lisbonMs(addDays(b.checkin_date, -1), 0)) continue;
        const at = new Intl.DateTimeFormat('pt-PT', { timeZone: 'Europe/Lisbon', hour: '2-digit', minute: '2-digit' }).format(new Date(o.first));
        log.push(`${b.guest_name}: entrou às ${at}`);
        if (dry) continue;
        await supabase.from('bookings').update({ checked_in_at: new Date(o.first).toISOString() }).eq('id', b.id).is('checked_in_at', null);
        await sendTelegramNotification(`🔑 ${b.guest_name} entrou na casa às ${at} (código da porta usado pela primeira vez).`);
      }
    } catch (e) {
      log.push(`registo da fechadura: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return NextResponse.json({ ok: true, dry, lockId, log });
}
