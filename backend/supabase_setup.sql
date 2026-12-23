-- ===========================================================================
-- Memory Space: Supabase database setup
--
-- 1. Supabase > Authentication > Users > Add user > Create new user: make YOUR
--    login (email + password, tick "Auto confirm user").
-- 2. Replace OWNER_EMAIL below (one place, in "The first owner") with that email.
-- 3. Supabase > SQL Editor > New query: paste this whole file and Run.
-- 4. Authentication > Sign In / Providers > Email: keep "Allow new users to sign
--    up" ON (visitors can make accounts) and turn "Confirm email" OFF, unless you
--    have set up your own email sender (custom SMTP).
--
-- Safe to run again: it only adds what's missing and refreshes the rules and
-- functions. It never deletes memories.
--
-- Who is who:
--   Visitors        anyone; can add and report memories.
--   Accounts        optional visitor logins; can edit or delete their own memories.
--   Team moderator  reviews memories, strikes, banned words.
--   Team owner      everything a moderator can, plus mount/move the monument,
--                   upload the Unreal models and manage the team.
--                   Team members join with an invite code.
--   Emotion colours, the 8 slider colours and the 5 reaction emoji can be
--   changed by owners and moderators.
--   Discussions (mini altars) can be started by anyone; memories can be added
--   to them like to the main monument, with a positive-to-negative slider.
-- ===========================================================================


