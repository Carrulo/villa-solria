-- The watchdog (029) also looks at the mail reader's heartbeat: no
-- successful read for 40 min means the Mac mini is off or the Microsoft
-- grant expired. Same Telegram path, same 6 h throttle.
create or replace function public.mail_reader_watchdog()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_beat timestamptz;
  v_last timestamptz;
  v_token text;
  v_chat text;
begin
  select beat_at into v_beat from service_heartbeats where name = 'mail-reader';
  if v_beat is null or v_beat > now() - interval '40 minutes' then
    return;
  end if;
  select (value #>> '{}')::timestamptz into v_last from settings where key = 'notify_mail_alert_at';
  if v_last is not null and v_last > now() - interval '6 hours' then
    return;
  end if;
  select value #>> '{}' into v_token from settings where key = 'telegram_bot_token';
  select value #>> '{}' into v_chat from settings where key = 'telegram_chat_id';
  if v_token is null or v_chat is null then return; end if;
  perform net.http_post(
    url := 'https://api.telegram.org/bot' || v_token || '/sendMessage',
    body := jsonb_build_object('chat_id', v_chat, 'text',
      '⚠️ Leitor de emails da Villa Solria parado desde ' || to_char(v_beat at time zone 'Europe/Lisbon', 'DD/MM HH24:MI') || chr(10) || chr(10)
      || 'As reservas do Booking deixam de ser separadas sozinhas. Ver no Mac mini ~/villa-solria-whatsapp/mail-err.log '
      || '(Mac desligado, ou autorização da Microsoft expirada → correr de novo node mail-auth.mjs).'),
    headers := '{"Content-Type": "application/json"}'::jsonb
  );
  insert into settings(key, value) values ('notify_mail_alert_at', to_jsonb(now()::text))
  on conflict (key) do update set value = excluded.value;
end;
$$;
revoke all on function public.mail_reader_watchdog() from public, anon, authenticated;
select cron.schedule('mail-reader-watchdog', '*/15 * * * *', $$ select public.mail_reader_watchdog() $$);
