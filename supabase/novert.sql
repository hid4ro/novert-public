begin;

create table if not exists public.novert_novels (
  id text not null,
  user_id uuid not null default auth.uid(),
  data jsonb not null,
  bookmark_progress real,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

alter table public.novert_novels enable row level security;
revoke all on public.novert_novels from anon, authenticated;
grant select, insert, update, delete on public.novert_novels to authenticated;

create policy novert_own_novels on public.novert_novels
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Keep both bookmark fields in sync without overwriting the rest of the novel.
create or replace function public.novert_update_bookmark(novel_owner uuid, novel_id text, progress real)
returns void
language sql
security invoker
set search_path = ''
as $$
  update public.novert_novels
  set bookmark_progress = progress,
      data = jsonb_set(data, '{bookmarkProgress}', coalesce(to_jsonb(progress), 'null'::jsonb)),
      updated_at = now()
  where user_id = novel_owner and user_id = (select auth.uid()) and id = novel_id;
$$;

revoke all on function public.novert_update_bookmark(uuid, text, real) from public, anon;
grant execute on function public.novert_update_bookmark(uuid, text, real) to authenticated;

alter table public.novert_novels replica identity full;
alter publication supabase_realtime add table public.novert_novels;

commit;
