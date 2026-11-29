-- Voice assistant (remote MCP server at /api/mcp, docs/mcp-villa.md).
--
-- 1. whatsapp_messages: every message the Villa's own WhatsApp number
--    (965 671 411) sends or receives, logged by the Mac mini
--    (scripts/mac-mini/index.mjs) so the assistant can read conversations.
--    Only from the moment the logger was switched on; no history backfill.
--    The Mac mini's role can only INSERT here — it cannot read the log back.
create table if not exists public.whatsapp_messages (
  id         bigserial primary key,
  jid        text not null,               -- WhatsApp chat id (…@s.whatsapp.net or …@lid)
  wa_id      text not null,               -- WhatsApp message id
  phone      text,                        -- digits with country code, when known
  direction  text not null check (direction in ('in', 'out')),
  push_name  text,                        -- the sender's own profile name (incoming only)
  kind       text not null default 'text',
  body       text,
  sent_at    timestamptz not null,
  created_at timestamptz not null default now(),
  unique (jid, wa_id)                     -- reconnects replay messages
);
create index if not exists whatsapp_messages_phone_idx on public.whatsapp_messages (phone, sent_at desc);
create index if not exists whatsapp_messages_sent_idx on public.whatsapp_messages (sent_at desc);
alter table public.whatsapp_messages enable row level security;

grant insert on public.whatsapp_messages to wa_sender;
grant usage on sequence public.whatsapp_messages_id_seq to wa_sender;
drop policy if exists wa_sender_log on public.whatsapp_messages;
create policy wa_sender_log on public.whatsapp_messages
  for insert to wa_sender with check (true);

-- 2. OAuth for the connector: authorization codes and refresh tokens are
--    stateless signed blobs; this table makes each one single-use (a
--    replayed code or an old refresh token is refused). Service role only.
create table if not exists public.mcp_oauth_used (
  jti     text primary key,
  used_at timestamptz not null default now()
);
alter table public.mcp_oauth_used enable row level security;

-- Kill switch: every token carries this number; bump it to log the
-- connector out everywhere (it then asks for a new authorisation).
insert into public.settings (key, value)
values ('mcp_token_version', '1'::jsonb)
on conflict (key) do nothing;
