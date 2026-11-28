-- Next VS-M-<year>-NNNN reference, same series the admin's manual bookings
-- use (src/app/api/bookings/manual/route.ts → nextManualReference).
create or replace function public.next_manual_reference()
returns text
language sql
security definer
set search_path = public
as $$
  select 'VS-M-' || extract(year from now())::int || '-' ||
         lpad((coalesce(max(substring(reference from '\d+$')::int), 0) + 1)::text, 4, '0')
    from bookings
   where reference like 'VS-M-' || extract(year from now())::int || '-%';
$$;
revoke all on function public.next_manual_reference() from public, anon, authenticated;

-- Booking emails → bookings rows (/api/cron/channel-reconcile). Runs at
-- :05 past each 10 min, between the iCal sync (:00) and the mail reader.
select cron.schedule(
  'channel-reconcile',
  '5-59/10 * * * *',
  $$ select net.http_get(
       'https://villasolria.com/api/cron/channel-reconcile',
       headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'))
     ) $$
);
