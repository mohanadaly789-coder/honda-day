-- Daily Tracker (formerly Honda's Day) — Supabase schema, v6.3 scaffolding.
-- Run once in the Supabase SQL editor. Safe to re-run (idempotent guards).
-- SECURITY MODEL
--   * Every user-owned row carries user_id = auth.uid().
--   * Row Level Security is ON for every table; policies below are the
--     ONLY way the anon/authenticated API roles can touch data.
--   * The publishable/anon key is safe in the client ONLY because of RLS.
--   * The service_role key bypasses RLS: it must live ONLY in server
--     secrets (Cloudflare Worker / Supabase Edge Functions), never in
--     the app, never in git, never in chat.
--   * Google Drive backup tokens are NOT stored here. The optional Drive
--     safety backup uses the user's own Google consent (drive.file scope,
--     app-created files only) from the client; see supabase/README.md.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- profiles
create table if not exists public.profiles (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default '',
  display_name_ar text not null default '',
  display_name_en text not null default '',
  timezone text not null default 'Africa/Cairo',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- ------------------------------------------------------------- day records
-- One row per user per local calendar day. `data` is the exact day record
-- shape the app already uses (prayers/habits/quran/fasting/sleep/work/
-- hourlyLogs/reflection/deletedLogIds), so migration is copy + verify,
-- never a lossy transform. Per-day updated_at drives the existing merge.
create table if not exists public.day_records (
  user_id    uuid not null references auth.users (id) on delete cascade,
  date       date not null,
  data       jsonb not null default '{}'::jsonb,
  revision   bigint not null default 1,
  server_seq bigint generated always as identity,
  updated_at timestamptz not null default now(),
  primary key (user_id, date)
);
create index if not exists day_records_user_seq_idx
  on public.day_records (user_id, server_seq);
create index if not exists day_records_user_updated_idx
  on public.day_records (user_id, updated_at desc);

-- ----------------------------------------------------------- user documents
-- Small singleton documents per user: 'habits', 'library', 'settings'
-- (synced settings only — theme/language stay per-device and are never
-- uploaded), 'month_summaries' (lightweight streak/analytics index).
create table if not exists public.user_documents (
  user_id    uuid not null references auth.users (id) on delete cascade,
  kind       text not null check (kind in ('habits', 'library', 'settings', 'month_summaries', 'tasks')),
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, kind)
);

-- ---------------------------------------------------------- monthly archives
-- Confirmed month records: complete month + summary + SHA-256 checksum.
-- Never pruned by retention jobs. Re-confirming updates the single row
-- for that month (client warns first); edits after confirmation create a
-- new confirmed_at, they never silently rewrite history.
create table if not exists public.monthly_archives (
  user_id      uuid not null references auth.users (id) on delete cascade,
  month        text not null check (month ~ '^[0-9]{4}-[0-9]{2}$'),
  archive      jsonb not null,
  summary      jsonb not null default '{}'::jsonb,
  checksum     text not null,
  confirmed_at timestamptz not null default now(),
  device       text not null default '',
  app_version  text not null default '',
  version      integer not null default 1,
  primary key (user_id, month, version)
);

-- --------------------------------------------------------- push subscriptions
-- One row per device/browser subscription. The central push server reads
-- these with the service_role key; users can only manage their own.
create table if not exists public.push_subscriptions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  endpoint   text not null,
  p256dh     text not null,
  auth       text not null,
  prefs      jsonb not null default '{}'::jsonb,
  device     text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, endpoint)
);
create index if not exists push_subscriptions_user_idx
  on public.push_subscriptions (user_id);

