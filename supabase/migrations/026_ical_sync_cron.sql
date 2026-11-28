-- GitHub's "*/15" schedule for .github/workflows/ical-sync.yml ran about
-- every 6-9 hours in Nov 2026 (scheduled workflows get dropped under load).
-- A same-day Booking reservation sat unseen for hours. Run the sync from
-- the database every 10 minutes instead; the workflow stays as a backup.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'ical-sync',
  '*/10 * * * *',
  $$ select net.http_get('https://villasolria.com/api/ical/sync', timeout_milliseconds := 55000) $$
);
