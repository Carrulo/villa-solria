-- Watchdog alert now says how to fix it from the chat (whatsapp_ligar).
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
    select id, to_phone, body, status, copy_owner_label, created_at, error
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
      || left(r.body, 600) || case when length(r.body) > 600 then '…' else '' end || chr(10);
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

