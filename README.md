# Daily Tracker

Daily Tracker website (repo still `honda-day`; inside the app each user
sees their own x-day name, e.g. Mohanad's Day / يوم مهند) hosted with GitHub Pages — a personal life-management PWA:
hourly time tracking, flexible work shifts, five daily prayers, Islamic
habits, Quran reading (1 Juz/day), voluntary fasting (Mon/Thu + White Days),
sleep, a media/books library, analytics, streaks, calendar, Arabic/English
RTL, and dark/light mode. Single-file app (`index.html`) + `manifest.json` +
`sw.js`; data is stored locally under `myday_app_state_v3` with optional
Google Drive/Sheets sync via a Google Apps Script Web App URL.

## Sync (mobile ↔ website)

Both devices must use the **same** Apps Script `/exec` URL (Settings &
Drive, or "Copy Phone Link" and open it once on the phone). Sync is
**near-realtime, not instant push**: changes upload ~1s after they are made,
and Drive is checked on open, on return to the app, on reconnect, and every
minute while open. Every day record carries its own `updatedAt`, settings
have a separate clock, and conflicting edits resolve **per day** — a
settings/theme/language change can never make stale data look newer.
Auto-sync always pull-merges first and pushes back local changes the cloud
does not have yet. Automatic sync never adopts the cloud copy wholesale —
a local-only day or item survives a pull even when the cloud clock is
ahead — while shared records resolve by their per-day/per-item
timestamps. Discarding a stale device's data is the explicit Settings
action "Replace this device with cloud copy" (local snapshot first).
A failed local save (e.g. storage quota) shows a persistent banner
instead of a success toast, and the sync badge shows unsynced changes
honestly.
Hourly-log deletions propagate via per-day tombstones (90 days); deleting
a library item still does not propagate (union merge). Language, theme and
the sync URL are device-local and are never overwritten by another device.

**Backups:** a dated backup is created automatically every 6 hours while
the app is open — local rotation keeps the last 3 (byte-capped so copies never crowd out the live state), and cloud backups are
**real JSON files on Google Drive**, one folder per device:
`Honda's Day Backups/<device>/hondas-day-backup-YYYY-MM-DD-HHmm-<device>.json`
(set each device's name in Settings → Dated backups, e.g. Phone / Laptop;
the name is device-local and never syncs). Retention per device folder:
6-hourly keep last 28 (~7 days), the first backup of each ISO week is
tagged `-weekly` (keep 12), the first of each month `-monthly` (keep 60),
and pre-overwrite snapshots keep 28; pruned files go to Drive trash, never
hard-deleted. Each file is `{ meta, state }` — meta records device,
timestamp, reason, retention tier, app version, day count, first/last
date, payload bytes and a SHA-256 checksum that is verified on restore
(a mismatch refuses the restore). Settings lists backups from **all**
devices with a per-device storage summary (count + total size) and
one-tap restore; a file downloaded from Drive can also be re-imported
manually. The `MyDay_Backups` sheet tab remains as a redundant
index/fallback. Honest limit: backups only run while the app is opened
at least once per 6-hour window; if it stays closed longer, the backup
happens at the next open.

The Apps Script code is in the app under Settings → Setup Guide & Script.
Sheet tabs stay `MyDay` and `MyDay_CloudDB`, so existing data keeps working.
Script v6.2 adds the lock, conflict check, Fasting column, the
`MyDay_Backups` tab, Drive backup files and a **stale-save guard** (an
older/emptier device cannot overwrite the stored copy unless the user
explicitly force-saves after the in-app warning); redeploy it as a **new
version** (same `/exec` URL) to get those, old app versions remain
compatible. The script now uses DriveApp, so Google will ask for
**Drive authorization** on redeploy — approve it or backups stay
sheet-only (sync itself never breaks either way). The backup folders
appear automatically after the first backup.

**Monthly records:** each month becomes a confirmed archive — at month
start the app prompts (or Settings → Confirmed monthly records) to
"Confirm & archive" the finished month, writing ONE file
`Monthly Records/hondas-day-YYYY-MM.json` on Drive with every day record
of that month complete (prayers with times, hourly logs, habits,
fasting, Quran, sleep, work, reflection), summary stats (days
present/missing, prayer completion, fasting days, Quran juz, per-day
streak flags), a SHA-256 checksum, `confirmedAt` and device. Archives
are never pruned or deleted; re-confirming updates the single file.
Architecture: the app loads the current month light; a past month is
fetched from its single archive file only when opened (View/Download/
Restore month in Settings). A lightweight month-summary index
(`state.monthSummaries`, synced) keeps streaks/analytics totals working
without full past months loaded. Day data is **not** deleted by
default; optional manual **Lighten** (only after a checksum-verified
archive fetch + explicit confirm) removes that month's full day records
from active state, keeping the summary index — restore-month merges
them back, and merge/guard logic prevents other devices resurrecting a
lightened month. After confirming, optional manual cleanup trashes that
month's intermediate 6-hourly/weekly backups (monthly archives and
monthly-tier backups are never touched).

