-- Run after schema.sql. Can be reapplied.
begin;
do $$
begin
  if to_regclass('public.blogdex_memberships') is not null then
    raise exception 'Campus Connect is installed. Use the campus migration files in README order.';
  end if;
end $$;

alter table public.blogdex_profiles add column if not exists avatar_path text;
grant update (avatar_path) on public.blogdex_profiles to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('blogdex-avatars', 'blogdex-avatars', true, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create or replace function public.blogdex_avatar_upload(object_name text)
returns boolean language sql stable set search_path = '' as $$
  select public.blogdex_is_active() and object_name ~
    ('^' || auth.uid()::text || '/[a-f0-9-]{36}\.(jpg|png|webp)$')
$$;
revoke all on function public.blogdex_avatar_upload(text) from public;
grant execute on function public.blogdex_avatar_upload(text) to anon, authenticated;

drop policy if exists blogdex_avatar_insert on storage.objects;
create policy blogdex_avatar_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'blogdex-avatars' and public.blogdex_avatar_upload(name));
drop policy if exists blogdex_avatar_insert_guard on storage.objects;
create policy blogdex_avatar_insert_guard on storage.objects as restrictive for insert to anon, authenticated
  with check (bucket_id <> 'blogdex-avatars' or public.blogdex_avatar_upload(name));
drop policy if exists blogdex_avatar_update_guard on storage.objects;
create policy blogdex_avatar_update_guard on storage.objects as restrictive for update to anon, authenticated
  using (bucket_id <> 'blogdex-avatars') with check (bucket_id <> 'blogdex-avatars');
drop policy if exists blogdex_avatar_cleanup_read on storage.objects;
create policy blogdex_avatar_cleanup_read on storage.objects for select to authenticated
  using (bucket_id = 'blogdex-avatars' and public.blogdex_avatar_upload(name));
drop policy if exists blogdex_avatar_cleanup on storage.objects;
create policy blogdex_avatar_cleanup on storage.objects for delete to authenticated
  using (bucket_id = 'blogdex-avatars' and public.blogdex_avatar_upload(name)
    and not exists (select 1 from public.blogdex_profiles p where p.id = auth.uid() and p.avatar_path = name));
drop policy if exists blogdex_avatar_delete_guard on storage.objects;
create policy blogdex_avatar_delete_guard on storage.objects as restrictive for delete to anon, authenticated
  using (bucket_id <> 'blogdex-avatars' or (public.blogdex_avatar_upload(name)
    and not exists (select 1 from public.blogdex_profiles p where p.id = auth.uid() and p.avatar_path = name)));

create or replace function public.blogdex_validate_avatar()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.avatar_path is not null and new.avatar_path is distinct from old.avatar_path and (
    not coalesce(public.blogdex_avatar_upload(new.avatar_path), false)
    or not exists (select 1 from storage.objects where bucket_id = 'blogdex-avatars' and name = new.avatar_path
      and metadata->>'mimetype' in ('image/jpeg','image/png','image/webp'))
  ) then raise exception 'Choose a valid uploaded profile picture.'; end if;
  return new;
end;
$$;
revoke all on function public.blogdex_validate_avatar() from public;
drop trigger if exists blogdex_avatar_validation on public.blogdex_profiles;
create trigger blogdex_avatar_validation before update of avatar_path on public.blogdex_profiles
  for each row execute function public.blogdex_validate_avatar();

create or replace view public.blogdex_people with (security_invoker = true) as
select a.id, a.username, a.display_name, a.bio, a.location, a.website, a.is_suspended, a.created_at,
  (select count(*) from public.blogdex_posts p where p.author_id = a.id and p.removed_at is null) as post_count,
  (select count(*) from public.blogdex_follows f where f.following_id = a.id) as follower_count,
  (select count(*) from public.blogdex_follows f where f.follower_id = a.id) as following_count,
  to_tsvector('simple', a.username || ' ' || a.display_name || ' ' || a.bio) as search_document,
  a.avatar_path
from public.blogdex_profiles a;

create or replace view public.blogdex_feed with (security_invoker = true) as
select p.id, p.author_id, p.body, p.created_at, p.updated_at, p.removed_at, a.username, a.display_name,
  (select count(*) from public.blogdex_likes l where l.post_id = p.id) as like_count,
  (select count(*) from public.blogdex_comments c where c.post_id = p.id) as comment_count,
  exists(select 1 from public.blogdex_likes l where l.post_id = p.id and l.user_id = auth.uid()) as liked,
  exists(select 1 from public.blogdex_bookmarks b where b.post_id = p.id and b.user_id = auth.uid()) as bookmarked,
  to_tsvector('simple', p.body || ' ' || a.username || ' ' || a.display_name) as search_document,
  p.image_path, a.avatar_path
from public.blogdex_posts p join public.blogdex_profiles a on a.id = p.author_id
where p.removed_at is null and not a.is_suspended;

notify pgrst, 'reload schema';
commit;
