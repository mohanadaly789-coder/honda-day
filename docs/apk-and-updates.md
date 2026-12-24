# Fast updates & the APK question

Requirement: any edit should reach the installed app quickly, and the
setup must stay organized. Mohanad is open to an APK if it helps.

## Recommendation: PWA stays the source of truth; add a TWA shell

A Trusted Web Activity (TWA) is a thin Android package that opens the
live site full-screen in Chrome. It is not a copy of the app:

- **Update speed = PWA speed.** Web deploys appear on next open; no
  rebuild, no store review. The shell only needs rebuilding for
  icon/name/permission/target-SDK changes.
- **Zero data migration.** A TWA shares Chrome's storage for the
  origin: same `localStorage` (`myday_app_state_v3`), service worker
  and Web Push subscriptions. Existing data and reminders keep working.
- **Push keeps working** with notification delegation enabled in
  Bubblewrap, so notifications post under the app's name/icon.

Capacitor is **not** recommended now: bundled assets mean rebuild +
redistribute for every edit (or a paid OTA service), WebView storage
starts empty (data migration + two silos), and Web Push would have to
be rebuilt natively on FCM.

## What makes updates fast in the PWA itself (v6.3)

- Service worker checks for a new version on load, focus, reconnect,
  visibility return, and every 5 minutes while open
  (`updateViaCache: 'none'`, so the check itself is never stale).
- When a new version is ready the user gets a simple in-app banner —
  "A new version is ready — Update now / Later" — instead of a
  surprise reload. Updating only swaps cached code; local data,
  settings and sync links are untouched.
- HTML/manifest are network-first with offline fallback, so a fresh
  deploy is picked up on the next online open even before the banner.

Honest limits: manifest name/icon/theme changes (e.g. the rename to
**Daily Tracker**) are refreshed by Chrome on its own roughly-daily
cycle and can lag a day or two on the home screen; code updates are
the fast path. Uninstall/reinstall forces the new name/icon but must
only be done after a backup export + sync.

## TWA gotchas to decide before building

1. **Digital Asset Links live at the host root**:
   `https://mohanadaly789-coder.github.io/.well-known/assetlinks.json`.
   The project repo (`/honda-day/`) cannot serve that path; it needs a
   root user-site repo (`mohanadaly789-coder.github.io`) with
   `.well-known/assetlinks.json` + `.nojekyll`, or a custom domain.
   Wrong/missing file = app still works but shows a Chrome URL bar.
2. **Origin is permanent-ish.** `localStorage` is origin-bound, so
   moving to a custom domain later needs data migration via account
   sync or export/import. Decide the final origin before Play Store.
3. **Keystore discipline.** One signing key signs every future update;
   back it up in two places, never commit it. Losing it means users
   must uninstall/reinstall.
4. **Sideload first** (free, personal trial, PWA left installed):
   verify no URL bar, existing data present, closed-app push under
   the app name, offline open, and a trivial web deploy appearing on
   next open. Play Store later: $25 developer account, `.aab`,
   privacy policy + data-safety form, add Play's app-signing
   fingerprint to `assetlinks.json`, and new personal accounts need
   a closed test (12 testers × 14 days) before production.

## Steps when approved

1. Audit manifest/icons/SW scope (PWABuilder does this check).
2. Decide final origin + package ID (cannot change after Play upload).
3. Generate shell with Bubblewrap (reproducible, kept in a separate
   `android-twa/` folder/repo), notifications delegation on.
4. Publish `assetlinks.json` at the host root; verify over HTTPS.
5. Sideload test on Mohanad's phone against the checklist above.
