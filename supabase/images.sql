-- Run in Supabase SQL Editor to restore IMAGES ONLY. Existing text is preserved.
begin;
do $$
begin
  if to_regclass('public.blogdex_memberships') is not null then
    raise exception 'Campus Connect is installed. Use the campus migration files in README order.';
  end if;
end $$;
alter table public.blogdex_posts add column if not exists image_path text;
alter table public.blogdex_profiles add column if not exists avatar_path text;
grant insert (image_path), update (image_path) on public.blogdex_posts to authenticated;

create or replace function public.blogdex_validate_image()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.image_path is not null and (tg_op = 'INSERT' or new.image_path is distinct from old.image_path) then
    if new.image_path !~ ('^' || new.author_id::text || '/[a-f0-9-]+\.(jpg|png|webp)$')
      or not exists (select 1 from storage.objects where bucket_id = 'blogdex-images'
        and name = new.image_path and metadata->>'mimetype' in ('image/jpeg','image/png','image/webp')) then
      raise exception 'Attach a valid uploaded JPG, PNG, or WebP image';
    end if;
  end if;
  if tg_op = 'UPDATE' and new.image_path is distinct from old.image_path then new.updated_at := now(); end if;
  return new;
end $$;
revoke all on function public.blogdex_validate_image() from public;
drop trigger if exists blogdex_image_validation on public.blogdex_posts;
create trigger blogdex_image_validation before insert or update on public.blogdex_posts
  for each row execute function public.blogdex_validate_image();

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('blogdex-images', 'blogdex-images', false, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create or replace function public.blogdex_can_view_image(object_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.blogdex_is_admin() or exists (
    select 1 from public.blogdex_posts p where p.image_path = object_name and public.blogdex_can_view_post(p.id)
  )
$$;
revoke all on function public.blogdex_can_view_image(text) from public;
grant execute on function public.blogdex_can_view_image(text) to authenticated;

drop policy if exists blogdex_images_read on storage.objects;
create policy blogdex_images_read on storage.objects for select to authenticated
  using (bucket_id = 'blogdex-images' and ((storage.foldername(name))[1] = auth.uid()::text or public.blogdex_can_view_image(name)));
drop policy if exists blogdex_images_read_guard on storage.objects;
create policy blogdex_images_read_guard on storage.objects as restrictive for select to anon, authenticated
  using (bucket_id <> 'blogdex-images' or (auth.uid() is not null and
    ((storage.foldername(name))[1] = auth.uid()::text or public.blogdex_can_view_image(name))));
drop policy if exists blogdex_images_insert on storage.objects;
create policy blogdex_images_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'blogdex-images' and (storage.foldername(name))[1] = auth.uid()::text
    and public.blogdex_is_active() and name ~ '\.(jpg|png|webp)$');
drop policy if exists blogdex_images_insert_guard on storage.objects;
create policy blogdex_images_insert_guard on storage.objects as restrictive for insert to anon, authenticated
  with check (bucket_id <> 'blogdex-images' or ((storage.foldername(name))[1] = auth.uid()::text
    and public.blogdex_is_active() and name ~ '\.(jpg|png|webp)$'));
drop policy if exists blogdex_images_update_guard on storage.objects;
create policy blogdex_images_update_guard on storage.objects as restrictive for update to anon, authenticated
  using (bucket_id <> 'blogdex-images') with check (bucket_id <> 'blogdex-images');
drop policy if exists blogdex_images_delete on storage.objects;
create policy blogdex_images_delete on storage.objects for delete to authenticated
  using (bucket_id = 'blogdex-images' and ((storage.foldername(name))[1] = auth.uid()::text or public.blogdex_is_admin()));
drop policy if exists blogdex_images_delete_guard on storage.objects;
create policy blogdex_images_delete_guard on storage.objects as restrictive for delete to anon, authenticated
  using (bucket_id <> 'blogdex-images' or ((storage.foldername(name))[1] = auth.uid()::text or public.blogdex_is_admin()));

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
grant select on public.blogdex_feed to authenticated;
notify pgrst, 'reload schema';
commit;
