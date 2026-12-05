-- Automatic guide by WhatsApp (ticket #5, /api/cron/guide-send): 2 days
-- before arrival at 18:00 Lisbon, from the Villa's WhatsApp, in the guest's
-- language, with the link and door code. Off until Bruno says yes:
-- settings.notify_guide_auto = 'on' turns the sending on; until then the
-- route only computes the plan.
alter table public.bookings add column if not exists guide_sent_at timestamptz;
alter table public.bookings add column if not exists guide_alerted_at timestamptz;
alter table public.bookings add column if not exists guide_alert_reason text;
-- Channel bookings get language 'en' by default; the guide only goes out on
-- its own when someone chose the language (site locale, admin form, tool).
alter table public.bookings add column if not exists language_set boolean not null default false;

update public.bookings set language_set = true where source in ('website', 'manual');
update public.bookings set language_set = true where reference = 'VS-M-2026-0030'; -- Celia, es set by the tool
-- Guides already sent, or arrivals already past their send time: never resend.
update public.bookings set guide_sent_at = now()
 where status = 'confirmed' and checkin_date <= current_date + 2 and guide_sent_at is null;

insert into public.settings (key, value) values ('notify_guide_auto', '"off"'::jsonb)
  on conflict (key) do nothing;

select cron.schedule(
  'guide-send',
  '25 * * * *',
  $$ select net.http_get(
       'https://villasolria.com/api/cron/guide-send',
       headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'))
     ) $$
);
