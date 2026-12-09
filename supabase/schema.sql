-- Acties: database voor acties.zinnig.ai
-- Eén keer uitvoeren in de SQL Editor van het Supabase-project.

create table public.labels (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  naam text not null,
  kleur text not null default '#2563eb',
  volgorde int not null default 0,
  aangemaakt timestamptz not null default now()
);

create table public.acties (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  tekst text not null,
  notitie text,
  label_id uuid references public.labels on delete set null,
  status text not null default 'open' check (status in ('inbox', 'open', 'wacht', 'radar', 'klaar')),
  wanneer date,            -- de dag waarop ik het wil doen; bij 'wacht' de dag waarop ik navraag
  deadline date,
  persoon text,            -- met of op wie; bij 'wacht' de persoon op wie ik wacht
  bron text not null default 'handmatig' check (bron in ('handmatig', 'plak', 'mail', 'meeting', 'agent')),
  bron_ref text,           -- bijvoorbeeld het onderwerp van de mail of de naam van de meeting
  aangemaakt timestamptz not null default now(),
  bijgewerkt timestamptz not null default now(),
  klaar_op timestamptz
);

create index acties_user_status on public.acties (user_id, status);

-- Iedereen ziet en wijzigt alleen de eigen rijen.
alter table public.labels enable row level security;
alter table public.acties enable row level security;

create policy "eigen labels" on public.labels
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "eigen acties" on public.acties
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
