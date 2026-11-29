-- Test bookings (ticket #1, 29 Nov): Bruno wants to try the guide flow on
-- himself — a booking in his name and number with a test door code — and
-- then remove it. A test booking:
--   * never raises a "Nova reserva" notification (this trigger);
--   * is left out of the channel iCal feeds, so it never closes dates on
--     Booking/Airbnb/VRBO (only the site, via the bookings row);
--   * gets no cleaning task, so Leonor's lists never see it;
--   * is left out of revenue/occupancy figures.
-- It can be deleted by the assistant's `apagar_reserva` (src/lib/delete-booking.ts).
alter table public.bookings add column if not exists is_test boolean not null default false;

create or replace function public.notify_new_booking()
returns trigger
language plpgsql
security definer
as $function$
begin
  if new.is_test then
    return new;
  end if;
  if new.source is not null and lower(new.source) in ('booking','airbnb','vrbo','booking_ical','airbnb_ical','vrbo_ical') then
    return new;
  end if;
  insert into notifications (type, title, body, link)
  values ('booking_new',
          'Nova reserva — ' || coalesce(new.guest_name, 'sem nome'),
          'De ' || new.checkin_date || ' a ' || new.checkout_date || ' · ' || coalesce(new.total_price::text, '0') || '€ · origem: ' || coalesce(new.source, '—'),
          '/admin/bookings');
  return new;
end;
$function$;
