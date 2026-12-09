-- ===========================================================================
-- Memory Space: Supabase database setup
--
-- 1. Supabase > Authentication > Users > Add user: create YOUR owner login
--    (email + password, tick "Auto confirm").
-- 2. Replace OWNER_EMAIL below (one place, inside owner_email()) with that email.
-- 3. Supabase > SQL Editor > New query: paste this whole file and Run.
--
-- Safe to run again: it only adds what's missing and refreshes the rules and
-- functions. It never deletes memories.
-- ===========================================================================


-- ---------------------------------------------------------------------------
-- The owner (the only account that can mount/move the monument and moderate)
-- ---------------------------------------------------------------------------
create or replace function public.owner_email()
returns text language sql immutable set search_path = '' as $$
  select lower('OWNER_EMAIL');   -- <<< put your owner login email here
$$;

create or replace function public.is_owner()
returns boolean language sql stable set search_path = '' as $$
  select coalesce(lower(auth.jwt() ->> 'email'), '') = public.owner_email()
     and public.owner_email() <> lower('OWNER_EMAIL');
$$;


-- ---------------------------------------------------------------------------
-- Private settings: the salt used to scramble network addresses
-- (addresses are never stored as-is, only as a salted hash)
-- ---------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.settings (
  id   int primary key default 1 check (id = 1),
  salt text not null default encode(sha256(gen_random_uuid()::text::bytea), 'hex')
);
insert into private.settings (id) values (1) on conflict (id) do nothing;

-- Who posted each memory (private; used for strikes when a memory is rejected)
create table if not exists private.memory_posters (
  memory_id bigint primary key,
  ip_hash   text not null
);

-- Recent posts, for the 10-per-hour limit
create table if not exists private.post_log (
  id         bigint generated always as identity primary key,
  ip_hash    text not null,
  created_at timestamptz not null default now()
);
create index if not exists post_log_ip_time on private.post_log (ip_hash, created_at);

-- One report per address per memory
create table if not exists private.memory_reports (
  memory_id  bigint not null,
  ip_hash    text not null,
  reason     text,
  created_at timestamptz not null default now(),
  primary key (memory_id, ip_hash)
);

-- The caller's scrambled network address
create or replace function private.caller_hash()
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  headers json := nullif(current_setting('request.headers', true), '')::json;
  ip text;
begin
  ip := trim(split_part(coalesce(headers ->> 'x-forwarded-for', headers ->> 'x-real-ip', 'unknown'), ',', 1));
  return encode(sha256(convert_to((select salt from private.settings where id = 1) || ip, 'UTF8')), 'hex');
end;
$$;


-- ---------------------------------------------------------------------------
-- Tables the website reads
-- ---------------------------------------------------------------------------

-- The single monument
create table if not exists public.statue (
  id            int primary key default 1 check (id = 1),
  mounted       boolean not null default false,
  latitude      double precision,
  longitude     double precision,
  heading_deg   double precision not null default 0,
  heading_known boolean not null default false,
  location_hint text not null default '',
  indoor        boolean not null default false,
  updated_at    timestamptz not null default now()
);
insert into public.statue (id) values (1) on conflict (id) do nothing;

-- Memories. slot_index is given on first approval and never changes,
-- so each memory keeps its place on the monument.
create sequence if not exists public.memory_slot_seq start 0 minvalue 0;

create table if not exists public.memories (
  id               bigint generated always as identity primary key,
  slot_index       bigint unique,
  status           text not null default 'pending' check (status in ('pending', 'approved')),
  format           text not null check (format in ('typed', 'document')),
  title            text not null default '' check (char_length(title) <= 120),
  body             text not null check (char_length(body) between 1 and 2000),
  author_name      text check (author_name is null or char_length(author_name) <= 40),
  image_path       text check (image_path is null or image_path ~ '^img/[0-9a-f-]{36}\.jpg$'),
  source_file_name text check (source_file_name is null or char_length(source_file_name) <= 200),
  review_reason    text,
  report_count     int not null default 0,
  created_at       timestamptz not null default now(),
  approved_at      timestamptz
);
create index if not exists memories_status_slot on public.memories (status, slot_index);

-- Addresses with strikes (2 = always reviewed, 4 = blocked)
create table if not exists public.poster_addresses (
  ip_hash        text primary key,
  strikes        int not null default 0 check (strikes >= 0),
  last_strike_at timestamptz
);

-- Owner-editable word list (lower case)
create table if not exists public.banned_words (
  word text primary key check (char_length(word) between 2 and 60)
);


-- ---------------------------------------------------------------------------
-- Who can do what (Row Level Security)
-- ---------------------------------------------------------------------------
alter table public.statue           enable row level security;
alter table public.memories         enable row level security;
alter table public.poster_addresses enable row level security;
alter table public.banned_words     enable row level security;

grant select on public.statue to anon, authenticated;
grant update on public.statue to authenticated;
grant select on public.memories to anon, authenticated;
grant update, delete on public.memories to authenticated;
grant select, update on public.poster_addresses to authenticated;
grant select, insert, delete on public.banned_words to authenticated;

