-- Every message the voice assistant sends to a guest is copied to the
-- owner's own WhatsApp (settings.notify_owner_whatsapp), Bruno 29 Nov:
-- "manda sempre pro meu whatsapp o que enviou pra cliente, se der erro eu
-- mando do meu também". The copy goes out only once the Mac mini has
-- really delivered (or given up on) the guest's message, so it says what
-- actually happened:
--   sent   → "📤 Enviado a <nome> (+n):" + the exact text
--   failed → "❌ Não foi possível enviar a <nome> (+n) — reenvia do teu:" + text
-- Rows without `copy_owner_label` (alerts, cleaning lists, the copies
-- themselves) are untouched.
alter table public.whatsapp_outbox add column if not exists copy_owner_label text;

create or replace function public.whatsapp_outbox_owner_copy()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  owner text;
begin
  if new.copy_owner_label is null or new.status = old.status or new.status not in ('sent', 'failed') then
    return new;
  end if;
  select value #>> '{}' into owner from settings where key = 'notify_owner_whatsapp';
  owner := regexp_replace(coalesce(owner, ''), '\D', '', 'g');
  if length(owner) < 9 or owner = regexp_replace(new.to_phone, '\D', '', 'g') then
    return new;
  end if;
  if length(owner) = 9 then owner := '351' || owner; end if;
  insert into whatsapp_outbox (to_phone, body)
  values (
    owner,
    case when new.status = 'sent'
      then '📤 Enviado a ' || new.copy_owner_label || ' (+' || new.to_phone || '):' || E'\n\n' || new.body
      else '❌ Não foi possível enviar a ' || new.copy_owner_label || ' (+' || new.to_phone || ') — reenvia do teu:' || E'\n\n' || new.body
    end
  );
  return new;
end;
$$;

drop trigger if exists whatsapp_outbox_owner_copy on public.whatsapp_outbox;
create trigger whatsapp_outbox_owner_copy
  after update of status on public.whatsapp_outbox
  for each row execute function public.whatsapp_outbox_owner_copy();