-- ------------------------------------------------------------ backup metadata
-- Index of safety backups (user's own Drive files / exports). The backup
-- payload itself lives on the user's Drive, not here.
create table if not exists public.backup_metadata (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  kind       text not null default 'drive',
  file_name  text not null default '',
  checksum   text not null default '',
  day_count  integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists backup_metadata_user_created_idx
  on public.backup_metadata (user_id, created_at desc);

-- ---------------------------------------------------------------- health ping
-- Tiny table the keep-alive job reads a few times a day so a free project
-- does not look idle (see supabase/README.md). No user data.
create table if not exists public.health_ping (
  id         integer primary key,
  checked_at timestamptz not null default now()
);
insert into public.health_ping (id) values (1) on conflict (id) do nothing;

-- ==================================================================== RLS
alter table public.profiles           enable row level security;
alter table public.day_records        enable row level security;
alter table public.user_documents     enable row level security;
alter table public.monthly_archives   enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.backup_metadata    enable row level security;
alter table public.health_ping        enable row level security;

-- Own-rows-only policies. `with check` also blocks writing rows that
-- claim to belong to someone else.
do $$
declare t text;
begin
  foreach t in array array['profiles','day_records','user_documents',
                           'monthly_archives','push_subscriptions','backup_metadata']
  loop
    execute format('drop policy if exists %I on public.%I', t || '_select_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_update_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete_own', t);
    execute format('create policy %I on public.%I for select using (user_id = auth.uid())', t || '_select_own', t);
    execute format('create policy %I on public.%I for insert with check (user_id = auth.uid())', t || '_insert_own', t);
    execute format('create policy %I on public.%I for update using (user_id = auth.uid()) with check (user_id = auth.uid())', t || '_update_own', t);
    execute format('create policy %I on public.%I for delete using (user_id = auth.uid())', t || '_delete_own', t);
  end loop;
end $$;

-- Monthly archives are confirmed history: INSERT-ONLY from the client.
-- A correction is a new version row superseding the old, never an
-- overwrite. No update/delete policy = impossible via the API.
-- Account deletion still cascades from auth.users.
drop policy if exists monthly_archives_update_own on public.monthly_archives;
drop policy if exists monthly_archives_delete_own on public.monthly_archives;

-- Health ping: anyone may read the single row (keep-alive), nobody may
-- write it through the API.
drop policy if exists health_ping_read on public.health_ping;
create policy health_ping_read on public.health_ping for select using (true);

-- ------------------------------------------------------- profile auto-create
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (user_id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'display_name', ''))
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ==================================================================== grants
-- RLS policies alone are not enough: PostgREST roles also need table
-- privileges (the project was created without automatic API grants).
-- RLS above still restricts authenticated users to their own rows.
grant select on public.health_ping to anon, authenticated;
grant select, insert, update, delete on
  public.profiles, public.day_records, public.user_documents,
  public.push_subscriptions, public.backup_metadata
  to authenticated;
grant select, insert on public.monthly_archives to authenticated;

-- ==================================================================== avatars
-- Profile pictures. Run this block once (safe to re-run). Until it is
-- run, the app keeps the chosen photo as a local preview on that
-- device only and says so in Arabic/English.
alter table public.profiles add column if not exists avatar_url text not null default '';

insert into storage.buckets (id, name, public)
values ('avatars', 'avatars', true)
on conflict (id) do update set public = true;

-- Public read (avatar URLs are shown in the app header); each user can
-- only write inside their own folder: avatars/<auth.uid()>/avatar.jpg
drop policy if exists avatars_public_read on storage.objects;
create policy avatars_public_read on storage.objects
  for select using (bucket_id = 'avatars');

drop policy if exists avatars_insert_own on storage.objects;
create policy avatars_insert_own on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars'
              and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists avatars_update_own on storage.objects;
create policy avatars_update_own on storage.objects
  for update to authenticated
  using (bucket_id = 'avatars'
         and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'avatars'
              and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists avatars_delete_own on storage.objects;
create policy avatars_delete_own on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars'
         and (storage.foldername(name))[1] = auth.uid()::text);


-- ------------------------------------------------------------------ tasks
-- v6.12: tasks sync as a user_documents row kind='tasks'
-- ({ items: [...], deletedTaskIds: {...} }). Existing projects created
-- before v6.12 need this one-time constraint widening (safe to re-run):
alter table public.user_documents
  drop constraint if exists user_documents_kind_check;
alter table public.user_documents
  add constraint user_documents_kind_check
  check (kind in ('habits', 'library', 'settings', 'month_summaries', 'tasks'));
