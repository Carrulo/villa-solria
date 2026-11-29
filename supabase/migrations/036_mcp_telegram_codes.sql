-- Second factor for connecting the voice assistant (docs/mcp-villa.md):
-- after the admin login, "Autorizar" sends a one-time code to the owner's
-- Telegram, and the OAuth code is only issued once it is typed back.
-- Same idea as the Kontrolsat mail/cofre connectors' invite codes.
-- Only the hash is stored; 5 minutes; 3 wrong tries burn it. The code is
-- tied to the PKCE challenge of the authorisation request that asked for
-- it, so it cannot be spent on a different request. Service role only.
create table if not exists public.mcp_oauth_challenges (
  id         uuid primary key default gen_random_uuid(),
  code_hash  text not null,
  pkce       text not null,
  attempts   int not null default 0,
  expires_at timestamptz not null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);
alter table public.mcp_oauth_challenges enable row level security;
