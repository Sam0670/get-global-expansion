-- Update of 2026-12-21: person responsible per country, pre-studies, study documents.
-- Supabase -> SQL Editor -> New query -> paste all of this -> Run. Safe to run more than once.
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
