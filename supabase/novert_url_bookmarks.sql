begin;

create table if not exists public.novert_url_bookmarks (
  id text not null,
  user_id uuid not null default auth.uid(),
  data jsonb not null,
  primary key (user_id, id)
);

alter table public.novert_url_bookmarks enable row level security;
revoke all on public.novert_url_bookmarks from anon, authenticated;
grant select, insert, update, delete on public.novert_url_bookmarks to authenticated;

create policy novert_own_url_bookmarks on public.novert_url_bookmarks
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

alter table public.novert_url_bookmarks replica identity full;
alter publication supabase_realtime add table public.novert_url_bookmarks;

commit;
