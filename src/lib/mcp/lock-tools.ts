// fechadura (ticket #8): what the TTLock lock says about a stay — is the
// guest's code on the lock, has it been used (first opening = check-in,
// last opening), wrong-code attempts, battery and gateway.
import type { SupabaseClient } from '@supabase/supabase-js';
import { lisbonMs, ttlockConfigured, ttlockGateways, ttlockListLocks, ttlockRecords, type TTLockRecord } from '@/lib/ttlock';
import { addDays, spokenDate } from '@/lib/mcp/villa-tools';
import { lisbonToday } from '@/lib/cleaning-schedule';

const when = (ms: number) =>
  new Intl.DateTimeFormat('pt-PT', { timeZone: 'Europe/Lisbon', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(ms));

/** Openings of the lock with this stay's code, between code creation and check-out. */
export function codeOpenings(records: TTLockRecord[], code: string) {
  const mine = records.filter((r) => r.recordType === 4 && r.keyboardPwd === code);
  const ok = mine.filter((r) => r.success).sort((a, b) => a.lockDate - b.lockDate);
  return { first: ok[0]?.lockDate ?? null, last: ok[ok.length - 1]?.lockDate ?? null, count: ok.length };
}

export async function toolFechadura(supabase: SupabaseClient, args: { reserva?: string; entrada?: string }): Promise<string> {
  if (!ttlockConfigured()) return 'A ligação à fechadura (TTLock) não está configurada.';
  const today = lisbonToday();
  let q = supabase
    .from('bookings')
    .select('guest_name, reference, checkin_date, checkout_date, door_code, ttlock_pwd_id')
    .eq('status', 'confirmed')
    .eq('is_test', false)
    .gte('checkout_date', addDays(today, -3))
    .order('checkin_date')
    .limit(5);
  const needle = (args.reserva || '').trim().replace(/[%_,()]/g, '');
  if (args.entrada) q = q.eq('checkin_date', args.entrada);
  else if (/^VS-/i.test(needle)) q = q.eq('reference', needle.toUpperCase());
  else if (needle.length >= 2) q = q.ilike('guest_name', `%${needle}%`);
  const { data } = await q;
  const list = data || [];
  // No name: the stay in the house now, else the next one.
  const b = needle || args.entrada ? list[0] : list.find((x) => x.checkin_date <= today && x.checkout_date > today) || list.find((x) => x.checkin_date >= today);

  const [locks, gateways] = await Promise.all([ttlockListLocks(), ttlockGateways().catch(() => [])]);
  const lock = locks[0];
  if (!lock) return 'Não encontrei a fechadura na conta TTLock.';
  const gw = gateways.length ? (gateways.some((g) => g.online) ? 'gateway ligado' : 'gateway DESLIGADO (os códigos novos e o registo não chegam à fechadura)') : 'sem gateway';
  const device = `Fechadura "${lock.name}": bateria ${lock.battery ?? '?'}%${lock.battery != null && lock.battery <= 20 ? ' — TROCAR PILHAS' : ''}, ${gw}.`;

  if (!b) {
    const recent = await ttlockRecords(lock.lockId, Date.now() - 24 * 3600_000, Date.now());
    const last = recent.find((r) => r.success);
    return `${device}\n${needle ? `Não encontrei a reserva "${args.reserva}".` : 'Não há estadia agora nem próxima.'}${last ? ` Última abertura: ${when(last.lockDate)}.` : ' Ninguém abriu nas últimas 24 h.'}`;
  }

  const code = (b.door_code || '').trim();
  const stay = `${b.guest_name} (${spokenDate(b.checkin_date, false)} a ${spokenDate(b.checkout_date, false)})`;
  const codeState = !code
    ? 'ainda sem código da porta'
    : b.ttlock_pwd_id
      ? `código ${code.split('').join(' ')} criado na fechadura automaticamente`
      : `código ${code.split('').join(' ')} posto à mão (não sei se está na fechadura)`;
  if (!code) return `${device}\n${stay}: ${codeState}.`;

  const from = lisbonMs(addDays(b.checkin_date, -7), 0);
  const to = Math.min(Date.now(), lisbonMs(b.checkout_date, 14));
  if (from > Date.now()) return `${device}\n${stay}: ${codeState}. A estadia ainda não começou.`;
  const records = await ttlockRecords(lock.lockId, from, to);
  const o = codeOpenings(records, code);
  const wrong = records.filter((r) => (r.recordType === 4 && !r.success) || r.recordType === 48).length;
  const used = o.first
    ? `ENTROU: primeira abertura com o código ${when(o.first)}${o.count > 1 ? `; última ${when(o.last!)} (${o.count} aberturas)` : ''}.`
    : 'O código ainda NÃO foi usado (ninguém entrou com ele).';
  return `${device}\n${stay}: ${codeState}. ${used}${wrong ? ` ${wrong} tentativa(s) com código errado neste período.` : ''}`;
}
