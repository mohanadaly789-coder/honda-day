# honda-day

Honda's Day website hosted with GitHub Pages — a personal life-management PWA:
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
minute while open. Conflicting edits from both devices are **merged**
(days/library/habits unioned, completed prayers/habits/fasts win) instead of
silently overwriting, and a local backup snapshot is taken before any cloud
apply or JSON import (Settings → Restore Local Backup). Known merge limit:
deleting a library item or hourly log on one device does not delete it on
the other (union merge). Language, theme and the sync URL are device-local
and are never overwritten by another device.

The Apps Script code is in the app under Settings → Setup Guide & Script.
Sheet tabs stay `MyDay` and `MyDay_CloudDB`, so existing data keeps working.
Script v5 adds a lock, a version/conflict check and a Fasting summary
column; redeploy it as a **new version** to get those, old app versions
remain compatible.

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
