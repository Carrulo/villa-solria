-- ⚠️ Changes the live site the moment it runs. Apply together with the deploy.
-- Hides, never deletes: undo with is_visible = true.
create table if not exists public.photos_backup_20261222 as select * from public.photos;
alter table public.photos_backup_20261222 enable row level security;

-- The aerial view with the neighbouring hotel's pools in the foreground. It
-- was also the Location page's cover, so that role moves to the next one.
update public.photos set is_visible = false, is_location_hero = false
  where storage_path = '1777764178339-dji_20250302164940_0150_d.jpg';
update public.photos set is_location_hero = true
  where storage_path = '1777763806422-dji_20250302164919_0145_d_2.jpg';

-- Nine photos of one living room → four, one per angle.
update public.photos set is_visible = false
  where storage_path in ('2026-11-29-hd-04.jpg','2026-11-29-hd-06.jpg','2026-11-29-hd-07.jpg','2026-11-29-hd-09.jpg','2026-11-29-hd-10.jpg');

-- The deck leads the outdoor photos; the front entrance goes last.
update public.photos set sort_order = 48 where storage_path = '2026-11-29-hd-02.jpg';

-- Hotel restaurant in the guest guide: same place, no mention of its pools.
update public.guide_places set description = jsonb_build_object(
  'pt', replace(description->>'pt', ' e piscinas', ''),
  'en', replace(description->>'en', ' and pools', ''),
  'es', replace(description->>'es', ' y a las piscinas', ''),
  'de', replace(description->>'de', ' und Pools', ''),
  'fr', replace(description->>'fr', ' et les piscines', ''))
where id = '7f59c224-2bb5-4f95-9cb2-f0f0fd0b402b';
