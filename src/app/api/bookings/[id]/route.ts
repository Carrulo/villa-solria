import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase-server';
import { requireAdmin } from '@/lib/admin-auth';
import { deleteBookingCascade } from '@/lib/delete-booking';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const { id } = await params;
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });

  let confirmation = '';
  try {
    const body = (await req.json()) as { confirmation?: string };
    confirmation = (body.confirmation || '').trim();
  } catch {
    // allow empty body on query confirm
  }
  if (!confirmation) {
    const u = new URL(req.url);
    confirmation = u.searchParams.get('confirmation') || '';
  }

  const supabase = createServerClient();

  const { data: booking, error: fetchErr } = await supabase
    .from('bookings')
    .select('id, reference, guest_name, checkin_date, checkout_date, source')
    .eq('id', id)
    .single();

  if (fetchErr || !booking) {
    return NextResponse.json({ error: fetchErr?.message || 'not found' }, { status: 404 });
  }

  const expected = booking.reference || 'APAGAR';
  if (confirmation.toUpperCase() !== expected.toUpperCase()) {
    return NextResponse.json(
      { error: `Confirmação inválida. Esperava "${expected}".`, expected },
      { status: 400 },
    );
  }

  // Shared with the voice assistant: src/lib/delete-booking.ts.
  const result = await deleteBookingCascade(supabase, booking);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    deleted: { id, reference: booking.reference, guest_name: booking.guest_name },
  });
}
