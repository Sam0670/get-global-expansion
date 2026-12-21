-- GET site database (Supabase / Postgres).
-- Run once in Supabase: Dashboard -> SQL Editor -> New query -> paste this file -> Run.
-- Then add yourself as the first admin (see README, "Set up the database").
--
-- Access rules (Row Level Security):
--   * Only people listed in public.members can read anything.
--   * admin and editor can change data; viewer can only read.
--   * Only admins can add, change or remove members.
--   * The weekly robot uses the service_role key, which bypasses these rules,
--     and is the only one that can read or write robot_state.

-- ---------------------------------------------------------------- team
create table if not exists public.members (
  email      text primary key check (email = lower(email)),
  role       text not null check (role in ('admin', 'editor', 'viewer')),
  name       text not null default '',
  added_at   timestamptz not null default now()
);

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.members where email = lower(coalesce(auth.jwt() ->> 'email', ''))
$$;

create or replace function public.can_read() returns boolean
language sql stable as $$ select public.my_role() is not null $$;

create or replace function public.can_edit() returns boolean
language sql stable as $$ select public.my_role() in ('admin', 'editor') $$;

create or replace function public.is_admin() returns boolean
language sql stable as $$ select public.my_role() = 'admin' $$;

-- ---------------------------------------------------------------- expansion tracker
create table if not exists public.active_countries (
  iso text primary key            -- ISO 3166 alpha-2 of countries where JDI already exists
);

create table if not exists public.jurisdictions (
  id          text primary key,
  iso         text not null,      -- country (ISO alpha-2)
  sub         jsonb,              -- sub-national name per language, e.g. {"en": "Scotland", "pt": "Escócia"}
  status      text not null check (status in ('study', 'paused')),
  stage       int  not null check (stage between 0 and 4),
  lat         double precision not null,
  lon         double precision not null,
  deputy      text not null default '',
  paused      text not null default '',
  cps         text[] not null,    -- 15 checkpoint codes: d p t u n
  feas        jsonb not null default '{}'::jsonb,
  updated     date not null default current_date,
  updated_by  text
);

create table if not exists public.activity_log (
  id               bigint generated always as identity primary key,
  jurisdiction_id  text not null references public.jurisdictions(id) on delete cascade,
  date             date not null default current_date,
  text             text,
  key              text,          -- for system entries with a translated text
  author           text default lower(auth.jwt() ->> 'email'),
  created_at       timestamptz not null default now()
);

-- ---------------------------------------------------------------- masonic directory
create table if not exists public.bodies (
  id           text primary key,
  example      boolean not null default false,
  country      text not null,
  category     text not null check (category in ('masonic', 'paramasonic')),
  type         text not null,
  name         text not null,
  aliases      text[] not null default '{}',
  territory    text not null default '',
  website      text not null default '',
  watch_url    text not null default '',
  leader       jsonb not null default '{}'::jsonb,
  contact      jsonb not null default '{}'::jsonb,
  recognition  jsonb not null default '{}'::jsonb,
  verified     jsonb not null default '{}'::jsonb
);

create table if not exists public.recognition_sources (
  id    text primary key,
  name  text not null,
  url   text not null default ''
);
-- Which countries a source applies to (empty = every country), and why.
alter table public.recognition_sources add column if not exists countries text[] not null default '{}';
alter table public.recognition_sources add column if not exists notes text not null default '';
-- Where the list is, and what the robot found there.
alter table public.recognition_sources add column if not exists site        text not null default '';  -- official site: the robot looks for the list
alter table public.recognition_sources add column if not exists found_url   text not null default '';  -- written by the robot
alter table public.recognition_sources add column if not exists checked     date;
alter table public.recognition_sources add column if not exists entry_count integer not null default 0;
alter table public.recognition_sources add column if not exists map_status  text not null default '';
-- 'masonic' = a list of recognized bodies; 'paramasonic' = an international organization's own site,
-- mapped to the countries where it works. org: demolay, rainbow, jdi, apj, oes, amaranth, other.
alter table public.recognition_sources add column if not exists category text not null default 'masonic';
alter table public.recognition_sources add column if not exists org      text not null default '';

-- Every body found on each list, with its country ('' = not identified). Written by the robot only.
create table if not exists public.recognition_entries (
  source_id   text not null references public.recognition_sources(id) on delete cascade on update cascade,
  country     text not null default '',
  name        text not null,
  first_seen  date not null default current_date,
  last_seen   date not null default current_date,
  primary key (source_id, country, name)
);

create table if not exists public.review_items (
  id              text primary key,
  example         boolean not null default false,
  created         date not null default current_date,
  body_id         text not null references public.bodies(id) on delete cascade,
  kind            text not null,
  field           text,
  current         text,
  proposed        text,
  evidence_url    text not null default '',
  evidence_quote  text not null default '',
  source          text not null default 'robot',
  status          text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  resolved        date,
  resolved_by     text
);

-- Suggestions of new bodies (found by research) have no body yet; the body is in payload.
alter table public.review_items alter column body_id drop not null;
alter table public.review_items add column if not exists payload jsonb;

create table if not exists public.robot_state (
  key    text primary key,
  value  jsonb not null
);