## Prayer times & Hijri date (online + offline)

Prayer times and the Hijri date are fetched online from the Aladhan API
(Egyptian General Authority by default, IANA timezone aware, so Egypt DST is
handled), cached per date/location/method, and refreshed for today, the
selected date and upcoming fasting days. Offline, an astronomical
calculation and the Intl `islamic-umalqura` calendar (plus the manual Hijri
offset setting) are used as fallback. The UI labels whether times/Hijri are
online or offline-calculated.

## Fasting (صيام)

Mondays, Thursdays and the White Days (13/14/15 of each Hijri month) are
detected automatically, with checkers, planning, streaks/stats, calendar
markers and an evening-before reminder (configurable time, default 20:00)
plus optional suhoor/iftar reminders. The dashboard fasting card appears
**only on an actual fasting day** (or as the evening-before reminder); the
upcoming list, history and evidence references live in the Fasting section.
No fasting is recommended on Eid al-Fitr, Eid al-Adha or the Days of
Tashreeq (11–13 Dhul-Hijjah) — 13 Dhul-Hijjah is excluded and the 16th is
suggested as a make-up day. In Ramadan the fast is recorded as obligatory.

## Notifications — honest limits

Local reminders (hourly, prayer, fasting, bedtime, review) fire while the
app is open or alive in the background, with notification actions/deep-links
(`?action=log-hour`, `?action=prayer-fajr`, `?action=fasting`, …), plus a
10-minute catch-up when you return to the app. Browsers do not guarantee
timers when a PWA is fully closed.

For **real closed-app delivery** there is now a Web Push server in
[`push/`](push/README.md): a single-file Cloudflare Worker (free tier, KV +
1-minute cron) that sends adhan / iftar−15 / suhoor / fasting-eve pushes at
the exact minute in each device's timezone. One-time setup (~10 min, no
code) is documented step-by-step in `push/README.md`; then paste the worker
URL into Settings → «إشعارات Push» and tap Enable. Cron granularity is
1 minute and final delivery timing is up to the browser vendor's push
service (usually seconds).

## Development

No build step: edit `index.html`, keep the single-file GitHub Pages deploy
working, and preserve the `myday_app_state_v3` data shape (additive fields
only). Run the smoke tests before merging:

```sh
node tests/smoke.js
```

They also run in GitHub Actions (`.github/workflows/smoke.yml`) on pushes
and pull requests, separately from the Pages deploy workflow.

### Roadmap (Phase 5, gradual)

Split `index.html` into CSS/JS modules step by step with tests at each
step, without changing the look or losing data; add a Web Push server if
closed-app reminders become essential; visual/design polish after
functionality is verified.


## v6.3 (2026-12-24, branch — not merged yet)

- Renamed publicly to **Daily Tracker** (manifest/title; installed
  name/icon may lag a day or two on Chrome's refresh cycle). Each user
  sets Arabic + English display names with a live x-day preview
  (يوم مهند / Mohanad's Day), switching with app language.
  Storage key `myday_app_state_v3`, Drive backup folder/filenames and
  monthly archive names are unchanged for compatibility.
- Prayer editing from the dashboard (pencil) now includes optional
  place — في الجامع / جماعة / لوحدي — and a per-prayer streak, also
  shown on dashboard cards and in the Prayers view. Monthly archive
  daily flags carry per-prayer completion + places.
- Dynamic unlogged gaps from where logging actually ends
  (15:30 → 15:30–16:00, 16:00–16:30), fill one block or the whole gap.
- Supabase per-user backend scaffolding: `supabase/schema.sql` (RLS
  `user_id = auth.uid()`), gated client auth/sync with offline queue,
  optional safety backup to the user's own Drive (`drive.file` only).
  Not live until the owner creates the project and fills the public
  config — see `supabase/README.md`. Drive/Apps Script remains the
  fallback; old data is never deleted or replaced automatically.
- Fast updates: service-worker checks on load/focus/online/visibility
  and every 5 minutes, with an in-app "new version ready" prompt
  instead of a surprise reload. APK/TWA evaluation:
  `docs/apk-and-updates.md` (TWA shell recommended, Capacitor not now).
- Push advanced fields folded away; one-tap enable stays visible.
