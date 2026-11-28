-- The cleaner's list of cleanings by WhatsApp (/api/cron/cleaning-digest,
-- queued to whatsapp_outbox, sent from the Mac mini). The bearer lives in
-- Vault as `cron_secret`, same value as CRON_SECRET on Vercel.
-- pg_cron runs in UTC: 08:00 UTC is 08:00 in Lisbon in winter, 09:00 in summer.
select cron.schedule(
  'cleaning-digest-week',
  '0 8 * * 1',
  $$ select net.http_get(
       'https://villasolria.com/api/cron/cleaning-digest?scope=week',
       headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'))
     ) $$
);
select cron.schedule(
  'cleaning-digest-month',
  '0 8 1 * *',
  $$ select net.http_get(
       'https://villasolria.com/api/cron/cleaning-digest?scope=month',
       headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'))
     ) $$
);
