# Daily Tracker — Supabase backend (per-user accounts)

Status: **scaffolding, not live yet.** The app runs exactly as before
(local `myday_app_state_v3` + optional Drive/Apps Script sync) until a
Supabase project exists and its **public** config is filled in. Nothing
is migrated or deleted automatically; migration later is copy + verify,
with the old data kept as backup.

## What each user gets

- Their own account (Google sign-in or email magic link). Signing in
  with the same account on phone and website links the devices — no
  sync URL to copy, no script to deploy, no keys to paste.
- Their data isolated by Row Level Security: every row carries
  `user_id = auth.uid()` and policies only allow own rows
  (`supabase/schema.sql`).
- Offline-first: the app always saves locally first; changes queue and
  upload when online, merges use the same per-day `updatedAt` rules as
  the Drive sync hardening.
- Optional safety backup to **their own** Google Drive, presented in
  the app as a backup for safety. It requests only the `drive.file`
  scope (files the app itself created), never full Drive access, and
  the app works fully without it.
- Notifications: one tap on "Enable notifications". The central push
  server (existing Cloudflare Worker direction) holds the VAPID keys;
  users never see server URLs or secrets. Advanced fields stay folded
  away in Settings for the owner only.
- Monthly confirmed records, checksum, summary index and retention
  carry over: `monthly_archives` rows are never pruned and cannot be
  deleted from the client.

## One-time owner setup (Mohanad, ~10 minutes, guided step by step)

1. Create a free project at supabase.com (any name/region close to
   Egypt, e.g. Frankfurt). Save the database password in a password
   manager — never send it in chat.
2. SQL Editor → paste `supabase/schema.sql` → Run.
3. Authentication → Providers → enable **Google** (needs a Google
   Cloud OAuth client; redirect URI is shown on that page) and keep
   **Email** enabled for magic links.
4. Authentication → URL Configuration → Site URL = the GitHub Pages
   URL; add the same URL under Redirect URLs.
5. Project Settings → API → copy **Project URL** and the
   **anon / publishable key** into `SUPABASE_CONFIG` in `index.html`
   (these two are public by design; RLS is what protects data).
   The **service_role key is secret**: it goes only into server
   secrets (Cloudflare Worker) when the central push server is wired,
   never into the app or git or chat.

Until step 5 lands, the account card in Settings explains that
accounts are not switched on yet and everything keeps working as today.

## Keep-alive (free tier)

Free projects pause after ~7 days of very low database activity.
Pausing does **not** delete data (restorable from the dashboard for up
to a year), and normal daily use keeps a project active. As a belt
and braces, a scheduled job can read `public.health_ping` a few times
a day with the anon key, and the app keeps a local queue so a paused
backend never loses edits — they sync when it resumes. The only
official guarantee against pausing is a paid plan; that decision
belongs to when real users depend on it.

## Data model notes

- `day_records.data` is the existing day-record JSON verbatim
  (including prayer `place`: `mosque` / `congregation` / `alone`),
  so old backups and monthly archives stay readable.
- `user_documents` holds habits, library, synced settings and the
  month-summary index. Theme and language are per-device and are
  never uploaded.
- `profiles.display_name_ar` / `display_name_en` are the names shown
  inside the app in the x-day style (يوم مهند / Mohanad's Day) while
  the public app name is **Daily Tracker**.
- Merge is per-section/per-entry inside the day JSON (existing
  `mergeDayRecords`), never whole-day last-write-wins; `revision` +
  `server_seq` support optimistic concurrency and delta pulls later.
  Monthly archives are insert-only version rows.
- Backup filenames on Drive keep the existing
  `hondas-day-backup-…` / `hondas-day-YYYY-MM.json` names so old
  backups and archives remain restorable; new safety backups may use
  `daily-tracker-backup-…` and the importer accepts both.
