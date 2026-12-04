// Health check for the TTLock link: logs in and lists the locks (name,
// battery, gateway). No codes, no secrets. Admin session or CRON_SECRET.
import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/admin-auth';
import { ttlockConfigured, ttlockListLocks } from '@/lib/ttlock';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const viaCron = Boolean(secret) && request.headers.get('authorization') === `Bearer ${secret}`;
  if (!viaCron) {
    const denied = await requireAdmin(request);
    if (denied) return denied;
  }
  if (!ttlockConfigured()) return NextResponse.json({ ok: false, error: 'variáveis TTLOCK_* em falta' }, { status: 500 });
  try {
    const locks = await ttlockListLocks();
    return NextResponse.json({ ok: true, locks });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
