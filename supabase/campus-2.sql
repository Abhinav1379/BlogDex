begin;
alter table public.blogdex_posts add column if not exists entry_type text not null default 'post';
alter table public.blogdex_posts add column if not exists title text not null default '' check (char_length(title) <= 120);
alter table public.blogdex_posts add column if not exists details jsonb not null default '{}' check (jsonb_typeof(details) = 'object' and octet_length(details::text) <= 8000);
alter table public.blogdex_posts add column if not exists club_id uuid references public.blogdex_posts on delete set null;
alter table public.blogdex_posts add column if not exists draft boolean not null default false;
alter table public.blogdex_posts add column if not exists approved_at timestamptz;
grant insert (entry_type,title,details,club_id,draft), update (title,details,draft) on public.blogdex_posts to authenticated;

create table if not exists public.blogdex_rsvps (
  event_id uuid references public.blogdex_posts on delete cascade,
  user_id uuid references public.blogdex_profiles on delete cascade,
  going boolean not null default true,
  reminder boolean not null default false,
  primary key (event_id,user_id)
);
create table if not exists public.blogdex_club_follows (
  club_id uuid references public.blogdex_posts on delete cascade,
  user_id uuid references public.blogdex_profiles on delete cascade,
  following boolean not null default true,
  primary key (club_id,user_id)
);
create table if not exists public.blogdex_promotions (
  post_id uuid references public.blogdex_posts on delete cascade,
  university_id uuid references public.blogdex_universities,
  status text not null default 'pending' check (status in ('pending','approved','declined')),
  requested_at timestamptz not null default now(),
  primary key (post_id,university_id)
);

drop policy if exists campus_structured_post_delete on public.blogdex_posts;
create policy campus_structured_post_delete on public.blogdex_posts as restrictive for delete to authenticated
  using (entry_type = 'post');
