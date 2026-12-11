begin;

create table if not exists public.blogdex_universities (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (char_length(btrim(name)) between 2 and 120)
);
create table if not exists public.blogdex_university_domains (
  domain text primary key check (domain ~ '^[a-z0-9][a-z0-9.-]*\.[a-z]{2,63}$' and char_length(domain) <= 253),
  university_id uuid not null references public.blogdex_universities
);
alter table public.blogdex_university_domains add column if not exists enabled boolean not null default true;
create table if not exists public.blogdex_memberships (
  user_id uuid primary key references public.blogdex_profiles on delete cascade,
  university_id uuid not null references public.blogdex_universities,
  confirmed_email text not null,
  campus_role text not null default 'student' check (campus_role in ('student','organiser','moderator')),
  verification text not null check (verification in ('email','invite','manual')),
  verified_at timestamptz not null default now()
);
create table if not exists public.blogdex_campus_invites (
  code_hash bytea primary key,
  university_id uuid not null references public.blogdex_universities,
  expires_at timestamptz not null,
  redeemed_at timestamptz,
  issued_by uuid references public.blogdex_profiles
);
create table if not exists public.blogdex_campus_requests (
  user_id uuid primary key references public.blogdex_profiles on delete cascade,
  university_id uuid not null references public.blogdex_universities,
  statement text not null check (char_length(btrim(statement)) between 5 and 300),
  status text not null default 'pending' check (status in ('pending','approved','declined')),
  requested_at timestamptz not null default now()
);

do $$
declare name text;
begin
  foreach name in array array['blogdex_universities','blogdex_university_domains','blogdex_memberships','blogdex_campus_invites','blogdex_campus_requests'] loop
    execute format('alter table public.%I enable row level security', name);
    execute format('revoke all on public.%I from public, anon, authenticated', name);
  end loop;
end $$;

create or replace function public.blogdex_current_campus()
returns uuid language sql stable security definer set search_path = '' as $$
  select m.university_id from public.blogdex_memberships m
  join auth.users u on u.id = m.user_id and u.email_confirmed_at is not null and lower(u.email) = m.confirmed_email
  join public.blogdex_profiles p on p.id = m.user_id and not p.is_suspended
  where m.user_id = auth.uid()
$$;

create or replace function public.blogdex_campus_role()
returns text language sql stable security definer set search_path = '' as $$
  select case when public.blogdex_is_admin() then 'super_admin' else (
    select m.campus_role from public.blogdex_memberships m where m.user_id = auth.uid()
      and m.university_id = public.blogdex_current_campus()
  ) end
$$;