drop policy if exists "statue: everyone reads"    on public.statue;
drop policy if exists "statue: owner updates"     on public.statue;
create policy "statue: everyone reads" on public.statue for select using (true);
create policy "statue: owner updates"  on public.statue for update to authenticated
  using (public.is_owner()) with check (public.is_owner() and id = 1);

drop policy if exists "memories: everyone reads approved" on public.memories;
drop policy if exists "memories: owner reads all"         on public.memories;
drop policy if exists "memories: owner updates"           on public.memories;
drop policy if exists "memories: owner deletes"           on public.memories;
create policy "memories: everyone reads approved" on public.memories for select using (status = 'approved');
create policy "memories: owner reads all" on public.memories for select to authenticated using (public.is_owner());
create policy "memories: owner updates"   on public.memories for update to authenticated using (public.is_owner()) with check (public.is_owner());
create policy "memories: owner deletes"   on public.memories for delete to authenticated using (public.is_owner());
-- No insert policy: visitors add memories only through add_memory() below, which runs the checks.

drop policy if exists "addresses: owner reads"   on public.poster_addresses;
drop policy if exists "addresses: owner updates" on public.poster_addresses;
create policy "addresses: owner reads"   on public.poster_addresses for select to authenticated using (public.is_owner());
create policy "addresses: owner updates" on public.poster_addresses for update to authenticated using (public.is_owner()) with check (public.is_owner());

drop policy if exists "words: owner reads"   on public.banned_words;
drop policy if exists "words: owner inserts" on public.banned_words;
drop policy if exists "words: owner deletes" on public.banned_words;
create policy "words: owner reads"   on public.banned_words for select to authenticated using (public.is_owner());
create policy "words: owner inserts" on public.banned_words for insert to authenticated with check (public.is_owner());
create policy "words: owner deletes" on public.banned_words for delete to authenticated using (public.is_owner());


-- ---------------------------------------------------------------------------
-- Visitors: add a memory. Returns 'approved' or 'pending'.
-- Errors start with BLOCKED: / RATE: / TOO_LONG: (the site shows the text after it).
-- ---------------------------------------------------------------------------
create or replace function public.add_memory(
  p_format text,
  p_title text,
  p_body text,
  p_author_name text default null,
  p_image_path text default null,
  p_source_file_name text default null
) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash    text := private.caller_hash();
  v_strikes int;
  v_recent  int;
  v_text    text;
  v_reasons text[] := '{}';
  v_status  text;
  v_id      bigint;