-- ---------------------------------------------------------------------------
-- Private area (not reachable through the website's API)
-- ---------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- Salt used to scramble network addresses (they're never stored as-is)
create table if not exists private.settings (
  id   int primary key default 1 check (id = 1),
  salt text not null default encode(sha256(gen_random_uuid()::text::bytea), 'hex')
);
insert into private.settings (id) values (1) on conflict (id) do nothing;

-- Who posted each memory (for strikes when a memory is rejected)
create table if not exists private.memory_posters (
  memory_id bigint primary key,
  ip_hash   text not null
);

-- Recent actions, for rate limits (posts, invite-code attempts)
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

-- The team. A row is an invite until someone joins with its code (then user_id is set).
create table if not exists private.team (
  id             bigint generated always as identity primary key,
  label          text not null check (char_length(label) between 1 and 120),  -- name or email, for your reference
  role           text not null check (role in ('owner', 'moderator')),
  user_id        uuid unique references auth.users (id) on delete cascade,
  invite_hash    text unique,
  invite_expires timestamptz,
  added_at       timestamptz not null default now(),
  added_by       uuid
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
-- Main monuments: the team (owners) can create several, each placed at its own spot.
-- (The table keeps its old name "statue"; the website calls them monuments.)
alter table public.statue drop constraint if exists statue_id_check;
alter table public.statue add column if not exists title text not null default 'Memory Space';
alter table public.statue add column if not exists created_at timestamptz not null default now();
-- Visitors see the city anywhere; the street address (and exact spot) only once they're in that city.
alter table public.statue add column if not exists city text not null default '';
alter table public.statue add column if not exists address text not null default '';
alter table public.statue drop constraint if exists statue_place_text_check;
alter table public.statue add constraint statue_place_text_check check (char_length(city) <= 80 and char_length(address) <= 200);
alter table public.statue drop constraint if exists statue_title_check;
alter table public.statue add constraint statue_title_check check (char_length(title) between 1 and 80);
create sequence if not exists public.statue_id_seq owned by public.statue.id;
alter table public.statue alter column id set default nextval('public.statue_id_seq');
insert into public.statue (id) select 1 where not exists (select 1 from public.statue);
select setval('public.statue_id_seq', (select max(id) from public.statue));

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
-- The account that posted it (empty for memories posted without signing in)
alter table public.memories add column if not exists user_id uuid references auth.users (id) on delete set null;
alter table public.memories add column if not exists edited_at timestamptz;
create index if not exists memories_status_slot on public.memories (status, slot_index);
create index if not exists memories_user on public.memories (user_id);

-- Addresses with strikes (2 = always reviewed, 4 = blocked)
create table if not exists public.poster_addresses (
  ip_hash        text primary key,
  strikes        int not null default 0 check (strikes >= 0),
  last_strike_at timestamptz
);

-- Team-editable word list (lower case)
create table if not exists public.banned_words (
  word text primary key check (char_length(word) between 2 and 60)
);

-- The emotions a visitor can pick, and the colour each one gives its memory object.
-- The team changes colours on the team page.
create table if not exists public.emotions (
  key        text primary key check (key ~ '^[a-z]{2,20}$'),
  label      text not null check (char_length(label) between 1 and 30),
  color      text not null check (color ~ '^#[0-9a-fA-F]{6}$'),
  sort       int  not null default 0,
  updated_at timestamptz not null default now()
);
insert into public.emotions (key, label, color, sort) values
  ('happy',     'Happy',     '#FFD34D', 1),
  ('sad',       'Sad',       '#4A7BD0', 2),
  ('angry',     'Angry',     '#E5484D', 3),
  ('surprised', 'Surprised', '#FF9F43', 4),
  ('excited',   'Excited',   '#FF5FA2', 5),
  ('disgust',   'Disgust',   '#6BBF59', 6),
  ('fear',      'Fear',      '#8E6CCF', 7),
  ('hopeful',   'Hopeful',   '#5CD6C0', 8)
on conflict (key) do nothing;   -- keeps colours the team already changed

alter table public.memories add column if not exists emotion text references public.emotions (key) on update cascade;
create index if not exists memories_emotion on public.memories (emotion);

-- The 3D models uploaded from the team page (files live in the 'site-assets' bucket): the main
-- monument's base and floating piece, the memory object, the mini altar's base and floating piece
-- (discussions), and the shrine's base, floating piece and memory object (popular discussions).
-- Formats: glb, gltf (single file), fbx, obj, stl, ply, dae, 3mf, usdz.
create table if not exists public.site_assets (
  name       text primary key check (name in ('monument', 'monument_float', 'memory', 'altar', 'altar_float', 'shrine', 'shrine_float', 'shrine_memory')),
  path       text not null check (path ~ '^(monument|monument_float|memory|altar|altar_float|shrine|shrine_float|shrine_memory)-[0-9]+\.(glb|gltf|fbx|obj|stl|ply|dae|3mf|usdz)$'),
  size_bytes bigint,
  updated_at timestamptz not null default now()
);
alter table public.site_assets drop constraint if exists site_assets_name_check;
alter table public.site_assets add constraint site_assets_name_check check (name in ('monument', 'monument_float', 'memory', 'altar', 'altar_float', 'shrine', 'shrine_float', 'shrine_memory'));
alter table public.site_assets drop constraint if exists site_assets_path_check;
alter table public.site_assets add constraint site_assets_path_check check (path ~ '^(monument|monument_float|memory|altar|altar_float|shrine|shrine_float|shrine_memory)-[0-9]+\.(glb|gltf|fbx|obj|stl|ply|dae|3mf|usdz)$');

-- Discussions: mini altars anyone can start, with a title and a topic (shown when you tap the
-- altar). Optionally pinned to a spot; anyone can also open one on a table near them.
create table if not exists public.discussions (
  id            bigint generated always as identity primary key,
  title         text not null check (char_length(title) between 1 and 80),
  topic         text not null check (char_length(topic) between 1 and 1500),
  status        text not null default 'pending' check (status in ('pending', 'approved')),
  review_reason text,
  report_count  int not null default 0,
  latitude      double precision,
  longitude     double precision,
  indoor        boolean not null default false,
  user_id       uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  check ((latitude is null) = (longitude is null))
);
create index if not exists discussions_status on public.discussions (status, created_at);

-- Rejected memories and discussions are kept (hidden) so the team can restore them; "struck" says
-- whether rejecting gave the poster a strike (restoring takes it back). "Delete" removes for good.
alter table public.memories    drop constraint if exists memories_status_check;
alter table public.memories    add constraint memories_status_check check (status in ('pending', 'approved', 'rejected'));
alter table public.memories    add column if not exists rejected_at timestamptz;
alter table public.memories    add column if not exists struck boolean not null default false;
alter table public.discussions drop constraint if exists discussions_status_check;
alter table public.discussions add constraint discussions_status_check check (status in ('pending', 'approved', 'rejected'));
alter table public.discussions add column if not exists rejected_at timestamptz;
alter table public.discussions add column if not exists struck boolean not null default false;

create table if not exists private.discussion_posters (
  discussion_id bigint primary key,
  ip_hash       text not null
);
create table if not exists private.discussion_reports (
  discussion_id bigint not null,
  ip_hash       text not null,
  reason        text,
  created_at    timestamptz not null default now(),
  primary key (discussion_id, ip_hash)
);

-- Which discussion a memory belongs to (empty = the main monument), and its slider value
-- (1 = very positive ... 8 = very negative; only for discussion memories).
alter table public.memories add column if not exists discussion_id bigint references public.discussions (id) on delete cascade;
alter table public.memories add column if not exists scale smallint check (scale between 1 and 8);
create index if not exists memories_discussion on public.memories (discussion_id, status);
-- Which main monument a memory is on (empty for discussion memories).
alter table public.memories add column if not exists monument_id int references public.statue (id) on delete cascade;
update public.memories set monument_id = (select min(id) from public.statue) where discussion_id is null and monument_id is null;
create index if not exists memories_monument on public.memories (monument_id, status);

-- The 8 slider colours (team-editable).
create table if not exists public.scale_colors (
  level      smallint primary key check (level between 1 and 8),
  label      text not null check (char_length(label) between 1 and 30),
  color      text not null check (color ~ '^#[0-9a-fA-F]{6}$'),
  updated_at timestamptz not null default now()
);
insert into public.scale_colors (level, label, color) values
  (1, 'Very positive', '#FF5FA2'),
  (2, 'Positive',      '#FFD34D'),
  (3, 'Fairly positive', '#8BE06B'),
  (4, 'Slightly positive', '#5CD6C0'),
  (5, 'Slightly negative', '#5B8DEF'),
  (6, 'Fairly negative', '#8E6CCF'),
  (7, 'Negative',      '#FF9F43'),
  (8, 'Very negative', '#E5484D')
on conflict (level) do nothing;   -- keeps colours the team already changed

-- Emoji reactions on memories: 5 kinds to start (the team can change, add and remove them), one of each per person.
create table if not exists public.reaction_types (
  key        text primary key check (key ~ '^[a-z_]{2,20}$'),
  emoji      text not null check (char_length(emoji) between 1 and 16),
  label      text not null default '' check (char_length(label) <= 30),
  sort       int not null default 0,
  updated_at timestamptz not null default now()
);
-- The starting five, only when there are none yet (so re-running this file never brings back
-- reactions the team removed).
insert into public.reaction_types (key, emoji, label, sort)
select * from (values
  ('love',     '❤️', 'Love',       1),
  ('hug',      '🫂', 'Hug',        2),
  ('sad',      '😢', 'Sad',        3),
  ('mindblown','🤯', 'Mind blown', 4),
  ('phew',     '😓', 'Phew',       5)) as d(key, emoji, label, sort)
where not exists (select 1 from public.reaction_types)
on conflict (key) do nothing;

-- Each reaction's colour: a monument whose memories have more than 5 reactions glows (light
-- pillars) in the colour of its most-used reaction. The team can change these.
alter table public.reaction_types add column if not exists color text not null default '#FFFFFF' check (color ~ '^#[0-9a-fA-F]{6}$');
update public.reaction_types r set color = d.color
  from (values ('love', '#FF4D6D'), ('hug', '#FFB86B'), ('sad', '#5B8DEF'), ('mindblown', '#B57CFF'), ('phew', '#6BD6C0')) as d(key, color)
 where r.key = d.key and r.color = '#FFFFFF';   -- only fills in colours that were never set

create table if not exists private.memory_reactions (
  memory_id  bigint not null references public.memories (id) on delete cascade,
  reaction   text not null references public.reaction_types (key) on delete cascade on update cascade,
  voter      text not null,
  created_at timestamptz not null default now(),
  primary key (memory_id, reaction, voter)
);
-- Running totals per memory, e.g. {"love": 3, "hug": 1}
alter table public.memories add column if not exists reactions jsonb not null default '{}'::jsonb;

-- Site settings: on/off switches any team member can flip on the team page.
-- The database enforces them (the website also hides what's switched off).
create table if not exists public.site_settings (
  id                        int primary key default 1 check (id = 1),
  main_monument_visible     boolean not null default true,   -- show the main monument at its spot
  allow_main_memories       boolean not null default true,   -- visitors can add memories to the main monument
  allow_discussions         boolean not null default true,   -- visitors can start discussions (mini altars)
  allow_discussion_memories boolean not null default true,   -- visitors can add memories to discussions
  allow_pinning             boolean not null default true,   -- new discussions can be pinned to a spot
  allow_nearby_altars       boolean not null default true,   -- anyone can open a discussion's altar on a table near them
  allow_photos              boolean not null default true,   -- memories can have a photo
  allow_documents           boolean not null default true,   -- text can come from a document
  allow_reactions           boolean not null default true,   -- emoji reactions on memories
  allow_signups             boolean not null default true,   -- show "Create account" on the website
  approve_photos            boolean not null default true,   -- memories with a photo wait for approval
  approve_discussions       boolean not null default false,  -- new discussions wait for approval
  approve_all_memories      boolean not null default false,  -- every new memory waits for approval
  updated_at                timestamptz not null default now()
);
alter table public.site_settings add column if not exists
  allow_altar_resize boolean not null default true;   -- visitors can resize an altar to fit their table/space
-- How many memories a discussion needs before whoever started it (signed in) can pin it to a spot.
alter table public.site_settings add column if not exists
  pin_after_memories integer not null default 10;
alter table public.site_settings drop constraint if exists site_settings_pin_after_check;
alter table public.site_settings add constraint site_settings_pin_after_check check (pin_after_memories between 1 and 1000);
-- How many memories with a feeling before the glow turns on: the main monuments, and discussion altars.
-- (A discussion with pin_after_memories memories becomes a shrine: its own models, and pinnable.)
alter table public.site_settings add column if not exists monument_glow_after integer not null default 5;
alter table public.site_settings add column if not exists altar_glow_after    integer not null default 5;
alter table public.site_settings drop constraint if exists site_settings_glow_after_check;
alter table public.site_settings add constraint site_settings_glow_after_check
  check (monument_glow_after between 1 and 1000 and altar_glow_after between 1 and 1000);
-- Connection points: for a visit (seen through the camera at a monument's or pinned shrine's spot),
-- the bonus for adding a memory there, and how many days before a repeat visit counts again.
alter table public.site_settings add column if not exists visit_points  integer not null default 10;
alter table public.site_settings add column if not exists memory_points integer not null default 5;
alter table public.site_settings add column if not exists revisit_days  integer not null default 7;
alter table public.site_settings drop constraint if exists site_settings_points_check;
alter table public.site_settings add constraint site_settings_points_check
  check (visit_points between 1 and 1000 and memory_points between 1 and 1000 and revisit_days between 1 and 365);
-- Reactions: points for reacting to someone else's memory (once per memory), and the most reaction
-- points anyone can earn in 24 hours.
alter table public.site_settings add column if not exists reaction_points          integer not null default 1;
-- How close (km) visitors must be to a monument to see its address and exact spot ("in its city").
alter table public.site_settings add column if not exists address_within_km integer not null default 25;
alter table public.site_settings drop constraint if exists site_settings_address_within_km_check;
alter table public.site_settings add constraint site_settings_address_within_km_check check (address_within_km between 1 and 1000);
alter table public.site_settings add column if not exists max_reaction_points_day  integer not null default 20;
alter table public.site_settings drop constraint if exists site_settings_reaction_points_check;
alter table public.site_settings add constraint site_settings_reaction_points_check
  check (reaction_points between 1 and 1000 and max_reaction_points_day between 1 and 1000);
insert into public.site_settings (id) values (1) on conflict (id) do nothing;

create or replace function private.settings()
returns public.site_settings language sql stable security definer set search_path = '' as $$
  select * from public.site_settings where id = 1;
$$;


-- ---------------------------------------------------------------------------
-- Shared checks and roles
-- ---------------------------------------------------------------------------

-- Text checks used when adding and editing: banned words, emails, links, phone numbers
create or replace function private.text_is_flagged(p_text text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
           select 1 from public.banned_words w
           where lower(p_text) ~ ('\m' || regexp_replace(w.word, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g') || '\M'))
      or lower(p_text) ~ '[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}'   -- email address
      or lower(p_text) ~ '(https?://|www\.)'                          -- link
      or p_text ~ '\+?[0-9][0-9 ().-]{7,}[0-9]';                      -- phone number
$$;

create or replace function public.my_role()
returns text language sql stable security definer set search_path = '' as $$
  select role from private.team where user_id = auth.uid();
$$;

create or replace function public.is_owner()
returns boolean language sql stable set search_path = '' as $$
  select coalesce(public.my_role() = 'owner', false);
$$;

create or replace function public.is_staff()
returns boolean language sql stable set search_path = '' as $$
  select public.my_role() is not null;
$$;

-- Never leave the monument without an owner
create or replace function private.keep_an_owner()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.role = 'owner' and old.user_id is not null
     and (tg_op = 'DELETE' or new.role <> 'owner' or new.user_id is distinct from old.user_id)
     and not exists (select 1 from private.team t
                     where t.role = 'owner' and t.user_id is not null and t.id <> old.id) then
    raise exception 'The team needs at least one owner. Make someone else an owner first.';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
drop trigger if exists keep_an_owner on private.team;
create trigger keep_an_owner before update or delete on private.team
  for each row execute function private.keep_an_owner();


-- ---------------------------------------------------------------------------
-- The first owner
-- ---------------------------------------------------------------------------
do $$
declare
  v_email text := lower(trim('OWNER_EMAIL'));   -- <<< put your owner login email here
  v_uid   uuid;
begin
  if exists (select 1 from private.team where role = 'owner' and user_id is not null) then
    return;  -- already set up
  end if;
  if v_email = lower('OWNER' || '_EMAIL') then
    raise exception 'Replace OWNER_EMAIL (in the "The first owner" section of this file) with your owner login email, then run it again.';
  end if;
  select id into v_uid from auth.users where lower(email) = v_email;
  if v_uid is null then
    raise exception 'No login found for %. Create it first in Authentication > Users > Add user.', v_email;
  end if;
  insert into private.team (label, role, user_id) values (v_email, 'owner', v_uid);
end;
$$;

-- Older versions of this file used a single owner email
drop function if exists public.owner_email();


-- ---------------------------------------------------------------------------
-- Who can do what (Row Level Security)
-- ---------------------------------------------------------------------------
alter table public.statue           enable row level security;
alter table public.memories         enable row level security;
alter table public.poster_addresses enable row level security;
alter table public.banned_words     enable row level security;
alter table public.emotions         enable row level security;
alter table public.site_assets      enable row level security;
alter table public.discussions      enable row level security;
alter table public.scale_colors     enable row level security;
alter table public.reaction_types   enable row level security;
alter table public.site_settings    enable row level security;

revoke insert, update, delete, truncate on public.statue from anon;
-- The exact spot, hint and address aren't readable directly: visitors get them from monument_spots()
-- once they're in the monument's city, and the team from team_monuments().
revoke select on public.statue from anon, authenticated;
grant select (id, mounted, heading_deg, heading_known, indoor, updated_at, title, created_at, city) on public.statue to anon, authenticated;
grant insert, update on public.statue to authenticated;
grant usage on sequence public.statue_id_seq to authenticated;

-- The badge (a reward emoji) shown next to the poster's name on their memories.
alter table public.memories add column if not exists badge text;
alter table public.memories add column if not exists badge_title text;
-- true: the title shows next to the emoji; false: tap the emoji to see it.
alter table public.memories add column if not exists badge_title_inline boolean not null default true;

-- Visitors who aren't signed in only see the public columns (not which account posted it)
revoke select on public.memories from anon;
grant select (id, slot_index, status, format, title, body, author_name, image_path,
              source_file_name, created_at, emotion, discussion_id, scale, reactions, monument_id, badge, badge_title, badge_title_inline) on public.memories to anon;
grant select, update, delete on public.memories to authenticated;

grant select, update on public.poster_addresses to authenticated;
grant select, insert, delete on public.banned_words to authenticated;
grant select on public.emotions to anon, authenticated;
grant update (color) on public.emotions to authenticated;
grant select on public.site_assets to anon, authenticated;
grant insert, update, delete on public.site_assets to authenticated;
revoke select on public.discussions from anon;
grant select (id, title, topic, status, latitude, longitude, indoor, created_at) on public.discussions to anon;
grant select, update, delete on public.discussions to authenticated;
grant select on public.scale_colors to anon, authenticated;
grant update (color, label, updated_at) on public.scale_colors to authenticated;
grant select on public.reaction_types to anon, authenticated;
grant select on public.site_settings to anon, authenticated;
grant update on public.site_settings to authenticated;
grant update (emoji, label, color, updated_at) on public.reaction_types to authenticated;

drop policy if exists "statue: everyone reads"    on public.statue;
drop policy if exists "statue: owner updates"     on public.statue;
create policy "statue: everyone reads" on public.statue for select using (true);
create policy "statue: owner updates"  on public.statue for update to authenticated
  using (public.is_owner()) with check (public.is_owner());
drop policy if exists "statue: owner adds" on public.statue;
create policy "statue: owner adds" on public.statue for insert to authenticated with check (public.is_owner());

drop policy if exists "memories: everyone reads approved" on public.memories;
drop policy if exists "memories: authors read own"        on public.memories;
drop policy if exists "memories: owner reads all"         on public.memories;
drop policy if exists "memories: owner updates"           on public.memories;
drop policy if exists "memories: owner deletes"           on public.memories;
drop policy if exists "memories: team reads all"          on public.memories;
drop policy if exists "memories: team updates"            on public.memories;
drop policy if exists "memories: team deletes"            on public.memories;
create policy "memories: everyone reads approved" on public.memories for select using (status = 'approved');
create policy "memories: authors read own" on public.memories for select to authenticated using (user_id = (select auth.uid()));
create policy "memories: team reads all"   on public.memories for select to authenticated using (public.is_staff());
create policy "memories: team updates"     on public.memories for update to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "memories: team deletes"     on public.memories for delete to authenticated using (public.is_staff());
-- No insert policy: memories are added and edited only through the functions below, which run the checks.

drop policy if exists "addresses: owner reads"   on public.poster_addresses;
drop policy if exists "addresses: owner updates" on public.poster_addresses;
drop policy if exists "addresses: team reads"    on public.poster_addresses;
drop policy if exists "addresses: team updates"  on public.poster_addresses;
create policy "addresses: team reads"   on public.poster_addresses for select to authenticated using (public.is_staff());
create policy "addresses: team updates" on public.poster_addresses for update to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists "words: owner reads"   on public.banned_words;
drop policy if exists "words: owner inserts" on public.banned_words;
drop policy if exists "words: owner deletes" on public.banned_words;
drop policy if exists "words: team reads"    on public.banned_words;
drop policy if exists "words: team inserts"  on public.banned_words;
drop policy if exists "words: team deletes"  on public.banned_words;
create policy "words: team reads"   on public.banned_words for select to authenticated using (public.is_staff());
create policy "words: team inserts" on public.banned_words for insert to authenticated with check (public.is_staff());
create policy "words: team deletes" on public.banned_words for delete to authenticated using (public.is_staff());

drop policy if exists "emotions: everyone reads"    on public.emotions;
drop policy if exists "emotions: team sets colours" on public.emotions;
create policy "emotions: everyone reads"    on public.emotions for select using (true);
create policy "emotions: team sets colours" on public.emotions for update to authenticated
  using (public.is_staff()) with check (public.is_staff());

drop policy if exists "site assets: everyone reads"   on public.site_assets;
drop policy if exists "site assets: owners add"       on public.site_assets;
drop policy if exists "site assets: owners change"    on public.site_assets;
drop policy if exists "site assets: owners remove"    on public.site_assets;
create policy "site assets: everyone reads" on public.site_assets for select using (true);
create policy "site assets: owners add"     on public.site_assets for insert to authenticated with check (public.is_owner());
create policy "site assets: owners change"  on public.site_assets for update to authenticated using (public.is_owner()) with check (public.is_owner());
create policy "site assets: owners remove"  on public.site_assets for delete to authenticated using (public.is_owner());

drop policy if exists "discussions: everyone reads approved" on public.discussions;
drop policy if exists "discussions: creators read own"       on public.discussions;
drop policy if exists "discussions: team reads all"          on public.discussions;
drop policy if exists "discussions: team updates"            on public.discussions;
drop policy if exists "discussions: team deletes"            on public.discussions;
create policy "discussions: everyone reads approved" on public.discussions for select using (status = 'approved');
create policy "discussions: creators read own" on public.discussions for select to authenticated using (user_id = (select auth.uid()));
create policy "discussions: team reads all"   on public.discussions for select to authenticated using (public.is_staff());
create policy "discussions: team updates"     on public.discussions for update to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "discussions: team deletes"     on public.discussions for delete to authenticated using (public.is_staff());

drop policy if exists "scale colours: everyone reads"  on public.scale_colors;
drop policy if exists "scale colours: team changes"    on public.scale_colors;
create policy "scale colours: everyone reads" on public.scale_colors for select using (true);
create policy "scale colours: team changes"   on public.scale_colors for update to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists "settings: everyone reads"   on public.site_settings;
drop policy if exists "settings: team changes"     on public.site_settings;
create policy "settings: everyone reads" on public.site_settings for select using (true);
create policy "settings: team changes"   on public.site_settings for update to authenticated
  using (public.is_staff()) with check (public.is_staff() and id = 1);

drop policy if exists "reaction types: everyone reads" on public.reaction_types;
drop policy if exists "reaction types: team changes"   on public.reaction_types;
create policy "reaction types: everyone reads" on public.reaction_types for select using (true);
create policy "reaction types: team changes"   on public.reaction_types for update to authenticated using (public.is_staff()) with check (public.is_staff());

-- ---------------------------------------------------------------------------
-- Connection points: signed-in visitors collect points for seeing a main monument or a pinned
-- shrine through the camera at its spot (again every revisit_days days per place), and a bonus for
-- adding a memory there (once a day per place). Rewards unlock at a points total; people claim them
-- and the team marks them as given. Plain altars don't give points.
-- ---------------------------------------------------------------------------
create table if not exists public.point_events (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  kind       text not null check (kind in ('visit', 'memory')),
  place_type text not null check (place_type in ('monument', 'shrine')),
  place_id   bigint not null,
  memory_id  bigint,
  points     integer not null,
  created_at timestamptz not null default now()
);
create index if not exists point_events_user on public.point_events (user_id, created_at desc);
-- Reactions: 1 point per memory reacted to, never twice for the same memory.
alter table public.point_events drop constraint if exists point_events_kind_check;
alter table public.point_events add constraint point_events_kind_check check (kind in ('visit', 'memory', 'reaction'));
drop index if exists public.point_events_memory;
create unique index if not exists point_events_once on public.point_events (user_id, kind, memory_id) where memory_id is not null;
-- A memory's bonus only counts if it was added in person (at the monument's or pinned shrine's spot).
alter table public.memories add column if not exists in_person boolean not null default false;
alter table public.point_events enable row level security;
revoke all on public.point_events from anon, authenticated;
grant select on public.point_events to authenticated;
drop policy if exists "points: read own" on public.point_events;
create policy "points: read own" on public.point_events for select to authenticated
  using (user_id = (select auth.uid()) or public.is_staff());

create table if not exists public.rewards (
  id            bigint generated always as identity primary key,
  title         text not null check (char_length(title) between 1 and 80),
  description   text not null default '' check (char_length(description) <= 500),
  points_needed integer not null check (points_needed between 1 and 100000),
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);
-- A reward can come with a badge: an emoji people can show next to their name on their memories.
alter table public.rewards add column if not exists badge text;
alter table public.rewards add column if not exists badge_title text;   -- optional words shown with the emoji
alter table public.rewards drop constraint if exists rewards_badge_check;
alter table public.rewards add constraint rewards_badge_check
  check (badge is null or (char_length(badge) between 1 and 8 and badge !~ '[[:alnum:][:space:]<>&"''`\\]'));
alter table public.rewards drop constraint if exists rewards_badge_title_check;
alter table public.rewards add constraint rewards_badge_title_check
  check (badge_title is null or (badge is not null and char_length(badge_title) between 1 and 24
                                 and badge_title = btrim(badge_title) and badge_title !~ '[<>]'));
alter table public.rewards enable row level security;
revoke all on public.rewards from anon, authenticated;
grant select on public.rewards to anon, authenticated;
grant insert, update, delete on public.rewards to authenticated;
grant usage on sequence public.rewards_id_seq to authenticated;
drop policy if exists "rewards: everyone reads active" on public.rewards;
drop policy if exists "rewards: team reads all" on public.rewards;
drop policy if exists "rewards: team adds" on public.rewards;
drop policy if exists "rewards: team changes" on public.rewards;
drop policy if exists "rewards: team deletes" on public.rewards;
create policy "rewards: everyone reads active" on public.rewards for select using (active);
create policy "rewards: team reads all" on public.rewards for select to authenticated using (public.is_staff());
create policy "rewards: team adds"    on public.rewards for insert to authenticated with check (public.is_staff());
create policy "rewards: team changes" on public.rewards for update to authenticated using (public.is_staff()) with check (public.is_staff());
create policy "rewards: team deletes" on public.rewards for delete to authenticated using (public.is_staff());

create table if not exists public.reward_claims (
  id         bigint generated always as identity primary key,
  reward_id  bigint not null references public.rewards (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  status     text not null default 'claimed' check (status in ('claimed', 'given')),
  created_at timestamptz not null default now(),
  given_at   timestamptz,
  unique (reward_id, user_id)
);
-- Claiming spends the reward's points (recorded here, so later price changes don't affect it).
-- Claims are complete straight away: no team approval.
alter table public.reward_claims add column if not exists points_spent integer not null default 0;
update public.reward_claims set status = 'given', given_at = coalesce(given_at, created_at) where status = 'claimed';
alter table public.reward_claims alter column status set default 'given';
alter table public.reward_claims enable row level security;
revoke all on public.reward_claims from anon, authenticated;
grant select on public.reward_claims to authenticated;
drop policy if exists "claims: read own" on public.reward_claims;
create policy "claims: read own" on public.reward_claims for select to authenticated
  using (user_id = (select auth.uid()) or public.is_staff());

-- Badges: claiming a reward that has a badge lets you wear it. You wear one at a time (or none);
-- it shows next to your name on your memories (old and new).
create table if not exists private.badge_choice (
  user_id   uuid primary key references auth.users (id) on delete cascade,
  reward_id bigint not null references public.rewards (id) on delete cascade
);
-- Your choice: show the badge title next to the emoji (true), or only when someone taps the emoji (false).
alter table private.badge_choice add column if not exists title_inline boolean not null default true;
revoke all on private.badge_choice from public, anon, authenticated;

create or replace function private.my_badge(p_user uuid)
returns text
language sql stable security definer set search_path = '' as $$
  select r.badge from private.badge_choice b
    join public.rewards r on r.id = b.reward_id
    join public.reward_claims c on c.reward_id = b.reward_id and c.user_id = b.user_id
   where b.user_id = p_user;
$$;
revoke all on function private.my_badge(uuid) from public, anon, authenticated;

create or replace function private.my_badge_title(p_user uuid)
returns text
language sql stable security definer set search_path = '' as $$
  select r.badge_title from private.badge_choice b
    join public.rewards r on r.id = b.reward_id
    join public.reward_claims c on c.reward_id = b.reward_id and c.user_id = b.user_id
   where b.user_id = p_user and r.badge is not null;
$$;
revoke all on function private.my_badge_title(uuid) from public, anon, authenticated;

-- Puts someone's current badge on all their memories (main monuments, altars and shrines).
create or replace function private.refresh_badges(p_user uuid)
returns void
language sql volatile security definer set search_path = '' as $$
  update public.memories set badge = private.my_badge(p_user), badge_title = private.my_badge_title(p_user),
         badge_title_inline = coalesce((select title_inline from private.badge_choice where user_id = p_user), true)
   where user_id = p_user
     and (badge is distinct from private.my_badge(p_user) or badge_title is distinct from private.my_badge_title(p_user)
          or badge_title_inline is distinct from coalesce((select title_inline from private.badge_choice where user_id = p_user), true));
$$;
revoke all on function private.refresh_badges(uuid) from public, anon, authenticated;

-- New memories get the poster's badge (and nobody can set someone else's).
create or replace function private.memory_badge()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.badge := case when new.user_id is not null then private.my_badge(new.user_id) end;
  new.badge_title := case when new.badge is not null then private.my_badge_title(new.user_id) end;
  new.badge_title_inline := coalesce((select title_inline from private.badge_choice where user_id = new.user_id), true);
  return new;
end;
$$;
drop trigger if exists memory_badge on public.memories;
create trigger memory_badge before insert on public.memories for each row execute function private.memory_badge();

-- The team changes a reward's badge emoji, or deletes the reward: update the memories wearing it.
create or replace function private.reward_badge_changed()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_user uuid;
begin
  if tg_op = 'DELETE' then
    for v_user in select user_id from private.badge_choice where reward_id = old.id loop
      update public.memories set badge = null, badge_title = null where user_id = v_user;
    end loop;
    return old;
  end if;
  if new.badge is distinct from old.badge or new.badge_title is distinct from old.badge_title then
    for v_user in select user_id from private.badge_choice where reward_id = new.id loop
      if new.badge is null then delete from private.badge_choice where user_id = v_user; end if;
      perform private.refresh_badges(v_user);
    end loop;
  end if;
  return new;
end;
$$;
drop trigger if exists reward_badge_changed on public.rewards;
create trigger reward_badge_changed after update on public.rewards for each row execute function private.reward_badge_changed();
drop trigger if exists reward_badge_deleted on public.rewards;
create trigger reward_badge_deleted before delete on public.rewards for each row execute function private.reward_badge_changed();
revoke all on function private.memory_badge() from public, anon, authenticated;
-- Badges show on every memory of the wearer (monuments too): bring existing memories up to date.
select private.refresh_badges(user_id) from private.badge_choice;
revoke all on function private.reward_badge_changed() from public, anon, authenticated;

-- Signed in: the badges you've earned (claimed rewards with a badge) and the one you wear.
create or replace function public.my_badges()
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'badges', coalesce((select jsonb_agg(jsonb_build_object('reward_id', r.id, 'badge', r.badge, 'badge_title', r.badge_title, 'title', r.title) order by c.created_at)
                          from public.reward_claims c join public.rewards r on r.id = c.reward_id
                         where c.user_id = auth.uid() and r.badge is not null), '[]'::jsonb),
    'wearing', (select reward_id from private.badge_choice where user_id = auth.uid() and private.my_badge(auth.uid()) is not null),
    'title_inline', coalesce((select title_inline from private.badge_choice where user_id = auth.uid()), true));
$$;

-- Signed in: wear one of your badges (null = none). Returns { badge, badge_title } now worn.
drop function if exists public.set_my_badge(bigint);
create or replace function public.set_my_badge(p_reward_id bigint)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in to wear a badge.'; end if;
  if p_reward_id is null then
    delete from private.badge_choice where user_id = auth.uid();
  else
    if not exists (select 1 from public.reward_claims c join public.rewards r on r.id = c.reward_id
                    where c.user_id = auth.uid() and c.reward_id = p_reward_id and r.badge is not null) then
      raise exception 'That badge isn’t yours yet: claim its reward first.';
    end if;
    insert into private.badge_choice (user_id, reward_id) values (auth.uid(), p_reward_id)
      on conflict (user_id) do update set reward_id = excluded.reward_id;
  end if;
  perform private.refresh_badges(auth.uid());
  return jsonb_build_object('badge', private.my_badge(auth.uid()), 'badge_title', private.my_badge_title(auth.uid()));
end;
$$;
-- Signed in: show your badge title next to the emoji (true), or only when someone taps it (false).
create or replace function public.set_badge_title_inline(p_inline boolean)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in to change your badge.'; end if;
  update private.badge_choice set title_inline = coalesce(p_inline, true) where user_id = auth.uid();
  if not found then raise exception 'Wear a badge first.'; end if;
  perform private.refresh_badges(auth.uid());
end;
$$;
revoke all on function public.set_badge_title_inline(boolean) from public, anon, authenticated;
grant execute on function public.set_badge_title_inline(boolean) to authenticated;

revoke all on function public.my_badges() from public, anon, authenticated;
revoke all on function public.set_my_badge(bigint) from public, anon, authenticated;
grant execute on function public.my_badges() to authenticated;
grant execute on function public.set_my_badge(bigint) to authenticated;

create or replace function private.distance_m(lat1 double precision, lon1 double precision, lat2 double precision, lon2 double precision)
returns double precision
language sql immutable set search_path = '' as $$
  select 2 * 6371000 * asin(sqrt(power(sin(radians(lat2 - lat1) / 2), 2)
         + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lon2 - lon1) / 2), 2)));
$$;

create or replace function private.is_shrine(p_discussion_id bigint)
returns boolean
language sql stable security definer set search_path = '' as $$
  select (select count(*) from public.memories where discussion_id = p_discussion_id and status = 'approved')
         >= (select pin_after_memories from public.site_settings where id = 1);
$$;

-- Shrines unlock once someone has joined a discussion (added a memory to one). Signed-in people:
-- any memory of theirs on a discussion counts, or an unlock carried over from their device
-- (unlock_shrines, called by the site when they sign in on a device that already unlocked them).
-- The team always sees shrines.
create table if not exists private.shrine_unlocks (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  unlocked_at timestamptz not null default now()
);
revoke all on private.shrine_unlocks from public, anon, authenticated;

create or replace function private.has_shrines(p_user uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user is not null and (
    exists (select 1 from private.shrine_unlocks where user_id = p_user)
    or exists (select 1 from public.memories where user_id = p_user and discussion_id is not null and status <> 'rejected')
    or exists (select 1 from private.team where user_id = p_user));
$$;
revoke all on function private.has_shrines(uuid) from public, anon, authenticated;

create or replace function public.shrines_unlocked()
returns boolean
language sql stable security definer set search_path = '' as $$
  select private.has_shrines(auth.uid());
$$;
revoke all on function public.shrines_unlocked() from public, anon, authenticated;
grant execute on function public.shrines_unlocked() to authenticated;

create or replace function public.unlock_shrines()
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then return false; end if;
  insert into private.shrine_unlocks (user_id) values (auth.uid()) on conflict do nothing;
  return true;
end;
$$;
revoke all on function public.unlock_shrines() from public, anon, authenticated;
grant execute on function public.unlock_shrines() to authenticated;

-- Gives points. Reaction points stay within the daily maximum (max_reaction_points_day over the last
-- 24 hours). Returns how many were given (0 if the maximum is reached, or it was already rewarded).
create or replace function private.grant_points(p_user uuid, p_kind text, p_type text, p_place bigint, p_memory bigint, p_points int)
returns int
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_today int;
  v_give  int;
begin
  v_give := p_points;
  if p_kind = 'reaction' then
    select coalesce(sum(points), 0) into v_today from public.point_events
     where user_id = p_user and kind = 'reaction' and created_at > now() - interval '1 day';
    v_give := least(p_points, (select max_reaction_points_day from public.site_settings where id = 1) - v_today);
  end if;
  if v_give <= 0 then return 0; end if;
  insert into public.point_events (user_id, kind, place_type, place_id, memory_id, points)
  values (p_user, p_kind, p_type, p_place, p_memory, v_give)
  on conflict do nothing;
  if not found then return 0; end if;
  return v_give;
end;
$$;
revoke all on function private.grant_points(uuid, text, text, bigint, bigint, int) from public, anon, authenticated;

-- Where a monument or pinned shrine is: (lat, lng), or nulls.
create or replace function private.place_spot(p_type text, p_id bigint, out lat double precision, out lng double precision)
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_type = 'monument' then
    select latitude, longitude into lat, lng from public.statue where id = p_id and mounted;
  elsif p_type = 'shrine' and private.is_shrine(p_id) then
    select latitude, longitude into lat, lng from public.discussions where id = p_id and status = 'approved';
  end if;
end;
$$;
revoke all on function private.place_spot(text, bigint) from public, anon, authenticated;

-- Signed in: a visit (called by the viewer after you've looked at it through the camera at its spot).
create or replace function public.award_visit(
  p_place_type text, p_place_id bigint, p_latitude double precision, p_longitude double precision,
  p_accuracy double precision default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_set   public.site_settings := private.settings();
  v_lat   double precision;
  v_lng   double precision;
  v_dist  double precision;
  v_last  timestamptz;
  v_total bigint;
  v_given int;
begin
  if auth.uid() is null then raise exception 'Sign in to collect connection points.'; end if;
  if p_place_type = 'monument' then
    select latitude, longitude into v_lat, v_lng from public.statue
     where id = p_place_id and mounted and latitude is not null and longitude is not null;
    if v_lat is null then raise exception 'This monument isn’t placed anywhere right now.'; end if;
  elsif p_place_type = 'shrine' then
    select latitude, longitude into v_lat, v_lng from public.discussions
     where id = p_place_id and status = 'approved' and latitude is not null and longitude is not null;
    if v_lat is null or not private.is_shrine(p_place_id) then
      raise exception 'Only shrines pinned to a spot give connection points.';
    end if;
    if not private.has_shrines(auth.uid()) then
      raise exception 'Shrines unlock once you’ve added a memory to a discussion.';
    end if;
  else
    raise exception 'Only monuments and shrines give connection points.';
  end if;
  if p_latitude is null or p_longitude is null then raise exception 'Your location is needed for connection points.'; end if;

  v_total := private.points_left(auth.uid());
  v_dist := private.distance_m(p_latitude, p_longitude, v_lat, v_lng);
  if v_dist > 75 + least(coalesce(p_accuracy, 0), 50) then
    return jsonb_build_object('awarded', false, 'reason', 'far', 'distance_m', round(v_dist), 'total', v_total);
  end if;
  select max(created_at) into v_last from public.point_events
   where user_id = auth.uid() and kind = 'visit' and place_type = p_place_type and place_id = p_place_id;
  if v_last is not null and v_last > now() - make_interval(days => v_set.revisit_days) then
    return jsonb_build_object('awarded', false, 'reason', 'soon', 'next_at', v_last + make_interval(days => v_set.revisit_days), 'total', v_total);
  end if;
  v_given := private.grant_points(auth.uid(), 'visit', p_place_type, p_place_id, null, v_set.visit_points);
  return jsonb_build_object('awarded', true, 'points', v_given, 'total', v_total + v_given,
                            'next_at', now() + make_interval(days => v_set.revisit_days));
end;
$$;

-- The bonus for a signed-in person's approved memory on a main monument or a shrine (once a day per place).
create or replace function private.award_memory_points(p_memory_id bigint)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  m      public.memories;
  v_type text;
  v_id   bigint;
begin
  select * into m from public.memories where id = p_memory_id;
  if not found or m.user_id is null or m.status <> 'approved' or not m.in_person then return; end if;
  if m.discussion_id is not null then
    if not private.is_shrine(m.discussion_id) then return; end if;
    v_type := 'shrine'; v_id := m.discussion_id;
  elsif m.monument_id is not null then
    v_type := 'monument'; v_id := m.monument_id;
  else
    return;
  end if;
  if exists (select 1 from public.point_events where user_id = m.user_id and kind = 'memory'
             and place_type = v_type and place_id = v_id and created_at > now() - interval '1 day') then return; end if;
  perform private.grant_points(m.user_id, 'memory', v_type, v_id, p_memory_id, (select memory_points from public.site_settings where id = 1));
end;
$$;

-- Signed in, just after adding a memory: says where you are. If you're at the monument's or pinned
-- shrine's spot, the memory counts as added in person and gets its bonus (now, or once approved).
create or replace function public.memory_in_person(p_memory_id bigint, p_latitude double precision, p_longitude double precision,
                                                   p_accuracy double precision default null)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  m      public.memories;
  v_spot record;
  v_before bigint;
  v_after  bigint;
begin
  if auth.uid() is null then return jsonb_build_object('in_person', false); end if;
  -- The memory given, or (if none) your most recent one from the last 15 minutes.
  select * into m from public.memories
   where user_id = auth.uid() and created_at > now() - interval '15 minutes' and (p_memory_id is null or id = p_memory_id)
   order by created_at desc limit 1;
  if not found or p_latitude is null or p_longitude is null then return jsonb_build_object('in_person', false); end if;
  if m.discussion_id is not null then v_spot := private.place_spot('shrine', m.discussion_id);
  else v_spot := private.place_spot('monument', m.monument_id); end if;
  if v_spot.lat is null or private.distance_m(p_latitude, p_longitude, v_spot.lat, v_spot.lng) > 75 + least(coalesce(p_accuracy, 0), 50) then
    return jsonb_build_object('in_person', false);
  end if;
  update public.memories set in_person = true where id = m.id;
  v_before := private.points_left(auth.uid());
  perform private.award_memory_points(m.id);
  v_after := private.points_left(auth.uid());
  return jsonb_build_object('in_person', true, 'points', v_after - v_before, 'pending', m.status <> 'approved', 'total', v_after);
end;
$$;

-- Points (reaction_points) for reacting to someone else's memory on a main monument or a shrine
-- (never twice for the same memory; at most max_reaction_points_day a day).
create or replace function private.award_reaction_points(p_memory_id bigint)
returns int
language plpgsql volatile security definer set search_path = '' as $$
declare
  m      public.memories;
  v_type text;
  v_id   bigint;
begin
  if auth.uid() is null then return 0; end if;
  select * into m from public.memories where id = p_memory_id and status = 'approved';
  if not found or m.user_id is not distinct from auth.uid() then return 0; end if;
  if m.discussion_id is not null then
    if not private.is_shrine(m.discussion_id) or not private.has_shrines(auth.uid()) then return 0; end if;
    v_type := 'shrine'; v_id := m.discussion_id;
  elsif m.monument_id is not null then
    v_type := 'monument'; v_id := m.monument_id;
  else
    return 0;
  end if;
  return private.grant_points(auth.uid(), 'reaction', v_type, v_id, p_memory_id,
                              (select reaction_points from public.site_settings where id = 1));
end;
$$;
revoke all on function private.award_reaction_points(bigint) from public, anon, authenticated;

-- Points: earned (all point events), spent (on rewards) and what's left to spend.
create or replace function private.points_left(p_user uuid)
returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce((select sum(points) from public.point_events where user_id = p_user), 0)
       - coalesce((select sum(points_spent) from public.reward_claims where user_id = p_user), 0);
$$;
revoke all on function private.points_left(uuid) from public, anon, authenticated;

-- Signed in: claim a reward. It spends its points and is yours straight away (no approval).
create or replace function public.claim_reward(p_reward_id bigint)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_need  integer;
  v_total bigint;
begin
  if auth.uid() is null then raise exception 'Sign in to claim rewards.'; end if;
  select points_needed into v_need from public.rewards where id = p_reward_id and active;
  if v_need is null then raise exception 'That reward isn’t available.'; end if;
  if exists (select 1 from public.reward_claims where reward_id = p_reward_id and user_id = auth.uid()) then
    raise exception 'You already have this reward.';
  end if;
  v_total := private.points_left(auth.uid());
  if v_total < v_need then raise exception 'You need % connection points to spend on this (you have %).', v_need, v_total; end if;
  insert into public.reward_claims (reward_id, user_id, status, given_at, points_spent)
  values (p_reward_id, auth.uid(), 'given', now(), v_need);
  -- A badge reward: wear it straight away if you aren't wearing one.
  if (select badge from public.rewards where id = p_reward_id) is not null
     and not exists (select 1 from private.badge_choice where user_id = auth.uid()) then
    insert into private.badge_choice (user_id, reward_id) values (auth.uid(), p_reward_id);
    perform private.refresh_badges(auth.uid());
  end if;
end;
$$;

-- Team: claimed rewards, with who claimed them (their email, to get it to them) and their points.
create or replace function public.team_reward_claims()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Only the team can do that.'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'status', c.status, 'created_at', c.created_at, 'given_at', c.given_at,
      'reward', r.title, 'points_needed', r.points_needed, 'points_spent', c.points_spent, 'email', u.email,
      'total', private.points_left(c.user_id))
      order by c.created_at desc)
    from public.reward_claims c join public.rewards r on r.id = c.reward_id join auth.users u on u.id = c.user_id), '[]'::jsonb);