create or replace function public.blogdex_can_moderate_campus(campus uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(public.blogdex_is_admin() or
    (public.blogdex_campus_role() = 'moderator' and public.blogdex_current_campus() = campus), false)
$$;

create or replace function public.blogdex_member_visible(member uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.blogdex_memberships m
    join auth.users u on u.id = m.user_id and u.email_confirmed_at is not null and lower(u.email) = m.confirmed_email
    join public.blogdex_profiles p on p.id = m.user_id and not p.is_suspended
    where m.user_id = member and (member = auth.uid() or public.blogdex_current_campus() is not null))
$$;

create or replace function public.blogdex_is_active()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.blogdex_current_campus() is not null
$$;

create or replace function public.blogdex_can_send_dm(target_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.blogdex_is_active() and public.blogdex_member_visible(target_id)
    and exists (select 1 from public.blogdex_follows f where f.follower_id = auth.uid() and f.following_id = target_id)
    and not exists (select 1 from public.blogdex_dm_blocks b
      where (b.blocker_id = auth.uid() and b.blocked_id = target_id)
         or (b.blocked_id = auth.uid() and b.blocker_id = target_id))
$$;

create or replace function public.blogdex_member_university(member uuid)
returns text language sql stable security definer set search_path = '' as $$
  select u.name from public.blogdex_memberships m join public.blogdex_universities u on u.id = m.university_id
  where m.user_id = member and public.blogdex_is_active() and public.blogdex_member_visible(member)
$$;

alter table public.blogdex_posts add column if not exists university_id uuid references public.blogdex_universities;
alter table public.blogdex_posts add column if not exists audience text not null default 'campus' check (audience in ('campus','all'));
create index if not exists blogdex_posts_campus_feed on public.blogdex_posts(university_id, audience, created_at desc);
grant insert (audience), update (audience) on public.blogdex_posts to authenticated;

create or replace function public.blogdex_assign_post_campus()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.university_id := public.blogdex_current_campus();
  if new.university_id is null or new.author_id is distinct from auth.uid() then
    raise exception 'Campus verification required' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists blogdex_post_campus on public.blogdex_posts;
create trigger blogdex_post_campus before insert on public.blogdex_posts
  for each row execute function public.blogdex_assign_post_campus();

do $migration$
begin
if to_regclass('public.blogdex_post_types') is null then execute $definition$
create or replace function public.blogdex_campus_post_visible(target_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.blogdex_current_campus() is not null and exists (
    select 1 from public.blogdex_posts p where p.id = target_id and p.university_id is not null and (
      public.blogdex_can_moderate_campus(p.university_id) or (
        public.blogdex_member_visible(p.author_id) and (p.removed_at is null or p.author_id = auth.uid())
        and (p.audience = 'all' or p.university_id = public.blogdex_current_campus())
      )
    )
  )
$$;
$definition$; end if;
end $migration$;
create or replace function public.blogdex_can_view_post(target_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.blogdex_campus_post_visible(target_id)
$$;

-- These restrictions use campus-specific names and survive permissive policies being reapplied.
drop policy if exists campus_profile_read on public.blogdex_profiles;
create policy campus_profile_read on public.blogdex_profiles as restrictive for select
  using (id = (select auth.uid()) or ((select public.blogdex_is_active()) and public.blogdex_member_visible(id)));
drop policy if exists campus_post_read on public.blogdex_posts;
create policy campus_post_read on public.blogdex_posts as restrictive for select
  using (public.blogdex_campus_post_visible(id));
drop policy if exists campus_follow_read on public.blogdex_follows;
create policy campus_follow_read on public.blogdex_follows as restrictive for select
  using ((select public.blogdex_is_active()) and public.blogdex_member_visible(follower_id) and public.blogdex_member_visible(following_id));
drop policy if exists campus_follow_write on public.blogdex_follows;
create policy campus_follow_write on public.blogdex_follows as restrictive for insert
  with check ((select public.blogdex_is_active()) and public.blogdex_member_visible(following_id));

do $$
declare name text;
begin
  foreach name in array array['blogdex_likes','blogdex_comments','blogdex_bookmarks','blogdex_notifications','blogdex_reports'] loop
    execute format('drop policy if exists campus_post_reference on public.%I', name);
    execute format('create policy campus_post_reference on public.%I as restrictive for all using (
      (select public.blogdex_is_active()) and (post_id is null or public.blogdex_campus_post_visible(post_id))
    ) with check ((select public.blogdex_is_active()) and (post_id is null or public.blogdex_campus_post_visible(post_id)))', name);
  end loop;
end $$;
drop policy if exists campus_follow_notification on public.blogdex_notifications;
create policy campus_follow_notification on public.blogdex_notifications as restrictive for select
  using (public.blogdex_member_visible(actor_id));
drop policy if exists campus_moderator_reports on public.blogdex_reports;
create policy campus_moderator_reports on public.blogdex_reports for select to authenticated using (
  exists (select 1 from public.blogdex_posts p where p.id = post_id and public.blogdex_can_moderate_campus(p.university_id))
);

create or replace function public.blogdex_membership_info()
returns table (university_id uuid, university_name text, campus_role text, request_status text)
language sql stable security definer set search_path = '' as $$
  select u.id, u.name, public.blogdex_campus_role(), r.status
  from (select auth.uid() as user_id) viewer
  left join public.blogdex_universities u on u.id = public.blogdex_current_campus()
  left join public.blogdex_campus_requests r on r.user_id = viewer.user_id
  where viewer.user_id is not null
$$;

grant select on public.blogdex_universities, public.blogdex_university_domains, public.blogdex_campus_requests to authenticated;
grant insert (name) on public.blogdex_universities to authenticated;
grant insert (domain, university_id, enabled) on public.blogdex_university_domains to authenticated;
grant update (domain, university_id, enabled) on public.blogdex_university_domains to authenticated;
drop policy if exists campus_directory on public.blogdex_universities;
create policy campus_directory on public.blogdex_universities for select to authenticated using (true);
drop policy if exists campus_create_university on public.blogdex_universities;
create policy campus_create_university on public.blogdex_universities for insert to authenticated with check (public.blogdex_is_admin());
drop policy if exists campus_manage_domains on public.blogdex_university_domains;
create policy campus_manage_domains on public.blogdex_university_domains for all to authenticated
  using (public.blogdex_is_admin()) with check (public.blogdex_is_admin());
drop policy if exists campus_request_review on public.blogdex_campus_requests;
create policy campus_request_review on public.blogdex_campus_requests for select to authenticated
  using (user_id = auth.uid() or public.blogdex_can_moderate_campus(university_id));

create or replace function public.blogdex_attach_membership(member uuid, campus uuid, method text)
returns void language plpgsql security definer set search_path = '' as $$
declare verified_email text;
begin
  select lower(email) into verified_email from auth.users where id = member and email_confirmed_at is not null;
  if verified_email is null or not exists (select 1 from public.blogdex_profiles where id = member and not is_suspended) then
    raise exception 'Confirm the account email first';
  end if;
  insert into public.blogdex_memberships as m (user_id, university_id, confirmed_email, verification)
    values (member, campus, verified_email, method)
    on conflict (user_id) do update set confirmed_email = excluded.confirmed_email, verification = excluded.verification,
      verified_at = now() where m.university_id = excluded.university_id;
  if not found then raise exception 'Campus transfers require super-admin review'; end if;
  update public.blogdex_posts set university_id = campus where author_id = member and university_id is null;
  update public.blogdex_campus_requests set status = 'approved' where user_id = member and university_id = campus;
end $$;

create or replace function public.blogdex_verify_campus(invite_code text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare member uuid := auth.uid(); campus uuid;
begin
  if member is null then raise exception 'Sign in first'; end if;
  if public.blogdex_current_campus() is not null then return; end if;
  if invite_code is not null then
    if invite_code !~ '^[a-f0-9]{32}$' then raise exception 'Invalid or expired campus invite'; end if;
    update public.blogdex_campus_invites set redeemed_at = now()
      where code_hash = sha256(convert_to(invite_code, 'UTF8')) and redeemed_at is null and expires_at > now()
      returning university_id into campus;
    if campus is null then raise exception 'Invalid or expired campus invite'; end if;
  else
    select d.university_id into campus from auth.users u join public.blogdex_university_domains d
      on d.domain = split_part(lower(u.email), '@', 2)
      where u.id = member and u.email_confirmed_at is not null and d.enabled;
    if campus is null then raise exception 'No university matches your confirmed login email'; end if;
  end if;
  perform public.blogdex_attach_membership(member, campus, case when invite_code is null then 'email' else 'invite' end);
end $$;

create or replace function public.blogdex_issue_campus_invite(campus uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare code text := replace(gen_random_uuid()::text, '-', '');
begin
  if not public.blogdex_can_moderate_campus(campus) then raise exception 'Campus moderator access required' using errcode = '42501'; end if;
  insert into public.blogdex_campus_invites (code_hash, university_id, expires_at, issued_by)
    values (sha256(convert_to(code,'UTF8')), campus, now() + interval '7 days', auth.uid());
  return code;
end $$;

create or replace function public.blogdex_request_campus(campus uuid, reason text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if public.blogdex_current_campus() is not null or not exists (
    select 1 from public.blogdex_profiles p join auth.users u on u.id = p.id
    where p.id = auth.uid() and not p.is_suspended and u.email_confirmed_at is not null
  ) then raise exception 'An unverified account with a confirmed email is required'; end if;
  insert into public.blogdex_campus_requests as r (user_id, university_id, statement)
    values (auth.uid(), campus, btrim(reason))
    on conflict (user_id) do update set university_id = excluded.university_id, statement = excluded.statement,
      status = 'pending', requested_at = now() where r.status = 'declined' and r.requested_at < now() - interval '1 day';
  if not found then raise exception 'A recent verification request already exists'; end if;
end $$;

create or replace function public.blogdex_review_campus(member uuid, approve boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare campus uuid;
begin
  select university_id into campus from public.blogdex_campus_requests where user_id = member and status = 'pending' for update;
  if campus is null or approve is null or member = auth.uid() or not public.blogdex_can_moderate_campus(campus) then
    raise exception 'Campus request unavailable' using errcode = '42501';
  end if;
  if approve then perform public.blogdex_attach_membership(member, campus, 'manual');
  else update public.blogdex_campus_requests set status = 'declined', requested_at = now() where user_id = member;
  end if;
end $$;

create or replace function public.blogdex_pending_campus_requests()
returns table (user_id uuid, university_id uuid, statement text, username text, display_name text)
language sql stable security definer set search_path = '' as $$
  select r.user_id, r.university_id, r.statement, p.username, p.display_name
  from public.blogdex_campus_requests r join public.blogdex_profiles p on p.id = r.user_id
  where r.status = 'pending' and public.blogdex_can_moderate_campus(r.university_id)
  order by r.requested_at
$$;
revoke all on function public.blogdex_pending_campus_requests() from public, anon, authenticated;
grant execute on function public.blogdex_pending_campus_requests() to authenticated;

create or replace function public.blogdex_set_campus_role(member uuid, new_role text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.blogdex_is_admin() then raise exception 'Super-admin access required' using errcode = '42501'; end if;
  update public.blogdex_memberships set campus_role = new_role where user_id = member;
  if not found then raise exception 'Verify this member first'; end if;
end $$;

create or replace function public.blogdex_moderate_post(target_id uuid, remove_post boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.blogdex_posts set removed_at = case when remove_post then now() else null end
    where id = target_id and remove_post is not null and public.blogdex_is_active()
      and public.blogdex_can_moderate_campus(university_id);
  if not found then raise exception 'Post unavailable for moderation' using errcode = '42501'; end if;
  insert into public.blogdex_audit_log (admin_id, action, target_id) values
    (auth.uid(), case when remove_post then 'Post hidden' else 'Post restored' end, target_id);
end $$;

create or replace function public.blogdex_resolve_report(target_id uuid, resolution text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.blogdex_reports r set status = resolution from public.blogdex_posts p
    where r.id = target_id and r.post_id = p.id and resolution in ('resolved','dismissed')
      and public.blogdex_is_active() and public.blogdex_can_moderate_campus(p.university_id);
  if not found then raise exception 'Report unavailable for moderation' using errcode = '42501'; end if;
  insert into public.blogdex_audit_log (admin_id, action, target_id) values (auth.uid(), 'Report ' || resolution, target_id);
end $$;

create or replace function public.blogdex_admin_users()
returns table (id uuid, username text, display_name text, is_suspended boolean,
  created_at timestamptz, email text, last_sign_in_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.blogdex_is_admin() and public.blogdex_is_active()) then
    raise exception 'Verified super-admin access required' using errcode = '42501';
  end if;
  return query select p.id,p.username,p.display_name,p.is_suspended,p.created_at,u.email::text,u.last_sign_in_at
    from public.blogdex_profiles p join auth.users u on u.id = p.id order by p.created_at desc;
end $$;

create or replace function public.blogdex_suspend_user(target_id uuid, suspend_user boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not (public.blogdex_is_admin() and public.blogdex_is_active()) then
    raise exception 'Verified super-admin access required' using errcode = '42501';
  end if;
  update public.blogdex_profiles set is_suspended = suspend_user where id = target_id
    and suspend_user is not null and not exists (select 1 from public.blogdex_admin where user_id = target_id);
  if not found then raise exception 'This account cannot be suspended or restored'; end if;
  insert into public.blogdex_audit_log (admin_id,action,target_id) values
    (auth.uid(),case when suspend_user then 'User suspended' else 'User restored' end,target_id);
end $$;

alter table public.blogdex_comments add column if not exists hidden_at timestamptz;
drop policy if exists campus_comment_visibility on public.blogdex_comments;
create policy campus_comment_visibility on public.blogdex_comments as restrictive for select
  using (hidden_at is null and public.blogdex_member_visible(author_id));
create or replace function public.blogdex_hide_comment(target_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.blogdex_comments c set hidden_at = now() from public.blogdex_posts p
    where c.id = target_id and c.post_id = p.id and public.blogdex_is_active()
      and public.blogdex_can_moderate_campus(p.university_id);
  if not found then raise exception 'Comment unavailable for moderation' using errcode = '42501'; end if;
  insert into public.blogdex_audit_log (admin_id,action,target_id) values (auth.uid(),'Comment hidden',target_id);
end $$;
revoke all on function public.blogdex_hide_comment(uuid) from public, anon, authenticated;
grant execute on function public.blogdex_hide_comment(uuid) to authenticated;

create or replace function public.blogdex_campus_official(member uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.blogdex_current_campus() is not null and public.blogdex_member_visible(member)
    and exists (select 1 from public.blogdex_memberships m where m.user_id = member and m.campus_role in ('organiser','moderator'))
$$;

-- Create the legacy-shaped view only if no earlier migration created it.
do $migration$
begin
if to_regclass('public.blogdex_feed') is null then execute $definition$
create or replace view public.blogdex_feed with (security_invoker = true) as
select p.id, p.author_id, p.body, p.created_at, p.updated_at, p.removed_at, a.username, a.display_name,
  (select count(*) from public.blogdex_likes l where l.post_id = p.id) as like_count,
  (select count(*) from public.blogdex_comments c where c.post_id = p.id) as comment_count,
  exists(select 1 from public.blogdex_likes l where l.post_id = p.id and l.user_id = auth.uid()) as liked,
  exists(select 1 from public.blogdex_bookmarks b where b.post_id = p.id and b.user_id = auth.uid()) as bookmarked,
  to_tsvector('simple', p.body || ' ' || a.username || ' ' || a.display_name) as search_document,
  p.image_path, a.avatar_path, p.university_id, p.audience, public.blogdex_campus_official(p.author_id) as official
from public.blogdex_posts p join public.blogdex_profiles a on a.id = p.author_id
where p.removed_at is null and not a.is_suspended and public.blogdex_member_visible(a.id);
$definition$; end if;
end $migration$;

create or replace function public.blogdex_campus_media_visible(bucket text, object_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.blogdex_current_campus() is not null and case bucket
    when 'blogdex-images' then exists (
      select 1 from public.blogdex_posts p where p.image_path = object_name and public.blogdex_campus_post_visible(p.id)
    ) or (split_part(object_name,'/',1) = auth.uid()::text and
      not exists (select 1 from public.blogdex_posts p where p.image_path = object_name))
    when 'blogdex-avatars' then exists (
      select 1 from public.blogdex_profiles p where p.avatar_path = object_name and public.blogdex_member_visible(p.id)
    ) or split_part(object_name,'/',1) = auth.uid()::text
    else false end
$$;
update storage.buckets set public = false where id in ('blogdex-images','blogdex-avatars');
create or replace function public.blogdex_keep_campus_buckets_private()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.id in ('blogdex-images','blogdex-avatars') then new.public := false; end if;
  return new;
end $$;
drop trigger if exists blogdex_keep_campus_buckets_private on storage.buckets;
create trigger blogdex_keep_campus_buckets_private before insert or update on storage.buckets
  for each row execute function public.blogdex_keep_campus_buckets_private();
drop policy if exists campus_media_read on storage.objects;
create policy campus_media_read on storage.objects for select to authenticated
  using (bucket_id in ('blogdex-images','blogdex-avatars') and public.blogdex_campus_media_visible(bucket_id, name));
drop policy if exists campus_media_guard on storage.objects;
create policy campus_media_guard on storage.objects as restrictive for select to anon, authenticated
  using (bucket_id not in ('blogdex-images','blogdex-avatars') or public.blogdex_campus_media_visible(bucket_id, name));

revoke all on function public.blogdex_assign_post_campus(), public.blogdex_attach_membership(uuid,uuid,text),
  public.blogdex_keep_campus_buckets_private() from public, anon, authenticated;
revoke all on function public.blogdex_current_campus(), public.blogdex_campus_role(), public.blogdex_can_moderate_campus(uuid),
  public.blogdex_campus_post_visible(uuid), public.blogdex_campus_media_visible(text,text), public.blogdex_campus_official(uuid),
  public.blogdex_member_visible(uuid), public.blogdex_membership_info(), public.blogdex_verify_campus(text),
  public.blogdex_issue_campus_invite(uuid), public.blogdex_request_campus(uuid,text), public.blogdex_review_campus(uuid,boolean),
  public.blogdex_set_campus_role(uuid,text), public.blogdex_member_university(uuid),
  public.blogdex_can_send_dm(uuid) from public, anon, authenticated;
grant execute on function public.blogdex_current_campus(), public.blogdex_campus_post_visible(uuid),
  public.blogdex_campus_media_visible(text,text), public.blogdex_member_visible(uuid) to anon, authenticated;
grant execute on function public.blogdex_campus_role(), public.blogdex_can_moderate_campus(uuid), public.blogdex_campus_official(uuid),
  public.blogdex_membership_info(), public.blogdex_verify_campus(text), public.blogdex_issue_campus_invite(uuid),
  public.blogdex_request_campus(uuid,text), public.blogdex_review_campus(uuid,boolean),
  public.blogdex_set_campus_role(uuid,text), public.blogdex_member_university(uuid) to authenticated;
revoke select on public.blogdex_posts, public.blogdex_profiles from anon;
-- Avoid unfiltered Realtime DELETE events containing identifiers from private feeds.
do $$
declare name text;
begin
  for name in select tablename from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'
    and tablename in ('blogdex_posts','blogdex_profiles','blogdex_comments','blogdex_likes','blogdex_follows',
      'blogdex_bookmarks','blogdex_notifications','blogdex_reports','blogdex_messages','blogdex_dm_reads','blogdex_dm_hidden')
  loop execute format('alter publication supabase_realtime drop table public.%I', name); end loop;
end $$;
notify pgrst, 'reload schema';
commit;
