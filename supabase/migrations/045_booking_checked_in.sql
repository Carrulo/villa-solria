-- First opening of the lock with the guest's code (ticket #8): set by
-- /api/cron/door-codes, which then tells Bruno once on Telegram.
alter table public.bookings add column if not exists checked_in_at timestamptz;
NOTIFY pgrst, 'reload schema';