end;
$$;

create or replace function public.mark_reward_given(p_claim_id bigint, p_given boolean default true)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Only the team can do that.'; end if;
  update public.reward_claims set status = case when p_given then 'given' else 'claimed' end,
         given_at = case when p_given then now() end where id = p_claim_id;
end;
$$;

revoke all on function private.distance_m(double precision, double precision, double precision, double precision) from public, anon, authenticated;
revoke all on function private.is_shrine(bigint) from public, anon, authenticated;
revoke all on function private.award_memory_points(bigint) from public, anon, authenticated;

-- Monuments' exact spots. Visitors get a monument's spot, hint and address only when they're within
-- address_within_km of it (Site settings › Monuments); everyone else sees just its city.
-- The team sees every monument, mounted or not.
create or replace function public.monument_spots(p_latitude double precision, p_longitude double precision,
                                                 p_accuracy double precision default null)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'latitude', s.latitude, 'longitude', s.longitude,
                                               'location_hint', s.location_hint, 'address', s.address) order by s.id), '[]'::jsonb)
    from public.statue s
   where s.latitude is not null and s.longitude is not null
     and (public.is_staff()
          or (s.mounted and p_latitude is not null and p_longitude is not null
              and private.distance_m(p_latitude, p_longitude, s.latitude, s.longitude)
                  <= (select address_within_km from public.site_settings where id = 1) * 1000.0 + least(coalesce(p_accuracy, 0), 2000)));