create or replace function public.blogdex_archive_content(target_post uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.blogdex_posts set removed_at = now()
    where id = target_post and author_id = auth.uid() and entry_type <> 'post'
      and public.blogdex_is_active() and removed_at is null;
  if not found then raise exception 'Content is unavailable for removal' using errcode = '42501'; end if;
end $$;
revoke all on function public.blogdex_archive_content(uuid) from public, anon, authenticated;
grant execute on function public.blogdex_archive_content(uuid) to authenticated;

create or replace function public.blogdex_reset_changed_promotion()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (new.title,new.body,new.image_path,new.audience,new.details,new.removed_at) is distinct from
    (old.title,old.body,old.image_path,old.audience,old.details,old.removed_at) then
    update public.blogdex_promotions set status = 'pending', requested_at = now()
      where post_id = new.id and status = 'approved';
  end if;
  return new;
end $$;
revoke all on function public.blogdex_reset_changed_promotion() from public, anon, authenticated;
drop trigger if exists blogdex_reset_changed_promotion on public.blogdex_posts;
create trigger blogdex_reset_changed_promotion after update on public.blogdex_posts
  for each row execute function public.blogdex_reset_changed_promotion();

create or replace function public.blogdex_post_audience_visible(target_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.blogdex_current_campus() is not null and exists (
    select 1 from public.blogdex_posts p where p.id = target_id and p.university_id is not null and (
      (p.draft and p.author_id = auth.uid()) or (not p.draft and (
        public.blogdex_can_moderate_campus(p.university_id) or (
          public.blogdex_member_visible(p.author_id) and (p.removed_at is null or p.author_id = auth.uid())
          and (p.entry_type <> 'club' or p.approved_at is not null or p.author_id = auth.uid())
          and (p.audience = 'all' or p.university_id = public.blogdex_current_campus())
        )
      ))
    )
  )
$$;

do $migration$
begin
if to_regprocedure('public.blogdex_parent_visible(uuid)') is null then execute $definition$
create function public.blogdex_parent_visible(child uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.blogdex_posts c where c.id = child and case
    when c.entry_type = 'club_announcement' then exists (select 1 from public.blogdex_posts parent
      where parent.id = c.club_id and parent.entry_type = 'club' and parent.approved_at is not null
        and parent.removed_at is null and public.blogdex_post_audience_visible(parent.id))
    else true end)
$$;
$definition$; end if;
end $migration$;

create or replace function public.blogdex_campus_post_visible(target_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.blogdex_post_audience_visible(target_id) and public.blogdex_parent_visible(target_id)
$$;

create table if not exists public.blogdex_post_types (
  name text primary key
);
alter table public.blogdex_post_types enable row level security;
revoke all on public.blogdex_post_types from public, anon, authenticated;
insert into public.blogdex_post_types values ('post'),('event'),('club'),('club_announcement') on conflict do nothing;

create or replace function public.blogdex_validate_structured_post()
returns trigger language plpgsql security definer set search_path = '' as $$
declare linked public.blogdex_posts%rowtype;
begin
  if tg_op = 'UPDATE' and (new.entry_type is distinct from old.entry_type or new.club_id is distinct from old.club_id) then
    raise exception 'The content type and club cannot be changed';
  end if;
  if not exists (select 1 from public.blogdex_post_types where name = new.entry_type) then
    raise exception 'Unknown content type';
  end if;
  if new.entry_type <> 'post' and char_length(btrim(new.title)) < 2 then raise exception 'A title is required'; end if;
  if new.draft and new.entry_type <> 'blog' then raise exception 'Only blogs can be saved as drafts'; end if;
  if new.entry_type = 'club' and tg_op = 'INSERT' and not public.blogdex_campus_official(new.author_id) and not public.blogdex_is_admin() then
    raise exception 'Approved organisers can create club pages';
  end if;
  if new.entry_type = 'event' then
    if coalesce(new.details->>'event_type','') not in ('hackathon','sports','fest','competition','other')
      or coalesce(char_length(btrim(new.details->>'venue')),0) not between 1 and 200
      or coalesce(new.details->>'registration_url','') !~ '^https://[^[:space:]]+$'
      or char_length(new.details->>'registration_url') > 508
      or new.details->>'starts_at' is null or new.details->>'deadline' is null
      or not isfinite((new.details->>'starts_at')::timestamptz) or not isfinite((new.details->>'deadline')::timestamptz)
      or (new.details->>'deadline')::timestamptz > (new.details->>'starts_at')::timestamptz
    then raise exception 'Enter a type, event date, venue, deadline and HTTPS registration link'; end if;
    new.details := new.details || jsonb_build_object(
      'starts_at', to_char((new.details->>'starts_at')::timestamptz at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'deadline', to_char((new.details->>'deadline')::timestamptz at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')
    );
  end if;
  if new.entry_type = 'club_announcement' then
    select * into linked from public.blogdex_posts where id = new.club_id and entry_type = 'club'
      and author_id = new.author_id and removed_at is null and approved_at is not null;
    if not found or (linked.audience = 'campus' and new.audience <> 'campus') then
      raise exception 'Announcements require your verified club and its audience';
    end if;
  elsif new.club_id is not null then
    raise exception 'Only announcements can link to a club';
  end if;
  return new;
end $$;
drop trigger if exists blogdex_validate_structured_post on public.blogdex_posts;
create trigger blogdex_validate_structured_post before insert or update of title,body,audience,details,draft,entry_type,club_id
  on public.blogdex_posts for each row execute function public.blogdex_validate_structured_post();
create or replace function public.blogdex_stamp_post()
returns trigger language plpgsql set search_path = '' as $$
begin
  if (new.body,new.title,new.details,new.audience,new.draft) is distinct from (old.body,old.title,old.details,old.audience,old.draft)
    then new.updated_at := now(); end if;
  return new;
end $$;

create or replace function public.blogdex_approve_club(club uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.blogdex_posts set approved_at = now() where id = club and entry_type = 'club' and removed_at is null
    and public.blogdex_is_active() and public.blogdex_can_moderate_campus(university_id) and author_id <> auth.uid();
  if not found then raise exception 'Club unavailable for approval' using errcode = '42501'; end if;
end $$;

create or replace function public.blogdex_can_follow_club(club uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.blogdex_post_audience_visible(club) and exists (
    select 1 from public.blogdex_posts where id = club and entry_type = 'club' and approved_at is not null and removed_at is null)
$$;
create or replace function public.blogdex_event_visible(event_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.blogdex_post_audience_visible(event_id) and exists (
    select 1 from public.blogdex_posts p where p.id = event_id and p.entry_type = 'event' and p.removed_at is null)
$$;
create or replace function public.blogdex_campus_rsvp_count(event_id uuid)
returns bigint language sql stable security definer set search_path = '' as $$
  select count(*) from public.blogdex_rsvps r join public.blogdex_memberships m on m.user_id = r.user_id
    where r.event_id = $1 and public.blogdex_event_visible($1) and r.going
      and m.university_id = public.blogdex_current_campus() and public.blogdex_member_visible(m.user_id)
$$;

create or replace function public.blogdex_set_rsvp(event uuid, going_value boolean default null, reminder_value boolean default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.blogdex_event_visible(event) then raise exception 'Event unavailable'; end if;
  insert into public.blogdex_rsvps as r (event_id,user_id,going,reminder)
    values (event,auth.uid(),coalesce(going_value,false),coalesce(reminder_value,false))
    on conflict (event_id,user_id) do update
      set going = coalesce(going_value,r.going), reminder = coalesce(reminder_value,r.reminder);
end $$;
create or replace function public.blogdex_set_club_follow(club uuid, follow boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if follow is null or not public.blogdex_can_follow_club(club) then raise exception 'Club unavailable'; end if;
  insert into public.blogdex_club_follows (club_id,user_id,following) values (club,auth.uid(),follow)
    on conflict (club_id,user_id) do update set following = excluded.following;
end $$;

alter table public.blogdex_rsvps enable row level security;
alter table public.blogdex_club_follows enable row level security;
alter table public.blogdex_promotions enable row level security;
revoke all on public.blogdex_rsvps, public.blogdex_club_follows, public.blogdex_promotions from public, anon, authenticated;
grant select, insert on public.blogdex_rsvps, public.blogdex_club_follows to authenticated;
grant update (going,reminder) on public.blogdex_rsvps to authenticated;
grant update (following) on public.blogdex_club_follows to authenticated;
grant select on public.blogdex_promotions to authenticated;
drop policy if exists campus_rsvp_own on public.blogdex_rsvps;
create policy campus_rsvp_own on public.blogdex_rsvps for all to authenticated
  using (user_id = auth.uid() and public.blogdex_event_visible(event_id))
  with check (user_id = auth.uid() and public.blogdex_event_visible(event_id));
drop policy if exists campus_club_follow_own on public.blogdex_club_follows;
create policy campus_club_follow_own on public.blogdex_club_follows for all to authenticated
  using (user_id = auth.uid() and public.blogdex_can_follow_club(club_id))
  with check (user_id = auth.uid() and public.blogdex_can_follow_club(club_id));
drop policy if exists campus_promotions_read on public.blogdex_promotions;
create policy campus_promotions_read on public.blogdex_promotions for select to authenticated using (
  public.blogdex_campus_post_visible(post_id) and (public.blogdex_can_moderate_campus(university_id)
    or (university_id = public.blogdex_current_campus() and status = 'approved')
    or exists (select 1 from public.blogdex_posts p where p.id = post_id and p.author_id = auth.uid()))
);

create or replace function public.blogdex_request_promotion(target_post uuid, receiving_campus uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.blogdex_campus_official(auth.uid()) and not public.blogdex_is_admin() then
    raise exception 'Approved organiser access required' using errcode = '42501';
  end if;
  insert into public.blogdex_promotions (post_id, university_id)
    select p.id, receiving_campus from public.blogdex_posts p
    where p.id = target_post and p.author_id = auth.uid() and p.audience = 'all' and p.university_id <> receiving_campus
      and p.removed_at is null and not p.draft and p.entry_type in ('post','event','club_announcement')
      and public.blogdex_campus_post_visible(p.id)
    on conflict do nothing;
  if not found then raise exception 'Promotion already requested or the post is unavailable'; end if;
end $$;
create or replace function public.blogdex_review_promotion(target_post uuid, receiving_campus uuid, approve boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.blogdex_promotions r set status = case when approve then 'approved' else 'declined' end
    from public.blogdex_posts p where r.post_id = p.id and r.post_id = target_post and r.university_id = receiving_campus
    and approve is not null and public.blogdex_can_moderate_campus(receiving_campus)
    and (not approve or (public.blogdex_campus_role() = 'moderator' and public.blogdex_current_campus() = receiving_campus
      and r.status = 'pending' and p.removed_at is null and p.audience = 'all' and not p.draft));
  if not found then raise exception 'Promotion unavailable for review' using errcode = '42501'; end if;
end $$;

-- Preserve the established feed columns and append structured content fields.
drop view if exists public.blogdex_feed;
create view public.blogdex_feed with (security_invoker = true) as
select p.id, p.author_id, p.body, p.created_at, p.updated_at, p.removed_at, a.username, a.display_name,
  (select count(*) from public.blogdex_likes l where l.post_id = p.id) as like_count,
  (select count(*) from public.blogdex_comments c where c.post_id = p.id) as comment_count,
  exists(select 1 from public.blogdex_likes l where l.post_id = p.id and l.user_id = auth.uid()) as liked,
  exists(select 1 from public.blogdex_bookmarks b where b.post_id = p.id and b.user_id = auth.uid()) as bookmarked,
  to_tsvector('simple', p.title || ' ' || p.body || ' ' || a.username || ' ' || a.display_name) as search_document,
  p.image_path, a.avatar_path, p.university_id, p.audience, public.blogdex_campus_official(p.author_id) as official,
  p.entry_type, p.title, p.details, p.club_id, p.draft, p.approved_at,
  (p.audience = 'all' and exists (select 1 from public.blogdex_promotions r where r.post_id = p.id
    and r.university_id = public.blogdex_current_campus() and r.status = 'approved')) as promoted,
  exists (select 1 from public.blogdex_club_follows f where f.club_id = p.club_id and f.user_id = auth.uid() and f.following) as followed_club,
  case when p.entry_type = 'gig' and p.details->>'pay' ~ '^[0-9]{1,8}(\.[0-9]{1,2})?$' then (p.details->>'pay')::numeric end as gig_pay
from public.blogdex_posts p join public.blogdex_profiles a on a.id = p.author_id
where p.removed_at is null and not a.is_suspended and public.blogdex_member_visible(a.id);
grant select on public.blogdex_feed to authenticated;

create or replace view public.blogdex_trending with (security_invoker = true) as
select lower(tag[1]) as tag, count(distinct p.id) as post_count
from public.blogdex_posts p join public.blogdex_profiles a on a.id = p.author_id,
  lateral regexp_matches(p.body, '#([A-Za-z][A-Za-z0-9_]{1,39})', 'g') as tag
where p.removed_at is null and not p.draft and not a.is_suspended and p.created_at > now() - interval '7 days'
group by lower(tag[1]) order by post_count desc, tag;

revoke all on function public.blogdex_validate_structured_post(), public.blogdex_post_audience_visible(uuid),
  public.blogdex_parent_visible(uuid), public.blogdex_approve_club(uuid),
  public.blogdex_event_visible(uuid), public.blogdex_campus_rsvp_count(uuid), public.blogdex_can_follow_club(uuid),
  public.blogdex_request_promotion(uuid,uuid), public.blogdex_review_promotion(uuid,uuid,boolean),
  public.blogdex_set_rsvp(uuid,boolean,boolean), public.blogdex_set_club_follow(uuid,boolean) from public, anon, authenticated;
grant execute on function public.blogdex_approve_club(uuid), public.blogdex_campus_rsvp_count(uuid), public.blogdex_event_visible(uuid),
  public.blogdex_can_follow_club(uuid), public.blogdex_request_promotion(uuid,uuid), public.blogdex_review_promotion(uuid,uuid,boolean),
  public.blogdex_set_rsvp(uuid,boolean,boolean), public.blogdex_set_club_follow(uuid,boolean) to authenticated;
notify pgrst, 'reload schema';
commit;
