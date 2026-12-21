-- Leonor confirms her cleanings by replying on the Villa WhatsApp (21 Dez 2026).
--
-- Keyed by cleaning_date, not cleaning_tasks.id: the iCal sync deletes and
-- recreates tasks when a Booking block changes, and the cleaner thinks in
-- days anyway (one house, one cleaning per day — loadCleaningSchedule).
-- Service role only (RLS on, no policies). Read by /api/cron/cleaning-confirm
-- and the MCP tool `limpezas`; written by the cleaning list crons.
create table if not exists public.cleaning_confirmations (
  cleaning_date    date primary key,
  status           text not null default 'pending'
                   check (status in ('pending', 'confirmed', 'declined')),
  -- what she was asked about: a turnover (guests in the same day) or not.
  -- A plain checkout that becomes a turnover is asked again.
  asked_turn       boolean,
  asked_at         timestamptz,          -- last time it went out with "reply 1"
  answered_at      timestamptz,
  answered_by      text,                 -- cleaner_name at the time
  reply_text       text,                 -- her message, kept for Bruno only
  reply_msg_id     bigint,               -- whatsapp_messages.id
  reminder_sent_at timestamptz,          -- the one resend, 48 h before a turnover
  alerted_at       timestamptz,          -- the one alert to Bruno, 24 h before
  updated_at       timestamptz not null default now()
);
alter table public.cleaning_confirmations enable row level security;

-- Start reading her replies from now on: older messages (7 Dez) are not answers.
insert into public.settings (key, value)
select 'cleaner_confirm_cursor', to_jsonb(coalesce(max(id), 0)) from public.whatsapp_messages
on conflict (key) do nothing;

select cron.schedule(
  'cleaning-confirm',
  '*/5 * * * *',
  $$ select net.http_get(
       'https://villasolria.com/api/cron/cleaning-confirm',
       headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'))
     ) $$
);