$$;
revoke all on function public.monument_spots(double precision, double precision, double precision) from public;
grant execute on function public.monument_spots(double precision, double precision, double precision) to anon, authenticated;

-- Team: every monument with all its details.
create or replace function public.team_monuments()
returns setof public.statue
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Only the team can do that.'; end if;
  return query select * from public.statue order by id;
end;
$$;
revoke all on function public.team_monuments() from public, anon, authenticated;
grant execute on function public.team_monuments() to authenticated;

-- ---------------------------------------------------------------------------
-- Drafts: changes made on the team page (switches, colours, reaction emoji, models, monuments)
-- wait here until someone presses Publish. Team members can preview the site with them first.
-- changes = { settings: {key: bool}, emotions: {key: {color}}, scales: {level: {color, label}},
--             reactions: {key: {emoji}}, assets: {name: {path, size_bytes} | {removed: true}},
--             monuments: {id: {title, mounted, latitude, ...}} }
-- ---------------------------------------------------------------------------
create table if not exists public.site_draft (
  id         int primary key default 1 check (id = 1),
  changes    jsonb not null default '{}',
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.site_draft (id) values (1) on conflict (id) do nothing;
alter table public.site_draft enable row level security;
revoke all on public.site_draft from anon, authenticated;
grant select on public.site_draft to authenticated;
drop policy if exists "draft: team reads" on public.site_draft;
create policy "draft: team reads" on public.site_draft for select to authenticated using (public.is_staff());

-- Who may change which part: models and monuments are owners only (as on the live site).
create or replace function private.draft_allowed(p_section text)
returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_section not in ('settings', 'emotions', 'scales', 'reactions', 'assets', 'monuments') then
    raise exception 'Unknown kind of change.';
  end if;
  if p_section in ('assets', 'monuments') then
    if not public.is_owner() then raise exception 'Only owners can change models and monuments.'; end if;
  elsif not public.is_staff() then
    raise exception 'Only the team can do that.';
  end if;
end;
$$;

revoke all on function private.draft_allowed(text) from public, anon, authenticated;

-- Team: save one change to the draft (p_value null = drop it, back to the live value).
create or replace function public.draft_set(p_section text, p_key text, p_value jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_changes jsonb;
  v_key     text;
begin
  perform private.draft_allowed(p_section);
  -- The thing being changed must exist, and the value must look right.
  if p_section = 'settings' then
    select data_type into v_key from information_schema.columns where table_schema = 'public' and table_name = 'site_settings'
       and column_name = p_key and data_type in ('boolean', 'integer') and column_name <> 'id';
    if v_key is null then raise exception 'Unknown setting.'; end if;
    if p_value is not null and v_key = 'boolean' and jsonb_typeof(p_value) <> 'boolean' then raise exception 'Settings are on or off.'; end if;
    if p_value is not null and v_key = 'integer' and (jsonb_typeof(p_value) <> 'number' or (p_value #>> '{}')::numeric not between 1 and 1000
                                                    or (p_value #>> '{}')::numeric <> trunc((p_value #>> '{}')::numeric)) then
      raise exception 'Pick a whole number from 1 to 1,000.';
    end if;
  elsif p_section = 'emotions' then
    if not exists (select 1 from public.emotions where key = p_key) then raise exception 'Unknown emotion.'; end if;
  elsif p_section = 'scales' then
    if p_key !~ '^[1-8]$' then raise exception 'Unknown slider step.'; end if;
  elsif p_section = 'reactions' then
    -- A new reaction ({"new": true, emoji, label, color}), a removal ({"removed": true}) or a change.
    if p_value is not null and p_value ? 'new' then
      if p_key !~ '^[a-z_]{2,20}$' then raise exception 'Unknown reaction.'; end if;
      if exists (select 1 from public.reaction_types where key = p_key) then raise exception 'That reaction already exists.'; end if;
    elsif not exists (select 1 from public.reaction_types where key = p_key) then
      raise exception 'Unknown reaction.';
    end if;
    if p_value is not null and not (p_value ? 'removed') then
      if (p_value ? 'emoji' or p_value ? 'new') and char_length(coalesce(trim(p_value->>'emoji'), '')) not between 1 and 16 then raise exception 'Pick an emoji.'; end if;
      if p_value ? 'label' and char_length(trim(p_value->>'label')) > 30 then raise exception 'Names are up to 30 characters.'; end if;
      if p_value ? 'color' and coalesce(p_value->>'color', '') !~ '^#[0-9a-fA-F]{6}$' then raise exception 'That isn’t a colour.'; end if;
    end if;
  elsif p_section = 'assets' then
    if p_key not in ('monument', 'monument_float', 'memory', 'altar', 'altar_float', 'shrine', 'shrine_float', 'shrine_memory') then raise exception 'Unknown model.'; end if;
    if p_value is not null and not (p_value ? 'removed') and coalesce(p_value->>'path', '') !~ ('^' || p_key || '-[0-9]+\.(glb|gltf|fbx|obj|stl|ply|dae|3mf|usdz)$') then
      raise exception 'That upload didn’t work. Try again.';
    end if;
  elsif p_section = 'monuments' then
    if not exists (select 1 from public.statue where id::text = p_key) then raise exception 'That monument no longer exists.'; end if;
    if p_value is not null then
      for v_key in select jsonb_object_keys(p_value) loop
        if v_key not in ('title', 'mounted', 'latitude', 'longitude', 'heading_deg', 'heading_known', 'location_hint', 'indoor', 'city', 'address') then
          raise exception 'Unknown monument field.';
        end if;
      end loop;
      if p_value ? 'title' and char_length(trim(p_value->>'title')) not between 1 and 80 then raise exception 'Names are 1 to 80 characters.'; end if;
      if p_value ? 'city' and char_length(trim(p_value->>'city')) > 80 then raise exception 'City names are up to 80 characters.'; end if;
      if p_value ? 'address' and char_length(trim(p_value->>'address')) > 200 then raise exception 'Addresses are up to 200 characters.'; end if;
    end if;
  end if;
  if p_section in ('emotions', 'scales') and p_value is not null then
    if p_value ? 'color' and coalesce(p_value->>'color', '') !~ '^#[0-9a-fA-F]{6}$' then raise exception 'That isn’t a colour.'; end if;
    if p_value ? 'label' and char_length(trim(p_value->>'label')) not between 1 and 30 then raise exception 'Names are 1 to 30 characters.'; end if;
  end if;

  update public.site_draft d
     set changes = case
           when p_value is null then d.changes #- array[p_section, p_key]
           else jsonb_set(
             d.changes || jsonb_build_object(p_section, coalesce(d.changes->p_section, '{}'::jsonb)),
             array[p_section, p_key],
             case when p_section in ('emotions', 'scales', 'reactions', 'monuments')
                       and jsonb_typeof(d.changes->p_section->p_key) = 'object'
                  then (d.changes->p_section->p_key) || p_value   -- add to earlier changes to the same thing
                  else p_value end)
         end,
         updated_at = now(), updated_by = auth.uid()
   where d.id = 1
  returning d.changes into v_changes;
  -- Tidy: drop empty sections.
  update public.site_draft d set changes = (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from jsonb_each(d.changes) as e(k, v) where v <> '{}'::jsonb)
   where d.id = 1 returning d.changes into v_changes;
  return v_changes;
end;
$$;

-- Team: make every draft change live at once. Returns the old model files the website should delete.
create or replace function public.draft_publish()
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  c        jsonb;
  k        text;
  v        jsonb;
  v_old    text;
  v_remove text[] := '{}';
begin
  if not public.is_staff() then raise exception 'Only the team can publish.'; end if;
  select changes into c from public.site_draft where id = 1 for update;
  if coalesce(c->'assets', '{}') <> '{}' or coalesce(c->'monuments', '{}') <> '{}' then
    if not public.is_owner() then raise exception 'These changes include models or monuments, so an owner needs to publish them.'; end if;
  end if;

  for k, v in select * from jsonb_each(coalesce(c->'settings', '{}')) loop
    select data_type into v_old from information_schema.columns where table_schema = 'public' and table_name = 'site_settings'
       and column_name = k and data_type in ('boolean', 'integer') and column_name <> 'id';
    if v_old is not null then
      execute format('update public.site_settings set %I = %L::%s, updated_at = now() where id = 1', k, v #>> '{}', v_old);
    end if;
  end loop;
  v_old := null;
  for k, v in select * from jsonb_each(coalesce(c->'emotions', '{}')) loop
    update public.emotions set color = coalesce(v->>'color', color), label = coalesce(nullif(trim(v->>'label'), ''), label), updated_at = now()
     where key = k;
  end loop;
  for k, v in select * from jsonb_each(coalesce(c->'scales', '{}')) loop
    update public.scale_colors set color = coalesce(v->>'color', color), label = coalesce(nullif(trim(v->>'label'), ''), label), updated_at = now()
     where level = k::int;
  end loop;
  for k, v in select * from jsonb_each(coalesce(c->'reactions', '{}')) loop
    if v ? 'removed' then
      -- Removing a reaction takes its counts off every memory too.
      delete from public.reaction_types where key = k;
      update public.memories set reactions = reactions - k where reactions ? k;
    elsif v ? 'new' then
      insert into public.reaction_types (key, emoji, label, color, sort)
      values (k, trim(v->>'emoji'), coalesce(trim(v->>'label'), ''), coalesce(v->>'color', '#FFFFFF'),
              (select coalesce(max(sort), 0) + 1 from public.reaction_types))
      on conflict (key) do nothing;
    else
      update public.reaction_types set emoji = coalesce(nullif(trim(v->>'emoji'), ''), emoji),
             label = coalesce(trim(v->>'label'), label), color = coalesce(v->>'color', color), updated_at = now()
       where key = k;
    end if;
  end loop;
  if not exists (select 1 from public.reaction_types) then raise exception 'Keep at least one reaction.'; end if;
  if (select count(*) from public.reaction_types) > 12 then raise exception 'There can be up to 12 reactions.'; end if;
  for k, v in select * from jsonb_each(coalesce(c->'assets', '{}')) loop
    select path into v_old from public.site_assets where name = k;
    if v ? 'removed' then
      delete from public.site_assets where name = k;
    else
      insert into public.site_assets (name, path, size_bytes, updated_at)
      values (k, v->>'path', (v->>'size_bytes')::bigint, now())
      on conflict (name) do update set path = excluded.path, size_bytes = excluded.size_bytes, updated_at = now();
    end if;
    if v_old is not null and v_old is distinct from v->>'path' then v_remove := array_append(v_remove, v_old); end if;
  end loop;
  for k, v in select * from jsonb_each(coalesce(c->'monuments', '{}')) loop
    update public.statue set
      title         = coalesce(nullif(trim(v->>'title'), ''), title),
      mounted       = coalesce((v->>'mounted')::boolean, mounted),
      latitude      = case when v ? 'latitude'  then (v->>'latitude')::double precision  else latitude end,
      longitude     = case when v ? 'longitude' then (v->>'longitude')::double precision else longitude end,
      heading_deg   = coalesce((v->>'heading_deg')::double precision, heading_deg),
      heading_known = coalesce((v->>'heading_known')::boolean, heading_known),
      location_hint = coalesce(v->>'location_hint', location_hint),
      indoor        = coalesce((v->>'indoor')::boolean, indoor),
      city          = coalesce(trim(v->>'city'), city),
      address       = coalesce(trim(v->>'address'), address),
      updated_at    = now()
    where id = k::int;
  end loop;

  update public.site_draft set changes = '{}', updated_at = now(), updated_by = auth.uid() where id = 1;
  return jsonb_build_object('remove_files', to_jsonb(v_remove));
end;
$$;

-- Team: throw the draft away. Returns the draft-only model files the website should delete.
create or replace function public.draft_discard()
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  c jsonb;
  v_files text[];
begin
  if not public.is_staff() then raise exception 'Only the team can do that.'; end if;
  select changes into c from public.site_draft where id = 1 for update;
  if coalesce(c->'assets', '{}') <> '{}' or coalesce(c->'monuments', '{}') <> '{}' then
    if not public.is_owner() then raise exception 'These changes include models or monuments, so an owner needs to discard them.'; end if;
  end if;
  select coalesce(array_agg(value->>'path'), '{}') into v_files
    from jsonb_each(coalesce(c->'assets', '{}')) where value ? 'path';
  update public.site_draft set changes = '{}', updated_at = now(), updated_by = auth.uid() where id = 1;
  return jsonb_build_object('remove_files', to_jsonb(v_files));
end;
$$;


-- ---------------------------------------------------------------------------
-- Visitors: add a memory. Returns 'approved' or 'pending'.
-- If the visitor is signed in, the memory is linked to their account.
-- Errors start with BLOCKED: / RATE: / TOO_LONG: (the site shows the text after it).
-- ---------------------------------------------------------------------------
drop function if exists public.add_memory(text, text, text, text, text, text);        -- older versions
drop function if exists public.add_memory(text, text, text, text, text, text, text);
drop function if exists public.add_memory(text, text, text, text, text, text, text, bigint, smallint);
drop function if exists public.add_memory(text, text, text, text, text, text, text, bigint, smallint, int);

-- Visitors who aren't signed in can edit or delete a memory they just added while their browser
-- window stays open: the page makes a random edit key, keeps it only for that window, and sends it
-- with the memory. Only its fingerprint is stored here, and it stops working after 24 hours.
create table if not exists private.memory_edit_tokens (
  token_hash text primary key,
  memory_id  bigint not null references public.memories (id) on delete cascade,
  expires_at timestamptz not null default now() + interval '24 hours'
);
revoke all on private.memory_edit_tokens from public, anon, authenticated;
create or replace function public.add_memory(
  p_format text,
  p_title text,
  p_body text,
  p_author_name text default null,
  p_image_path text default null,
  p_source_file_name text default null,
  p_emotion text default null,
  p_discussion_id bigint default null,
  p_scale smallint default null,
  p_monument_id int default null,
  p_edit_token text default null
) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash    text := private.caller_hash();
  v_strikes int;
  v_recent  int;
  v_reasons text[] := '{}';
  v_status  text;
  v_id      bigint;
  v_set     public.site_settings;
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
  p_emotion := nullif(trim(lower(p_emotion)), '');
  if p_emotion is not null and not exists (select 1 from public.emotions where key = p_emotion) then
    raise exception 'Pick one of the listed emotions.';
  end if;
  v_set := private.settings();
  if p_discussion_id is null and not v_set.allow_main_memories then
    raise exception 'CLOSED: Adding memories to the monument is paused right now.';
  end if;
  if p_discussion_id is not null and not v_set.allow_discussion_memories then
    raise exception 'CLOSED: Adding memories to discussions is paused right now.';
  end if;
  if p_image_path is not null and not v_set.allow_photos then
    raise exception 'CLOSED: Photos are switched off right now. Remove the photo and try again.';
  end if;
  if p_format = 'document' and not v_set.allow_documents then
    raise exception 'CLOSED: Bringing text from a document is switched off right now. Type or paste it instead.';
  end if;
  if p_discussion_id is not null then
    if not exists (select 1 from public.discussions where id = p_discussion_id and status = 'approved') then
      raise exception 'That discussion isn’t open right now.';
    end if;
    p_emotion := null;                                   -- discussions use the slider instead
    -- The slider is required: it's the feeling that colours the altar's glow.
    if p_scale is null or p_scale not between 1 and 8 then raise exception 'NEEDS_SCALE: Move the slider to show how you feel about it.'; end if;
  else
    p_scale := null;                                     -- the main monument uses emotions
    -- Which monument: the one asked for, or the first one.
    if p_monument_id is null then select min(id) into p_monument_id from public.statue; end if;
    if not exists (select 1 from public.statue where id = p_monument_id) then
      raise exception 'That monument no longer exists.';
    end if;
  end if;
  if p_discussion_id is not null then p_monument_id := null; end if;

  select strikes into v_strikes from public.poster_addresses where ip_hash = v_hash;
  v_strikes := coalesce(v_strikes, 0);
  if v_strikes >= 4 then raise exception 'BLOCKED: Memories from this connection can’t be added right now.'; end if;

  delete from private.post_log where created_at < now() - interval '1 day';
  select count(*) into v_recent from private.post_log where ip_hash = v_hash and created_at > now() - interval '1 hour';
  if v_recent >= 10 then raise exception 'RATE: You’ve added a lot of memories this hour. Please try again later.'; end if;

  if p_image_path is not null and v_set.approve_photos then v_reasons := array_append(v_reasons, 'photo'); end if;
  if private.text_is_flagged(p_title || ' ' || p_body || ' ' || coalesce(p_author_name, '')) then
    v_reasons := array_append(v_reasons, 'words');
  end if;
  if v_strikes >= 2 then v_reasons := array_append(v_reasons, 'address'); end if;
  if v_set.approve_all_memories then v_reasons := array_append(v_reasons, 'review'); end if;

  v_status := case when cardinality(v_reasons) = 0 then 'approved' else 'pending' end;

  insert into public.memories (status, format, title, body, author_name, image_path, source_file_name,
                               review_reason, slot_index, approved_at, user_id, emotion, discussion_id, scale, monument_id)
  values (v_status, p_format, p_title, p_body, p_author_name, p_image_path, left(p_source_file_name, 200),
          nullif(array_to_string(v_reasons, ','), ''),
          case when v_status = 'approved' then nextval('public.memory_slot_seq') end,
          case when v_status = 'approved' then now() end,
          auth.uid(), p_emotion, p_discussion_id, p_scale, p_monument_id)
  returning id into v_id;

  insert into private.memory_posters (memory_id, ip_hash) values (v_id, v_hash);
  insert into private.post_log (ip_hash) values (v_hash);
  if p_edit_token is not null and char_length(p_edit_token) between 32 and 128 then
    delete from private.memory_edit_tokens where expires_at < now();
    insert into private.memory_edit_tokens (token_hash, memory_id)
    values (encode(sha256(convert_to(p_edit_token, 'UTF8')), 'hex'), v_id) on conflict do nothing;
  end if;

  if v_status = 'approved' then perform private.award_memory_points(v_id); end if;   -- connection points bonus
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
-- Accounts: edit or delete your own memories
-- ---------------------------------------------------------------------------

-- Edit the words of your memory. The same checks run again: a clean edit of a
-- memory that's on the monument stays on; anything flagged waits for review.
-- Returns the memory's status afterwards: 'approved' or 'pending'.
drop function if exists public.edit_my_memory(bigint, text, text, text);              -- older versions
drop function if exists public.edit_my_memory(bigint, text, text, text, text);
create or replace function public.edit_my_memory(
  p_memory_id bigint,
  p_title text,
  p_body text,
  p_author_name text default null,
  p_emotion text default null,
  p_scale smallint default null
) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_mem    public.memories;
  v_status text;
  v_reason text;
begin
  if auth.uid() is null then raise exception 'Sign in to edit your memories.'; end if;
  if not exists (select 1 from public.memories where id = p_memory_id and user_id = auth.uid()) then
    raise exception 'That memory isn’t yours, or it no longer exists.';
  end if;
  return private.edit_memory_core(p_memory_id, p_title, p_body, p_author_name, p_emotion, p_scale);
end;
$$;

-- The checks and the change shared by edit_my_memory (signed in) and edit_memory_with_token (not).
create or replace function private.edit_memory_core(
  p_memory_id bigint, p_title text, p_body text, p_author_name text, p_emotion text, p_scale smallint
) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_mem    public.memories;
  v_status text;
  v_reason text;
begin
  select * into v_mem from public.memories where id = p_memory_id;
  if not found then raise exception 'That memory no longer exists.'; end if;
  if v_mem.status = 'rejected' then raise exception 'The team removed this memory, so it can’t be edited.'; end if;

  p_title       := coalesce(trim(p_title), '');
  p_body        := coalesce(trim(p_body), '');
  p_author_name := nullif(trim(p_author_name), '');
  if p_body = '' then raise exception 'Write something first.'; end if;
  if char_length(p_body) > 2000 then raise exception 'TOO_LONG: Please shorten your memory to 2,000 characters.'; end if;
  if char_length(p_title) > 120 then raise exception 'TOO_LONG: Please shorten the title to 120 characters.'; end if;
  if char_length(coalesce(p_author_name, '')) > 40 then raise exception 'TOO_LONG: Please shorten the name to 40 characters.'; end if;
  p_emotion := nullif(trim(lower(p_emotion)), '');
  if p_emotion is not null and not exists (select 1 from public.emotions where key = p_emotion) then
    raise exception 'Pick one of the listed emotions.';
  end if;
  if v_mem.discussion_id is not null then
    p_emotion := null;
    if p_scale is not null and p_scale not between 1 and 8 then raise exception 'Pick a point on the slider.'; end if;
  else
    p_scale := null;
  end if;

  v_status := v_mem.status;
  v_reason := v_mem.review_reason;
  if private.text_is_flagged(p_title || ' ' || p_body || ' ' || coalesce(p_author_name, '')) then
    v_status := 'pending';
    if coalesce(v_reason, '') !~ '(^|,)words(,|$)' then
      v_reason := concat_ws(',', nullif(v_reason, ''), 'words');
    end if;
  end if;

  update public.memories
     set title = p_title, body = p_body, author_name = p_author_name, emotion = p_emotion, scale = p_scale,
         status = v_status, review_reason = v_reason, edited_at = now()
   where id = p_memory_id;

  return v_status;
end;
$$;
revoke all on function private.edit_memory_core(bigint, text, text, text, text, smallint) from public, anon, authenticated;

-- Not signed in: the memory your edit key belongs to (to show it for editing), or nothing.
create or replace function private.memory_for_token(p_token text)
returns bigint
language sql stable security definer set search_path = '' as $$
  select memory_id from private.memory_edit_tokens
   where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex') and expires_at > now();
$$;
revoke all on function private.memory_for_token(text) from public, anon, authenticated;

create or replace function public.memory_with_token(p_token text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', m.id, 'title', m.title, 'body', m.body, 'author_name', m.author_name, 'emotion', m.emotion,
                            'scale', m.scale, 'status', m.status, 'discussion_id', m.discussion_id, 'monument_id', m.monument_id,
                            'format', m.format, 'image_path', m.image_path,
                            'editable_until', (select expires_at from private.memory_edit_tokens
                                                where token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')))
    from public.memories m where m.id = private.memory_for_token(p_token);
$$;

create or replace function public.edit_memory_with_token(
  p_token text, p_title text, p_body text, p_author_name text default null, p_emotion text default null, p_scale smallint default null
) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare v_id bigint := private.memory_for_token(p_token);
begin
  if v_id is null then raise exception 'This memory can’t be edited any more (the window was closed, or it’s been a day). Sign in next time to keep editing.'; end if;
  return private.edit_memory_core(v_id, p_title, p_body, p_author_name, p_emotion, p_scale);
end;
$$;

-- Not signed in: delete the memory you just added. (Its photo, if any, is cleared up by the team.)
create or replace function public.delete_memory_with_token(p_token text)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_id bigint := private.memory_for_token(p_token);
begin
  if v_id is null then raise exception 'This memory can’t be deleted any more (the window was closed, or it’s been a day).'; end if;
  delete from private.memory_reports where memory_id = v_id;
  delete from private.memory_posters where memory_id = v_id;
  delete from public.memories        where id = v_id;
end;
$$;
revoke all on function public.memory_with_token(text) from public;
revoke all on function public.edit_memory_with_token(text, text, text, text, text, smallint) from public;
revoke all on function public.delete_memory_with_token(text) from public;
grant execute on function public.memory_with_token(text) to anon, authenticated;
grant execute on function public.edit_memory_with_token(text, text, text, text, text, smallint) to anon, authenticated;
grant execute on function public.delete_memory_with_token(text) to anon, authenticated;

-- Delete one of your memories for good. (The website deletes its photo first.)
create or replace function public.delete_my_memory(p_memory_id bigint)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in to delete your memories.'; end if;
  if not exists (select 1 from public.memories where id = p_memory_id and user_id = auth.uid()) then
    raise exception 'That memory isn’t yours, or it no longer exists.';
  end if;
  delete from private.memory_reports where memory_id = p_memory_id;
  delete from private.memory_posters where memory_id = p_memory_id;
  delete from public.memories        where id = p_memory_id;
end;
$$;

-- Delete your account and all your memories. (The website deletes their photos first.)
create or replace function public.delete_my_account()
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Sign in first.'; end if;
  delete from private.memory_reports where memory_id in (select id from public.memories where user_id = v_uid);
  delete from private.memory_posters where memory_id in (select id from public.memories where user_id = v_uid);
  delete from public.memories where user_id = v_uid;
  delete from private.team where user_id = v_uid;   -- refused if you're the last owner
  delete from auth.users where id = v_uid;
end;
$$;


-- ---------------------------------------------------------------------------
-- Team: moderation (owners and moderators)
-- ---------------------------------------------------------------------------

-- Approve (keeps an existing slot, otherwise gives the next one)
create or replace function public.approve_memory(p_memory_id bigint)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Only the team can do that.'; end if;

  delete from private.memory_reports where memory_id = p_memory_id;
  update public.memories
     set status        = 'approved',
         slot_index    = coalesce(slot_index, nextval('public.memory_slot_seq')),
         approved_at   = coalesce(approved_at, now()),
         review_reason = null,
         report_count  = 0
   where id = p_memory_id;
  perform private.award_memory_points(p_memory_id);   -- connection points bonus (signed-in posters)
end;
$$;

-- Reject = hide it in the team's "Rejected" list + 1 strike for the posting address.
-- Restore puts it back and takes the strike back; Delete removes it for good with no strike.
create or replace function public.reject_memory(p_memory_id bigint)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text;
begin
  if not public.is_staff() then raise exception 'Only the team can do that.'; end if;
  if not exists (select 1 from public.memories where id = p_memory_id and status <> 'rejected') then return; end if;

  select ip_hash into v_hash from private.memory_posters where memory_id = p_memory_id;
  if v_hash is not null then
    insert into public.poster_addresses (ip_hash, strikes, last_strike_at)
    values (v_hash, 1, now())
    on conflict (ip_hash) do update
      set strikes = public.poster_addresses.strikes + 1, last_strike_at = now();
  end if;

  delete from private.memory_reports where memory_id = p_memory_id;
  update public.memories
     set status = 'rejected', rejected_at = now(), struck = (v_hash is not null), report_count = 0
   where id = p_memory_id;
end;
$$;

-- Team: put a rejected memory back on its monument/discussion, and take back its strike.
create or replace function public.restore_memory(p_memory_id bigint)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_mem  public.memories;
  v_hash text;
begin
  if not public.is_staff() then raise exception 'Only the team can do that.'; end if;
  select * into v_mem from public.memories where id = p_memory_id and status = 'rejected';
  if not found then return; end if;
  if v_mem.struck then
    select ip_hash into v_hash from private.memory_posters where memory_id = p_memory_id;
    update public.poster_addresses set strikes = greatest(strikes - 1, 0) where ip_hash = v_hash;
  end if;
  update public.memories
     set status        = 'approved',
         slot_index    = coalesce(slot_index, nextval('public.memory_slot_seq')),
         approved_at   = coalesce(approved_at, now()),
         review_reason = null, rejected_at = null, struck = false
   where id = p_memory_id;
end;
$$;

-- Team: delete a memory for good, without a strike. (The website deletes the photo first.)
create or replace function public.delete_memory(p_memory_id bigint)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Only the team can do that.'; end if;
  delete from private.memory_reports where memory_id = p_memory_id;
  delete from private.memory_posters where memory_id = p_memory_id;
  delete from public.memories        where id = p_memory_id;
end;
$$;


-- ---------------------------------------------------------------------------
-- Team: membership (owners manage; anyone signed in can join with a code)
-- ---------------------------------------------------------------------------

-- The team list, for owners
create or replace function public.team_overview()
returns table (id bigint, label text, role text, joined boolean, account_email text,
               last_sign_in_at timestamptz, invite_expires timestamptz, added_at timestamptz, is_me boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'Only owners can see the team.'; end if;
  return query
    select t.id, t.label, t.role, t.user_id is not null, u.email::text, u.last_sign_in_at,
           t.invite_expires, t.added_at, coalesce(t.user_id = auth.uid(), false)
      from private.team t
      left join auth.users u on u.id = t.user_id
     order by (t.user_id is null), t.role, t.added_at;
end;
$$;

-- Create an invite. Returns the code to give to the person (shown once).
create or replace function public.create_team_invite(p_label text, p_role text)
returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_raw  text := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));
begin
  if not public.is_owner() then raise exception 'Only owners can invite people.'; end if;
  p_label := trim(coalesce(p_label, ''));
  if p_label = '' then raise exception 'Add a name or email so you know who the invite is for.'; end if;
  if p_role not in ('owner', 'moderator') then raise exception 'Choose owner or moderator.'; end if;
  insert into private.team (label, role, invite_hash, invite_expires, added_by)
  values (left(p_label, 120), p_role, encode(sha256(convert_to(v_raw, 'UTF8')), 'hex'), now() + interval '7 days', auth.uid());
  return substr(v_raw, 1, 4) || '-' || substr(v_raw, 5, 4) || '-' || substr(v_raw, 9, 4);
end;
$$;

-- Join the team with an invite code (while signed in). Returns your new role.
create or replace function public.join_team(p_code text)
returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid  uuid := auth.uid();
  v_key  text := 'join:' || coalesce(auth.uid()::text, '');
  v_hash text := encode(sha256(convert_to(upper(regexp_replace(coalesce(p_code, ''), '[^0-9A-Za-z]', '', 'g')), 'UTF8')), 'hex');
  v_row  private.team;
begin
  if v_uid is null then raise exception 'Sign in first, then enter your code.'; end if;
  if exists (select 1 from private.team where user_id = v_uid) then
    raise exception 'This account is already on the team.';
  end if;
  if (select count(*) from private.post_log where ip_hash = v_key and created_at > now() - interval '1 hour') >= 10 then
    raise exception 'RATE: Too many tries. Please wait an hour and try again.';
  end if;
  insert into private.post_log (ip_hash) values (v_key);

  select * into v_row from private.team
   where invite_hash = v_hash and user_id is null and invite_expires > now();
  if not found then raise exception 'That code isn’t valid or has expired. Ask an owner for a new one.'; end if;

  update private.team set user_id = v_uid, invite_hash = null, invite_expires = null where id = v_row.id;
  return v_row.role;
end;
$$;

-- Change someone's role
create or replace function public.set_team_role(p_id bigint, p_role text)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'Only owners can change roles.'; end if;
  if p_role not in ('owner', 'moderator') then raise exception 'Choose owner or moderator.'; end if;
  update private.team set role = p_role where id = p_id;
end;
$$;

-- Remove someone (or cancel an invite). Their visitor account stays.
create or replace function public.remove_team_member(p_id bigint)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'Only owners can remove people.'; end if;
  delete from private.team where id = p_id;
end;
$$;


-- ---------------------------------------------------------------------------
-- Discussions (mini altars)
-- ---------------------------------------------------------------------------

-- Start a discussion. Anyone can; the same checks as memories run (word filter, strikes, rate
-- limit). Optionally pinned to a spot. Returns {"id": .., "status": "approved" | "pending"}.
create or replace function public.create_discussion(
  p_title text,
  p_topic text,
  p_latitude double precision default null,
  p_longitude double precision default null,
  p_indoor boolean default false
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash    text := private.caller_hash();
  v_strikes int;
  v_reasons text[] := '{}';
  v_status  text;
  v_id      bigint;
  v_set     public.site_settings := private.settings();
begin
  if not v_set.allow_discussions then raise exception 'CLOSED: Starting discussions is paused right now.'; end if;
  if p_latitude is not null and not v_set.allow_pinning then raise exception 'CLOSED: Pinning discussions to a spot is switched off right now.'; end if;
  -- Only the team can pin a discussion when it's made. Others earn it (see pin_my_discussion).
  if p_latitude is not null and not public.is_staff() then
    raise exception 'CLOSED: New discussions can’t be pinned. Once it has enough memories, you can pin it from Your account (if you started it signed in).';
  end if;
  p_title := trim(coalesce(p_title, ''));
  p_topic := trim(coalesce(p_topic, ''));
  if p_title = '' then raise exception 'Give your discussion a title.'; end if;
  if p_topic = '' then raise exception 'Explain the topic in a sentence or two.'; end if;
  if char_length(p_title) > 80 then raise exception 'TOO_LONG: Please shorten the title to 80 characters.'; end if;
  if char_length(p_topic) > 1500 then raise exception 'TOO_LONG: Please shorten the topic to 1,500 characters.'; end if;
  if (p_latitude is null) <> (p_longitude is null)
     or (p_latitude is not null and (p_latitude not between -90 and 90 or p_longitude not between -180 and 180)) then
    raise exception 'That location doesn’t look right.';
  end if;
  if p_latitude is not null and private.pin_spot_problem(p_latitude, p_longitude) is not null then
    raise exception 'TOO_CLOSE: %', private.pin_spot_problem(p_latitude, p_longitude);
  end if;

  select strikes into v_strikes from public.poster_addresses where ip_hash = v_hash;
  v_strikes := coalesce(v_strikes, 0);
  if v_strikes >= 4 then raise exception 'BLOCKED: Discussions from this connection can’t be started right now.'; end if;
  if (select count(*) from private.post_log where ip_hash = v_hash and created_at > now() - interval '1 hour') >= 10 then
    raise exception 'RATE: You’ve posted a lot this hour. Please try again later.';
  end if;

  if private.text_is_flagged(p_title || ' ' || p_topic) then v_reasons := array_append(v_reasons, 'words'); end if;
  if v_strikes >= 2 then v_reasons := array_append(v_reasons, 'address'); end if;
  if v_set.approve_discussions then v_reasons := array_append(v_reasons, 'review'); end if;
  v_status := case when cardinality(v_reasons) = 0 then 'approved' else 'pending' end;

  insert into public.discussions (title, topic, status, review_reason, latitude, longitude, indoor, user_id)
  values (p_title, p_topic, v_status, nullif(array_to_string(v_reasons, ','), ''), p_latitude, p_longitude, coalesce(p_indoor, false), auth.uid())
  returning id into v_id;
  insert into private.discussion_posters (discussion_id, ip_hash) values (v_id, v_hash);
  insert into private.post_log (ip_hash) values (v_hash);
  return jsonb_build_object('id', v_id, 'status', v_status);
end;
$$;

-- Report a discussion. 3 reports hide it for review. Returns 'approved', 'pending' or 'ignored'.
create or replace function public.report_discussion(p_discussion_id bigint, p_reason text default null)
returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash  text := private.caller_hash();
  v_count int;
begin
  if not exists (select 1 from public.discussions where id = p_discussion_id and status = 'approved') then return 'ignored'; end if;
  insert into private.discussion_reports (discussion_id, ip_hash, reason) values (p_discussion_id, v_hash, left(p_reason, 300))
  on conflict do nothing;
  if not found then return 'ignored'; end if;
  select count(*) into v_count from private.discussion_reports where discussion_id = p_discussion_id;
  if v_count >= 3 then
    update public.discussions set report_count = v_count, status = 'pending', review_reason = 'reports' where id = p_discussion_id;
    return 'pending';
  end if;
  update public.discussions set report_count = v_count where id = p_discussion_id;
  return 'approved';
end;
$$;

-- Team: approve a discussion.
create or replace function public.approve_discussion(p_discussion_id bigint)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Only the team can do that.'; end if;
  delete from private.discussion_reports where discussion_id = p_discussion_id;
  update public.discussions set status = 'approved', review_reason = null, report_count = 0 where id = p_discussion_id;
end;
$$;

-- Team: reject = hide the discussion (and so its memories) in the "Rejected" list + 1 strike for
-- whoever started it. Restore brings it back and takes the strike back; Delete removes it for good.
create or replace function public.reject_discussion(p_discussion_id bigint)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text;
begin
  if not public.is_staff() then raise exception 'Only the team can do that.'; end if;
  if not exists (select 1 from public.discussions where id = p_discussion_id and status <> 'rejected') then return; end if;
  select ip_hash into v_hash from private.discussion_posters where discussion_id = p_discussion_id;
  if v_hash is not null then
    insert into public.poster_addresses (ip_hash, strikes, last_strike_at) values (v_hash, 1, now())
    on conflict (ip_hash) do update set strikes = public.poster_addresses.strikes + 1, last_strike_at = now();
  end if;
  delete from private.discussion_reports where discussion_id = p_discussion_id;
  update public.discussions
     set status = 'rejected', rejected_at = now(), struck = (v_hash is not null), report_count = 0
   where id = p_discussion_id;
end;
$$;

create or replace function public.restore_discussion(p_discussion_id bigint)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_disc public.discussions;
  v_hash text;
begin
  if not public.is_staff() then raise exception 'Only the team can do that.'; end if;
  select * into v_disc from public.discussions where id = p_discussion_id and status = 'rejected';
  if not found then return; end if;
  if v_disc.struck then
    select ip_hash into v_hash from private.discussion_posters where discussion_id = p_discussion_id;
    update public.poster_addresses set strikes = greatest(strikes - 1, 0) where ip_hash = v_hash;
  end if;
  update public.discussions set status = 'approved', review_reason = null, rejected_at = null, struck = false
   where id = p_discussion_id;
end;
$$;

-- Team: delete a discussion and its memories for good, without a strike.
-- (The website deletes the memories' photos first.)
create or replace function public.delete_discussion(p_discussion_id bigint)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Only the team can do that.'; end if;
  delete from private.memory_reports where memory_id in (select id from public.memories where discussion_id = p_discussion_id);
  delete from private.memory_posters where memory_id in (select id from public.memories where discussion_id = p_discussion_id);
  delete from private.discussion_reports where discussion_id = p_discussion_id;
  delete from private.discussion_posters where discussion_id = p_discussion_id;
  delete from public.discussions where id = p_discussion_id;
end;
$$;

-- Owners: delete a main monument and all its memories (the website deletes their photos first).
-- The last monument can't be deleted.
create or replace function public.delete_monument(p_monument_id int)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'Only owners can delete monuments.'; end if;
  if (select count(*) from public.statue) <= 1 then raise exception 'You need at least one monument. Unmount it instead.'; end if;
  delete from private.memory_reports where memory_id in (select id from public.memories where monument_id = p_monument_id);
  delete from private.memory_posters where memory_id in (select id from public.memories where monument_id = p_monument_id);
  delete from public.statue where id = p_monument_id;
  update public.site_draft set changes = changes #- array['monuments', p_monument_id::text] where id = 1;
end;
$$;

-- Creators (signed in): delete your own discussion and the memories in it.
create or replace function public.delete_my_discussion(p_discussion_id bigint)
returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if not exists (select 1 from public.discussions where id = p_discussion_id and user_id = auth.uid()) then
    raise exception 'That discussion isn’t yours, or it no longer exists.';
  end if;
  delete from private.memory_reports where memory_id in (select id from public.memories where discussion_id = p_discussion_id);
  delete from private.memory_posters where memory_id in (select id from public.memories where discussion_id = p_discussion_id);
  delete from private.discussion_reports where discussion_id = p_discussion_id;
  delete from private.discussion_posters where discussion_id = p_discussion_id;
  delete from public.discussions where id = p_discussion_id;
end;
$$;

-- A pinned discussion can't sit on top of a placed main monument (within 15 m) or another pinned
-- discussion (within 5 m). Returns a message to show, or null when the spot is fine.
create or replace function private.pin_spot_problem(p_latitude double precision, p_longitude double precision, p_discussion_id bigint default null)
returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v_name text;
  v_dist double precision;
begin
  select title, private.distance_m(p_latitude, p_longitude, latitude, longitude) into v_name, v_dist
    from public.statue where mounted and latitude is not null
   order by private.distance_m(p_latitude, p_longitude, latitude, longitude) limit 1;
  if v_dist is not null and v_dist < 15 then
    return format('This spot is %s m from the monument “%s”. Move at least 15 m away from it and try again.', round(v_dist), v_name);
  end if;
  v_dist := null;
  select title, private.distance_m(p_latitude, p_longitude, latitude, longitude) into v_name, v_dist
    from public.discussions where status = 'approved' and latitude is not null and id is distinct from p_discussion_id
   order by private.distance_m(p_latitude, p_longitude, latitude, longitude) limit 1;
  if v_dist is not null and v_dist < 5 then
    return format('“%s” is already pinned %s m from here. Move at least 5 m away and try again.', v_name, round(v_dist));
  end if;
  return null;
end;
$$;
revoke all on function private.pin_spot_problem(double precision, double precision, bigint) from public, anon, authenticated;

-- Creators (signed in): pin your discussion to where you're standing, once it has enough memories
-- (site setting pin_after_memories). Leave the location empty to unpin it.
create or replace function public.pin_my_discussion(
  p_discussion_id bigint,
  p_latitude double precision default null,
  p_longitude double precision default null,
  p_indoor boolean default false
) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_disc    public.discussions;
  v_count   int;
  v_problem text;
  v_set     public.site_settings := private.settings();
begin
  if auth.uid() is null then raise exception 'Sign in to pin your discussion.'; end if;
  select * into v_disc from public.discussions where id = p_discussion_id and user_id = auth.uid();
  if not found then raise exception 'Only whoever started this discussion (signed in) can pin it.'; end if;
  if p_latitude is null then   -- unpin
    update public.discussions set latitude = null, longitude = null where id = p_discussion_id;
    return;
  end if;
  if v_disc.status <> 'approved' then raise exception 'This discussion isn’t open right now.'; end if;
  if not v_set.allow_pinning then raise exception 'CLOSED: Pinning discussions to a spot is switched off right now.'; end if;
  select count(*) into v_count from public.memories where discussion_id = p_discussion_id and status = 'approved';
  if v_count < v_set.pin_after_memories then
    raise exception 'It needs % memories before it can be pinned (it has %).', v_set.pin_after_memories, v_count;
  end if;
  if p_longitude is null or p_latitude not between -90 and 90 or p_longitude not between -180 and 180 then
    raise exception 'That location doesn’t look right.';
  end if;
  v_problem := private.pin_spot_problem(p_latitude, p_longitude, p_discussion_id);
  if v_problem is not null then raise exception 'TOO_CLOSE: %', v_problem; end if;
  update public.discussions set latitude = p_latitude, longitude = p_longitude, indoor = coalesce(p_indoor, false)
   where id = p_discussion_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Emoji reactions
-- ---------------------------------------------------------------------------

-- Add or take back a reaction. One of each kind per person: signed-in people count once per
-- account; others once per device (p_device is a random id the website keeps on the device).
-- Returns {"counts": {...}, "mine": true | false}.
create or replace function public.react_memory(p_memory_id bigint, p_reaction text, p_device text default null)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_voter  text;
  v_key    text := 'react:' || private.caller_hash();
  v_mine   boolean;
  v_counts jsonb;
  v_points int := 0;
begin
  if not (private.settings()).allow_reactions then raise exception 'CLOSED: Reactions are switched off right now.'; end if;
  if auth.uid() is not null then
    v_voter := 'u:' || auth.uid()::text;
  elsif p_device ~ '^[0-9a-zA-Z-]{16,64}$' then
    v_voter := 'd:' || p_device;
  else
    raise exception 'Couldn’t react. Try reloading the page.';
  end if;
  if not exists (select 1 from public.memories where id = p_memory_id and status = 'approved') then
    raise exception 'That memory isn’t available.';
  end if;
  if not exists (select 1 from public.reaction_types where key = p_reaction) then
    raise exception 'Unknown reaction.';
  end if;
  if (select count(*) from private.post_log where ip_hash = v_key and created_at > now() - interval '1 hour') >= 200 then
    raise exception 'RATE: That’s a lot of reactions. Please wait a bit.';
  end if;
  insert into private.post_log (ip_hash) values (v_key);

  delete from private.memory_reactions where memory_id = p_memory_id and reaction = p_reaction and voter = v_voter;
  if found then
    v_mine := false;
  else
    insert into private.memory_reactions (memory_id, reaction, voter) values (p_memory_id, p_reaction, v_voter);
    v_mine := true;
    v_points := private.award_reaction_points(p_memory_id);   -- connection points (signed in)
  end if;

  select coalesce(jsonb_object_agg(reaction, n), '{}'::jsonb) into v_counts
    from (select reaction, count(*) as n from private.memory_reactions where memory_id = p_memory_id group by reaction) c;
  update public.memories set reactions = v_counts where id = p_memory_id;
  return jsonb_build_object('counts', v_counts, 'mine', v_mine, 'points', v_points);
end;
$$;

-- Which reactions you've given, for a list of memories (so your buttons show as pressed).
create or replace function public.my_reactions(p_memory_ids bigint[], p_device text default null)
returns table (memory_id bigint, reaction text)
language sql stable security definer set search_path = '' as $$
  select r.memory_id, r.reaction from private.memory_reactions r
   where r.memory_id = any (p_memory_ids)
     and r.voter = case when auth.uid() is not null then 'u:' || auth.uid()::text
                        when p_device ~ '^[0-9a-zA-Z-]{16,64}$' then 'd:' || p_device end;
$$;


-- ---------------------------------------------------------------------------
-- Who can call which function
-- (Supabase grants new functions to everyone; tighten that here.)
-- ---------------------------------------------------------------------------
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.add_memory(text, text, text, text, text, text, text, bigint, smallint, int, text)',
    'public.delete_monument(int)',
    'public.draft_set(text, text, jsonb)',
    'public.award_visit(text, bigint, double precision, double precision, double precision)',
    'public.claim_reward(bigint)',
    'public.memory_in_person(bigint, double precision, double precision, double precision)',
    'public.team_reward_claims()',
    'public.mark_reward_given(bigint, boolean)',
    'public.pin_my_discussion(bigint, double precision, double precision, boolean)',
    'public.draft_publish()',
    'public.draft_discard()',
    'public.report_memory(bigint, text)',
    'public.edit_my_memory(bigint, text, text, text, text, smallint)',
    'public.create_discussion(text, text, double precision, double precision, boolean)',
    'public.report_discussion(bigint, text)',
    'public.approve_discussion(bigint)',
    'public.reject_discussion(bigint)',
    'public.delete_my_discussion(bigint)',
    'public.react_memory(bigint, text, text)',
    'public.my_reactions(bigint[], text)',
    'public.delete_my_memory(bigint)',
    'public.delete_my_account()',
    'public.approve_memory(bigint)',
    'public.restore_memory(bigint)',
    'public.delete_memory(bigint)',
    'public.restore_discussion(bigint)',
    'public.delete_discussion(bigint)',
    'public.reject_memory(bigint)',
    'public.team_overview()',
    'public.create_team_invite(text, text)',
    'public.join_team(text)',
    'public.set_team_role(bigint, text)',
    'public.remove_team_member(bigint)',
    'public.my_role()'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end;
$$;

-- Visitors (signed in or not)
grant execute on function public.add_memory(text, text, text, text, text, text, text, bigint, smallint, int, text) to anon, authenticated;
grant execute on function public.report_memory(bigint, text)                   to anon, authenticated;
grant execute on function public.create_discussion(text, text, double precision, double precision, boolean) to anon, authenticated;
grant execute on function public.report_discussion(bigint, text)               to anon, authenticated;
grant execute on function public.react_memory(bigint, text, text)              to anon, authenticated;
grant execute on function public.my_reactions(bigint[], text)                  to anon, authenticated;
grant execute on function public.delete_monument(int)                       to authenticated;
grant execute on function public.draft_set(text, text, jsonb)               to authenticated;
grant execute on function public.award_visit(text, bigint, double precision, double precision, double precision) to authenticated;
grant execute on function public.claim_reward(bigint)                       to authenticated;
grant execute on function public.memory_in_person(bigint, double precision, double precision, double precision) to authenticated;
grant execute on function public.team_reward_claims()                       to authenticated;
grant execute on function public.mark_reward_given(bigint, boolean)         to authenticated;
grant execute on function public.pin_my_discussion(bigint, double precision, double precision, boolean) to authenticated;
grant execute on function public.draft_publish()                            to authenticated;
grant execute on function public.draft_discard()                            to authenticated;
grant execute on function public.restore_memory(bigint)                     to authenticated;
grant execute on function public.delete_memory(bigint)                      to authenticated;
grant execute on function public.restore_discussion(bigint)                 to authenticated;
grant execute on function public.delete_discussion(bigint)                  to authenticated;
grant execute on function public.approve_discussion(bigint)                    to authenticated;
grant execute on function public.reject_discussion(bigint)                     to authenticated;
grant execute on function public.delete_my_discussion(bigint)                  to authenticated;
-- Signed-in accounts (each function checks who you are)
grant execute on function public.my_role()                                     to authenticated;
grant execute on function public.edit_my_memory(bigint, text, text, text, text, smallint) to authenticated;
grant execute on function public.delete_my_memory(bigint)                      to authenticated;
grant execute on function public.delete_my_account()                           to authenticated;
grant execute on function public.join_team(text)                               to authenticated;
grant execute on function public.approve_memory(bigint)                        to authenticated;
grant execute on function public.reject_memory(bigint)                         to authenticated;
grant execute on function public.team_overview()                               to authenticated;
grant execute on function public.create_team_invite(text, text)                to authenticated;
grant execute on function public.set_team_role(bigint, text)                   to authenticated;
grant execute on function public.remove_team_member(bigint)                    to authenticated;


-- ---------------------------------------------------------------------------
-- Photo storage: private bucket. Visitors can upload; anyone can view photos of
-- approved memories (via short-lived links); authors see and delete their own;
-- the team sees and deletes all.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('memory-images', 'memory-images', false, 5242880, array['image/jpeg'])
on conflict (id) do update
  set public = false, file_size_limit = 5242880, allowed_mime_types = array['image/jpeg'];

drop policy if exists "memory-images: visitors upload"    on storage.objects;
drop policy if exists "memory-images: view approved"      on storage.objects;
drop policy if exists "memory-images: owner views all"    on storage.objects;
drop policy if exists "memory-images: owner deletes"      on storage.objects;
drop policy if exists "memory-images: authors view own"   on storage.objects;
drop policy if exists "memory-images: authors delete own" on storage.objects;
drop policy if exists "memory-images: team views all"     on storage.objects;
drop policy if exists "memory-images: team deletes"       on storage.objects;

create policy "memory-images: visitors upload" on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'memory-images' and name ~ '^img/[0-9a-f-]{36}\.jpg$');

create policy "memory-images: view approved" on storage.objects for select to anon, authenticated
  using (bucket_id = 'memory-images'
         and exists (select 1 from public.memories m where m.image_path = name and m.status = 'approved'));

create policy "memory-images: authors view own" on storage.objects for select to authenticated
  using (bucket_id = 'memory-images'
         and exists (select 1 from public.memories m where m.image_path = name and m.user_id = (select auth.uid())));

create policy "memory-images: authors delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'memory-images'
         and exists (select 1 from public.memories m where m.image_path = name and m.user_id = (select auth.uid())));

create policy "memory-images: team views all" on storage.objects for select to authenticated
  using (bucket_id = 'memory-images' and public.is_staff());

create policy "memory-images: team deletes" on storage.objects for delete to authenticated
  using (bucket_id = 'memory-images' and public.is_staff());


-- ---------------------------------------------------------------------------
-- Model storage: public bucket for the Unreal exports (monument and memory object).
-- Anyone can download them (the viewer needs to); only owners can upload or remove.
-- Each upload gets a new file name so phones never keep an old cached copy.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('site-assets', 'site-assets', true, 52428800, null)
on conflict (id) do update set public = true, file_size_limit = 52428800;

drop policy if exists "site-assets: owners upload" on storage.objects;
drop policy if exists "site-assets: owners list"   on storage.objects;
drop policy if exists "site-assets: owners update" on storage.objects;
drop policy if exists "site-assets: owners delete" on storage.objects;
create policy "site-assets: owners upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'site-assets' and name ~ '^(monument|monument_float|memory|altar|altar_float|shrine|shrine_float|shrine_memory)-[0-9]+\.(glb|gltf|fbx|obj|stl|ply|dae|3mf|usdz)$' and public.is_owner());
create policy "site-assets: owners list" on storage.objects for select to authenticated
  using (bucket_id = 'site-assets' and public.is_owner());
create policy "site-assets: owners update" on storage.objects for update to authenticated
  using (bucket_id = 'site-assets' and public.is_owner())
  with check (bucket_id = 'site-assets' and name ~ '^(monument|monument_float|memory|altar|altar_float|shrine|shrine_float|shrine_memory)-[0-9]+\.(glb|gltf|fbx|obj|stl|ply|dae|3mf|usdz)$' and public.is_owner());
create policy "site-assets: owners delete" on storage.objects for delete to authenticated
  using (bucket_id = 'site-assets' and public.is_owner());


-- Quick check: should return one row with mounted = false the first time.
select * from public.statue;
