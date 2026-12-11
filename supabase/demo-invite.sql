-- Optional. Run only in a local or test project, after the campus migrations.
-- Each run creates a shareable coupon. Copy demo_invite_code from the result.
with campus as (
  insert into public.blogdex_universities (name) values ('Demo University')
  on conflict (name) do update set name = excluded.name
  returning id, name
), invite as (
  select id, name, replace(gen_random_uuid()::text, '-', '') as code from campus
), saved as (
  insert into public.blogdex_campus_invites (code_hash, university_id, expires_at, reusable)
  select sha256(convert_to(code, 'UTF8')), id, now() + interval '7 days', true from invite
  returning university_id, expires_at
)
select invite.name as university, invite.code as demo_invite_code, saved.expires_at
from invite join saved on saved.university_id = invite.id;
