-- Final cleaning is 120 € per stay in every season (Bruno, 22 Dec 2026).
-- High season was 125 €. Existing bookings keep the fee they were sold at.
update public.seasons set cleaning_fee = 120 where cleaning_fee is distinct from 120;
