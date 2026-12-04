-- Door codes generated on the TTLock lock (src/lib/ttlock.ts,
-- /api/cron/door-codes): last 4 digits of the guest's phone, valid from
-- check-in 16:00 to check-out 11:00 (Lisbon), created 3 days before arrival
-- and deleted from the lock if the booking is cancelled.
alter table public.bookings add column if not exists ttlock_pwd_id bigint;
alter table public.bookings add column if not exists door_code_alerted_at timestamptz;

select cron.schedule(
  'door-codes',
  '15 * * * *',
  $$ select net.http_get(
       'https://villasolria.com/api/cron/door-codes',
       headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'))
     ) $$
);
