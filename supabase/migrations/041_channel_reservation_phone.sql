-- VRBO's booking email carries "Telefone do viajante" (Airbnb and Booking
-- don't): scripts/mac-mini/mail.mjs stores it here, and /api/cron/door-codes
-- uses it to make the booking row + door code for VRBO stays.
alter table public.channel_reservations add column if not exists guest_phone text;
