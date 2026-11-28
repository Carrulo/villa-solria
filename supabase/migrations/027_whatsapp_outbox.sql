-- WhatsApp messages leave from Bruno's Mac mini (Baileys, a dedicated
-- number). Vercel and pg_cron only queue rows here; the mini polls and
-- sends, so nothing on the home network has to be reachable from outside.
-- The mini connects as role `wa_sender` (created by hand, password only in
-- the mini's env file), which can read and update this table and nothing else.
create table if not exists public.whatsapp_outbox (
  id bigserial primary key,
  to_phone text not null,
  body text not null,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  attempts int not null default 0,
  error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists whatsapp_outbox_pending_idx on public.whatsapp_outbox (created_at) where status = 'pending';
alter table public.whatsapp_outbox enable row level security;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'wa_sender') then
    grant usage on schema public to wa_sender;
    grant select, update on public.whatsapp_outbox to wa_sender;
    drop policy if exists wa_sender_all on public.whatsapp_outbox;
    create policy wa_sender_all on public.whatsapp_outbox for all to wa_sender using (true) with check (true);
  end if;
end $$;
