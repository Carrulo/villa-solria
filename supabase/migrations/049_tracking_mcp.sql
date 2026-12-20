-- 049 — Medição para o MCP (pixel_estado, pixel_definir_id, trafego_resumo). 20/12/2026.
--
-- site_visits: uma linha por entrada no site (primeira página carregada), sem
--   cookies nem identificadores: só origem/UTM, página de entrada, país e se
--   veio com fbclid/gclid. Serve para cruzar com as campanhas Meta.
-- bookings.attribution: a origem da visita que acabou em reserva no site.
-- meta_capi_log: cada envio à Conversions API (ok/erro, teste ou não).
-- settings_audit: quem mudou o quê nas definições de medição (pixel_definir_id).

create table if not exists public.site_visits (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  utm_term text,
  referrer_host text,
  landing_path text,
  country text,
  click_id text check (click_id in ('fbclid', 'gclid', 'msclkid', 'ttclid'))
);
create index if not exists site_visits_created_idx on public.site_visits (created_at);
alter table public.site_visits enable row level security;

alter table public.bookings add column if not exists attribution jsonb;

create table if not exists public.meta_capi_log (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  event_name text not null,
  event_id text,
  pixel_id text,
  ok boolean not null,
  status int,
  test boolean not null default false,
  error text
);
create index if not exists meta_capi_log_created_idx on public.meta_capi_log (created_at desc);
alter table public.meta_capi_log enable row level security;

create table if not exists public.settings_audit (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  key text not null,
  old_value text,
  new_value text,
  changed_by text not null
);
alter table public.settings_audit enable row level security;

-- Limpeza: visitas ficam 25 meses (comparar ano a ano), log da CAPI 90 dias.
select cron.schedule(
  'tracking-purge',
  '17 3 * * *',
  $$delete from public.site_visits where created_at < now() - interval '25 months';
    delete from public.meta_capi_log where created_at < now() - interval '90 days';$$
);