begin
  p_title       := coalesce(trim(p_title), '');
  p_body        := coalesce(trim(p_body), '');
  p_author_name := nullif(trim(p_author_name), '');

  if p_format not in ('typed', 'document') then raise exception 'Unknown memory format.'; end if;
  if p_body = '' then raise exception 'Write something first.'; end if;
  if char_length(p_body) > 2000 then raise exception 'TOO_LONG: Please shorten your memory to 2,000 characters.'; end if;
  if char_length(p_title) > 120 then raise exception 'TOO_LONG: Please shorten the title to 120 characters.'; end if;
  if char_length(coalesce(p_author_name, '')) > 40 then raise exception 'TOO_LONG: Please shorten the name to 40 characters.'; end if;
  if p_image_path is not null and p_image_path !~ '^img/[0-9a-f-]{36}\.jpg$' then raise exception 'That photo upload didn’t work. Try again.'; end if;

  select strikes into v_strikes from public.poster_addresses where ip_hash = v_hash;
  v_strikes := coalesce(v_strikes, 0);
  if v_strikes >= 4 then raise exception 'BLOCKED: Memories from this connection can’t be added right now.'; end if;

  delete from private.post_log where created_at < now() - interval '1 day';
  select count(*) into v_recent from private.post_log where ip_hash = v_hash and created_at > now() - interval '1 hour';
  if v_recent >= 10 then raise exception 'RATE: You’ve added a lot of memories this hour. Please try again later.'; end if;

  -- Reasons to hold for review
  if p_image_path is not null then v_reasons := array_append(v_reasons, 'photo'); end if;

  v_text := lower(p_title || ' ' || p_body || ' ' || coalesce(p_author_name, ''));
  if exists (
       select 1 from public.banned_words w
       where v_text ~ ('\m' || regexp_replace(w.word, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g') || '\M'))
     or v_text ~ '[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}'          -- email address
     or v_text ~ '(https?://|www\.)'                                 -- link
     or v_text ~ '\+?[0-9][0-9 ().-]{7,}[0-9]'                       -- phone number
  then
    v_reasons := array_append(v_reasons, 'words');
  end if;

  if v_strikes >= 2 then v_reasons := array_append(v_reasons, 'address'); end if;

  v_status := case when cardinality(v_reasons) = 0 then 'approved' else 'pending' end;

  insert into public.memories (status, format, title, body, author_name, image_path, source_file_name,
                               review_reason, slot_index, approved_at)
  values (v_status, p_format, p_title, p_body, p_author_name, p_image_path, left(p_source_file_name, 200),
          nullif(array_to_string(v_reasons, ','), ''),
          case when v_status = 'approved' then nextval('public.memory_slot_seq') end,
          case when v_status = 'approved' then now() end)
  returning id into v_id;

  insert into private.memory_posters (memory_id, ip_hash) values (v_id, v_hash);
  insert into private.post_log (ip_hash) values (v_hash);

  return v_status;
end;
$$;


-- ---------------------------------------------------------------------------
-- Visitors: report a memory. 3 reports hide it for review.
-- Returns 'approved' (still visible), 'pending' (now hidden) or 'ignored'.
-- ---------------------------------------------------------------------------
create or replace function public.report_memory(p_memory_id bigint, p_reason text default null)
returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash  text := private.caller_hash();
  v_count int;
begin
  if not exists (select 1 from public.memories where id = p_memory_id and status = 'approved') then
    return 'ignored';
  end if;

  insert into private.memory_reports (memory_id, ip_hash, reason)
  values (p_memory_id, v_hash, left(p_reason, 300))
  on conflict do nothing;
  if not found then return 'ignored'; end if;

  select count(*) into v_count from private.memory_reports where memory_id = p_memory_id;

  if v_count >= 3 then
    update public.memories set report_count = v_count, status = 'pending', review_reason = 'reports'
    where id = p_memory_id;
    return 'pending';
  end if;

  update public.memories set report_count = v_count where id = p_memory_id;
  return 'approved';
end;
$$;


-- ---------------------------------------------------------------------------
-- Owner: approve (keeps an existing slot, otherwise gives the next one)
-- ---------------------------------------------------------------------------
create or replace function public.approve_memory(p_memory_id bigint)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'Only the owner can do that.'; end if;

  delete from private.memory_reports where memory_id = p_memory_id;
  update public.memories
     set status        = 'approved',
         slot_index    = coalesce(slot_index, nextval('public.memory_slot_seq')),
         approved_at   = coalesce(approved_at, now()),
         review_reason = null,
         report_count  = 0
   where id = p_memory_id;
end;
$$;


-- ---------------------------------------------------------------------------
-- Owner: reject = delete permanently + 1 strike for the posting address.
-- (The website deletes the photo file first.)
-- ---------------------------------------------------------------------------
create or replace function public.reject_memory(p_memory_id bigint)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text;
begin
  if not public.is_owner() then raise exception 'Only the owner can do that.'; end if;

  select ip_hash into v_hash from private.memory_posters where memory_id = p_memory_id;
  if v_hash is not null then
    insert into public.poster_addresses (ip_hash, strikes, last_strike_at)
    values (v_hash, 1, now())
    on conflict (ip_hash) do update
      set strikes = public.poster_addresses.strikes + 1, last_strike_at = now();
  end if;

  delete from private.memory_reports where memory_id = p_memory_id;
  delete from private.memory_posters where memory_id = p_memory_id;
  delete from public.memories        where id = p_memory_id;
end;
$$;

revoke all on function public.add_memory(text, text, text, text, text, text) from public;
revoke all on function public.report_memory(bigint, text)                   from public;
revoke all on function public.approve_memory(bigint)                        from public;
revoke all on function public.reject_memory(bigint)                         from public;
grant execute on function public.add_memory(text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.report_memory(bigint, text)                   to anon, authenticated;
grant execute on function public.approve_memory(bigint)                        to authenticated;
grant execute on function public.reject_memory(bigint)                         to authenticated;
-- Supabase also grants new functions to anon directly; owner actions shouldn't be callable signed-out.
revoke execute on function public.approve_memory(bigint) from anon;
revoke execute on function public.reject_memory(bigint)  from anon;


-- ---------------------------------------------------------------------------
-- Photo storage: private bucket. Visitors can upload; anyone can view photos
-- of approved memories (via short-lived links); the owner sees and deletes all.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('memory-images', 'memory-images', false, 5242880, array['image/jpeg'])
on conflict (id) do update
  set public = false, file_size_limit = 5242880, allowed_mime_types = array['image/jpeg'];

drop policy if exists "memory-images: visitors upload"        on storage.objects;
drop policy if exists "memory-images: view approved"          on storage.objects;
drop policy if exists "memory-images: owner views all"        on storage.objects;
drop policy if exists "memory-images: owner deletes"          on storage.objects;

create policy "memory-images: visitors upload" on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'memory-images' and name ~ '^img/[0-9a-f-]{36}\.jpg$');

create policy "memory-images: view approved" on storage.objects for select to anon, authenticated
  using (bucket_id = 'memory-images'
         and exists (select 1 from public.memories m where m.image_path = name and m.status = 'approved'));

create policy "memory-images: owner views all" on storage.objects for select to authenticated
  using (bucket_id = 'memory-images' and public.is_owner());

create policy "memory-images: owner deletes" on storage.objects for delete to authenticated
  using (bucket_id = 'memory-images' and public.is_owner());


-- Quick check: should return one row with mounted = false the first time.
select * from public.statue;
