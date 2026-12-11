-- Run after schema.sql. Safe to run again.
begin;
do $$
begin
  if to_regclass('public.blogdex_memberships') is not null then
    raise exception 'Campus Connect is installed. Use the campus migration files in README order.';
  end if;
end $$;

create table if not exists public.blogdex_dm_keys (
  user_id uuid primary key references public.blogdex_profiles(id) on delete cascade,
  public_key text not null check (public_key ~ '^04[0-9a-f]{128}$'),
  recovery_iv text not null check (recovery_iv ~ '^[0-9a-f]{24}$'),
  recovery_ciphertext text not null check (char_length(recovery_ciphertext) between 64 and 1024
    and char_length(recovery_ciphertext) % 2 = 0 and recovery_ciphertext !~ '[^0-9a-f]')
);

create table if not exists public.blogdex_dm_blocks (
  blocker_id uuid references public.blogdex_profiles(id) on delete cascade,
  blocked_id uuid references public.blogdex_profiles(id) on delete cascade,
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create index if not exists blogdex_dm_blocks_blocked on public.blogdex_dm_blocks(blocked_id);

create table if not exists public.blogdex_messages (
  id uuid primary key,
  sender_id uuid not null references public.blogdex_dm_keys(user_id) on delete cascade,
  recipient_id uuid not null references public.blogdex_dm_keys(user_id) on delete cascade,
  iv text not null check (iv ~ '^[0-9a-f]{24}$'),
  ciphertext text not null check (char_length(ciphertext) between 34 and 12032
    and char_length(ciphertext) % 2 = 0 and ciphertext !~ '[^0-9a-f]'),
  created_at timestamptz not null default clock_timestamp(),
  check (sender_id <> recipient_id)
);
create index if not exists blogdex_messages_sender_date on public.blogdex_messages(sender_id, created_at desc, id desc);
create index if not exists blogdex_messages_recipient_date on public.blogdex_messages(recipient_id, created_at desc, id desc);
create index if not exists blogdex_messages_pair_date on public.blogdex_messages(sender_id, recipient_id, created_at desc, id desc);

alter table public.blogdex_messages add column if not exists deleted_at timestamptz;
alter table public.blogdex_messages alter column iv drop not null, alter column ciphertext drop not null;
alter table public.blogdex_messages drop constraint if exists blogdex_message_payload;
alter table public.blogdex_messages drop constraint if exists blogdex_messages_ciphertext_check;
alter table public.blogdex_messages add constraint blogdex_messages_ciphertext_check
  check (char_length(ciphertext) between 34 and 12400
    and char_length(ciphertext) % 2 = 0 and ciphertext !~ '[^0-9a-f]');
alter table public.blogdex_messages add constraint blogdex_message_payload check (
  (deleted_at is null and iv is not null and ciphertext is not null)
  or (deleted_at is not null and iv is null and ciphertext is null)
);

create table if not exists public.blogdex_dm_reads (
  reader_id uuid references public.blogdex_dm_keys(user_id) on delete cascade,
  peer_id uuid references public.blogdex_dm_keys(user_id) on delete cascade,
  through_at timestamptz not null,
  through_id uuid not null,
  primary key (reader_id, peer_id)
);
create index if not exists blogdex_dm_reads_peer on public.blogdex_dm_reads(peer_id);
alter table public.blogdex_dm_reads add column if not exists cleared_at timestamptz;
alter table public.blogdex_dm_reads add column if not exists cleared_id uuid;

create table if not exists public.blogdex_dm_hidden (
  user_id uuid references public.blogdex_dm_keys(user_id) on delete cascade,
  message_id uuid references public.blogdex_messages(id) on delete cascade,
  primary key (user_id, message_id)
);
create index if not exists blogdex_dm_hidden_message on public.blogdex_dm_hidden(message_id);

create table if not exists public.blogdex_dm_reports (
  message_id uuid primary key references public.blogdex_messages(id) on delete cascade,
  reporter_id uuid not null references public.blogdex_profiles(id) on delete cascade,
  sender_id uuid not null references public.blogdex_profiles(id) on delete cascade,
  reason text not null check (char_length(btrim(reason)) between 5 and 500),
  status text not null default 'open' check (status in ('open', 'resolved', 'dismissed')),
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists blogdex_dm_reports_reporter_date on public.blogdex_dm_reports(reporter_id, created_at desc);
create index if not exists blogdex_dm_reports_status_date on public.blogdex_dm_reports(status, created_at desc);

alter table public.blogdex_dm_keys enable row level security;
alter table public.blogdex_dm_blocks enable row level security;
alter table public.blogdex_messages enable row level security;
alter table public.blogdex_dm_reads enable row level security;
alter table public.blogdex_dm_hidden enable row level security;
alter table public.blogdex_dm_reports enable row level security;

revoke all on public.blogdex_dm_keys, public.blogdex_dm_blocks, public.blogdex_messages, public.blogdex_dm_reads, public.blogdex_dm_reports
  from public, anon, authenticated;
grant select on public.blogdex_dm_keys, public.blogdex_dm_blocks, public.blogdex_messages, public.blogdex_dm_reads, public.blogdex_dm_reports to authenticated;
grant update (status) on public.blogdex_dm_reports to authenticated;
revoke all on public.blogdex_dm_hidden from public, anon, authenticated;
grant select on public.blogdex_dm_hidden to authenticated;

drop policy if exists dm_hidden_owner on public.blogdex_dm_hidden;
create policy dm_hidden_owner on public.blogdex_dm_hidden for select to authenticated
  using (user_id = (select auth.uid()) and (select public.blogdex_is_active()));

drop policy if exists dm_key_owner on public.blogdex_dm_keys;
create policy dm_key_owner on public.blogdex_dm_keys for select to authenticated
  using (user_id = (select auth.uid()) and (select public.blogdex_is_active()));
drop policy if exists dm_block_owner on public.blogdex_dm_blocks;
create policy dm_block_owner on public.blogdex_dm_blocks for select to authenticated
  using (blocker_id = (select auth.uid()) and (select public.blogdex_is_active()));
drop policy if exists dm_participant on public.blogdex_messages;
create policy dm_participant on public.blogdex_messages for select to authenticated
  using ((sender_id = (select auth.uid()) or recipient_id = (select auth.uid())) and (select public.blogdex_is_active())
    and not exists (select 1 from public.blogdex_dm_reads r where r.reader_id = (select auth.uid())
      and r.peer_id = case when sender_id = (select auth.uid()) then recipient_id else sender_id end
      and (created_at, id) <= (r.cleared_at, r.cleared_id))
    and not exists (select 1 from public.blogdex_dm_hidden h where h.user_id = (select auth.uid()) and h.message_id = id));
drop policy if exists dm_read_owner on public.blogdex_dm_reads;
create policy dm_read_owner on public.blogdex_dm_reads for select to authenticated
  using (reader_id = (select auth.uid()) and (select public.blogdex_is_active()));
drop policy if exists dm_report_read on public.blogdex_dm_reports;
create policy dm_report_read on public.blogdex_dm_reports for select to authenticated
  using ((reporter_id = (select auth.uid()) or (select public.blogdex_is_admin())) and (select public.blogdex_is_active()));
drop policy if exists dm_report_update on public.blogdex_dm_reports;
create policy dm_report_update on public.blogdex_dm_reports for update to authenticated
  using ((select public.blogdex_is_admin()) and (select public.blogdex_is_active()))
  with check ((select public.blogdex_is_admin()) and (select public.blogdex_is_active()));

create or replace function public.blogdex_register_dm_key(key_hex text, backup_iv text, backup_ciphertext text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.blogdex_is_active() then raise exception 'Messaging is unavailable for this account.'; end if;
  insert into public.blogdex_dm_keys (user_id, public_key, recovery_iv, recovery_ciphertext)
    values (auth.uid(), key_hex, backup_iv, backup_ciphertext) on conflict (user_id) do nothing;
  if not exists (select 1 from public.blogdex_dm_keys where user_id = auth.uid() and public_key = key_hex
    and recovery_iv = backup_iv and recovery_ciphertext = backup_ciphertext) then
    raise exception 'A messaging key already exists. Use its recovery code to restore access.';
  end if;
end;
$$;

create or replace function public.blogdex_can_send_dm(target_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.blogdex_is_active() and exists (
    select 1 from public.blogdex_follows f
    join public.blogdex_profiles p on p.id = f.following_id
    where f.follower_id = auth.uid() and f.following_id = target_id and not p.is_suspended
  ) and not exists (
    select 1 from public.blogdex_dm_blocks b
    where (b.blocker_id = auth.uid() and b.blocked_id = target_id)
       or (b.blocked_id = auth.uid() and b.blocker_id = target_id)
  );
$$;

create or replace function public.blogdex_dm_state(target_id uuid)
returns table (public_key text, can_send boolean, blocked boolean)
language sql stable security definer set search_path = '' as $$
  select (select k.public_key from public.blogdex_dm_keys k where k.user_id = target_id
    and (allowed.can_send or exists (
      select 1 from public.blogdex_messages m
      where (m.sender_id = auth.uid() and m.recipient_id = target_id)
         or (m.recipient_id = auth.uid() and m.sender_id = target_id)
    ))), allowed.can_send,
    exists (select 1 from public.blogdex_dm_blocks b where b.blocker_id = auth.uid() and b.blocked_id = target_id)
  from (select public.blogdex_can_send_dm(target_id) as can_send) allowed
  where public.blogdex_is_active();
$$;

create or replace function public.blogdex_send_dm(message_id uuid, target_id uuid, message_iv text, message_ciphertext text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if not public.blogdex_is_active() then raise exception 'Messaging is unavailable for this account.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(7350, pg_catalog.hashtext(me::text));
  if exists (select 1 from public.blogdex_messages where id = message_id and sender_id = me
    and recipient_id = target_id and iv = message_iv and ciphertext = message_ciphertext) then
    return;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(7351, pg_catalog.hashtext(least(me, target_id)::text || greatest(me, target_id)::text));
  if not public.blogdex_can_send_dm(target_id) then raise exception 'You cannot message this account.'; end if;
  if not exists (select 1 from public.blogdex_dm_keys where user_id = me)
    or not exists (select 1 from public.blogdex_dm_keys where user_id = target_id) then
    raise exception 'Both accounts must enable encrypted messaging first.';
  end if;
  if (select count(*) from public.blogdex_messages where sender_id = me
    and created_at > clock_timestamp() - interval '1 minute') >= 15 then
    raise exception 'You are sending messages too quickly. Try again in a minute.';
  end if;
  insert into public.blogdex_messages (id, sender_id, recipient_id, iv, ciphertext)
    values (message_id, me, target_id, message_iv, message_ciphertext);
end;
$$;

create or replace function public.blogdex_set_dm_block(target_id uuid, blocked boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if not public.blogdex_is_active() or target_id is null or target_id = me or blocked is null then
    raise exception 'Messaging is unavailable for this account.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(7351, pg_catalog.hashtext(least(me, target_id)::text || greatest(me, target_id)::text));
  if blocked then
    insert into public.blogdex_dm_blocks (blocker_id, blocked_id) values (me, target_id) on conflict do nothing;
  else
    delete from public.blogdex_dm_blocks where blocker_id = me and blocked_id = target_id;
  end if;
end;
$$;

create or replace function public.blogdex_read_dms(target_id uuid, through_id uuid)
returns void language sql security definer set search_path = '' as $$
  insert into public.blogdex_dm_reads as r (reader_id, peer_id, through_at, through_id)
    select m.recipient_id, m.sender_id, m.created_at, m.id
    from public.blogdex_messages m where public.blogdex_is_active() and m.id = $2
      and m.recipient_id = auth.uid() and m.sender_id = target_id
  on conflict (reader_id, peer_id) do update set through_at = excluded.through_at, through_id = excluded.through_id
    where (r.through_at, r.through_id) < (excluded.through_at, excluded.through_id);
$$;

create or replace function public.blogdex_delete_dms(target_messages uuid[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.blogdex_is_active() or coalesce(cardinality(target_messages), 0) not between 1 and 15 or exists (
    select 1 from unnest(target_messages) chosen(id) where not exists (
      select 1 from public.blogdex_messages m where m.id = chosen.id and m.sender_id = auth.uid()
    )
  ) then raise exception 'This message is unavailable for deletion.'; end if;
  update public.blogdex_messages set deleted_at = clock_timestamp(), iv = null, ciphertext = null
    where id = any(target_messages) and sender_id = auth.uid() and deleted_at is null;
end;
$$;

create or replace function public.blogdex_clear_dms(target_id uuid)
returns void language sql security definer set search_path = '' as $$
  insert into public.blogdex_dm_reads as r (reader_id, peer_id, through_at, through_id, cleared_at, cleared_id)
    select auth.uid(), target_id, m.created_at, m.id, m.created_at, m.id
    from public.blogdex_messages m where public.blogdex_is_active() and (
      (m.sender_id = auth.uid() and m.recipient_id = target_id) or
      (m.recipient_id = auth.uid() and m.sender_id = target_id)
    )
    order by m.created_at desc, m.id desc limit 1
  on conflict (reader_id, peer_id) do update set cleared_at = excluded.cleared_at, cleared_id = excluded.cleared_id
    where r.cleared_at is null or (r.cleared_at, r.cleared_id) < (excluded.cleared_at, excluded.cleared_id);
$$;

create or replace function public.blogdex_hide_dms(target_messages uuid[])
returns void language sql security definer set search_path = '' as $$
  insert into public.blogdex_dm_hidden (user_id, message_id)
    select auth.uid(), m.id from public.blogdex_messages m
    where public.blogdex_is_active() and cardinality(target_messages) between 1 and 15
      and m.id = any(target_messages) and (m.sender_id = auth.uid() or m.recipient_id = auth.uid())
  on conflict do nothing;
$$;

create or replace function public.blogdex_forward_dms(target_id uuid, encrypted_messages jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  item jsonb;
begin
  if coalesce(jsonb_typeof(encrypted_messages), '') <> 'array' or jsonb_array_length(encrypted_messages) not between 1 and 15 then
    raise exception 'Select between 1 and 15 messages.';
  end if;
  for item in select value from jsonb_array_elements(encrypted_messages) loop
    perform public.blogdex_send_dm((item->>'id')::uuid, target_id, item->>'iv', item->>'ciphertext');
  end loop;
end;
$$;

create or replace function public.blogdex_dm_unread()
returns bigint language sql stable set search_path = '' as $$
  select count(*) from public.blogdex_messages m
    left join public.blogdex_dm_reads r on r.reader_id = m.recipient_id and r.peer_id = m.sender_id
    where m.recipient_id = (select auth.uid()) and m.deleted_at is null
      and (r.reader_id is null or (m.created_at, m.id) > (r.through_at, r.through_id));
$$;

create or replace function public.blogdex_report_dm(target_message uuid, report_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  reported_sender uuid;
begin
  if not public.blogdex_is_active() then raise exception 'Messaging is unavailable for this account.'; end if;
  select sender_id into reported_sender from public.blogdex_messages
    where id = target_message and recipient_id = me;
  if not found then raise exception 'This message is unavailable for reporting.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(7352, pg_catalog.hashtext(me::text));
  if exists (select 1 from public.blogdex_dm_reports where message_id = target_message) then return; end if;
  if (select count(*) from public.blogdex_dm_reports where reporter_id = me
    and created_at > clock_timestamp() - interval '1 hour') >= 10 then
    raise exception 'Report limit reached. Try again later.';
  end if;
  insert into public.blogdex_dm_reports (message_id, reporter_id, sender_id, reason)
    values (target_message, me, reported_sender, report_reason);
end;
$$;

create or replace function public.blogdex_dm_inbox()
returns table (person_id uuid, username text, display_name text, last_at timestamptz, unread_count bigint)
language sql stable set search_path = '' as $$
  select latest.peer, p.username, coalesce(p.display_name, 'Unavailable account'), latest.last_at, latest.unread_count
  from (
    select peer, max(sent_at) as last_at, count(*) filter (where unread) as unread_count
    from (
      select m.recipient_id as peer, m.created_at as sent_at, false as unread
        from public.blogdex_messages m where m.sender_id = (select auth.uid())
      union all
      select m.sender_id, m.created_at, m.deleted_at is null and
        (r.reader_id is null or (m.created_at, m.id) > (r.through_at, r.through_id))
        from public.blogdex_messages m
        left join public.blogdex_dm_reads r on r.reader_id = m.recipient_id and r.peer_id = m.sender_id
        where m.recipient_id = (select auth.uid())
    ) relevant group by peer
  ) latest
  left join public.blogdex_profiles p on p.id = latest.peer;
$$;

create or replace function public.blogdex_dm_people(search_term text, following_only boolean)
returns table (person_id uuid, username text, display_name text)
language sql stable set search_path = '' as $$
  select p.id, p.username, p.display_name
  from public.blogdex_profiles p
  where p.id <> (select auth.uid()) and not p.is_suspended and (select public.blogdex_is_active())
    and (not following_only or exists (
      select 1 from public.blogdex_follows f where f.follower_id = (select auth.uid()) and f.following_id = p.id
    ))
    and (search_term = '' or (
      char_length(search_term) between 2 and 50 and (
        strpos(p.username, lower(search_term)) > 0 or strpos(lower(p.display_name), lower(search_term)) > 0
      )
    ));
$$;

revoke all on function public.blogdex_can_send_dm(uuid) from public, anon, authenticated;
revoke all on function public.blogdex_register_dm_key(text, text, text), public.blogdex_dm_state(uuid),
  public.blogdex_send_dm(uuid, uuid, text, text), public.blogdex_set_dm_block(uuid, boolean),
  public.blogdex_read_dms(uuid, uuid), public.blogdex_report_dm(uuid, text), public.blogdex_delete_dms(uuid[]),
  public.blogdex_clear_dms(uuid), public.blogdex_hide_dms(uuid[]), public.blogdex_forward_dms(uuid, jsonb),
  public.blogdex_dm_inbox(), public.blogdex_dm_unread(), public.blogdex_dm_people(text, boolean) from public, anon, authenticated;
grant execute on function public.blogdex_register_dm_key(text, text, text), public.blogdex_dm_state(uuid),
  public.blogdex_send_dm(uuid, uuid, text, text), public.blogdex_set_dm_block(uuid, boolean),
  public.blogdex_read_dms(uuid, uuid), public.blogdex_report_dm(uuid, text), public.blogdex_delete_dms(uuid[]),
  public.blogdex_clear_dms(uuid), public.blogdex_hide_dms(uuid[]), public.blogdex_forward_dms(uuid, jsonb),
  public.blogdex_dm_inbox(), public.blogdex_dm_unread(), public.blogdex_dm_people(text, boolean) to authenticated;

do $$
declare
  dm_table text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach dm_table in array array['blogdex_messages', 'blogdex_dm_reads', 'blogdex_dm_hidden'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime'
        and schemaname = 'public' and tablename = dm_table) then
        execute format('alter publication supabase_realtime add table public.%I', dm_table);
      end if;
    end loop;
  end if;
end;
$$;

commit;
