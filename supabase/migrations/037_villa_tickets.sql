-- Things to fix or improve at the villa (the house, the site, the
-- operation), dictated by voice through the assistant (`ticket_criar`) or
-- typed in /admin/tickets. A Claude Code session picks them up later and
-- does the work; nothing is developed automatically.
create table if not exists public.villa_tickets (
  id          bigserial primary key,
  kind        text not null default 'melhoria' check (kind in ('problema', 'melhoria', 'upgrade')),
  title       text not null,
  description text,
  priority    text not null default 'normal' check (priority in ('baixa', 'normal', 'alta', 'urgente')),
  status      text not null default 'aberto' check (status in ('aberto', 'em_curso', 'feito', 'descartado')),
  origin      text not null default 'admin' check (origin in ('voz', 'admin', 'claude')),
  notes       text,                     -- progress / resolution, appended
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  done_at     timestamptz
);
create index if not exists villa_tickets_open_idx on public.villa_tickets (status, priority, created_at);
alter table public.villa_tickets enable row level security;

-- Same rule as the other admin tables: any signed-in user who is not a cleaner.
drop policy if exists villa_tickets_admin on public.villa_tickets;
create policy villa_tickets_admin on public.villa_tickets
  for all to authenticated
  using (not is_cleaner()) with check (not is_cleaner());
