-- Re-link the Villa's WhatsApp from the chat (Bruno, 6 Dec): the assistant
-- writes a command here, the Mac mini picks it up with its heartbeat:
--   restart → the service exits and launchd starts it again;
--   pair    → it drops the session and asks WhatsApp for a pairing code,
--             written to pair_code; Bruno types it on the iPhone of the
--             965 671 411 (Dispositivos ligados → Ligar com número).
alter table public.whatsapp_status add column if not exists command text;
alter table public.whatsapp_status add column if not exists command_at timestamptz;
alter table public.whatsapp_status add column if not exists pair_code text;
alter table public.whatsapp_status add column if not exists pair_code_at timestamptz;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'wa_sender') then
    grant select on public.whatsapp_status to wa_sender;
    grant update (command, pair_code, pair_code_at) on public.whatsapp_status to wa_sender;
  end if;
end $$;
