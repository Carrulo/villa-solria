-- Sends the cleaner the full updated list whenever her cleanings change
-- (/api/cron/cleaning-changes diffs against the last list she got and waits
-- 10 min for the change to settle). Same bearer as migration 028.
select cron.schedule(
  'cleaning-changes',
  '*/10 * * * *',
  $$ select net.http_get(
       'https://villasolria.com/api/cron/cleaning-changes',
       headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'))
     ) $$
);
