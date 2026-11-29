// Admin API for villa tickets (src/lib/tickets.ts). Admin session required.
import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/admin-auth';
import { createServerClient } from '@/lib/supabase-server';
import { createTicket, listTickets, updateTicket, type TicketStatus } from '@/lib/tickets';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const denied = await requireAdmin(request);
  if (denied) return denied;
  const status = (new URL(request.url).searchParams.get('status') || 'abertos') as TicketStatus | 'abertos' | 'todos';
  try {
    return NextResponse.json({ tickets: await listTickets(createServerClient(), { status }) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const denied = await requireAdmin(request);
  if (denied) return denied;
  const body = await request.json().catch(() => ({}));
  try {
    const ticket = await createTicket(createServerClient(), { ...body, origin: 'admin' });
    return NextResponse.json({ ticket });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  const denied = await requireAdmin(request);
  if (denied) return denied;
  const body = await request.json().catch(() => ({}));
  const id = Number(body.id);
  if (!Number.isInteger(id)) return NextResponse.json({ error: 'id em falta' }, { status: 400 });
  try {
    const ticket = await updateTicket(createServerClient(), id, body);
    if (!ticket) return NextResponse.json({ error: 'Não existe' }, { status: 404 });
    return NextResponse.json({ ticket });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
