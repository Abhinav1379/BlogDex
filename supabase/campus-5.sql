begin;

alter table public.blogdex_campus_invites
  add column if not exists reusable boolean not null default false;

create table if not exists public.blogdex_coupon_redemptions (
  code_hash bytea not null references public.blogdex_campus_invites on delete cascade,
  user_id uuid not null references public.blogdex_profiles on delete cascade,
  primary key (code_hash, user_id)
);
alter table public.blogdex_coupon_redemptions enable row level security;
revoke all on public.blogdex_coupon_redemptions from public, anon, authenticated;

create or replace function public.blogdex_verify_campus(invite_code text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare member uuid := auth.uid(); campus uuid; invite_hash bytea;
begin
  if member is null then raise exception 'Sign in first'; end if;
  if public.blogdex_current_campus() is not null then return; end if;
  if invite_code is not null then
    if invite_code !~ '^[a-f0-9]{32}$' then raise exception 'Invalid or expired campus invite'; end if;
    invite_hash := sha256(convert_to(invite_code, 'UTF8'));
    update public.blogdex_campus_invites set redeemed_at = now()
      where code_hash = invite_hash and not reusable and redeemed_at is null and expires_at > now()
      returning university_id into campus;
    if campus is null then
      select university_id into campus from public.blogdex_campus_invites
        where code_hash = invite_hash and reusable and expires_at > now();
      if campus is null then raise exception 'Invalid or expired campus invite'; end if;
      insert into public.blogdex_coupon_redemptions (code_hash, user_id)
        values (invite_hash, member) on conflict do nothing;
      if not found then raise exception 'This campus coupon has already been used by your account'; end if;
    end if;
  else
    select d.university_id into campus from auth.users u join public.blogdex_university_domains d
      on d.domain = split_part(lower(u.email), '@', 2)
      where u.id = member and u.email_confirmed_at is not null and d.enabled;
    if campus is null then raise exception 'No university matches your confirmed login email'; end if;
  end if;
  perform public.blogdex_attach_membership(member, campus, case when invite_code is null then 'email' else 'invite' end);
end $$;

notify pgrst, 'reload schema';
commit;
