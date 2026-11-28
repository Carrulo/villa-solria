-- The channel's own reservation number (Booking "6040452455", Airbnb
-- "HMNJSMZCFS", VRBO "HA-…"). Lets a cancellation or guest-message email
-- find the booking row it is about. Unique per channel when set.
alter table public.bookings add column if not exists channel_ref text;
create unique index if not exists bookings_channel_ref_uniq
  on public.bookings (source, channel_ref) where channel_ref is not null;

-- Rows created by hand on 2026-11-28 when the December blocks were split,
-- matched against the Booking extranet list the same evening.
update public.bookings set channel_ref = '5259749194' where reference = 'VS-M-2026-0030';  -- Celia Tena 6-8 Dez
update public.bookings set channel_ref = '6634949452' where reference = 'VS-M-2026-0031';  -- Chen Zhang 8-9 Dez
update public.bookings set channel_ref = '6267849589' where reference = 'VS-M-2026-0032';  -- Mitesh Agarwal 22-24 Dez
update public.bookings set channel_ref = '6031647199' where reference = 'VS-M-2026-0033';  -- Erzsébet Fritz 24 Dez-1 Jan
update public.bookings set channel_ref = '6040452455' where reference = 'VS-M-2026-0029';  -- Yaroslav Panfilenko 28-29 Nov
