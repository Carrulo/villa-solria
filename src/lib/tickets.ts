// Villa tickets: problems, improvements and upgrades (migration 037).
// Written by voice (`ticket_criar` in src/app/api/mcp/route.ts) or in
// /admin/tickets; a Claude Code session picks them up later.

import type { SupabaseClient } from '@supabase/supabase-js';

export const TICKET_KINDS = ['problema', 'melhoria', 'upgrade'] as const;
export const TICKET_PRIORITIES = ['baixa', 'normal', 'alta', 'urgente'] as const;
export const TICKET_STATUSES = ['aberto', 'em_curso', 'feito', 'descartado'] as const;
export type TicketKind = (typeof TICKET_KINDS)[number];
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export interface Ticket {
  id: number;
  kind: TicketKind;
  title: string;
  description: string | null;
  priority: TicketPriority;
  status: TicketStatus;
  origin: 'voz' | 'admin' | 'claude';
  notes: string | null;
  created_at: string;
  updated_at: string;
  done_at: string | null;
}

const PRIORITY_ORDER: Record<TicketPriority, number> = { urgente: 0, alta: 1, normal: 2, baixa: 3 };

export async function listTickets(
  supabase: SupabaseClient,
  opts: { status?: TicketStatus | 'abertos' | 'todos'; limit?: number } = {}
): Promise<Ticket[]> {
  let q = supabase.from('villa_tickets').select('*').order('created_at', { ascending: false }).limit(opts.limit ?? 200);
  const status = opts.status ?? 'abertos';
  if (status === 'abertos') q = q.in('status', ['aberto', 'em_curso']);
  else if (status !== 'todos') q = q.eq('status', status);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return ((data || []) as Ticket[]).sort(
    (a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || b.created_at.localeCompare(a.created_at)
  );
}

export async function createTicket(
  supabase: SupabaseClient,
  t: { kind?: TicketKind; title: string; description?: string | null; priority?: TicketPriority; origin: Ticket['origin'] }
): Promise<Ticket> {
  const title = t.title.trim().slice(0, 200);
  if (!title) throw new Error('Falta o título');
  const { data, error } = await supabase
    .from('villa_tickets')
    .insert({
      kind: t.kind && TICKET_KINDS.includes(t.kind) ? t.kind : 'melhoria',
      title,
      description: t.description?.trim().slice(0, 4000) || null,
      priority: t.priority && TICKET_PRIORITIES.includes(t.priority) ? t.priority : 'normal',
      origin: t.origin,
    })
    .select('*')
    .single();
  if (error || !data) throw new Error(error?.message || 'Falhou');
  return data as Ticket;
}

export async function updateTicket(
  supabase: SupabaseClient,
  id: number,
  patch: { status?: TicketStatus; priority?: TicketPriority; kind?: TicketKind; title?: string; description?: string | null; note?: string }
): Promise<Ticket | null> {
  const { data: current } = await supabase.from('villa_tickets').select('*').eq('id', id).maybeSingle();
  if (!current) return null;
  const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.status && TICKET_STATUSES.includes(patch.status)) {
    update.status = patch.status;
    update.done_at = patch.status === 'feito' ? new Date().toISOString() : null;
  }
  if (patch.priority && TICKET_PRIORITIES.includes(patch.priority)) update.priority = patch.priority;
  if (patch.kind && TICKET_KINDS.includes(patch.kind)) update.kind = patch.kind;
  if (patch.title?.trim()) update.title = patch.title.trim().slice(0, 200);
  if (patch.description !== undefined) update.description = patch.description?.trim().slice(0, 4000) || null;
  if (patch.note?.trim()) {
    const stamp = new Date().toLocaleDateString('pt-PT', { timeZone: 'Europe/Lisbon' });
    update.notes = [current.notes, `${stamp}: ${patch.note.trim().slice(0, 1000)}`].filter(Boolean).join('\n');
  }
  const { data, error } = await supabase.from('villa_tickets').update(update).eq('id', id).select('*').single();
  if (error) throw new Error(error.message);
  return data as Ticket;
}
