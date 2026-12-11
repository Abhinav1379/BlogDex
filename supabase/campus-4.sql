begin;
insert into public.blogdex_post_types values ('blog'),('challenge'),('submission'),('utility') on conflict do nothing;
alter table public.blogdex_posts drop constraint if exists blogdex_posts_body_check;
alter table public.blogdex_posts drop constraint if exists blogdex_campus_body_length;
alter table public.blogdex_posts add constraint blogdex_campus_body_length
  check (char_length(body) <= case when entry_type = 'blog' then 20000 when entry_type = 'submission' then 10000 else 1000 end);
create unique index if not exists blogdex_monthly_challenge on public.blogdex_posts
  ((details->>'month'),(details->>'track')) where entry_type = 'challenge' and removed_at is null;
create unique index if not exists blogdex_one_challenge_submission on public.blogdex_posts
  (author_id,(details->>'challenge_id')) where entry_type = 'submission' and removed_at is null;

create or replace function public.blogdex_challenge_visible(challenge uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.blogdex_post_audience_visible(challenge) and exists (
    select 1 from public.blogdex_posts p where p.id = challenge and p.entry_type = 'challenge' and p.removed_at is null)
$$;

create or replace function public.blogdex_parent_visible(child uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.blogdex_posts c where c.id = child and case
    when c.entry_type = 'team' then public.blogdex_event_visible((c.details->>'event_id')::uuid)
    when c.entry_type = 'club_announcement' then public.blogdex_can_follow_club(c.club_id)
    when c.entry_type = 'submission' then public.blogdex_challenge_visible((c.details->>'challenge_id')::uuid)
    else true end)
$$;

create or replace function public.blogdex_validate_campus_projects()
returns trigger language plpgsql security definer set search_path = '' as $$
declare challenge public.blogdex_posts%rowtype; month_start date; deadline timestamptz;
begin
  if new.entry_type = 'challenge' then
    if not public.blogdex_is_admin() or new.audience <> 'all'
      or coalesce(new.details->>'track','') not in ('writing','coding')
      or coalesce(new.details->>'month','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
      or new.details->>'deadline' is null then raise exception 'Set a track, month, deadline and all-university audience'; end if;
    month_start := ((new.details->>'month') || '-01')::date;
    deadline := (new.details->>'deadline')::timestamptz;
    if (deadline at time zone 'UTC')::date < month_start or (deadline at time zone 'UTC')::date >= month_start + interval '1 month' then
      raise exception 'The deadline must fall within the challenge month (UTC)';
    end if;
    if tg_op = 'UPDATE' and (new.details->>'track',new.details->>'month') is distinct from (old.details->>'track',old.details->>'month')
      then raise exception 'The challenge track and month cannot change'; end if;
    if tg_op = 'UPDATE' and now() >= (old.details->>'deadline')::timestamptz
      and new.details->>'deadline' is distinct from old.details->>'deadline' then raise exception 'A closed challenge cannot be reopened'; end if;
  elsif new.entry_type = 'submission' then
    if new.audience <> 'all' or (tg_op = 'UPDATE' and new.details->>'challenge_id' is distinct from old.details->>'challenge_id')
      then raise exception 'Challenge submissions stay linked to their challenge and are visible across universities'; end if;
    select * into challenge from public.blogdex_posts where id = (new.details->>'challenge_id')::uuid;
    if not found or not public.blogdex_challenge_visible(challenge.id)
      or now() >= (challenge.details->>'deadline')::timestamptz then raise exception 'Submissions are closed'; end if;
  elsif new.entry_type = 'utility' then
    if new.audience <> 'campus' or coalesce(new.details->>'category','') not in ('lost_found','notes','senior_qa','book_resale') then
      raise exception 'Choose a campus utility category and the campus audience';
    end if;
    if coalesce(new.details->>'resource_url','') <> '' and
      (new.details->>'resource_url' !~ '^https://[^[:space:]]+$' or char_length(new.details->>'resource_url') > 508) then
      raise exception 'Use an HTTPS resource link';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists blogdex_validate_campus_projects on public.blogdex_posts;
create trigger blogdex_validate_campus_projects before insert or update of title,body,details,audience on public.blogdex_posts
  for each row execute function public.blogdex_validate_campus_projects();

create table if not exists public.blogdex_challenge_scores (
  submission_id uuid primary key references public.blogdex_posts on delete cascade,
  scorer_id uuid not null references public.blogdex_profiles,
  score smallint not null check (score between 0 and 100),
  scored_at timestamptz not null default now()
);
alter table public.blogdex_challenge_scores enable row level security;
revoke all on public.blogdex_challenge_scores from public, anon, authenticated;
grant select on public.blogdex_challenge_scores to authenticated;
drop policy if exists campus_score_read on public.blogdex_challenge_scores;
create policy campus_score_read on public.blogdex_challenge_scores for select to authenticated
  using (public.blogdex_campus_post_visible(submission_id));

create or replace function public.blogdex_score_submission(target_submission uuid, points smallint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.blogdex_challenge_scores (submission_id,scorer_id,score)
    select s.id,auth.uid(),points from public.blogdex_posts s join public.blogdex_posts c on c.id = (s.details->>'challenge_id')::uuid
    where s.id = target_submission and s.entry_type = 'submission' and s.author_id <> auth.uid()
      and s.removed_at is null and public.blogdex_challenge_visible(c.id)
      and public.blogdex_can_moderate_campus(s.university_id) and now() >= (c.details->>'deadline')::timestamptz
    on conflict (submission_id) do update set scorer_id = excluded.scorer_id, score = excluded.score, scored_at = now();
  if not found then raise exception 'Scoring unavailable for this submission' using errcode = '42501'; end if;
end $$;

create or replace function public.blogdex_challenge_leaderboard(challenge uuid)
returns table (university text, points bigint, submissions bigint)
language sql stable set search_path = '' as $$
  select u.name, sum(s.score), count(*) from public.blogdex_challenge_scores s
    join public.blogdex_posts p on p.id = s.submission_id
    join public.blogdex_universities u on u.id = p.university_id
  where public.blogdex_challenge_visible(challenge) and p.entry_type = 'submission'
    and p.removed_at is null and p.details->>'challenge_id' = challenge::text
  group by u.id,u.name order by sum(s.score) desc, u.name
$$;

create or replace function public.blogdex_month_leaderboard(challenge_month text)
returns table (university text, points bigint, submissions bigint)
language sql stable set search_path = '' as $$
  select u.name, sum(s.score), count(*) from public.blogdex_challenge_scores s
    join public.blogdex_posts p on p.id = s.submission_id and p.entry_type = 'submission'
    join public.blogdex_posts c on c.id = (p.details->>'challenge_id')::uuid and c.entry_type = 'challenge'
    join public.blogdex_universities u on u.id = p.university_id
  where p.removed_at is null and c.removed_at is null and c.details->>'month' = challenge_month
  group by u.id,u.name order by sum(s.score) desc, u.name
$$;

create table if not exists public.blogdex_checkin_codes (
  event_id uuid primary key references public.blogdex_posts on delete cascade,
  code_hash bytea not null unique,
  expires_at timestamptz not null
);
create table if not exists public.blogdex_attendance (
  event_id uuid references public.blogdex_posts on delete cascade,
  user_id uuid references public.blogdex_profiles on delete cascade,
  certificate_id uuid not null default gen_random_uuid() unique,
  checked_in_at timestamptz not null default now(),
  primary key (event_id,user_id)
);
alter table public.blogdex_checkin_codes enable row level security;
alter table public.blogdex_attendance enable row level security;
revoke all on public.blogdex_checkin_codes, public.blogdex_attendance from public, anon, authenticated;
grant select on public.blogdex_attendance to authenticated;
drop policy if exists campus_attendance_own on public.blogdex_attendance;
create policy campus_attendance_own on public.blogdex_attendance for select to authenticated
  using (user_id = auth.uid() and public.blogdex_event_visible(event_id));

create or replace function public.blogdex_issue_checkin(event uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare code text := upper(left(replace(gen_random_uuid()::text,'-',''),24));
begin
  insert into public.blogdex_checkin_codes (event_id,code_hash,expires_at)
    select p.id,sha256(convert_to(code,'UTF8')),now() + interval '10 minutes'
    from public.blogdex_posts p where p.id = event and p.entry_type = 'event' and public.blogdex_event_visible(p.id)
      and (p.author_id = auth.uid() or public.blogdex_can_moderate_campus(p.university_id))
      and now() between (p.details->>'starts_at')::timestamptz - interval '1 hour'
        and (p.details->>'starts_at')::timestamptz + interval '12 hours'
    on conflict (event_id) do update set code_hash = excluded.code_hash, expires_at = excluded.expires_at;
  if not found then raise exception 'Check-in opens one hour before the event and closes twelve hours after it starts'; end if;
  return code;
end $$;

create or replace function public.blogdex_check_in(event uuid, provided_code text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare receipt uuid;
begin
  if not public.blogdex_event_visible(event) then raise exception 'Event unavailable'; end if;
  select certificate_id into receipt from public.blogdex_attendance where event_id = event and user_id = auth.uid();
  if receipt is not null then return receipt; end if;
  if not exists (select 1 from public.blogdex_checkin_codes c where c.event_id = event and c.expires_at > now()
    and c.code_hash = sha256(convert_to(upper(btrim(provided_code)),'UTF8'))) then
    raise exception 'Check-in code is invalid or expired';
  end if;
  insert into public.blogdex_attendance as a (event_id,user_id) values (event,auth.uid())
    on conflict (event_id,user_id) do update set user_id = excluded.user_id returning a.certificate_id into receipt;
  return receipt;
end $$;

revoke all on function public.blogdex_validate_campus_projects(), public.blogdex_challenge_visible(uuid), public.blogdex_month_leaderboard(text),
  public.blogdex_score_submission(uuid,smallint), public.blogdex_challenge_leaderboard(uuid), public.blogdex_issue_checkin(uuid),
  public.blogdex_check_in(uuid,text) from public, anon, authenticated;
grant execute on function public.blogdex_challenge_visible(uuid), public.blogdex_month_leaderboard(text), public.blogdex_score_submission(uuid,smallint),
  public.blogdex_challenge_leaderboard(uuid), public.blogdex_issue_checkin(uuid), public.blogdex_check_in(uuid,text) to authenticated;
notify pgrst, 'reload schema';
commit;
