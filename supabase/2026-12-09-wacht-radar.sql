-- Wacht en Radar, en een persoon bij een actie (9 december 2026).
-- Eén keer uitvoeren in de SQL Editor van het Supabase-project,
-- vóórdat de nieuwe versie van de app live gaat.

-- Twee statussen erbij: 'wacht' (wacht op een ander) en 'radar' (in de gaten houden).
alter table public.acties drop constraint if exists acties_status_check;
alter table public.acties add constraint acties_status_check
  check (status in ('inbox', 'open', 'wacht', 'radar', 'klaar'));

-- Met of op wie. Bij status 'wacht' is dit de persoon op wie ik wacht,
-- en is 'wanneer' de dag waarop ik navraag.
alter table public.acties add column if not exists persoon text;

-- Controle: hier moet 'wacht' en 'radar' in staan.
select pg_get_constraintdef(oid) as status_regel
from pg_constraint
where conname = 'acties_status_check';
