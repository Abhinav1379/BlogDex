begin;
insert into public.blogdex_post_types values ('gig'),('team') on conflict do nothing;

alter table public.blogdex_profiles add column if not exists branch text not null default '' check (char_length(branch) <= 80);
alter table public.blogdex_profiles add column if not exists study_year text not null default '' check (char_length(study_year) <= 40);
alter table public.blogdex_profiles add column if not exists skills text not null default '' check (char_length(skills) <= 300);
alter table public.blogdex_profiles add column if not exists projects text not null default '' check (char_length(projects) <= 500);
alter table public.blogdex_profiles add column if not exists open_to_collaborate boolean not null default false;
grant update (branch,study_year,skills,projects,open_to_collaborate) on public.blogdex_profiles to authenticated;
create or replace view public.blogdex_people with (security_invoker = true) as
select a.id, a.username, a.display_name, a.bio, a.location, a.website, a.is_suspended, a.created_at,
  (select count(*) from public.blogdex_posts p where p.author_id = a.id and p.removed_at is null and not p.draft) as post_count,
  (select count(*) from public.blogdex_follows f where f.following_id = a.id) as follower_count,
  (select count(*) from public.blogdex_follows f where f.follower_id = a.id) as following_count,
  to_tsvector('simple', a.username || ' ' || a.display_name || ' ' || a.bio || ' ' || a.skills || ' ' || a.branch) as search_document,
  a.avatar_path, a.branch, a.study_year, a.skills, a.projects, a.open_to_collaborate, public.blogdex_member_university(a.id) as university_name
from public.blogdex_profiles a;

create or replace function public.blogdex_validate_opportunity()
returns trigger language plpgsql security definer set search_path = '' as $$
declare event public.blogdex_posts%rowtype;
begin
  if new.entry_type in ('gig','team') and coalesce(char_length(btrim(new.details->>'skills')),0) not between 1 and 300 then
    raise exception 'List the skills needed';
  end if;
  if new.entry_type = 'gig' then
    if coalesce(new.details->>'work_mode','') not in ('remote','on_campus')
      or coalesce(new.details->>'pay','') !~ '^[0-9]{1,8}(\.[0-9]{1,2})?$'
      or coalesce(new.details->>'currency','') !~ '^[A-Z]{3}$'
      or new.details->'no_fee' is distinct from 'true'::jsonb then
      raise exception 'Choose a work mode and pay, and confirm the application is free';
    end if;
    if (new.title || ' ' || new.body) ~* '(pay([[:space:]]+[^[:space:]]+){0,3}[[:space:]]+to[[:space:]]+apply|application[[:space:]-]+fee|registration[[:space:]-]+fee|upfront[[:space:]-]+(fee|payment)|security[[:space:]]+deposit)' then
      raise exception 'Gigs that require applicants to pay are prohibited';
    end if;
  elsif new.entry_type = 'team' then
    if tg_op = 'UPDATE' and (new.details->>'event_id') is distinct from (old.details->>'event_id') then
      raise exception 'The team event cannot be changed';
    end if;
    select * into event from public.blogdex_posts p where id = (new.details->>'event_id')::uuid;
    if not found or not public.blogdex_event_visible(event.id)
      or (event.audience = 'campus' and (new.audience <> 'campus' or new.university_id is distinct from event.university_id)) then
      raise exception 'Choose a visible event and respect its campus audience';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists blogdex_validate_opportunity on public.blogdex_posts;
create trigger blogdex_validate_opportunity before insert or update of title,body,details,audience on public.blogdex_posts
  for each row execute function public.blogdex_validate_opportunity();
revoke all on function public.blogdex_validate_opportunity() from public, anon, authenticated;

create table if not exists public.blogdex_team_requests (
  team_id uuid references public.blogdex_posts on delete cascade,
  user_id uuid references public.blogdex_profiles on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted','declined')),
  created_at timestamptz not null default now(),
  primary key (team_id,user_id)
);
alter table public.blogdex_team_requests enable row level security;
revoke all on public.blogdex_team_requests from public, anon, authenticated;
grant select on public.blogdex_team_requests to authenticated;
drop policy if exists campus_team_requests_read on public.blogdex_team_requests;
create policy campus_team_requests_read on public.blogdex_team_requests for select to authenticated using (
  public.blogdex_campus_post_visible(team_id) and (user_id = auth.uid() or exists (
    select 1 from public.blogdex_posts p where p.id = team_id and p.author_id = auth.uid()))
);

create or replace function public.blogdex_request_team(target_team uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.blogdex_team_requests (team_id,user_id)
    select p.id,auth.uid() from public.blogdex_posts p where p.id = target_team and p.entry_type = 'team'
    and p.author_id <> auth.uid() and p.removed_at is null and public.blogdex_campus_post_visible(p.id)
    and public.blogdex_event_visible((p.details->>'event_id')::uuid)
    on conflict do nothing;
  if not found then raise exception 'Team unavailable or a request already exists'; end if;
end $$;
create or replace function public.blogdex_review_team(target_team uuid, member uuid, accept boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.blogdex_team_requests r set status = case when accept then 'accepted' else 'declined' end
    from public.blogdex_posts p where p.id = r.team_id and r.team_id = target_team and r.user_id = member
      and p.entry_type = 'team' and p.author_id = auth.uid() and p.removed_at is null and r.status = 'pending'
      and public.blogdex_campus_post_visible(p.id) and public.blogdex_event_visible((p.details->>'event_id')::uuid) and accept is not null;
  if not found then raise exception 'Team request unavailable' using errcode = '42501'; end if;
end $$;
revoke all on function public.blogdex_request_team(uuid), public.blogdex_review_team(uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function public.blogdex_request_team(uuid), public.blogdex_review_team(uuid,uuid,boolean) to authenticated;

-- Nested content inherits the parent's current visibility, even after moderation or audience changes.
do $migration$
begin
if to_regclass('public.blogdex_challenge_scores') is null then execute $definition$
create or replace function public.blogdex_parent_visible(child uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.blogdex_posts c where c.id = child and case
    when c.entry_type = 'team' then public.blogdex_event_visible((c.details->>'event_id')::uuid)
    when c.entry_type = 'club_announcement' then public.blogdex_can_follow_club(c.club_id)
    else true end)
$$;
$definition$; end if;
end $migration$;
revoke all on function public.blogdex_parent_visible(uuid) from public, anon, authenticated;
notify pgrst, 'reload schema';
commit;
