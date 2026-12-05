-- "Casa limpa" from Leonor (ticket #5). She tells Bruno on his PERSONAL
-- WhatsApp. On the Mac mini, scripts/mac-mini/leonor.mjs reads only her
-- conversation in the personal service's local database, decides there
-- whether a message says the house is clean/handed over, and writes here
-- only the time — never the text. /api/cron/guide-send treats a signal
-- after 10:00 Lisbon on the cleaning day as "house ready".
create table if not exists public.cleaner_signals (
  id bigserial primary key,
  wa_id text not null unique,
  at timestamptz not null,
  created_at timestamptz not null default now()
);
alter table public.cleaner_signals enable row level security;
grant insert on public.cleaner_signals to wa_sender;
grant usage on sequence public.cleaner_signals_id_seq to wa_sender;
drop policy if exists wa_sender_insert on public.cleaner_signals;
create policy wa_sender_insert on public.cleaner_signals for insert to wa_sender with check (true);
-- ON CONFLICT (wa_id) needs SELECT on the conflict column.
grant select (wa_id) on public.cleaner_signals to wa_sender;
drop policy if exists wa_sender_select on public.cleaner_signals;
create policy wa_sender_select on public.cleaner_signals for select to wa_sender using (true);