-- ---------------------------------------------------------------- row level security
alter table public.members             enable row level security;
alter table public.active_countries    enable row level security;
alter table public.jurisdictions       enable row level security;
alter table public.activity_log        enable row level security;
alter table public.bodies              enable row level security;
alter table public.recognition_sources enable row level security;
alter table public.review_items        enable row level security;
alter table public.robot_state         enable row level security;   -- no policies: robot (service_role) only
alter table public.recognition_entries enable row level security;   -- members read; only the robot writes
drop policy if exists recognition_entries_read on public.recognition_entries;
create policy recognition_entries_read on public.recognition_entries for select to authenticated using (public.can_read());

drop policy if exists members_read  on public.members;
drop policy if exists members_admin on public.members;
create policy members_read  on public.members for select to authenticated using (public.can_read());
create policy members_admin on public.members for all    to authenticated using (public.is_admin()) with check (public.is_admin());

do $$
declare t text;
begin
  foreach t in array array['active_countries', 'jurisdictions', 'activity_log', 'bodies', 'recognition_sources', 'review_items']
  loop
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.can_read())', t || '_read', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.can_edit())', t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.can_edit()) with check (public.can_edit())', t || '_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.can_edit())', t || '_delete', t);
  end loop;
end $$;

-- Nobody signed out (anon) gets anything.
revoke all on all tables in schema public from anon;

-- Table privileges. Newer Supabase projects no longer grant these
-- automatically; Row Level Security above still decides which rows.
grant usage on schema public to authenticated, service_role;
grant select, insert, update, delete on
  public.members, public.active_countries, public.jurisdictions,
  public.activity_log, public.bodies, public.recognition_sources,
  public.review_items
  to authenticated;
grant select on public.recognition_entries to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on function public.my_role(), public.can_read(),
  public.can_edit(), public.is_admin() to authenticated;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;

-- ================================================================ assignment, pre-studies, documents
-- Each country/jurisdiction has one person responsible (assignee, an e-mail of public.members).
-- Only an admin and that person can change it; admins create and remove countries.
alter table public.jurisdictions add column if not exists assignee text not null default '';
alter table public.jurisdictions drop constraint if exists jurisdictions_status_check;
alter table public.jurisdictions add constraint jurisdictions_status_check
  check (status in ('prestudy', 'study', 'paused'));

create or replace function public.my_email() returns text
language sql stable as $$ select lower(coalesce(auth.jwt() ->> 'email', '')) $$;

create or replace function public.can_edit_jur(jid text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin() or exists (
    select 1 from public.jurisdictions j
    where j.id = jid and j.assignee <> '' and j.assignee = public.my_email() and public.my_role() is not null)
$$;

drop policy if exists jurisdictions_insert on public.jurisdictions;
drop policy if exists jurisdictions_update on public.jurisdictions;
drop policy if exists jurisdictions_delete on public.jurisdictions;
create policy jurisdictions_insert on public.jurisdictions for insert to authenticated with check (public.is_admin());
create policy jurisdictions_update on public.jurisdictions for update to authenticated
  using (public.can_edit_jur(id)) with check (public.can_edit_jur(id));
create policy jurisdictions_delete on public.jurisdictions for delete to authenticated using (public.is_admin());

-- Only an admin changes who is responsible, or which country a row is.
create or replace function public.jurisdictions_guard() returns trigger
language plpgsql as $$
begin
  if not public.is_admin() and auth.role() = 'authenticated'
     and (new.assignee is distinct from old.assignee or new.id is distinct from old.id or new.iso is distinct from old.iso) then
    raise exception 'only an admin can change the person responsible';
  end if;
  return new;
end $$;
drop trigger if exists jurisdictions_guard on public.jurisdictions;
create trigger jurisdictions_guard before update on public.jurisdictions
  for each row execute function public.jurisdictions_guard();

drop policy if exists activity_log_insert on public.activity_log;
drop policy if exists activity_log_update on public.activity_log;
drop policy if exists activity_log_delete on public.activity_log;
create policy activity_log_insert on public.activity_log for insert to authenticated with check (public.can_edit_jur(jurisdiction_id));
create policy activity_log_update on public.activity_log for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy activity_log_delete on public.activity_log for delete to authenticated using (public.is_admin());

-- Pre-studies: drafts for a country, compiled from public sources (data/prestudies.json, written by the robot).
create table if not exists public.prestudies (
  iso      text primary key,
  areas    jsonb not null default '{}'::jsonb,   -- {area: {"text": "...", "sources": [{"title", "url"}]}}
  summary  text not null default '',
  updated  date not null default current_date
);
alter table public.prestudies enable row level security;
drop policy if exists prestudies_read on public.prestudies;
create policy prestudies_read on public.prestudies for select to authenticated using (public.can_read());
grant select on public.prestudies to authenticated;
grant all on public.prestudies to service_role;
grant execute on function public.my_email(), public.can_edit_jur(text) to authenticated;

-- Study documents (the original files that were imported): private bucket, one folder per jurisdiction.
insert into storage.buckets (id, name, public) values ('documents', 'documents', false)
  on conflict (id) do nothing;
drop policy if exists documents_read   on storage.objects;
drop policy if exists documents_insert on storage.objects;
drop policy if exists documents_delete on storage.objects;
create policy documents_read on storage.objects for select to authenticated
  using (bucket_id = 'documents' and public.can_read());
create policy documents_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'documents' and public.can_edit_jur((storage.foldername(name))[1]));
create policy documents_delete on storage.objects for delete to authenticated
  using (bucket_id = 'documents' and public.can_edit_jur((storage.foldername(name))[1]));
