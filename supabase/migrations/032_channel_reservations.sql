-- Reservations as the channels' own emails describe them (read on the Mac
-- mini from carrulo@msn.com, see ~/villa-solria-whatsapp/mail.mjs).
--
-- The iCal feeds stay the only authority on which nights are closed. This
-- table only says where a closed Booking block divides (Booking merges
-- back-to-back guests into one feed event) and adds names and head counts.
-- /api/cron/channel-reconcile turns it into bookings rows.
create table if not exists public.channel_reservations (
  source        text not null,            -- 'booking' (airbnb/vrbo later)
  channel_ref   text not null,            -- Booking reservation number
  checkin       date not null,
  checkout      date,                     -- known only from guest messages
  guest_name    text,
  num_guests    int,
  status        text not null default 'confirmed' check (status in ('confirmed', 'cancelled')),
  first_seen_at timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  last_subject  text,
  primary key (source, channel_ref)
);
alter table public.channel_reservations enable row level security;

-- The Mac mini reuses its outbox role: insert/update here, nothing else.
grant select, insert, update on public.channel_reservations to wa_sender;
drop policy if exists wa_sender_channel on public.channel_reservations;
create policy wa_sender_channel on public.channel_reservations
  for all to wa_sender using (true) with check (true);

-- Heartbeat from the mail reader, so the watchdog can tell when it stops.
create table if not exists public.service_heartbeats (
  name    text primary key,
  beat_at timestamptz not null default now(),
  detail  text
);
alter table public.service_heartbeats enable row level security;
grant select, insert, update on public.service_heartbeats to wa_sender;
drop policy if exists wa_sender_heartbeat on public.service_heartbeats;
create policy wa_sender_heartbeat on public.service_heartbeats
  for all to wa_sender using (true) with check (true);

-- The reader tells the owner by WhatsApp when it cannot read an email.
grant insert on public.whatsapp_outbox to wa_sender;
grant usage on sequence public.whatsapp_outbox_id_seq to wa_sender;
