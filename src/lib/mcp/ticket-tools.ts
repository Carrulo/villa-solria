// Voice side of the villa tickets (src/lib/tickets.ts).
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTicket, listTickets, updateTicket, type TicketKind, type TicketPriority, type TicketStatus } from '@/lib/tickets';
import { spokenDate } from '@/lib/mcp/villa-tools';

export async function toolTicketCriar(
  supabase: SupabaseClient,
  args: { titulo: string; descricao?: string; tipo?: TicketKind; prioridade?: TicketPriority }
): Promise<string> {
  const t = await createTicket(supabase, {
    title: args.titulo,
    description: args.descricao,
    kind: args.tipo,
    priority: args.prioridade,
    origin: 'voz',
  });
  return `Anotado: ticket número ${t.id}, ${t.kind}, prioridade ${t.priority} — "${t.title}". Fica em admin, Tickets.`;
}

export async function toolTicketsListar(
  supabase: SupabaseClient,
  args: { estado?: TicketStatus | 'abertos' | 'todos' }
): Promise<string> {
  const list = await listTickets(supabase, { status: args.estado ?? 'abertos', limit: 50 });
  if (list.length === 0) return 'Não há tickets nesse estado.';
  return [
    `${list.length} ${list.length === 1 ? 'ticket' : 'tickets'}:`,
    ...list.map(
      (t) =>
        `Número ${t.id}, ${t.kind}, ${t.priority}${t.status !== 'aberto' ? `, ${t.status.replace('_', ' ')}` : ''}: ${t.title} (de ${spokenDate(t.created_at.slice(0, 10), false)}).`
    ),
  ].join('\n');
}

export async function toolTicketActualizar(
  supabase: SupabaseClient,
  args: { numero: number; estado?: TicketStatus; prioridade?: TicketPriority; nota?: string }
): Promise<string> {
  if (!args.estado && !args.prioridade && !args.nota) return 'Diz-me o que mudar: estado, prioridade ou uma nota.';
  const t = await updateTicket(supabase, args.numero, { status: args.estado, priority: args.prioridade, note: args.nota });
  if (!t) return `Não existe o ticket número ${args.numero}.`;
  return `Ticket ${t.id} actualizado: ${t.status.replace('_', ' ')}, prioridade ${t.priority}.`;
}
