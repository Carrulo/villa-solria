-- Watchdog for the WhatsApp sender on the Mac mini.
--
-- If the linked device gets logged out (phone not opened for ~14 days,
-- removed in "Dispositivos ligados", or WhatsApp drops it), the Mac mini
-- sits waiting for a new pairing code and messages silently pile up in
-- whatsapp_outbox. This job notices that and tells the owner on Telegram,
-- which does not depend on the Mac mini.
--
-- Fires when a message has been pending for more than 30 min, or one gave up
-- (failed) in the last 15 min. At most one alert every 6 h, tracked in
-- settings.notify_wa_alert_at (notify_ prefix = hidden from anon).

create or replace function public.whatsapp_watchdog()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stuck int;
  v_failed int;
  v_last timestamptz;
  v_token text;
  v_chat text;
  v_text text;
begin
  select count(*) into v_stuck from whatsapp_outbox
   where status = 'pending' and created_at < now() - interval '30 minutes';
  select count(*) into v_failed from whatsapp_outbox
   where status = 'failed' and coalesce(sent_at, created_at) > now() - interval '15 minutes';
  if v_stuck = 0 and v_failed = 0 then
    return;
  end if;

  select (value #>> '{}')::timestamptz into v_last from settings where key = 'notify_wa_alert_at';
  if v_last is not null and v_last > now() - interval '6 hours' then
    return;
  end if;

  select value #>> '{}' into v_token from settings where key = 'telegram_bot_token';
  select value #>> '{}' into v_chat from settings where key = 'telegram_chat_id';
  if v_token is null or v_chat is null then
    return;
  end if;

  v_text := '⚠️ WhatsApp da Villa Solria parado' || chr(10) || chr(10)
    || v_stuck || ' mensagem(ns) por enviar há mais de 30 min'
    || case when v_failed > 0 then ', ' || v_failed || ' falhada(s)' else '' end || '.' || chr(10) || chr(10)
    || 'Causas prováveis: Mac mini desligado/sem sessão, ou o 965 671 411 foi desligado dos dispositivos ligados (abrir o WhatsApp no iPhone). '
    || 'Ver ~/villa-solria-whatsapp/status.json no Mac mini — se estiver "pairing", é preciso emparelhar outra vez.';

  perform net.http_post(
    url := 'https://api.telegram.org/bot' || v_token || '/sendMessage',
    body := jsonb_build_object('chat_id', v_chat, 'text', v_text),
    headers := '{"Content-Type": "application/json"}'::jsonb
  );

  insert into settings(key, value) values ('notify_wa_alert_at', to_jsonb(now()::text))
  on conflict (key) do update set value = excluded.value;
end;
$$;

revoke all on function public.whatsapp_watchdog() from public, anon, authenticated;

select cron.schedule('whatsapp-watchdog', '*/15 * * * *', $$ select public.whatsapp_watchdog() $$);
