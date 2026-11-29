import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase-server';
import { requireAdmin } from '@/lib/admin-auth';
import { createManualBooking, type ManualBookingInput } from '@/lib/manual-booking';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// The logic lives in src/lib/manual-booking.ts, shared with the voice
// assistant's `criar_reserva`.
export async function POST(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  let body: ManualBookingInput;
  try {
    body = (await req.json()) as ManualBookingInput;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }
  const result = await createManualBooking(createServerClient(), body);
  return NextResponse.json(result.body, { status: result.status });
}
