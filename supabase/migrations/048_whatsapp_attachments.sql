-- WhatsApp da Villa: anexos recebidos e ficheiros da Drive (OS tickets #34/#35, 6 Dec 2026).
--
-- The tools run on Vercel; the files live on the Mac mini and never sit in
-- Supabase (guests send ID documents). So:
-- 1. whatsapp_attachments: one row per attachment received live (image,
--    PDF, document, text, audio ≤ 16 MB). The id is the "anexo n.º N" that
--    the Mac mini writes into the logged message body. The file itself stays
--    on the Mac mini (~/villa-solria-whatsapp/anexos, 700/600, 90 days).
-- 2. whatsapp_requests: the assistant asks, the Mac mini answers in a few
--    seconds — open_attachment (text / reduced image / transcript) and
--    drive_lookup (find ONE file in bruno@kontrolsat.com's Drive, read-only).
--    Answers are deleted by the tool once read, and by cron after 15 min.
-- 3. whatsapp_outbox.drive_*: a message can carry one Drive file. Its id,
--    size and md5 are what Bruno saw in step 1; the Mac mini checks them
--    again before sending and fails the row (no retries) if the file changed.

create table if not exists public.whatsapp_attachments (
  id         bigserial primary key,
  jid        text not null,
  wa_id      text not null,
  phone      text,
  kind       text not null check (kind in ('imagem', 'pdf', 'doc', 'texto', 'audio')),
  mime       text not null,
  name       text,                     -- the sender's file name: a label only
  size       bigint,
  file       text not null,            -- generated name on the Mac mini
  created_at timestamptz not null default now(),
  unique (jid, wa_id)
);
create index if not exists whatsapp_attachments_created_idx on public.whatsapp_attachments (created_at);
alter table public.whatsapp_attachments enable row level security;

create table if not exists public.whatsapp_requests (
  id         bigserial primary key,
  kind       text not null check (kind in ('open_attachment', 'drive_lookup')),
  arg        text not null,
  status     text not null default 'pending' check (status in ('pending', 'done', 'error')),
  result     jsonb,
  created_at timestamptz not null default now(),
  done_at    timestamptz
);
create index if not exists whatsapp_requests_pending_idx on public.whatsapp_requests (id) where status = 'pending';
alter table public.whatsapp_requests enable row level security;

alter table public.whatsapp_outbox add column if not exists drive_id text;
alter table public.whatsapp_outbox add column if not exists drive_name text;
alter table public.whatsapp_outbox add column if not exists drive_mime text;
alter table public.whatsapp_outbox add column if not exists drive_size bigint;
alter table public.whatsapp_outbox add column if not exists drive_md5 text;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'wa_sender') then
    -- INSERT … RETURNING id needs SELECT on id only; the role cannot list attachments.
    grant insert, select (id) on public.whatsapp_attachments to wa_sender;
    grant usage on sequence public.whatsapp_attachments_id_seq to wa_sender;
    drop policy if exists wa_sender_att on public.whatsapp_attachments;
    create policy wa_sender_att on public.whatsapp_attachments for all to wa_sender using (true) with check (true);
    grant select, update (status, result, done_at) on public.whatsapp_requests to wa_sender;
    drop policy if exists wa_sender_req on public.whatsapp_requests;
    create policy wa_sender_req on public.whatsapp_requests for all to wa_sender using (true) with check (true);
  end if;
end $$;

-- Owner copy (038) names the file.
create or replace function public.whatsapp_outbox_owner_copy()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  owner text;
  file_line text := coalesce(E'\n📎 Ficheiro: ' || new.drive_name, '');
begin
  if new.copy_owner_label is null or new.status = old.status or new.status not in ('sent', 'failed') then
    return new;
  end if;
  select value #>> '{}' into owner from settings where key = 'notify_owner_whatsapp';
  owner := regexp_replace(coalesce(owner, ''), '\D', '', 'g');
  if length(owner) < 9 or owner = regexp_replace(new.to_phone, '\D', '', 'g') then
    return new;
  end if;
  if length(owner) = 9 then owner := '351' || owner; end if;
  insert into whatsapp_outbox (to_phone, body)
  values (
    owner,
    case when new.status = 'sent'
      then '📤 Enviado a ' || new.copy_owner_label || ' (+' || new.to_phone || '):' || E'\n\n' || new.body || file_line
      else '❌ Não foi possível enviar a ' || new.copy_owner_label || ' (+' || new.to_phone || ') — reenvia do teu:' || E'\n\n' || new.body || file_line
    end
  );
  return new;
end;
$$;

-- Watchdog (047) names the file of a stuck/failed/held message.
create or replace function public.whatsapp_watchdog()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  st whatsapp_status;
  v_down boolean;
  v_reason text;
  v_token text;
  v_chat text;
  v_text text := '';
  r record;
  v_ids bigint[] := '{}';
  v_tz text := 'Europe/Lisbon';
begin
  select * into st from whatsapp_status where id = 1;
  v_down := st.state is distinct from 'connected' or st.heartbeat_at is null or st.heartbeat_at < now() - interval '2 minutes';
  v_reason := case
    when st.heartbeat_at is null or st.heartbeat_at < now() - interval '2 minutes'
      then 'o Mac mini não dá sinal desde ' || coalesce(to_char(st.heartbeat_at at time zone v_tz, 'DD/MM HH24:MI'), 'sempre') || ' (desligado, a dormir ou sem sessão do Bruno)'
    when st.state = 'pairing' or st.state = 'logged_out'
      then 'o 965 671 411 não está ligado ao Mac mini — diz ao assistente "emparelha o WhatsApp da Villa" e escreve o código no iPhone'
    else 'ligação fechada' || coalesce(' (código ' || st.code || ')', '') || ' desde ' || coalesce(to_char(st.since at time zone v_tz, 'HH24:MI'), '?')
  end;

  if v_down and st.alerted_down_at is null then
    v_text := '⚠️ WhatsApp da Villa em baixo: ' || v_reason || '.' || chr(10);
    update whatsapp_status set alerted_down_at = now() where id = 1;
  elsif not v_down and st.alerted_down_at is not null then
    v_text := '✅ WhatsApp da Villa ligado outra vez (esteve em baixo desde ' || to_char(st.alerted_down_at at time zone v_tz, 'DD/MM HH24:MI') || ').' || chr(10);
    update whatsapp_status set alerted_down_at = null where id = 1;
  end if;

  for r in
    select id, to_phone, body, status, copy_owner_label, created_at, error, drive_name
      from whatsapp_outbox
     where alerted_at is null
       and created_at > now() - interval '24 hours'
       and (status in ('failed', 'held') or (status = 'pending' and created_at < now() - interval '90 seconds'))
     order by id
     limit 8
  loop
    v_ids := v_ids || r.id;
    v_text := v_text || chr(10)
      || case r.status
           when 'pending' then '⏳ Por enviar há ' || ceil(extract(epoch from now() - r.created_at) / 60)::int || ' min'
           when 'held' then '⏸ Retida (estava em fila desde ' || to_char(r.created_at at time zone v_tz, 'HH24:MI') || '; não sai sem ti)'
           else '❌ Falhou' || coalesce(': ' || left(r.error, 120), '')
         end
      || ' — n.º ' || r.id || ' para ' || coalesce(r.copy_owner_label || ' ', '') || '+' || r.to_phone || ':' || chr(10)
      || left(r.body, 600) || case when length(r.body) > 600 then '…' else '' end || coalesce(chr(10) || '📎 Ficheiro: ' || r.drive_name, '') || chr(10);
  end loop;

  if v_text = '' then
    return;
  end if;
  if array_length(v_ids, 1) > 0 then
    v_text := v_text || chr(10) || 'Podes enviar do teu telemóvel, ou dizer ao assistente para cancelar ("whatsapp_fila").';
  end if;

  select value #>> '{}' into v_token from settings where key = 'telegram_bot_token';
  select value #>> '{}' into v_chat from settings where key = 'telegram_chat_id';
  if v_token is null or v_chat is null then
    return;
  end if;
  perform net.http_post(
    url := 'https://api.telegram.org/bot' || v_token || '/sendMessage',
    body := jsonb_build_object('chat_id', v_chat, 'text', left(v_text, 4000)),
    headers := '{"Content-Type": "application/json"}'::jsonb
  );
  if array_length(v_ids, 1) > 0 then
    update whatsapp_outbox set alerted_at = now() where id = any (v_ids);
  end if;
end;
$$;

revoke all on function public.whatsapp_watchdog() from public, anon, authenticated;

-- Housekeeping: answers live minutes; attachment rows follow the files (90 days).
select cron.schedule('whatsapp-requests-purge', '*/5 * * * *',
  $$ delete from public.whatsapp_requests where created_at < now() - interval '15 minutes';
     delete from public.whatsapp_attachments where created_at < now() - interval '90 days' $$);
