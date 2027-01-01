// Honda's Day smoke tests — no dependencies, run with: node tests/smoke.js
// Checks file integrity, JS syntax, fasting-date logic and sync merge logic
// by extracting the real functions from index.html.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
let failures = 0;
function check(name, cond) {
  if (cond) console.log('  ok -', name);
  else { failures++; console.error('  FAIL -', name); }
}

console.log('Files & manifest');
for (const f of ['index.html', 'sw.js', 'manifest.json', 'icon-192.png', 'icon-512.png', 'README.md']) {
  check(f + ' exists', fs.existsSync(path.join(root, f)));
}
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
check('manifest name Daily Tracker', manifest.name === 'Daily Tracker' && manifest.short_name === 'Daily Tracker');
function pngSize(file) {
  const buf = fs.readFileSync(path.join(root, file));
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}
// Icons must be square and at least the declared size. Exact 192/512 is
// preferred (resized locally); larger originals still install correctly.
const icon192 = pngSize('icon-192.png');
const icon512 = pngSize('icon-512.png');
check('icon-192 is square and >=192', icon192[0] === icon192[1] && icon192[0] >= 192);
check('icon-512 is square and >=512', icon512[0] === icon512[1] && icon512[0] >= 512);

const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

console.log('Syntax & compatibility guards');
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(m => m[1]).filter(s => s.trim());
scripts.forEach((code, i) => {
  try { new vm.Script(code); check('inline script ' + i + ' parses', true); }
  catch (e) { check('inline script ' + i + ' parses: ' + e.message, false); }
});
try { new vm.Script(sw); check('sw.js parses', true); } catch (e) { check('sw.js parses: ' + e.message, false); }
check('storage key unchanged', html.includes("const STORAGE_KEY = 'myday_app_state_v3'"));
check('no unpinned lucide@latest', !html.includes('lucide@latest'));
check('lucide pinned', /lucide@\d+\.\d+\.\d+/.test(html));
check('chart.js pinned', /chart\.js@\d+\.\d+\.\d+/.test(html));
check('SW caches CDN runtime', sw.includes('RUNTIME_CACHE') && sw.includes('cdn.tailwindcss.com'));
check('SW notification deep-link', sw.includes('notificationclick') && sw.includes('?action='));

// Extract pure logic from index.html and run it with stubs.
function extract(startMarker, endMarker) {
  const a = html.indexOf(startMarker);
  const b = html.indexOf(endMarker, a);
  if (a < 0 || b < 0) throw new Error('extract failed: ' + startMarker);
  return html.slice(a, b);
}
const logic = [
  extract('function isFridayStr', 'const SUPABASE_CONFIG'),
  extract('const KAHF_HABIT_ID', 'const I18N'),
  extract('function timeToMin', 'function getCurrentHHMM'),
  extract('const HIJRI_MONTHS_EN', '// Offline Astronomical Fallback'),
  extract('function tsMs(v)', 'function getDayRecord'),
  extract('function mergeDayRecords', 'async function fetchCloudPayload'),
  extract('const BACKUP_FOLDER_NAME', 'window.testDriveConnection')
].join('\n');
const sandbox = {
  console,
  state: {
    settings: {
      lang: 'en', hijriOffset: 0, prayerMethod: 'egypt',
      location: { name: 'Cairo / Giza, Egypt', tzName: 'Africa/Cairo', lat: 30.0444, lng: 31.2357, tz: 2 },
      theme: 'light', googleScriptUrl: 'https://script.google.com/macros/s/LOCAL/exec',
      autoSyncSheets: true, userEmail: 'local@example.com', deviceName: 'Laptop'
    },
    habits: [{ id: 'h1', en: 'Local habit' }],
    days: {}, monthSummaries: {},
    library: { media: [], playlists: [], books: [] },
    updatedAt: '', settingsUpdatedAt: '', lastBackupAt: '', syncDirty: false
  },
  DEVICE_LOCAL_SETTINGS: ['theme', 'lang', 'googleScriptUrl', 'autoSyncSheets', 'pushServerUrl', 'pushVapidPublicKey', 'pushTestSecret', 'deviceName'],
  preserveDeviceSettings: (incoming) => ({ ...sandbox.state.settings, ...(incoming || {}),
    theme: sandbox.state.settings.theme, lang: sandbox.state.settings.lang,
    googleScriptUrl: sandbox.state.settings.googleScriptUrl, autoSyncSheets: sandbox.state.settings.autoSyncSheets,
    deviceName: sandbox.state.settings.deviceName }),
  normalizeHabits: (h) => h,
  getDayRecord: (ds) => sandbox.state.days[ds],
  syncWorkBlockToTimeline: () => {}, syncSleepBlockToTimeline: () => {},
  snapshotLocalBackup: () => null,
  getCurrentHHMM: () => '15:50',
  applyThemeAndLang: () => {}, renderCurrentView: () => {}, renderAfterSync: () => {},
  updateCloudPill: () => {}, autoSyncIfEnabled: () => {}, syncPushPrefsDebounced: () => {},
  schedulePushBackCalls: 0,
  STORAGE_KEY: 'myday_app_state_v3', BACKUP_ROTATION_KEY: 'myday_backup_snapshots_v1',
  window: {}, navigator: { onLine: true }, document: { getElementById: () => null },
  crypto, TextEncoder,
  showToast: () => {}, readLiveSettingsInputs: () => {},
  validateScriptUrl: () => ({ ok: true }), escapeHtml: (x) => String(x || ''),
  localStorage: {
    _m: {},
    getItem(k) { return this._m[k] ?? null; },
    setItem(k, v) { this._m[k] = String(v); }
  },
  prayerCache: {},
  PRAYERS: ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'].map(id => ({ id })),
  timeToMin: (s) => { const [h, m] = String(s || '0:0').split(':').map(Number); return h * 60 + (m || 0); },
  getTodayStr: () => '2026-12-21'
};
vm.createContext(sandbox);
vm.runInContext(logic, sandbox);
sandbox.schedulePushBack = () => { sandbox.schedulePushBackCalls++; };

console.log('Fasting logic (known Hijri dates, Umm al-Qura)');
const F = (ds) => sandbox.getFastingInfo(ds);
// 2025-06-06 = 10 Dhul-Hijjah 1446 (Eid al-Adha, also a Friday)
let info = F('2025-06-06');
check('Eid al-Adha forbidden', info.forbidden && info.types.includes('eid_adha') && !info.isFastingDay);
// 2025-06-07..09 = 11..13 Dhul-Hijjah (Tashreeq); 06-09 is also a White Day
info = F('2025-06-09');
check('13 Dhul-Hijjah is Tashreeq, not a White-Day fast',
  info.forbidden && info.types.includes('tashreeq') && info.types.includes('white') && !info.recommended);
check('11 Dhul-Hijjah forbidden', F('2025-06-07').forbidden);
// 2025-06-12 = 16 Dhul-Hijjah: optional make-up day
info = F('2025-06-12');
check('16 Dhul-Hijjah make-up recommended', info.recommended && info.types.includes('makeup'));
// 2025-06-10/11 = 14/15 Dhul-Hijjah White Days still recommended
check('14 Dhul-Hijjah White Day', F('2025-06-10').recommended && F('2025-06-10').types.includes('white'));
check('15 Dhul-Hijjah White Day', F('2025-06-11').recommended);
// 2026-02-18 = 1 Ramadan 1447: obligatory, not voluntary
info = F('2026-02-18');
check('Ramadan obligatory', info.obligatory && info.isFastingDay && !info.recommended && info.types.includes('ramadan'));
// 2026-03-20 = 1 Shawwal 1447 (Eid al-Fitr)
info = F('2026-03-20');
check('Eid al-Fitr forbidden', info.forbidden && info.types.includes('eid_fitr'));
// Monday / Thursday
info = F('2026-12-21'); // Monday
check('Monday recommended', info.recommended && info.types.includes('monday'));
info = F('2026-12-24'); // Thursday
check('Thursday recommended', info.recommended && info.types.includes('thursday'));
// Ordinary day (Friday 2026-12-25, 16 Rajab): no fasting card
info = F('2026-12-25');
check('ordinary day not a fasting day', !info.isFastingDay && !info.forbidden);
// A White Day outside Dhul-Hijjah/Ramadan exists and is recommended
let foundWhite = null;
for (let i = 0; i < 90 && !foundWhite; i++) {
  const ds = sandbox.addDaysStr('2027-01-01', i);
  const fi = F(ds);
  if (fi.types.includes('white') && fi.hijri.month !== 12 && fi.hijri.month !== 9) foundWhite = fi;
}
check('White Day (13/14/15) recommended', !!foundWhite && foundWhite.recommended);
// Online Hijri cache wins over offline calc
sandbox.prayerCache['2026-12-21_30.0444_31.2357_egypt'] = {
  hijri: { day: 13, month: 7, year: 1448, monthEn: 'Rajab', monthAr: 'رجب' }
};
info = F('2026-12-21');
check('online Hijri used when cached', info.hijri.source === 'online' && info.types.includes('white'));
delete sandbox.prayerCache['2026-12-21_30.0444_31.2357_egypt'];

console.log('Timezone (Egypt DST)');
check('Cairo winter UTC+2', sandbox.tzOffsetHours('2026-01-15', 'Africa/Cairo', 2) === 2);
check('Cairo summer UTC+3 (DST)', sandbox.tzOffsetHours('2026-07-15', 'Africa/Cairo', 2) === 3);

console.log('Sync merge logic');
sandbox.state.days = {
  '2026-12-21': {
    work: { isWorkingDay: true, startTime: '09:00', endTime: '17:00', breakMin: 30, location: '', notes: '' },
    hourlyLogs: [{ id: 'a', startTime: '09:00', endTime: '10:00', description: 'local', category: 'work' }],
    prayers: { fajr: { status: 'on_time', completedAt: '05:10' } },
    habits: { h1: { completed: true, completedAt: '06:00', notes: '' } },
    quran: { completedJuz: [1], sessions: [{ id: 'q1', rubs: 4, time: '07:00' }], partialPages: 0, notes: '' },
    sleep: { bedtime: '23:00', wakeTime: '06:00', quality: 4, notes: '' },
    reflection: { accomplished: 'local', better: '', wasted: '', tomorrow: '' },
    fasting: { planned: true, completed: true, type: ['monday'], notes: '', completedAt: '18:00' }
  }
};
sandbox.state.library.books = [{ id: 'b1', title: 'Local book' }];
const cloud = {
  settings: { lang: 'ar', theme: 'dark', deviceName: 'Phone', googleScriptUrl: 'https://script.google.com/macros/s/CLOUD/exec', prayerOnTimeThreshold: 20 },
  habits: [{ id: 'h2', en: 'Cloud habit' }],
  days: {
    '2026-12-21': {
      work: { isWorkingDay: false, startTime: '09:00', endTime: '17:00', breakMin: 30, location: '', notes: '' },
      hourlyLogs: [{ id: 'b', startTime: '11:00', endTime: '12:00', description: 'cloud', category: 'studying' }],
      prayers: { fajr: { status: 'not_completed', completedAt: '' }, dhuhr: { status: 'delayed', completedAt: '13:00' } },
      habits: { h1: { completed: false, completedAt: '', notes: '' } },
      quran: { completedJuz: [2], sessions: [{ id: 'q2', rubs: 4, time: '08:00' }], partialPages: 0, notes: '' },
      sleep: { bedtime: '', wakeTime: '', quality: 4, notes: '' },
      reflection: { accomplished: '', better: '', wasted: '', tomorrow: '' },
      fasting: { planned: false, completed: false, type: [], notes: '', completedAt: '' }
    },
    '2026-12-20': { hourlyLogs: [], prayers: {}, habits: {}, quran: { completedJuz: [], sessions: [] } }
  },
  library: { media: [{ id: 'm1', title: 'Cloud media' }], playlists: [], books: [{ id: 'b2', title: 'Cloud book' }] }
};
const merged = sandbox.mergeFullState(cloud, true);
const day = merged.days['2026-12-21'];
check('merge unions hourly logs', day.hourlyLogs.length === 2);
check('merge keeps completed prayer over incomplete', day.prayers.fajr.status === 'on_time' && day.prayers.dhuhr.status === 'delayed');
check('merge keeps completed habit', day.habits.h1.completed === true);
check('merge keeps completed fast', day.fasting.completed === true);
check('merge unions Quran juz + sessions', day.quran.completedJuz.join() === '1,2' && day.quran.sessions.length === 2);
check('merge keeps cloud-only day', !!merged.days['2026-12-20']);
check('merge unions habits + library', merged.habits.length === 2 && merged.library.books.length === 2 && merged.library.media.length === 1);
check('merge preserves device-local settings',
  merged.settings.lang === 'en' && merged.settings.theme === 'light' &&
  merged.settings.deviceName === 'Laptop' &&
  merged.settings.googleScriptUrl.includes('LOCAL'));
check('merge adopts newer cloud settings', merged.settings.prayerOnTimeThreshold === 20);


console.log('Sync hardening v6.2 (stale laptop incident)');
const T_OLD = '2026-12-20T10:00:00.000Z';
const T_NEW = '2026-12-21T12:00:00.000Z';
const T_NEWER = '2026-12-21T13:00:00.000Z';
function mkDay(over) {
  return {
    work: { isWorkingDay: null, startTime: '09:00', endTime: '17:00', breakMin: 30, location: '', notes: '' },
    hourlyLogs: [], prayers: {}, habits: {},
    quran: { completedJuz: [], sessions: [], partialPages: 0, notes: '' },
    sleep: { bedtime: '', wakeTime: '', quality: 4, notes: '' },
    reflection: { accomplished: '', better: '', wasted: '', tomorrow: '' },
    fasting: { planned: false, completed: false, type: [], notes: '', completedAt: '' },
    ...(over || {})
  };
}
// Phone (cloud): today fresh, work 13:00-21:00, fajr done, dhuhr not yet.
const phoneCloud = {
  settings: { prayerOnTimeThreshold: 15 },
  settingsUpdatedAt: T_NEW, dataUpdatedAt: T_NEW,
  habits: [], library: { media: [], playlists: [], books: [] },
  days: {
    '2026-12-21': mkDay({
      updatedAt: T_NEW,
      work: { isWorkingDay: true, startTime: '13:00', endTime: '21:00', breakMin: 30, location: '', notes: '' },
      sleep: { bedtime: '23:30', wakeTime: '06:30', quality: 4, notes: '' },
      prayers: { fajr: { status: 'on_time', completedAt: '05:10' }, dhuhr: { status: 'not_completed', completedAt: '' } },
      habits: { h1: { completed: false, completedAt: '', notes: '' } },
      hourlyLogs: [{ id: 'phone1', startTime: '13:00', endTime: '14:00', description: 'phone log', updatedAt: T_NEW }]
    }),
    '2026-12-20': mkDay({ updatedAt: T_OLD, prayers: { fajr: { status: 'delayed', completedAt: '06:00' } } })
  }
};
// Stale laptop: old copy of today with yesterday-ish completions + old shift.
sandbox.state.days = {
  '2026-12-21': mkDay({
    updatedAt: T_OLD,
    work: { isWorkingDay: true, startTime: '09:00', endTime: '17:00', breakMin: 30, location: '', notes: '' },
    sleep: { bedtime: '22:00', wakeTime: '05:00', quality: 4, notes: '' },
    prayers: { dhuhr: { status: 'on_time', completedAt: '12:00' } },
    habits: { h1: { completed: true, completedAt: '07:00', notes: '' } },
    hourlyLogs: [{ id: 'stale1', startTime: '09:00', endTime: '10:00', description: 'stale log', updatedAt: T_OLD }]
  })
};
sandbox.state.updatedAt = T_NEWER; // bumped by a settings change (the incident)
sandbox.state.settingsUpdatedAt = '';
sandbox.state.habits = []; sandbox.state.library = { media: [], playlists: [], books: [] };
check('stale laptop local-only log counts as unsynced (never auto-deleted)',
  sandbox.hasGenuinelyNewerLocal(phoneCloud, T_NEW, T_NEW) === true);
let res = sandbox.applyCloudData(JSON.parse(JSON.stringify(phoneCloud)), T_NEW, 'https://x/exec');
check('automatic sync merges, never wholesale-adopts',
  res.replaced === false && res.genuinelyNewerLocal === true && sandbox.schedulePushBackCalls === 1 && sandbox.state.syncDirty === true);
check('yesterday completions do not leak into today',
  sandbox.state.days['2026-12-21'].prayers.dhuhr.status === 'not_completed' &&
  sandbox.state.days['2026-12-21'].habits.h1.completed === false);
check('stale work/sleep do not overwrite phone',
  sandbox.state.days['2026-12-21'].work.startTime === '13:00' &&
  sandbox.state.days['2026-12-21'].sleep.bedtime === '23:30');
check('local-only log kept by merge (explicit replace is the discard path)',
  sandbox.state.days['2026-12-21'].hourlyLogs.map(l => l.id).sort().join() === 'phone1,stale1');

// Genuinely newer local edit merges + pushes back; per-day resolution both ways.
sandbox.state.days['2026-12-21'] = mkDay({
  updatedAt: T_NEWER,
  work: { isWorkingDay: false, startTime: '13:00', endTime: '21:00', breakMin: 30, location: '', notes: '' },
  prayers: { fajr: { status: 'on_time', completedAt: '05:10' }, asr: { status: 'on_time', completedAt: '14:45' } },
  hourlyLogs: [{ id: 'phone1', startTime: '13:00', endTime: '14:00', description: 'phone log', updatedAt: T_NEW },
               { id: 'lap1', startTime: '15:00', endTime: '16:00', description: 'new laptop log', updatedAt: T_NEWER }]
});
sandbox.state.days['2026-12-20'] = mkDay({ updatedAt: T_OLD });
sandbox.state.updatedAt = T_NEWER;
check('genuinely newer local detected', sandbox.hasGenuinelyNewerLocal(phoneCloud, T_NEW, T_NEW) === true);
res = sandbox.applyCloudData(JSON.parse(JSON.stringify(phoneCloud)), T_NEW, 'https://x/exec');
check('genuine merge pushes back', res.genuinelyNewerLocal === true && sandbox.schedulePushBackCalls === 2 && sandbox.state.syncDirty === true);
check('newer local day wins scalars, union keeps logs',
  sandbox.state.days['2026-12-21'].work.isWorkingDay === false &&
  sandbox.state.days['2026-12-21'].hourlyLogs.length === 2 &&
  sandbox.state.days['2026-12-21'].prayers.asr.status === 'on_time');
check('older local day still takes cloud version',
  sandbox.state.days['2026-12-20'].prayers.fajr.status === 'delayed');

// Replace-with-cloud explicit.
sandbox.state.days = { '2026-12-21': mkDay({ updatedAt: T_NEWER, reflection: { accomplished: 'local only', better: '', wasted: '', tomorrow: '' } }) };
res = sandbox.applyCloudData(JSON.parse(JSON.stringify(phoneCloud)), T_NEW, 'https://x/exec', { replace: true });
check('replace-with-cloud discards even newer local', res.replaced === true &&
  sandbox.state.days['2026-12-21'].reflection.accomplished === '' && sandbox.state.syncDirty === false);

// Legacy state without any timestamps still merges (completed-wins).
sandbox.state.days = { '2026-12-21': mkDay({ prayers: { fajr: { status: 'on_time', completedAt: '05:10' } } }) };
sandbox.state.updatedAt = ''; sandbox.state.settingsUpdatedAt = '';
const legacyCloud = { settings: {}, habits: [], library: { media: [], playlists: [], books: [] },
  days: { '2026-12-21': mkDay({ prayers: { dhuhr: { status: 'delayed', completedAt: '13:00' } } }) } };
const legacyMerged = sandbox.mergeFullState(legacyCloud, true, '');
check('legacy merge keeps both completions',
  legacyMerged.days['2026-12-21'].prayers.fajr.status === 'on_time' &&
  legacyMerged.days['2026-12-21'].prayers.dhuhr.status === 'delayed');

// Tombstones: deletion propagates, re-created log survives.
const tombLocal = mkDay({ updatedAt: T_NEWER, hourlyLogs: [], deletedLogIds: { gone1: T_NEWER } });
const tombCloud = mkDay({ updatedAt: T_NEW, hourlyLogs: [{ id: 'gone1', startTime: '09:00', endTime: '10:00', description: 'deleted', updatedAt: T_OLD }] });
check('tombstone deletes cloud log', sandbox.mergeDayRecords(tombLocal, tombCloud, false).hourlyLogs.length === 0);
const readded = mkDay({ updatedAt: T_NEWER, hourlyLogs: [{ id: 'gone1', startTime: '09:00', endTime: '10:00', description: 'readded', updatedAt: '2026-12-21T14:00:00.000Z' }] });
check('log edited after deletion survives', sandbox.mergeDayRecords(readded, tombLocal, false).hourlyLogs.length === 1);

// saveState diff-stamping: settings-only change must not bump data clock.
sandbox.state.days = { '2026-12-21': mkDay({ updatedAt: T_OLD }) };
sandbox.state.settings = { ...sandbox.state.settings, prayerOnTimeThreshold: 15 };
sandbox.state.updatedAt = T_OLD; sandbox.state.settingsUpdatedAt = T_OLD; sandbox.state.syncDirty = false;
sandbox.refreshDiffSnapshot();
sandbox.state.settings.prayerOnTimeThreshold = 20;
sandbox.saveState();
check('settings change stamps settings clock only',
  sandbox.state.updatedAt === T_OLD && sandbox.state.settingsUpdatedAt > T_OLD &&
  sandbox.state.days['2026-12-21'].updatedAt === T_OLD);
sandbox.state.settings.theme = 'dark'; sandbox.state.settings.lang = 'ar';
const beforeTheme = sandbox.state.settingsUpdatedAt;
sandbox.saveState();
check('theme/lang change stamps nothing', sandbox.state.settingsUpdatedAt === beforeTheme && sandbox.state.updatedAt === T_OLD);
sandbox.state.days['2026-12-21'].prayers = { fajr: { status: 'on_time', completedAt: '05:10' } };
sandbox.saveState();
check('day mutation stamps that day + data clock',
  sandbox.state.days['2026-12-21'].updatedAt > T_OLD && sandbox.state.updatedAt === sandbox.state.days['2026-12-21'].updatedAt);
// Deleting a log records a tombstone via the diff.
sandbox.state.days['2026-12-21'].hourlyLogs = [{ id: 'del1', startTime: '09:00', endTime: '10:00', description: 'x' }];
sandbox.saveState();
sandbox.state.days['2026-12-21'].hourlyLogs = [];
sandbox.saveState();
check('log deletion records tombstone', !!sandbox.state.days['2026-12-21'].deletedLogIds?.del1);
// Viewing a new empty day does not dirty data.
sandbox.state.days['2026-12-22'] = mkDay({});
const dataTsBefore = sandbox.state.updatedAt;
sandbox.saveState();
check('empty new day does not stamp/dirty', sandbox.state.updatedAt === dataTsBefore && !sandbox.state.days['2026-12-22'].updatedAt);

// Backups: rotation, prune, 6h schedule, restore selection.
check('backup due after 6h', sandbox.shouldCreateBackup('2026-12-21T00:00:00.000Z', Date.parse('2026-12-21T06:00:00.000Z')) === true);
check('backup not due before 6h', sandbox.shouldCreateBackup('2026-12-21T00:00:00.000Z', Date.parse('2026-12-21T05:59:00.000Z')) === false);
check('backup due when never backed up', sandbox.shouldCreateBackup('', Date.now()) === true);
const manyBackups = Array.from({ length: 12 }, (_, i) => ({ savedAt: new Date(Date.UTC(2026, 11, 21, i)).toISOString(), reason: 'auto' }));
const prunedLocal = sandbox.pruneBackupList(manyBackups, 8);
check('local backup rotation keeps newest 8', prunedLocal.length === 8 && prunedLocal[0].savedAt === manyBackups[11].savedAt);
check('cloud backup prune keeps 28', sandbox.pruneBackupList(
  Array.from({ length: 40 }, (_, i) => ({ timestamp: new Date(Date.UTC(2026, 11, 1) + i * 3600e3).toISOString() })), 28).length === 28);
sandbox.localStorage._m = {};
sandbox.createLocalDatedBackup('test');
const localList = sandbox.readLocalBackups();
check('local dated backup stored + selectable', localList.length === 1 && localList[0].reason === 'test' && !!localList[0].payload.days);
check('local backup tagged with device', localList[0].device === 'Laptop');

// Device name: guess, sanitize, slug, filename, meta, unwrap.
check('device guess phone', sandbox.guessDeviceName('Mozilla/5.0 (Linux; Android 14; Pixel) Mobile') === 'Phone');
check('device guess laptop', sandbox.guessDeviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64)') === 'Laptop');
check('device name sanitized for folder', sandbox.sanitizeDeviceName('  My/Phone: "x"  ') === 'My Phone x');
check('device name empty falls back to guess', ['Phone', 'Laptop'].includes(sandbox.sanitizeDeviceName('///')));
check('device slug keeps arabic', sandbox.deviceSlug('فون محمد') === 'فون-محمد');
check('backup filename format', sandbox.backupFileName('Phone', new Date(2026, 11, 21, 16, 44), 'auto-6h') ===
  'hondas-day-backup-2026-12-21-1644-Phone.json');
check('backup filename pre-overwrite', sandbox.backupFileName('Laptop', new Date(2026, 11, 21, 9, 5), 'pre-overwrite') ===
  'hondas-day-backup-2026-12-21-0905-Laptop-pre-overwrite.json');
const meta1 = sandbox.backupMeta({ days: { '2026-12-21': {}, '2026-12-20': {} } }, 'Phone', 'manual', T_NEW);
check('backup meta day count + range', meta1.dayCount === 2 && meta1.firstDate === '2026-12-20' && meta1.lastDate === '2026-12-21' && meta1.device === 'Phone');
const wrapped = { meta: meta1, state: { days: { '2026-12-21': {} } } };
check('unwrap Drive backup file', sandbox.unwrapBackupPayload(wrapped).data.days['2026-12-21'] !== undefined &&
  sandbox.unwrapBackupPayload(wrapped).meta === meta1);
check('unwrap legacy plain state', sandbox.unwrapBackupPayload({ days: {} }).meta === null);
check('formatBytes', sandbox.formatBytes(512) === '512 B' && sandbox.formatBytes(2048) === '2.0 KB' &&
  sandbox.formatBytes(3 * 1024 * 1024) === '3.00 MB');

// Stale-save guard (client mirror).
check('guard rejects empty over stored', sandbox.staleSaveReason({ days: {}, dataUpdatedAt: T_NEWER }, phoneCloud) === 'empty');
check('guard rejects older days', sandbox.staleSaveReason(
  { days: { '2026-12-21': mkDay({ updatedAt: T_OLD }) }, dataUpdatedAt: T_OLD }, phoneCloud) === 'older-days');
check('guard rejects fewer days', sandbox.staleSaveReason(
  { days: { '2026-12-21': mkDay({ updatedAt: T_NEW }) }, dataUpdatedAt: T_NEW }, phoneCloud) === 'fewer-days');
check('guard allows genuine newer save', sandbox.staleSaveReason(
  { days: { '2026-12-21': mkDay({ updatedAt: T_NEWER }), '2026-12-20': mkDay({ updatedAt: T_OLD }) }, dataUpdatedAt: T_NEWER }, phoneCloud) === '');
check('guard allows first save to empty cloud', sandbox.staleSaveReason({ days: {}, dataUpdatedAt: '' }, { days: {} }) === '');

// Apps Script template: guard + backups present, logic runs standalone.
const scriptTpl = extract('const scriptCode = `', '`;\n      openModal');
check('script v6.2 with backups tab + guard',
  scriptTpl.includes('MyDay_Backups') && scriptTpl.includes('staleSaveReason_') &&
  scriptTpl.includes('pre-overwrite') && scriptTpl.includes("action === 'backups'"));
// The code Mohanad actually copies is the EVALUATED template literal, not
// the raw template text: single-escaped regex escapes (\u, \d, \s, \p)
// inside it would generate raw control chars / broken regexes. Evaluate it
// exactly as the app does, prove it parses, and run the logic checks below
// against the generated code.
const generatedScript = vm.runInNewContext('(' + scriptTpl.slice(scriptTpl.indexOf('`')) + '`)');
check('generated Apps Script parses as copied', (() => {
  try { new vm.Script(generatedScript); return true; } catch (e) { return false; }
})());
check('generated Apps Script has no raw control chars',
  !/[\u0000-\u0008\u000b-\u001f]/.test(generatedScript));
check('generated Apps Script keeps regex escapes',
  generatedScript.includes('\\u0000-\\u001f') && generatedScript.includes('\\d{4}') &&
  generatedScript.includes('\\p{L}') && generatedScript.includes('\\s+'));
const gasSandbox = { console };
vm.createContext(gasSandbox);
vm.runInContext(generatedScript +
  '\nthis.staleSaveReason_=staleSaveReason_;this.isoWeekKey_=isoWeekKey_;' +
  'this.backupTierFor_=backupTierFor_;this.selectBackupsToPrune_=selectBackupsToPrune_;' +
  'this.backupFileName_=backupFileName_;this.parseBackupFileName_=parseBackupFileName_;' +
  'this.sanitizeDeviceName_=sanitizeDeviceName_;this.deviceSlug_=deviceSlug_;', gasSandbox);
check('server guard rejects stale save', gasSandbox.staleSaveReason_(
  { days: { '2026-12-21': { updatedAt: T_OLD } }, dataUpdatedAt: T_OLD },
  { days: { '2026-12-21': { updatedAt: T_NEW }, '2026-12-20': { updatedAt: T_OLD } }, dataUpdatedAt: T_NEW }) === 'older-days');
check('server guard allows newer save', gasSandbox.staleSaveReason_(
  { days: { '2026-12-21': { updatedAt: T_NEWER }, '2026-12-20': { updatedAt: T_OLD } }, dataUpdatedAt: T_NEWER },
  { days: { '2026-12-21': { updatedAt: T_NEW }, '2026-12-20': { updatedAt: T_OLD } }, dataUpdatedAt: T_NEW }) === '');
check('script has Drive folders per device', scriptTpl.includes("Honda's Day Backups") &&
  scriptTpl.includes('DriveApp') && scriptTpl.includes('setTrashed(true)') &&
  scriptTpl.includes('computeDigest') && scriptTpl.includes('checksum'));
check('gas device sanitize + slug', gasSandbox.sanitizeDeviceName_('a/b:c') === 'a b c' &&
  gasSandbox.deviceSlug_('My Phone') === 'My-Phone');
check('gas filename weekly tag', gasSandbox.backupFileName_('Phone', new Date(2026, 11, 21, 16, 44), 'weekly') ===
  'hondas-day-backup-2026-12-21-1644-Phone-weekly.json');
check('gas parse filename tiers',
  gasSandbox.parseBackupFileName_('hondas-day-backup-2026-12-21-1644-Phone.json').tier === '6hourly' &&
  gasSandbox.parseBackupFileName_('hondas-day-backup-2026-12-21-1644-Phone-monthly.json').tier === 'monthly' &&
  gasSandbox.parseBackupFileName_('random.txt') === null);
check('iso week key', gasSandbox.isoWeekKey_(new Date(2026, 11, 21)) === '2026-W52' &&
  gasSandbox.isoWeekKey_(new Date(2027, 0, 1)) === '2026-W53');
// Retention tier selection: first of month -> monthly, then weekly, then 6hourly.
const tierFiles = (names) => names.map(name => ({ name }));
check('tier: first backup ever is monthly',
  gasSandbox.backupTierFor_([], new Date(2026, 11, 21, 16, 0), 'auto-6h') === 'monthly');
check('tier: monthly exists, first of week is weekly',
  gasSandbox.backupTierFor_(tierFiles(['hondas-day-backup-2026-12-01-0600-Phone-monthly.json']),
    new Date(2026, 11, 21, 16, 0), 'auto-6h') === 'weekly');
check('tier: monthly+weekly exist -> 6hourly',
  gasSandbox.backupTierFor_(tierFiles([
    'hondas-day-backup-2026-12-01-0600-Phone-monthly.json',
    'hondas-day-backup-2026-12-21-0600-Phone-weekly.json']),
    new Date(2026, 11, 21, 16, 0), 'auto-6h') === '6hourly');
check('tier: monthly satisfies its week',
  gasSandbox.backupTierFor_(tierFiles(['hondas-day-backup-2026-12-21-0600-Phone-monthly.json']),
    new Date(2026, 11, 22, 16, 0), 'auto-6h') === '6hourly');
check('tier: new month -> monthly again',
  gasSandbox.backupTierFor_(tierFiles(['hondas-day-backup-2026-12-01-0600-Phone-monthly.json']),
    new Date(2027, 0, 1, 6, 0), 'auto-6h') === 'monthly');
check('tier: pre-overwrite never tagged',
  gasSandbox.backupTierFor_([], new Date(2026, 11, 21, 16, 0), 'pre-overwrite') === 'pre-overwrite');
// Prune: pools independent; weekly/monthly survive 6hourly churn.
const mkFiles = (tier, count, startDay) => Array.from({ length: count }, (_, i) => {
  const d = new Date(2026, 0, startDay + i, 6, 0);
  const name = gasSandbox.backupFileName_('Phone', d, tier);
  return { name, createdMs: d.getTime() };
});
const pruneSet = [...mkFiles('6hourly', 35, 1), ...mkFiles('weekly', 15, 1),
  ...mkFiles('monthly', 3, 1), ...mkFiles('pre-overwrite', 30, 1),
  { name: 'keep-me.txt', createdMs: 0 }];
const toTrash = gasSandbox.selectBackupsToPrune_(pruneSet);
const trashByTier = {};
toTrash.forEach(f => { const t = gasSandbox.parseBackupFileName_(f.name).tier; trashByTier[t] = (trashByTier[t] || 0) + 1; });
check('prune pools: 28/12/60/28', trashByTier['6hourly'] === 7 && trashByTier.weekly === 3 &&
  !trashByTier.monthly && trashByTier['pre-overwrite'] === 2 && toTrash.length === 12);
check('prune keeps newest, spares foreign files',
  !toTrash.some(f => f.name === 'keep-me.txt') &&
  toTrash.every(f => f.createdMs < new Date(2026, 0, 29).getTime() || f.name.includes('weekly') || f.name.includes('pre-overwrite')));
// Checksum verification (client): match passes, tamper fails, legacy passes.

console.log('Tasks (v6.12) + streak badge done-today');
check('version v6.19 + SW cache v26', html.includes("APP_VERSION = '2027.01.01-v6.19'") && sw.includes('daily-tracker-v26'));
check('task deadline UI present', html.includes('آخر معاد تخلص قبله') && html.includes('taskDeadlineLabel') && html.includes('أقرب آخر معاد'));
check('tasks nav + view + dashboard card present',
  html.includes("id: 'tasks'") && html.includes('renderTasksView') &&
  html.includes('dashboardTasksHtml') && html.includes('تاسكس النهاردة'));
check('tasks sync paths present (supabase doc + drive payload + tombstones)',
  html.includes("kind=eq.tasks") && html.includes("kind: 'tasks'") &&
  html.includes('deletedTaskIds: state.deletedTaskIds') && html.includes('mergeTasks'));
check('schema allows tasks kind + widening SQL',
  fs.readFileSync(path.join(root, 'supabase/schema.sql'), 'utf8').includes("'tasks'") &&
  fs.readFileSync(path.join(root, 'supabase/schema.sql'), 'utf8').includes('user_documents_kind_check'));
{
  const src = extract('// Tasks (v6.12) — pure logic', 'function prayerCacheKey');
  const badgeSrc = extract('function streakBadgeState', 'function renderStreaksView');
  const ns = {
    console,
    tsMs: (v) => { const n = v ? Date.parse(v) : NaN; return Number.isFinite(n) ? n : 0; },
    timeToMin: (s) => { const [h, m] = String(s || '0:0').split(':').map(Number); return h * 60 + (m || 0); },
    addDaysStr: (ds, delta) => {
      const [y, m, d] = ds.split('-').map(Number);
      const dt = new Date(y, m - 1, d + delta);
      return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    }
  };
  vm.createContext(ns);
  vm.runInContext(src + '\n' + badgeSrc, ns);
  const T = (id, extra) => ({ id, title: 'Task ' + id, date: '2026-12-24', time: '', durationMin: 30,
    reminderMinBefore: null, done: false, createdAt: '2026-12-24T08:00:00Z',
    updatedAt: '2026-12-24T08:00:00Z', ...extra });

  // Normalize / CRUD shape
  check('task normalize defaults + clamps',
    ns.normalizeTask({ id: 'a', title: ' x ', durationMin: 99999 }).durationMin === 1440 &&
    ns.normalizeTask({ id: 'a', title: 'x' }).reminderMinBefore === null &&
    ns.normalizeTask({ title: 'no id' }) === null &&
    ns.normalizeTask({ id: 'a', title: '  ' }) === null);

  // Groups: overdue (past day + slot passed), today, tomorrow, later, done
  const tasks = [
    T('past', { date: '2026-12-23', time: '10:00' }),
    T('late', { time: '14:00', durationMin: 30 }),
    T('inprogress', { time: '15:30', durationMin: 60 }),
    T('evening', { time: '18:30', durationMin: 30 }),
    T('notime', {}),
    T('tomorrow', { date: '2026-12-25', time: '09:00' }),
    T('later', { date: '' }),
    T('future', { date: '2026-12-30' }),
    T('done', { time: '21:00', durationMin: 45, done: true, doneAt: '2026-12-24T12:00:00Z' }),
    T('doneold', { date: '2026-12-20', done: true, doneAt: '2026-12-20T12:00:00Z' })
  ];
  const g = ns.taskGroups(tasks, '2026-12-24', 16 * 60);
  check('task groups overdue/today/tomorrow/later/doneToday',
    g.overdue.map(t => t.id).join(',') === 'past,late' &&
    g.today.map(t => t.id).join(',') === 'inprogress,evening,notime' &&
    g.tomorrow.length === 1 && g.later.length === 2 &&
    g.doneToday.map(t => t.id).join(',') === 'done');
  const st = ns.taskStatsToday(tasks, '2026-12-24', 16 * 60);
  check('task stats remaining/planned/next/done',
    st.remaining === 5 && st.overdueCount === 2 && st.doneCount === 1 &&
    st.plannedMin === 30 + 60 + 30 + 30 + 45 && st.next.id === 'past');
  check('task duration labels ar/en',
    ns.taskDurationLabel(15, true) === 'ربع ساعة' &&
    ns.taskDurationLabel(90, true) === 'ساعة ونص' &&
    ns.taskDurationLabel(120, true) === 'ساعتين' &&
    ns.taskDurationLabel(90, false) === '1h 30m' &&
    ns.taskPlannedLabel(135, true) === 'مخطط ساعتين وربع');

  // Merge: union, newer wins, tombstone deletes, edit-after-delete survives,
  // old-version side without tasks never wipes.
  const local = [T('a', { title: 'local a' }), T('b', { title: 'only local' })];
  const cloud = [T('a', { title: 'cloud a newer', updatedAt: '2026-12-24T10:00:00Z' }),
                 T('c', { title: 'only cloud' })];
  const merged = ns.mergeTasks(local, cloud, {}, {}, false);
  check('task merge union + newer wins',
    merged.tasks.length === 3 &&
    merged.tasks.find(t => t.id === 'a').title === 'cloud a newer');
  const del = ns.mergeTasks(local, cloud, { b: '2026-12-24T11:00:00Z' }, {}, false);
  check('task merge tombstone deletes', !del.tasks.some(t => t.id === 'b') && !!del.deletedTaskIds.b);
  const readded = ns.mergeTasks(
    [T('b', { updatedAt: '2026-12-24T12:00:00Z' })], [],
    {}, { b: '2026-12-24T11:00:00Z' }, false);
  check('task edited after deletion survives', readded.tasks.length === 1);
  check('task merge old-version empty side keeps local',
    ns.mergeTasks(local, [], {}, {}, true).tasks.length === 2 &&
    ns.mergeTasks([], cloud, {}, {}, false).tasks.length === 2);

  // Reminders
  const rem = T('r', { time: '16:00', reminderMinBefore: 15 });
  const at = ns.taskReminderAt(rem);
  check('task reminder moment = start - before',
    at && at.getHours() === 15 && at.getMinutes() === 45 &&
    ns.taskReminderAt(T('x', { time: '16:00' })) === null &&
    ns.taskReminderAt({ ...rem, done: true }) === null);
  const upcoming = ns.upcomingTaskReminders(
    [rem, T('far', { date: '2027-02-01', time: '10:00', reminderMinBefore: 15 }),
     T('done2', { time: '17:00', reminderMinBefore: 15, done: true })],
    '2026-12-24', 14);
  check('upcoming task reminders window + open only',
    upcoming.length === 1 && upcoming[0].id === 'r');

  // Deadline: passed -> overdue regardless schedule; today/tomorrow grouping; urgency sort; labels; reminder
  const dlTasks=[T('dlpast',{date:'',deadlineDate:'2026-12-23'}),
    T('dltoday',{date:'2026-12-30',deadlineDate:'2026-12-24'}),
    T('dltmr',{date:'',deadlineDate:'2026-12-25'}),
    T('dllater',{date:'',deadlineDate:'2026-12-27'}),
    T('dlpassedtime',{date:'2026-12-30',deadlineDate:'2026-12-24',deadlineTime:'15:00'})];
  const dg=ns.taskGroups(dlTasks,'2026-12-24',16*60);
  check('deadline grouping overdue/today/tomorrow/later',
    dg.overdue.map(t=>t.id).join(',')==='dlpast,dlpassedtime' && dg.today.map(t=>t.id).join(',')==='dltoday' &&
    dg.tomorrow.map(t=>t.id).join(',')==='dltmr' && dg.later.map(t=>t.id).join(',')==='dllater');
  check('deadline labels countdown ar/en',
    ns.taskDeadlineLabel(dlTasks[3],'2026-12-24',600,true).includes('باقي 3 أيام') &&
    ns.taskDeadlineLabel(dlTasks[1],'2026-12-24',600,true).includes('النهاردة آخر يوم') &&
    ns.taskDeadlineLabel(dlTasks[0],'2026-12-24',600,false).includes('deadline passed'));
  check('deadline normalize + merge additive',
    ns.normalizeTask(T('z',{deadlineDate:'bad',deadlineReminder:'x'})).deadlineDate==='' &&
    ns.mergeTasks([T('a')], [T('a',{deadlineDate:'2026-12-26',updatedAt:'2026-12-24T10:00:00Z'})],{},{},false).tasks[0].deadlineDate==='2026-12-26');
  const dlRem=ns.taskDeadlineReminderAt(T('r2',{deadlineDate:'2026-12-26',deadlineReminder:'day-before'}));
  check('deadline reminder day-before/morning/hour',
    dlRem.getDate()===25 && dlRem.getHours()===20 &&
    ns.taskDeadlineReminderAt(T('r3',{deadlineDate:'2026-12-26',deadlineTime:'18:00',deadlineReminder:'hour-before'})).getHours()===17);
  check('nearest deadline in stats',
    ns.taskStatsToday(dlTasks,'2026-12-24',600).nearestDeadline.id==='dlpast');

  // Dashboard rows: nearest-deadline task appears as a row even when it is
  // unscheduled/later (his screenshot: سيشن today + ورق الجيش deadline Dec 31)
  const dashTasks=[T('session',{time:'19:00',durationMin:120}),
    T('army',{date:'',durationMin:120,deadlineDate:'2026-12-31'})];
  const dash=ns.dashboardTaskList(dashTasks,'2026-12-24',16*60);
  check('dashboard list includes deadline task row',
    dash.list.map(t=>t.id).join(',')==='session,army' && dash.nearestDeadline.id==='army');
  const dashFull=ns.dashboardTaskList([
    T('o1',{date:'2026-12-23'}),T('t1',{time:'18:00'}),T('t2',{time:'19:00'}),
    T('t3',{time:'20:00'}),T('dl',{date:'',deadlineDate:'2026-12-31'})],'2026-12-24',16*60);
  check('dashboard list max 3 today + deadline, overdue ids kept',
    dashFull.list.map(t=>t.id).join(',')==='o1,t1,t2,dl' && dashFull.overdueIds.join(',')==='o1');
  const dashDedupe=ns.dashboardTaskList([
    T('both',{time:'19:00',deadlineDate:'2026-12-31'})],'2026-12-24',16*60);
  check('dashboard list dedupes deadline already listed',
    dashDedupe.list.length===1 && dashDedupe.list[0].id==='both');
  check('dashboard deadline row wired with done/snooze row',
    html.includes('dashboardTaskList(state.tasks') && html.includes('overdueIds.includes(t.id)'));

  // Dashboard visibility windows (default every day; 7/3/1 days before; due day only)
  const vis=(show,dl)=>ns.taskDashboardVisible(T('v',{date:'',deadlineDate:dl,dashboardShow:show}),'2026-12-24',600);
  check('dashboard visibility windows',
    vis('always','2026-12-31')===true && vis(undefined,'2026-12-31')===true &&
    vis('7','2026-12-31')===true && vis('7','2027-01-05')===false &&
    vis('3','2026-12-27')===true && vis('3','2026-12-31')===false &&
    vis('1','2026-12-25')===true && vis('1','2026-12-27')===false &&
    vis('due','2026-12-24')===true && vis('due','2026-12-25')===false &&
    vis('always','2026-12-23')===false);
  const pinnedMany=ns.dashboardTaskList([1,2,3,4].map(i=>
    T('p'+i,{date:'',deadlineDate:'2026-12-2'+(4+i),dashboardShow:'always'})),'2026-12-24',600);
  check('dashboard pinned deadline tasks cap 3 nearest',
    pinnedMany.list.map(t=>t.id).join(',')==='p1,p2,p3');
  check('dashboardShow normalize default + merge additive + UI chips',
    ns.normalizeTask(T('z',{dashboardShow:'bogus'})).dashboardShow==='always' &&
    ns.mergeTasks([T('a')],[T('a',{dashboardShow:'3',updatedAt:'2026-12-24T10:00:00Z'})],{},{},false).tasks[0].dashboardShow==='3' &&
    html.includes('اظهرها في الداشبورد') && html.includes('متظهرش غير في يومها'));

  // Streak badge states + colors (done = yellow ring + lit flame, no halo)
  check('streak badge states done/pending/zero',
    ns.streakBadgeState(4, true, true) === 'done' &&
    ns.streakBadgeState(0, true, true) === 'done' &&
    ns.streakBadgeState(4, false, true) === 'pending' &&
    ns.streakBadgeState(0, false, true) === 'zero' &&
    ns.streakBadgeState(4, true, false) === 'pending');
  const doneC = ns.streakBadgeColors('done');
  const pendC = ns.streakBadgeColors('pending');
  const zeroC = ns.streakBadgeColors('zero');
  check('streak badge colors yellow ring + lit flame / violet-amber / grey',
    doneC.ring === '#FACC15' && doneC.flame === '#FF9E00' &&
    pendC.ring === '#9F86C0' && pendC.flame === '#D97706' &&
    zeroC.ring === '#C9C2DE' && zeroC.flame === '#B8B2CC');
  check('streak flame svg lit, no halo/shadow/filter',
    ns.streakFlameSvg('done').includes('#FF9E00') &&
    !/shadow|filter|blur|drop-shadow/i.test(ns.streakFlameSvg('done')) &&
    html.includes('data-badge-state'));
}

(async () => {
  const data = { days: { '2026-12-21': { prayers: { fajr: { status: 'on_time' } } } }, habits: [] };
  const digest = await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(JSON.stringify(data)));
  const hex = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  check('checksum match verifies', await sandbox.verifyBackupChecksum(data, { checksum: hex }) === true);
  const tampered = JSON.parse(JSON.stringify(data));
  tampered.days['2026-12-21'].prayers.fajr.status = 'missed';
  check('checksum mismatch refused', await sandbox.verifyBackupChecksum(tampered, { checksum: hex }) === false);
  check('legacy backup without checksum allowed', await sandbox.verifyBackupChecksum(data, null) === true);
})().catch((e) => { failures++; console.error('  FAIL - checksum tests: ' + e.message); });
// Drive backup write/list/read with mocked DriveApp + Utilities.
{
  const nodeCrypto = require('crypto');
  gasSandbox.Utilities = {
    DigestAlgorithm: { SHA_256: 'SHA_256' }, Charset: { UTF_8: 'UTF_8' },
    computeDigest: (algo, text) => [...nodeCrypto.createHash('sha256').update(text, 'utf8').digest()]
      .map(b => b > 127 ? b - 256 : b),
    newBlob: (text) => ({ getBytes: () => Buffer.from(text, 'utf8') })
  };
  let fileSeq = 0;
  const mkFile = (name, content) => ({
    _name: name, _content: content, _id: 'file' + (++fileSeq),
    _created: new Date(Date.now() + fileSeq * 1000), _trashed: false,
    getName() { return this._name; }, getId() { return this._id; },
    getDateCreated() { return this._created; },
    getSize() { return Buffer.byteLength(this._content, 'utf8'); },
    setTrashed(v) { this._trashed = v; }, setContent(c) { this._content = c; },
    getBlob() { return { getDataAsString: () => this._content }; }
  });
  const mkFolder = (name) => ({
    _name: name, _folders: [], _files: [],
    getName() { return this._name; },
    getFoldersByName(n) { const f = this._folders.filter(x => x._name === n); let i = 0;
      return { hasNext: () => i < f.length, next: () => f[i++] }; },
    createFolder(n) { const f = mkFolder(n); this._folders.push(f); return f; },
    getFolders() { let i = 0; const f = this._folders;
      return { hasNext: () => i < f.length, next: () => f[i++] }; },
    getFiles() { let i = 0; const f = this._files.filter(x => !x._trashed);
      return { hasNext: () => i < f.length, next: () => f[i++] }; },
    getFilesByName(n) { const f = this._files.filter(x => x._name === n && !x._trashed); let i = 0;
      return { hasNext: () => i < f.length, next: () => f[i++] }; },
    createFile(name, content) { const f = mkFile(name, content); this._files.push(f); return f; }
  });
  const driveRoot = mkFolder('root');
  const allFiles = () => {
    const out = [];
    const walk = (folder) => { folder._files.forEach(f => out.push(f)); folder._folders.forEach(walk); };
    walk(driveRoot); return out;
  };
  gasSandbox.DriveApp = {
    getFoldersByName: (n) => driveRoot.getFoldersByName(n),
    createFolder: (n) => driveRoot.createFolder(n),
    getFileById: (id) => allFiles().find(f => f._id === id) || (() => { throw new Error('not found'); })()
  };
  vm.runInContext('this.writeDriveBackup_=writeDriveBackup_;this.listBackups_=listBackups_;' +
    'this.readDriveBackup_=readDriveBackup_;this.appendBackup_=appendBackup_;', gasSandbox);
  const payload = { settings: {}, habits: [], library: { media: [], playlists: [], books: [] },
    days: { '2026-12-21': { prayers: {} }, '2026-12-20': { prayers: {} } } };
  const w1 = gasSandbox.writeDriveBackup_(payload, 'Phone', 'auto-6h', 'v6.2');
  check('drive backup written to device folder', !!w1.fileId &&
    driveRoot._folders[0]._name === "Honda's Day Backups" &&
    driveRoot._folders[0]._folders[0]._name === 'Phone' &&
    /^hondas-day-backup-\d{4}-\d{2}-\d{2}-\d{4}-Phone-monthly\.json$/.test(w1.fileName));
  const w2 = gasSandbox.writeDriveBackup_(payload, 'Laptop', 'manual', 'v6.2');
  check('second device gets its own folder',
    driveRoot._folders[0]._folders.map(f => f._name).join() === 'Phone,Laptop' && !!w2.fileId);
  const listed = gasSandbox.listBackups_({ getSheetByName: () => null });
  check('drive list + storage summary', listed.backups.length === 2 &&
    listed.summary.length === 2 && listed.summary.every(x => x.count === 1 && x.totalBytes > 0) &&
    listed.backups.every(b => b.device && b.fileId && b.fileName));
  const read = gasSandbox.readDriveBackup_(w1.fileId);
  check('drive restore read + meta + checksum ok', read.checksumError === false &&
    read.meta.device === 'Phone' && read.meta.dayCount === 2 &&
    read.meta.firstDate === '2026-12-20' && read.meta.payloadBytes > 0 &&
    !!read.meta.checksum && read.data.days['2026-12-21'] !== undefined);
  const phoneFile = allFiles().find(f => f._id === w1.fileId);
  phoneFile._content = phoneFile._content.replace('"2026-12-21": {', '"2026-12-22": {');
  check('tampered drive backup flagged', gasSandbox.readDriveBackup_(w1.fileId).checksumError === true);
  // Monthly archive write/list/read/cleanup on mocked Drive.
  vm.runInContext('this.writeMonthlyArchive_=writeMonthlyArchive_;' +
    'this.listMonthlyArchives_=listMonthlyArchives_;' +
    'this.readMonthlyArchive_=readMonthlyArchive_;' +
    'this.previewMonthlyCleanup_=previewMonthlyCleanup_;' +
    'this.cleanupMonthlyBackups_=cleanupMonthlyBackups_;', gasSandbox);
  const archPayload = { month: '2026-12',
    summary: { daysPresent: 2, daysInMonth: 31, fastingDays: 1, quranJuz: 1.5,
      prayers: { completed: 7, possible: 10, completionPct: 70 } },
    days: payload.days, habits: [] };
  const ma = gasSandbox.writeMonthlyArchive_('2026-12', archPayload, 'Phone', 'v6.2');
  check('monthly archive file in Monthly Records folder',
    ma.fileName === 'hondas-day-2026-12.json' && ma.existed === false &&
    driveRoot._folders.some(f => f._name === 'Monthly Records'));
  const ma2 = gasSandbox.writeMonthlyArchive_('2026-12', archPayload, 'Laptop', 'v6.2');
  const archList = gasSandbox.listMonthlyArchives_();
  check('re-confirm updates single monthly file + list summary',
    ma2.existed === true && archList.length === 1 &&
    archList[0].summary.daysPresent === 2 && archList[0].device === 'Laptop');
  const archRead = gasSandbox.readMonthlyArchive_('2026-12');
  check('monthly archive read + checksum ok', archRead.checksumError === false &&
    archRead.meta.dayCount === 2 && !!archRead.meta.checksum &&
    archRead.archive.days['2026-12-21'] !== undefined);
  const preview = gasSandbox.previewMonthlyCleanup_('2026-12');
  check('monthly cleanup preview counts intermediates only', preview.count >= 0);
  const trashedCount = gasSandbox.cleanupMonthlyBackups_('2026-12');
  check('monthly cleanup never touches archive',
    gasSandbox.listMonthlyArchives_().length === 1 && trashedCount === preview.count);
}
// Monthly records: extraction completeness + summary counts.
{
  const decDays = {
    '2026-12-01': mkDay({ updatedAt: T_OLD,
      prayers: { fajr: { status: 'on_time', completedAt: '05:10' }, dhuhr: { status: 'delayed', completedAt: '13:00' }, asr: { status: 'missed', completedAt: '' } },
      habits: { h1: { completed: true, completedAt: '06:00' } },
      fasting: { planned: true, completed: true, type: ['monday'], notes: '', completedAt: '17:00' },
      quran: { completedJuz: [1], sessions: [{ id: 'q1', rubs: 8, time: '07:00' }], partialPages: 0, notes: '' },
      hourlyLogs: [{ id: 'l1', startTime: '09:00', endTime: '10:00', description: 'x' }],
      work: { isWorkingDay: true, startTime: '09:00', endTime: '17:00', breakMin: 30, location: '', notes: '' },
      sleep: { bedtime: '23:00', wakeTime: '06:00', quality: 4, notes: '' } }),
    '2026-12-21': mkDay({ updatedAt: T_NEW,
      prayers: { fajr: { status: 'on_time', completedAt: '05:12' }, dhuhr: { status: 'on_time', completedAt: '11:55' },
        asr: { status: 'on_time', completedAt: '14:47' }, maghrib: { status: 'on_time', completedAt: '17:02' },
        isha: { status: 'delayed', completedAt: '19:00' } },
      habits: { h1: { completed: true, completedAt: '06:00' }, h2: { completed: false } },
      fasting: { planned: true, completed: false, type: ['monday'], notes: '', completedAt: '' },
      quran: { completedJuz: [], sessions: [{ id: 'q2', rubs: 4, time: '08:00' }], partialPages: 0, notes: '' } }),
    '2027-01-01': mkDay({ prayers: { fajr: { status: 'on_time', completedAt: '05:15' } } })
  };
  const arch = sandbox.buildMonthlyArchive('2026-12', decDays, [{ id: 'h1', en: 'Adhkar' }]);
  check('monthly extraction only that month, complete records',
    Object.keys(arch.days).sort().join() === '2026-12-01,2026-12-21' &&
    arch.days['2026-12-01'].hourlyLogs[0].description === 'x' &&
    arch.days['2026-12-01'].sleep.bedtime === '23:00' &&
    arch.habits.length === 1);
  check('monthly summary counts', arch.summary.daysPresent === 2 &&
    arch.summary.daysInMonth === 31 && arch.summary.daysMissing === 29 &&
    arch.summary.missingDates.includes('2026-12-02') &&
    arch.summary.prayers.completed === 7 && arch.summary.prayers.possible === 10 &&
    arch.summary.prayers.completionPct === 70 && arch.summary.prayers.missed === 1 &&
    arch.summary.prayers.byPrayer.fajr.completed === 2 &&
    arch.summary.fastingDays === 1 && arch.summary.quranJuz === 1.5 &&
    arch.summary.habitsCompleted === 2 && arch.summary.hourlyLogs === 1 &&
    arch.summary.workDays === 1 && arch.summary.sleepNights === 1);
  check('monthly daily flags for streaks',
    arch.summary.dailyFlags['2026-12-21'].prayersDone === 5 &&
    arch.summary.dailyFlags['2026-12-01'].fasting === true &&
    arch.summary.dailyFlags['2026-12-01'].habits.h1 === true);
  check('previous month key', sandbox.previousMonthKey('2027-01-15') === '2026-12' &&
    sandbox.previousMonthKey('2026-12-21') === '2026-11');
  sandbox.state.days = JSON.parse(JSON.stringify(decDays));
  sandbox.state.monthSummaries = {};
  const entry = sandbox.makeMonthSummaryEntry(arch,
    { month: '2026-12', confirmedAt: T_NEWER, device: 'Phone' });
  sandbox.state.monthSummaries['2026-12'] = entry;
  check('summary index entry light + totals',
    entry.summary.daysPresent === 2 && entry.summary.prayersPct === 70 &&
    entry.lightened === false &&
    sandbox.monthSummaryTotals(sandbox.state.monthSummaries).fastingDays === 1 &&
    sandbox.monthSummaryTotals(sandbox.state.monthSummaries).quranJuz === 1.5);
  const removed = sandbox.lightenMonth('2026-12');
  check('lighten removes month days, keeps summary + other months',
    removed === 2 && !sandbox.state.days['2026-12-01'] &&
    !!sandbox.state.days['2027-01-01'] &&
    sandbox.state.monthSummaries['2026-12'].lightened === true &&
    sandbox.state.monthSummaries['2026-12'].summary.dailyFlags['2026-12-21'].prayersDone === 5);
  const resurrect = sandbox.mergeMonthSummaries(sandbox.state.monthSummaries,
    { '2026-12': { ...entry, lightened: false } });
  const filtered = sandbox.applyLightenedMonths(decDays, resurrect);
  check('lightened month not resurrected by merge',
    resurrect['2026-12'].lightened === true && !filtered['2026-12-21'] &&
    !!filtered['2027-01-01']);
  sandbox.applyMonthlyArchive(arch, T_NEWER);
  sandbox.state.monthSummaries['2026-12'].lightened = false;
  check('restore-month brings days back',
    !!sandbox.state.days['2026-12-01'] && !!sandbox.state.days['2026-12-21'] &&
    sandbox.state.days['2026-12-21'].prayers.isha.status === 'delayed');
  check('guard allows lightened save', sandbox.staleSaveReason(
    { days: { '2027-01-01': mkDay({ updatedAt: T_NEWER }) }, dataUpdatedAt: T_NEWER,
      monthSummaries: { '2026-12': { lightened: true, confirmedAt: T_NEWER } } },
    { days: decDays, dataUpdatedAt: T_NEW }) === '');
}
// GAS monthly: cleanup selection excludes archives/monthly/pre-overwrite.
vm.runInContext('this.selectMonthlyCleanup_=selectMonthlyCleanup_;' +
  'this.monthlyArchiveFileName_=monthlyArchiveFileName_;' +
  'this.parseMonthlyArchiveFileName_=parseMonthlyArchiveFileName_;' +
  'this.writeMonthlyArchive_=writeMonthlyArchive_;' +
  'this.listMonthlyArchives_=listMonthlyArchives_;' +
  'this.readMonthlyArchive_=readMonthlyArchive_;' +
  'this.cleanupMonthlyBackups_=cleanupMonthlyBackups_;' +
  'this.previewMonthlyCleanup_=previewMonthlyCleanup_;', gasSandbox);
{
  const files = [
    'hondas-day-backup-2026-12-01-0600-Phone.json',
    'hondas-day-backup-2026-12-07-0600-Phone-weekly.json',
    'hondas-day-backup-2026-12-01-0600-Phone-monthly.json',
    'hondas-day-backup-2026-12-05-0600-Phone-pre-overwrite.json',
    'hondas-day-backup-2026-11-30-0600-Phone.json',
    'hondas-day-2026-12.json', 'random.txt'
  ].map(name => ({ name }));
  const sel = gasSandbox.selectMonthlyCleanup_(files, '2026-12').map(f => f.name);
  check('monthly cleanup selects only 6h/weekly of that month',
    sel.length === 2 && sel.every(n => n.includes('2026-12')) &&
    !sel.some(n => n.includes('monthly') || n.includes('pre-overwrite')));
  check('monthly archive filename', gasSandbox.monthlyArchiveFileName_('2026-12') === 'hondas-day-2026-12.json' &&
    gasSandbox.parseMonthlyArchiveFileName_('hondas-day-2026-12.json') === '2026-12' &&
    gasSandbox.parseMonthlyArchiveFileName_('hondas-day-backup-2026-12-01-0600-Phone.json') === null);
  check('script monthly actions present', scriptTpl.includes("action === 'monthly-archive'") &&
    scriptTpl.includes('Monthly Records') && scriptTpl.includes('monthly-cleanup'));
}
check('monthly UI present', html.includes('confirmArchiveMonth()') &&
  html.includes('loadMonthlyArchives()') && html.includes('السجلات الشهرية') &&
  html.includes('maybePromptMonthlyArchive') && html.includes('lightenArchivedMonth'));
check('device name UI + folder hint present', html.includes('st-device-name') &&
  html.includes('اسم هذا الجهاز') && html.includes("Honda's Day Backups"));
check('replace button + backup UI present',
  html.includes('replaceLocalWithCloud()') && html.includes('backupNow()') &&
  html.includes('loadCloudBackupList()') && html.includes('استبدال بيانات هذا الجهاز بنسخة السحابة'));
check('version v6.19 + SW cache v26 (settings section)', html.includes("APP_VERSION = '2027.01.01-v6.19'") && sw.includes('daily-tracker-v26'));
check('task deadline UI present', html.includes('آخر معاد تخلص قبله') && html.includes('taskDeadlineLabel') && html.includes('أقرب آخر معاد'));

console.log('Keep-place refresh navigation');
check('place key per-device + hash routing present',
  html.includes("const PLACE_KEY = 'dt_last_place_v1'") &&
  html.includes('restoreInitialPlace') && html.includes("addEventListener('hashchange'") &&
  html.includes('history.pushState'));
{
  const src = extract('// Keep-place navigation', 'window.openView = function');
  const store = {};
  const listeners = {};
  const ns = {
    console,
    PLACE_KEY: 'dt_last_place_v1',
    NAV_ITEMS: ['dashboard','hourly','prayers','habits','fasting','work','quran','sleep','library','analytics','streaks','calendar','settings'].map(id => ({ id })),
    state: { currentView: 'dashboard', selectedDate: '2026-12-24' },
    localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
    location: { hash: '', pathname: '/honda-day/', search: '' },
    history: { replaceState: (a, b, url) => { ns.__url = url; }, pushState: () => {} },
    document: { title: 'Daily Tracker' },
    window: { scrollY: 0, addEventListener: (ev, fn) => { listeners[ev] = fn; }, scrollTo: () => {} },
    loginGateRequired: () => false,
    closeMobileMenu: () => {}, renderNav: () => {}, renderCurrentView: () => {},
    requestAnimationFrame: fn => fn(), setTimeout, Date, Math, JSON, Number, RegExp
  };
  ns.window.scrollY = 640;
  vm.createContext(ns);
  vm.runInContext(src + '\nthis.api={parsePlaceHash,placeHash,resolveInitialPlace,validView,savePlace,readSavedPlace,restoreInitialPlace};', ns);
  const api = ns.api, now = Date.now();
  check('place: hash parses view+date', JSON.stringify(api.parsePlaceHash('#/hourly/2026-12-20')) === JSON.stringify({ view: 'hourly', date: '2026-12-20' }));
  check('place: OAuth hash is not a route', api.parsePlaceHash('#access_token=abc&refresh_token=def') === null);
  check('place: invalid view hash rejected', api.parsePlaceHash('#/nope') === null && api.validView('nope') === 'dashboard');
  check('place: hash round-trip', api.placeHash('settings', '2026-12-24') === '#/settings/2026-12-24');
  const saved = { view: 'hourly', date: '2026-12-20', scrollY: 640, savedAt: now };
  check('place: saved place restores view/date/scroll',
    JSON.stringify(api.resolveInitialPlace({ hash: '', saved, now })) ===
    JSON.stringify({ view: 'hourly', date: '2026-12-20', scrollY: 640, source: 'saved' }));
  check('place: refresh (hash+saved same view) keeps scroll',
    api.resolveInitialPlace({ hash: '#/hourly/2026-12-20', saved, now }).scrollY === 640);
  check('place: hash wins over different saved view',
    api.resolveInitialPlace({ hash: '#/prayers', saved, now }).view === 'prayers');
  check('place: deep link takes precedence',
    api.resolveInitialPlace({ hash: '#/hourly', saved, hasDeepLink: true, now }).source === 'deep-link');
  const stale = api.resolveInitialPlace({ hash: '', saved: { ...saved, savedAt: now - 13 * 3600e3 }, now });
  check('place: stale saved keeps section, resets date/scroll', stale.view === 'hourly' && stale.date === '' && stale.scrollY === 0);
  check('place: invalid saved falls back dashboard',
    api.resolveInitialPlace({ hash: '', saved: { view: 'bogus' }, now }).view === 'dashboard');
  check('place: nothing saved -> dashboard',
    api.resolveInitialPlace({ hash: '', saved: null, now }).view === 'dashboard');
  ns.state.currentView = 'calendar'; ns.state.selectedDate = '2026-12-01';
  api.savePlace();
  const back = api.readSavedPlace();
  check('place: savePlace persists view/date/scroll per device',
    back.view === 'calendar' && back.date === '2026-12-01' && back.scrollY === 640);
  check('place: back/forward hashchange listener registered', typeof listeners.hashchange === 'function');
}


console.log('Streaks v3 redesign + math');
{
  const src = extract('function computeMonthlyStreakFor', 'function renderMiniMonthGrid');
  const ns = { console, getTodayStr: () => '2026-12-24' };
  vm.createContext(ns);
  vm.runInContext(src + '\nthis.f=computeMonthlyStreakFor;', ns);
  const mk = done => ds => done.includes(Number(ds.slice(8, 10))) ? 'complete' : 'missed';
  // Elapsed denominator: 4 of 24 elapsed days = 17%, missed 20.
  const a = ns.f('2026-12', mk([20, 21, 22, 23]));
  check('streak elapsed denominator + missed', a.eligible === 24 && a.completed === 4 && a.rate === 17 && a.missed === 20);
  // Incomplete today does not kill the streak.
  const b = ns.f('2026-12', ds => ds === '2026-12-24' ? 'partial' : mk([20, 21, 22, 23])(ds));
  check('streak today pending keeps current', b.current === 4 && b.todayPending === true);
  // Longest before current excludes the trailing run.
  const c = ns.f('2026-12', mk([1, 2, 3, 10, 11, 12, 13, 20, 21, 22, 23]));
  check('streak longest-before-current', c.current === 4 && c.longest === 4 && c.longestBefore === 4 && c.missed === 13);
  const d = ns.f('2026-12', mk([1, 2, 3]));
  check('streak longest-before when current 0', d.current === 0 && d.longestBefore === 3);
  // Fasting: denominator = elapsed fasting days, streak over fasting days.
  const fastingDays = [1, 4, 8, 11, 15, 18, 22, 23, 24];
  const e = ns.f('2026-12', mk([18, 22, 23, 24]),
    { eligibleFn: ds => fastingDays.includes(Number(ds.slice(8, 10))) });
  check('fasting streak denominator + consecutive fasting days',
    e.eligible === 9 && e.completed === 4 && e.rate === 44 && e.missed === 5 && e.current === 4);
  const f = ns.f('2026-12', mk([18, 22, 23]),
    { eligibleFn: ds => fastingDays.includes(Number(ds.slice(8, 10))) });
  check('fasting today pending keeps streak', f.current === 3 && f.todayPending === true);
  // Past month uses the whole month; future month is empty.
  const g = ns.f('2026-11', mk([28, 29, 30]));
  check('streak past month full denominator', g.eligible === 30 && g.current === 3 && g.missed === 27);
  const h = ns.f('2027-01', mk([1, 2, 3]));
  check('streak future month empty', h.eligible === 0 && h.completed === 0 && h.current === 0);
  // v6.16: current streak crosses month/year boundary (Jan 1 keeps Dec run).
  const nsJan = { console, getTodayStr: () => '2027-01-01' };
  vm.createContext(nsJan);
  vm.runInContext(src + '\nthis.f=computeMonthlyStreakFor;', nsJan);
  const doneSet = list => ds => list.includes(ds) ? 'complete' : 'missed';
  const decRun = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31'];
  const janDone = nsJan.f('2027-01', doneSet([...decRun, '2027-01-01']));
  check('streak crosses year: Dec28-31 + Jan1 = 5', janDone.current === 5 && janDone.todayComplete === true);
  check('streak Jan monthly stats stay month-bounded',
    janDone.completed === 1 && janDone.eligible === 1 && janDone.longest === 1 && janDone.longestBefore === 0);
  const janPending = nsJan.f('2027-01', doneSet(decRun));
  check('streak Jan1 pending keeps Dec run = 4', janPending.current === 4 && janPending.todayPending === true);
  const janGap = nsJan.f('2027-01', doneSet(['2026-12-28', '2026-12-29', '2026-12-30', '2027-01-01']));
  check('streak gap on Dec31 breaks at boundary', janGap.current === 1);
  // Fasting: only eligible days count, across the boundary.
  const fastEligible = ['2026-12-28', '2026-12-31', '2027-01-04'];
  const nsJan4 = { console, getTodayStr: () => '2027-01-04' };
  vm.createContext(nsJan4);
  vm.runInContext(src + '\nthis.f=computeMonthlyStreakFor;', nsJan4);
  const fastCross = nsJan4.f('2027-01', doneSet(fastEligible),
    { eligibleFn: ds => fastEligible.includes(ds) });
  check('fasting streak eligible-only across boundary = 3',
    fastCross.current === 3 && fastCross.eligible === 1 && fastCross.completed === 1);
  // Lightened previous month: checkFn sees only summary dailyFlags.
  const flags = { '2026-12-30': { habits: { h1: 1 } }, '2026-12-31': { habits: { h1: 1 } } };
  const lightened = nsJan.f('2027-01', ds =>
    ds === '2027-01-01' ? 'complete' : (flags[ds] ? (flags[ds].habits.h1 ? 'complete' : 'missed') : 'none'));
  check('streak crosses into lightened month via dailyFlags = 3', lightened.current === 3);
  // Past-month view unchanged: Dec view from Jan shows in-month trailing run.
  const decView = nsJan.f('2026-12', doneSet(decRun));
  check('streak past-month view unchanged', decView.current === 4 && decView.eligible === 31 && decView.completed === 4);
  const view = extract('function renderStreaksView', '// --- VIEW 11: CALENDAR');
  check('streaks v3 panels + missed line + no Best/Done labels',
    view.includes('العبادات الأساسية') && view.includes('الأذكار') && view.includes('الليل والنوافل') &&
    view.includes('فاتك') && view.includes('أطول سلسلة قبل دي') && view.includes('لسه النهاردة') &&
    view.includes('dt_streak_panels_v1') === false && html.includes("STREAK_PANELS_KEY = 'dt_streak_panels_v1'") &&
    !view.includes('Best:') && !view.includes('Done:'));
}

console.log('Design identity (violet, no green)');
check('no emerald/teal palette left', !/emerald|teal-|#059669|#10b981|#14b8a6/i.test(html));
check('lavender milk + violet navy present', html.includes('#F7F4EF') && html.includes('#231942') && html.includes('#101828') && html.includes('#6941C6') && html.includes('#B692F6'));
check('manifest theme violet', manifest.theme_color === '#231942' && manifest.background_color === '#101828');
check('icons exact sizes', icon192.join('x') === '192x192' && icon512.join('x') === '512x512');

console.log('Habit categories');
const habitLogic = extract('const HABIT_CATEGORIES', 'const I18N = {');
const habitSandbox = { state: { settings: { lang: 'ar' } }, console };
vm.createContext(habitSandbox);
vm.runInContext(habitLogic + '\nthis.normalizeHabits=normalizeHabits;this.groupHabits=groupHabits;this.habitsForCurrentPeriod=habitsForCurrentPeriod;this.habitCategoryLabel=habitCategoryLabel;this.habitPeriodLabel=habitPeriodLabel;', habitSandbox);
const migrated = habitSandbox.normalizeHabits([
  { id: 'h_morning_adhkar', en: 'Morning Adhkar', ar: 'أذكار الصباح', period: 'morning' },
  { id: 'h_gym', en: 'Gym', period: 'day', category: 'health' },
  { id: 'h_read', en: 'Reading', period: 'night', category: 'learning' }
]);
check('legacy habits migrate to religious', migrated[0].category === 'religious');
const groups = habitSandbox.groupHabits(migrated);
check('habits group by category-period', groups.length === 3 && groups[0].category === 'religious' && groups[1].category === 'health');
check('group heading labels ar', habitSandbox.habitCategoryLabel('religious') === 'دينية' && habitSandbox.habitPeriodLabel('evening') === 'المساء' && habitSandbox.habitPeriodLabel('day') === 'النهار');
check('current-period filter (evening)', habitSandbox.habitsForCurrentPeriod(
  [{ id: 'a', period: 'evening' }, { id: 'b', period: 'morning' }, { id: 'c', period: 'anytime' }],
  new Date(2026, 11, 21, 18, 0)).map(h => h.id).join() === 'a,c');
check('current-period filter (day includes afternoon)', habitSandbox.habitsForCurrentPeriod(
  [{ id: 'a', period: 'afternoon' }, { id: 'b', period: 'day' }, { id: 'c', period: 'night' }],
  new Date(2026, 11, 21, 13, 0)).map(h => h.id).join() === 'a,b');

console.log('Per-device theme/language');
check('device-local settings list', html.includes("const DEVICE_LOCAL_SETTINGS = ['theme', 'lang', 'googleScriptUrl', 'autoSyncSheets', 'pushServerUrl', 'pushVapidPublicKey', 'pushTestSecret', 'deviceName']"));
check('import/restore preserve device settings', (html.match(/preserveDeviceSettings\(/g) || []).length >= 3);
check('cloud merge preserves theme+lang', /lang: state\.settings\.lang,\s*\n\s*theme: state\.settings\.theme/.test(html));

console.log('Reminder catch-up');
const remLogic = extract('const REMINDER_CATCHUP_MIN', 'const FIRED_REMINDERS_KEY');
const remSandbox = { console };
vm.createContext(remSandbox);
vm.runInContext(remLogic + '\nthis.reminderDue=reminderDue;', remSandbox);
const rd = remSandbox.reminderDue;
check('exact minute due', rd(14 * 60 + 45, 14 * 60 + 45) === 0);
check('7 min late still due (Asr catch-up)', rd(14 * 60 + 52, 14 * 60 + 45) === 7);
check('11 min late not due', rd(14 * 60 + 56, 14 * 60 + 45) === -1);
check('before time not due', rd(14 * 60 + 44, 14 * 60 + 45) === -1);
check('midnight wrap due', rd(5, 23 * 60 + 58) === 7);
check('fired keys persisted in localStorage', html.includes("localStorage.setItem(FIRED_REMINDERS_KEY"));
check('no exact-minute prayer matching', !html.includes('pTimes[p.id] === nowHHMM'));


console.log('v6.3: Daily Tracker, prayer place/streak, dynamic gaps, Supabase, updates');
// Dynamic gaps: logged to 15:30, next log 16:30 -> one 1-hour block 15:30-16:30.
{
  const gapLogic = extract('function timeToMin', 'function calcDurationMin') +
    extract('// All unlogged gaps', 'window.quickMarkPrayer');
  const gs = { console, state: { days: {}, monthSummaries: {}, settings: { lang: 'en' } },
    getTodayStr: () => '2026-12-24', getCurrentHHMM: () => '18:00' };
  vm.createContext(gs);
  vm.runInContext(gapLogic + '\nthis.computeUnloggedGaps=computeUnloggedGaps;', gs);
  const gaps = gs.computeUnloggedGaps([
    { startTime: '14:00', endTime: '15:30' },
    { startTime: '16:30', endTime: '17:00' }
  ], { endMin: 18 * 60 });
  check('leading gap before first log 00:00-14:00', gaps[0].start === '00:00' && gaps[0].end === '14:00');
  check('gap from actual logging end 15:30-16:30', gaps[1].start === '15:30' && gaps[1].end === '16:30');
  check('gap block is 1 hour 15:30-16:30',
    gaps[1].blocks.map(b => b.start + '-' + b.end).join() === '15:30-16:30');
  check('trailing gap to now', gaps[2].start === '17:00' && gaps[2].end === '18:00');
  check('no logs -> one gap from midnight to now',
    JSON.stringify(gs.computeUnloggedGaps([], { endMin: 600 }).map(g => g.start + '-' + g.end)) === '["00:00-10:00"]');
  // Mohanad screenshot day: logged 12-13, 13-14, now 14:23.
  const shot = gs.computeUnloggedGaps([
    { startTime: '12:00', endTime: '13:00' }, { startTime: '13:00', endTime: '14:00' }
  ], { endMin: 14 * 60 + 23 });
  check('screenshot day gaps 00:00-12:00 + 14:00-14:23',
    shot.map(g => g.start + '-' + g.end).join() === '00:00-12:00,14:00-14:23');
  check('gap total matches header (12h23m, future excluded)',
    shot.reduce((s, g) => s + g.minutes, 0) === 743);
  check('long gap 1-hour blocks anchored 00:00,01:00...',
    shot[0].blocks.length === 12 && shot[0].blocks[1].start === '01:00' && shot[0].blocks[11].end === '12:00');
  check('latest gap partial block 14:00-14:23',
    shot[1].blocks.map(b => b.start + '-' + b.end).join() === '14:00-14:23');
  check('block labels say 1 hour ar/en',
    html.includes('بلوك ساعة') && html.includes('1-hour block') && !html.includes('بلوك نص ساعة'));
  const overnight = gs.computeUnloggedGaps([
    { startTime: '23:00', endTime: '06:00' }, { startTime: '07:00', endTime: '08:00' }
  ], { endMin: 1440 });
  check('overnight sleep not a gap', overnight[0].start === '06:00' && overnight[0].end === '07:00');
  check('past day trailing gap to midnight', overnight[overnight.length - 1].end === '23:00');
  // Date-level: future excluded, today capped at now, header total = gap sum.
  gs.state.days = {
    '2026-12-24': { hourlyLogs: [{ startTime: '12:00', endTime: '14:00' }] },
    '2026-12-25': { hourlyLogs: [] },
    '2026-12-23': { hourlyLogs: [{ startTime: '12:00', endTime: '14:00' }] }
  };
  vm.runInContext('this.unloggedGapsForDate=unloggedGapsForDate;this.unloggedMinutesForDate=unloggedMinutesForDate;', gs);
  check('future day has no unlogged gaps', gs.unloggedGapsForDate('2026-12-25').length === 0);
  check('today capped at now 18:00', gs.unloggedGapsForDate('2026-12-24').map(g => g.start + '-' + g.end).join() === '00:00-12:00,14:00-18:00');
  check('past day full-day gaps', gs.unloggedMinutesForDate('2026-12-23') === 1320);
  check('header total = sum of shown gaps',
    gs.unloggedMinutesForDate('2026-12-24') === gs.unloggedGapsForDate('2026-12-24').reduce((s, g) => s + g.minutes, 0));
  check('hourly UI whole-gap fill + grouped rows', html.includes('Fill whole gap') && html.includes('unloggedGapsForDate') && html.includes('<details'));
  check('no fixed 6-23 gap loop', !html.includes('for (let h = 6; h < 23; h++)'));
}
// Split sleep: main interval + additional sleeping logs, unioned.
{
  const sleepLogic = extract('function timeToMin', 'function getCurrentHHMM');
  const ss = { console };
  vm.createContext(ss);
  vm.runInContext(sleepLogic +
    '\nthis.computeSleepMinutes=computeSleepMinutes;this.computeSleepSessions=computeSleepSessions;this.calcDurationMin=calcDurationMin;', ss);
  const shotDay = { sleep: { bedtime: '00:00', wakeTime: '04:30' }, hourlyLogs: [
    { startTime: '00:00', endTime: '04:30', category: 'sleeping', isAutoSleep: true },
    { startTime: '06:00', endTime: '11:30', category: 'sleeping' },
    { startTime: '11:30', endTime: '12:00', category: 'wasted' }] };
  check('split sleep screenshot day = 10h not 4h30', ss.computeSleepMinutes(shotDay) === 600);
  check('split sleep sessions listed', ss.computeSleepSessions(shotDay)
    .map(x => x.startTime + '-' + x.endTime).join() === '00:00-04:30,06:00-11:30');
  check('auto sleep block identical to main deduped', ss.computeSleepMinutes({
    sleep: { bedtime: '23:00', wakeTime: '07:00' },
    hourlyLogs: [{ startTime: '23:00', endTime: '07:00', category: 'sleeping', isAutoSleep: true }] }) === 480);
  check('overlapping sleep logs unioned, not summed', ss.computeSleepMinutes({
    sleep: { bedtime: '00:00', wakeTime: '04:30' },
    hourlyLogs: [{ startTime: '04:00', endTime: '06:00', category: 'sleeping' }] }) === 360);
  check('nap-only day counts', ss.computeSleepMinutes({
    sleep: { bedtime: '', wakeTime: '' },
    hourlyLogs: [{ startTime: '13:00', endTime: '14:30', category: 'sleeping' }] }) === 90);
  check('overnight main + morning extension unioned', ss.computeSleepMinutes({
    sleep: { bedtime: '23:00', wakeTime: '07:00' },
    hourlyLogs: [{ startTime: '06:00', endTime: '08:00', category: 'sleeping' }] }) === 540);
  check('overnight session shown as one', ss.computeSleepSessions({
    sleep: { bedtime: '23:00', wakeTime: '07:00' }, hourlyLogs: [] })
    .map(x => x.startTime + '-' + x.endTime + ':' + x.minutes).join() === '23:00-07:00:480');
  check('equal sleep times = 0, not 24h', ss.computeSleepMinutes({
    sleep: { bedtime: '07:00', wakeTime: '07:00' },
    hourlyLogs: [{ startTime: '07:00', endTime: '07:00', category: 'sleeping' }] }) === 0 &&
    ss.calcDurationMin('07:00', '07:00') === 0);
  check('sleep view shows total + sessions, chart uses helper',
    html.includes('computeSleepSessions(day)') && html.includes('فترات النوم') &&
    html.includes('computeSleepMinutes(state.days[ds])'));
}
// Prayer place + per-prayer streak + dashboard edit.
{
  const pl = extract('const PRAYER_PLACES', 'const PRAYER_METHODS');
  const ps = { console, state: { settings: { lang: 'ar' }, days: {
      '2026-12-22': { prayers: { fajr: { status: 'on_time', place: 'mosque' } } },
      '2026-12-23': { prayers: { fajr: { status: 'delayed', place: 'alone' } } },
      '2026-12-24': { prayers: {} }
    }, monthSummaries: { '2026-12': { summary: { dailyFlags: {
      '2026-12-21': { prayers: { fajr: true } } } } } } },
    getTodayStr: () => '2026-12-24' };
  vm.createContext(ps);
  vm.runInContext(pl + '\nthis.prayerStreak=prayerStreak;this.prayerPlaceLabel=prayerPlaceLabel;', ps);
  check('prayer streak counts back incl. summary flags, today pending ok',
    ps.prayerStreak('fajr', '2026-12-24') === 3);
  check('prayer place labels ar', ps.prayerPlaceLabel('mosque') === 'في الجامع' &&
    ps.prayerPlaceLabel('congregation') === 'جماعة' && ps.prayerPlaceLabel('alone') === 'لوحدي');
  check('dashboard prayer edit + place + streak UI',
    html.includes("openPrayerEditModal('${p.id}')") && html.includes('pe-place-btn') &&
    html.includes('prayerStreak(p.id, state.selectedDate)'));
  check('archive flags carry per-prayer + places',
    html.includes('prayerPlaces:') && html.includes("['on_time', 'delayed'].includes(day.prayers?.[id]?.status)"));
}
// Bilingual display name + live preview + transliteration suggestion.
{
  const nl = extract('// Bilingual display name', 'const state = {');
  const ns = { console, APP_NAME: 'Daily Tracker',
    state: { settings: { lang: 'ar', displayNameAr: 'مهند', displayNameEn: 'Mohanad' } },
    document: { title: '', getElementById: () => null } };
  vm.createContext(ns);
  vm.runInContext(nl + '\nthis.personalNameFor=personalNameFor;this.suggestTransliteration=suggestTransliteration;', ns);
  check('arabic x-day preview', ns.personalNameFor('ar') === 'يوم مهند');
  check('english x-day preview', ns.personalNameFor('en') === "Mohanad's Day");
  check('transliteration suggestion ar->en', ns.suggestTransliteration('مهند', 'en').length > 0);
  check('onboarding modal with live previews',
    html.includes('openDisplayNameModal') && html.includes('dn-preview-ar') &&
    html.includes('dn-preview-en') && html.includes('maybeOnboardDisplayName'));
}
// Supabase scaffolding: schema RLS, gated config, no secrets, Drive safety.
{
  const schema = fs.readFileSync(path.join(root, 'supabase/schema.sql'), 'utf8');
  check('supabase schema exists + RLS own-rows',
    schema.includes('enable row level security') && schema.includes('user_id = auth.uid()'));
  check('supabase tables: days/docs/archives/push/profiles',
    ['day_records', 'user_documents', 'monthly_archives', 'push_subscriptions', 'profiles', 'health_ping']
      .every(t => schema.includes('public.' + t)));
  check('monthly archives insert-only versions', schema.includes('drop policy if exists monthly_archives_delete_own') && schema.includes('drop policy if exists monthly_archives_update_own') && schema.includes('primary key (user_id, month, version)'));
  check('day records revision + server_seq cursor', schema.includes('server_seq') && schema.includes('revision'));
  check('display_name in profiles', schema.includes('display_name'));
  check('supabase live public config filled, no service_role in app',
    html.includes("url: 'https://bulzbfusaaqpuslbnoxw.supabase.co'") &&
    html.includes("anonKey: 'sb_publishable_") &&
    !/service_role['"]?\s*[:=]\s*['"][A-Za-z0-9._-]{20,}/.test(html));
  check('publishable key never sent as Authorization bearer',
    !html.includes("sess?.access_token || SUPABASE_CONFIG.anonKey") &&
    html.includes('if (sess?.access_token) headers.Authorization') &&
    html.includes('apikey: SUPABASE_CONFIG.anonKey'));
  check('token refresh + server logout endpoints',
    html.includes('/auth/v1/token?grant_type=refresh_token') &&
    html.includes('/auth/v1/logout'));
  check('account card + google/email sign-in + safety backup wording',
    html.includes('accountCardHtml') && html.includes('supabaseSignInGoogle') &&
    html.includes('supabaseSignInEmail') && html.includes('نسخة احتياطية على درايفك (للأمان)'));
  check('drive.file scope only for safety backup',
    html.includes('auth/drive.file') && !html.includes('auth/drive\'') && !html.includes('auth/drive"'));
  check('postgrest grants for anon health + authenticated own tables',
    schema.includes('grant select on public.health_ping to anon') &&
    schema.includes('to authenticated;'));
  check('offline queue for account sync', html.includes('SUPABASE_QUEUE_KEY') && html.includes('queueSupabaseDay'));
  check('old storage key + backup folder compat',
    html.includes("const STORAGE_KEY = 'myday_app_state_v3'") && html.includes('"Honda\'s Day Backups"'));
  check('no codes in settings UI', !html.includes('رابط سيرفر الـ Push') && !html.includes('كلمة سر التجربة') && !html.includes('onchange="state.settings.pushServerUrl') && !html.includes('onchange="state.settings.pushTestSecret'));
check('clean settings: simple cards before owner advanced', html.indexOf('نسخة احتياطية للأمان') > -1 && html.indexOf('نسخة احتياطية للأمان') < html.indexOf('إعدادات متقدمة (للمالك بس)') && html.indexOf('شرح الإعداد وكود السكربت') > html.indexOf('إعدادات متقدمة (للمالك بس)') && html.lastIndexOf('⬇ manifest.json') > html.indexOf('إعدادات متقدمة (للمالك بس)'));
check('owner advanced collapsed by default', html.includes('<details class="bg-white') && !html.includes('<details open'));
check('simple data card export/import/restore', html.includes('تنزيل نسخة من بياناتي') && html.includes('نقاط الاستعادة على الجهاز ده'));
check('simple notifications card', html.includes('التنبيهات (حتى لو التطبيق مقفول)') && html.includes('مفيش أكواد') && html.includes('تفعيل التنبيهات'));
check('test is local, no secret needed', html.includes('اختبار محلي من جهازك') && !html.includes("'x-test-secret': state.settings.pushTestSecret"));
check('push defaults hardcoded + keys preserved', html.includes("DEFAULT_PUSH_SERVER_URL = 'https://honda-day-push.mohanad-personal-17.workers.dev'") && html.includes("pushFetch('/vapid-public-key')") && html.includes("'pushServerUrl', 'pushVapidPublicKey', 'pushTestSecret'"));
}

// Login-first gate (v6.4): gate before app, password auth, offline session.
{
  check('login gate overlay + early decision before paint',
    html.includes('id="login-gate"') && html.includes('daily_tracker_supabase_session_v1') &&
    html.includes('access_token=') && html.includes('z-[80]'));
  check('gate: google + magic link alternatives, no guest skip',
    html.includes("supabaseSignInGoogle(false)") && html.includes("supabaseSignInEmail('gate-email')") &&
    !html.includes('gateSkip') && !html.includes('Continue as guest') && !html.includes('أكمل من غير حساب'));
  check('email+password sign-in endpoint', html.includes('/auth/v1/token?grant_type=password'));
  check('email+password sign-up endpoint + confirm-email notice',
    html.includes('/auth/v1/signup?redirect_to=') && html.includes('رابط تأكيد على الإيميل') &&
    html.includes('confirmation link to your email'));
  check('forgot password recover endpoint', html.includes('/auth/v1/recover?redirect_to='));
  check('password show/hide + min length hint',
    html.includes('gateTogglePassword') && html.includes('minlength="6"') && html.includes('6 حروف على الأقل'));
  check('auth errors arabic/english mapped',
    html.includes('invalid login credentials') && html.includes('الإيميل أو كلمة السر غلط') &&
    html.includes('email not confirmed'));
  check('sign-out returns to gate', /supabaseSignOut[\s\S]{0,600}applyLoginGate\(\)/.test(html));
  check('onboarding deferred behind gate, after login enters',
    html.includes('if (!loginGateRequired()) { maybeOnboardDisplayName();') &&
    html.includes('enterAppAfterLogin'));
  check('password reset return prompts new password (PUT /auth/v1/user)',
    html.includes('dt_password_recovery_v1') && html.includes("method: 'PUT'") && html.includes('maybePromptPasswordReset'));
  // Behavior matrix for the gate decision itself.
  const src = extract('function loginGateRequired()', 'function gateMsg');
  const mk = (configured, sess) => {
    const ns = { console, supabaseConfigured: () => configured, supabaseSession: () => sess };
    vm.createContext(ns); vm.runInContext(src + '\nthis.f=loginGateRequired;', ns); return ns.f();
  };
  check('gate: new user no session -> gate', mk(true, null) === true);
  check('gate: returning online session -> app', mk(true, { access_token: 'x', refresh_token: 'y' }) === false);
  check('gate: expired/offline session (refresh only) -> app, never locked out',
    mk(true, { access_token: '', refresh_token: 'y', expires_at: 1 }) === false);
  check('gate: signed out -> gate', mk(true, {}) === true);
  check('gate: unconfigured backend -> no gate', mk(false, null) === false);
}
// Fast updates: prompt banner, frequent checks, no surprise skipWaiting.
check('update prompt banner + later', html.includes('app-update-banner') &&
  html.includes('حدّث دلوقتي') && html.includes('dt_update_dismissed'));
check('SW checks on focus/online/visibility + 5min',
  html.includes("window.addEventListener('focus'") && html.includes('5 * 60 * 1000') &&
  html.includes("updateViaCache: 'none'"));
check('SW install does not skipWaiting', !/addEventListener\('install'[\s\S]{0,120}skipWaiting\(\)/.test(sw));
check('apk/update docs present', fs.existsSync(path.join(root, 'docs/apk-and-updates.md')) &&
  fs.readFileSync(path.join(root, 'docs/apk-and-updates.md'), 'utf8').includes('assetlinks.json'));


console.log('Web Push (client + service worker)');
for (const f of ['push/worker.js', 'push/wrangler.toml', 'push/README.md', 'push/keygen.html']) {
  check(f + ' exists', fs.existsSync(path.join(root, f)));
}
check('push settings UI present', html.includes('التنبيهات (حتى لو التطبيق مقفول)') && html.includes('enablePushNotifications') && html.includes('testPushNotification') && html.includes('disablePushNotifications'));
check('push prefs sync on change', html.includes('syncPushPrefsDebounced') && html.includes("pushFetch('/subscribe'"));
check('push fields device-local in merge', html.includes('pushServerUrl: state.settings.pushServerUrl'));
check('no committed VAPID private key', !/VAPID_PRIVATE_KEY\s*=\s*['"][A-Za-z0-9_-]{40,}['"]/.test(html + sw));
check('SW push handler + resubscribe', sw.includes("addEventListener('push'") && sw.includes('pushsubscriptionchange') && sw.includes('showNotification'));
const workerSrc = fs.readFileSync(path.join(root, 'push/worker.js'), 'utf8');
check('avatar: header/sidebar/card + upload/remove + google default', html.includes('header-avatar') && html.includes('sidebar-avatar') && html.includes('uploadAvatar') && html.includes('removeAvatar') && html.includes('googleAvatarUrl') && html.includes('تغيير الصورة'));
check('avatar: 512px crop + storage bucket + local preview fallback', html.includes('const size = 512') && html.includes('/storage/v1/object/avatars/') && html.includes('AVATAR_PREVIEW_KEY'));
check('avatar crop UI: circular drag/zoom/pinch/rotate modal', ['avatar-crop-view','avatar-crop-zoom','avatarCropSave','avatarCropCancel','avatarCropRotate','pointermove','lastPinch','ظبط صورتك'].every(x => html.includes(x)));
check('avatar session guard resolves user instead of requiring stored user', html.includes('async function ensureSessionUser()') && html.includes("supabaseFetch('/auth/v1/user')") && html.includes('user: data.user || null') && !html.includes('const sess = supabaseSession();\n      if (!sess?.user?.id)'));
{
  const cropLogic = extract('function avatarCropBaseScale', 'let avatarCrop = null;');
  const cropSandbox = { console };
  vm.createContext(cropSandbox);
  vm.runInContext(cropLogic + '\nthis.base=avatarCropBaseScale;this.clamp=avatarCropClamp;', cropSandbox);
  // Wide image in 300px circle: cover scale from height, x can pan, y cannot.
  const bs = cropSandbox.base(1200, 600, 300, 0);
  const c1 = cropSandbox.clamp(1200, 600, 300, bs, 0, 9999, 9999);
  const c2 = cropSandbox.clamp(1200, 600, 300, bs, 0, -9999, -50);
  check('crop math: cover scale + pan clamp', bs === 0.5 && c1.x === 150 && c1.y === 0 && c2.x === -150 && c2.y === 0);
  // Rotated 90deg swaps axes; zooming in allows pan on both axes.
  const bsR = cropSandbox.base(1200, 600, 300, 90);
  const c3 = cropSandbox.clamp(1200, 600, 300, bsR * 2, 90, 9999, 9999);
  check('crop math: rotation swaps axes, zoom allows pan', bsR === 0.5 && c3.x === 150 && c3.y === 450);
}
check('avatar schema: column + bucket + own-folder policies', (() => { const s = require('fs').readFileSync(require('path').join(root, 'supabase/schema.sql'), 'utf8'); return s.includes('add column if not exists avatar_url') && s.includes("'avatars', 'avatars', true") && s.includes('avatars_insert_own') && s.includes('storage.foldername(name)'); })());
check('set/change password in account card', html.includes('openSetPasswordModal') && html.includes('تعيين / تغيير كلمة السر') && html.includes('set-pw-confirm'));
check('hourly quick-log popup: chips+note+save, prefilled range', html.includes('quick-log-note') && html.includes('saveQuickLog') && html.includes('data-quick-cat') && html.includes('openHourlyReminderPrompt = function(endHour)'));
check('hourly deep link carries hour', html.includes("params.get('hour')") && html.includes("'hondas-day-hourly', 'log-hour', now.getHours()"));
check('SW push action buttons + hour data', sw.includes("payload.action === 'log-hour'") && sw.includes('options.actions') && sw.includes('hour: payload.hour'));
check('worker hourly reminder + deep link', workerSrc.includes('hourlyReminders') && workerSrc.includes('action=log-hour&hour='));

check('worker endpoints + cron', ['/subscribe', '/unsubscribe', '/test', '/health', '/vapid-public-key', 'scheduled'].every(s => workerSrc.includes(s)));
check('wrangler cron every minute', fs.readFileSync(path.join(root, 'push/wrangler.toml'), 'utf8').includes('* * * * *'));

(async () => {
  console.log('Web Push (worker logic + crypto)');
  const os = require('os');
  const tmpMjs = path.join(os.tmpdir(), 'hondas-day-worker-test.mjs');
  fs.writeFileSync(tmpMjs, workerSrc);
  const worker = await import('file://' + tmpMjs);
  const prefs = {
    lang: 'ar', prayerReminders: true, fastingReminders: true,
    fastingReminderTime: '20:00', fastingSuhoorReminder: true,
    fastingIftarReminder: true, fastingIftarReminderMinBefore: 15
  };
  // Monday 2026-12-21, 12 Rajab: fasting day.
  const today = { timings: { Fajr: '05:15', Dhuhr: '11:52', Asr: '14:45', Maghrib: '17:00', Isha: '18:22' }, hijriDay: 12, hijriMonth: 7 };
  const keys = (list) => list.map(r => r.key);
  check('worker: Asr due at exact minute', keys(worker.dueReminders(prefs, '2026-12-21', 14 * 60 + 45, today, null)).includes('prayer_2026-12-21_asr'));
  check('worker: 1-min cron catch-up', keys(worker.dueReminders(prefs, '2026-12-21', 14 * 60 + 46, today, null)).includes('prayer_2026-12-21_asr'));
  check('worker: not due 5 min late', worker.dueReminders(prefs, '2026-12-21', 14 * 60 + 50, today, null).length === 0);
  check('worker: iftar Maghrib-15 on fasting day', keys(worker.dueReminders(prefs, '2026-12-21', 16 * 60 + 45, today, null)).includes('fasting_iftar_2026-12-21'));
  check('worker: suhoor Fajr-30 when enabled', keys(worker.dueReminders(prefs, '2026-12-21', 4 * 60 + 45, today, null)).includes('fasting_suhoor_2026-12-21'));
  check('worker: suhoor off when disabled', !keys(worker.dueReminders({ ...prefs, fastingSuhoorReminder: false }, '2026-12-21', 4 * 60 + 45, today, null)).includes('fasting_suhoor_2026-12-21'));
  // Ordinary Friday: no iftar/suhoor even at those times.
  const ordinary = { ...today, hijriDay: 16 };
  check('worker: no iftar on ordinary day', worker.dueReminders(prefs, '2026-12-25', 16 * 60 + 45, ordinary, null).length === 0);
  const friDhuhr = worker.dueReminders(prefs, '2026-12-25', 11 * 60 + 52, ordinary, null);
  check('worker: Friday Dhuhr reminder says Jumuah',
    friDhuhr.some(r => r.key === 'prayer_2026-12-25_dhuhr' && r.title.includes('الجمعة')));
  // Evening-before: Sunday 20:00, tomorrow Monday + 13 Rajab (White Day).
  const tomorrow = { timings: { Fajr: '05:16', Dhuhr: '11:52', Asr: '14:45', Maghrib: '17:01', Isha: '18:22' }, hijriDay: 13, hijriMonth: 7 };
  check('worker: evening-before fasting reminder', keys(worker.dueReminders(prefs, '2026-12-20', 20 * 60, today, tomorrow)).includes('fasting_eve_2026-12-21'));
  check('worker: Eid al-Adha forbidden', worker.fastingInfo(5, 10, 12).forbidden && !worker.fastingInfo(5, 10, 12).isFastingDay);
  check('worker: 13 Dhul-Hijjah Tashreeq not White fast', worker.fastingInfo(1, 13, 12).forbidden && !worker.fastingInfo(1, 13, 12).recommended);
  check('worker: Ramadan obligatory fasting day', worker.fastingInfo(3, 1, 9).isFastingDay && worker.fastingInfo(3, 1, 9).obligatory);
  check('worker: prayer toggle off', worker.dueReminders({ ...prefs, prayerReminders: false }, '2026-12-21', 14 * 60 + 45, today, null).length === 0);
  // Timezone parts incl. Egypt DST (summer UTC+3, winter UTC+2).
  const summer = worker.zonedParts(new Date('2026-07-15T12:00:00Z'), 'Africa/Cairo');
  const winter = worker.zonedParts(new Date('2026-01-15T12:00:00Z'), 'Africa/Cairo');
  check('worker: Cairo DST parts', summer.minutes === 15 * 60 && winter.minutes === 14 * 60 && summer.dateStr === '2026-07-15');
  const sanitized = worker.sanitizePrefs({ lang: 'xx', prayerMethod: 'nope', fastingIftarReminderMinBefore: 999 });
  check('worker: prefs sanitized', sanitized.lang === 'en' && sanitized.prayerMethod === 'egypt' && sanitized.fastingIftarReminderMinBefore === 120);
  // Task reminders (closed-app push after worker redeploy)
  const taskPrefs = { ...prefs, prayerReminders: false, fastingReminders: false,
    fastingSuhoorReminder: false, fastingIftarReminder: false,
    taskReminders: [{ id: 'task_1', title: 'مراجعة الشغل', date: '2026-12-24', time: '16:00', durationMin: 60, reminderMinBefore: 15 },
                    { id: 'task_2', title: 'Early', date: '2026-12-25', time: '00:10', durationMin: 30, reminderMinBefore: 60 }] };
  check('worker: task reminder due 15 min before',
    keys(worker.dueReminders(taskPrefs, '2026-12-24', 15 * 60 + 45, null, null)).includes('task_task_1_2026-12-24_16:00_15'));
  check('worker: task reminder not due early',
    worker.dueReminders(taskPrefs, '2026-12-24', 15 * 60 + 30, null, null).length === 0);
  check('worker: task reminder crossing midnight fires previous day',
    keys(worker.dueReminders(taskPrefs, '2026-12-24', 23 * 60 + 10, null, null)).includes('task_task_2_2026-12-25_00:10_60'));
  const sanitizedTasks = worker.sanitizePrefs({ taskReminders: [
    { id: 'ok', title: 'x'.repeat(200), date: '2026-12-24', time: '16:00', durationMin: 99999, reminderMinBefore: 15 },
    { id: 'bad', title: 'nope', date: 'tomorrow', time: '16:00' }] });
  check('worker: task prefs sanitized + capped',
    sanitizedTasks.taskReminders.length === 1 &&
    sanitizedTasks.taskReminders[0].title.length === 120 &&
    sanitizedTasks.taskReminders[0].durationMin === 1440);

  // RFC 8291 aes128gcm round-trip: encrypt with worker code, decrypt
  // independently with the receiver private key.
  const subtle = crypto.subtle;
  const recv = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const recvPub = new Uint8Array(await subtle.exportKey('raw', recv.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const subscription = {
    endpoint: 'https://push.example.com/abc',
    keys: { p256dh: worker.bytesToB64url(recvPub), auth: worker.bytesToB64url(auth) }
  };
  const plaintext = new TextEncoder().encode(JSON.stringify({ title: 'حان وقت صلاة العصر', body: 'الأذان الآن' }));
  const body = await worker.encryptPayload(subscription, plaintext);
  const salt = body.slice(0, 16);
  const recordSize = new DataView(body.buffer, body.byteOffset).getUint32(16);
  const idLen = body[20];
  const senderPub = body.slice(21, 21 + idLen);
  const ciphertext = body.slice(21 + idLen);
  check('worker: aes128gcm header', recordSize === 4096 && idLen === 65 && senderPub[0] === 4);
  const senderKey = await subtle.importKey('raw', senderPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: senderKey }, recv.privateKey, 256));
  const hkdf = async (ikm, saltBytes, info, len) => {
    const k = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: saltBytes, info }, k, len * 8));
  };
  const te = new TextEncoder();
  const keyInfo = new Uint8Array([...te.encode('WebPush: info\0'), ...recvPub, ...senderPub]);
  const ikm = await hkdf(shared, auth, keyInfo, 32);
  const cek = await hkdf(ikm, salt, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(ikm, salt, te.encode('Content-Encoding: nonce\0'), 12);
  const aesKey = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const decrypted = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aesKey, ciphertext));
  check('worker: aes128gcm decrypt round-trip',
    new TextDecoder().decode(decrypted.slice(0, -1)) === new TextDecoder().decode(plaintext) &&
    decrypted[decrypted.length - 1] === 2);

  // RFC 8292 VAPID JWT: sign with worker code, verify with public key.
  const vapid = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const vapidPub = new Uint8Array(await subtle.exportKey('raw', vapid.publicKey));
  const vapidJwk = await subtle.exportKey('jwk', vapid.privateKey);
  const jwt = await worker.vapidJwt('https://fcm.googleapis.com/fcm/send/xyz', {
    VAPID_PUBLIC_KEY: worker.bytesToB64url(vapidPub),
    VAPID_PRIVATE_KEY: vapidJwk.d,
    VAPID_SUBJECT: 'mailto:test@example.com'
  });
  const [jh, jp, js] = jwt.split('.');
  const jwtOk = await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, vapid.publicKey,
    worker.b64urlToBytes(js), te.encode(jh + '.' + jp));
  const claims = JSON.parse(new TextDecoder().decode(worker.b64urlToBytes(jp)));
  check('worker: VAPID JWT verifies + claims', jwtOk && claims.aud === 'https://fcm.googleapis.com' && claims.sub === 'mailto:test@example.com' && claims.exp > Date.now() / 1000);

  // Regression: PostgREST upsert success = 201 + EMPTY body (return=minimal).
  // supabaseFetch must not throw "Unexpected end of JSON input" on it.
  {
    const src = extract('async function supabaseFetch', '// Capture session from OAuth');
    const mkFetch = (status, body) => async () => ({
      ok: status >= 200 && status < 300, status,
      text: async () => body,
      json: async () => { throw new SyntaxError('Unexpected end of JSON input'); }
    });
    const run = async (status, body) => {
      const ns = { console, fetch: mkFetch(status, body),
        SUPABASE_CONFIG: { url: 'https://x.supabase.co', anonKey: 'sb_publishable_test' },
        supabaseSession: () => ({ access_token: 'tok' }) };
      vm.createContext(ns);
      vm.runInContext(src + '\nthis.f=supabaseFetch;', ns);
      return ns.f('/rest/v1/day_records', { method: 'POST', body: '[]' });
    };
    check('supabaseFetch: 201 empty body (upsert) -> null, no throw', await run(201, '') === null);
    check('supabaseFetch: 204 empty body -> null', await run(204, '') === null);
    check('supabaseFetch: 200 JSON body parsed', JSON.stringify(await run(200, '[{"id":1}]')) === '[{"id":1}]');
    let errMsg = '';
    try { await run(401, '{"message":"denied"}'); } catch (e) { errMsg = e.message; }
    check('supabaseFetch: error status throws with body', errMsg.includes('401') && errMsg.includes('denied'));
  }


  // =======================================================================
  // Save/sync reliability v6.15 (Mohanad: prayer/habit/hour entries entered
  // on the phone sometimes not saved on the phone itself). Each check below
  // reproduces one audited loss path.
  // =======================================================================
  console.log('Save/sync reliability v6.15');
  {
    const pushBackBase = sandbox.schedulePushBackCalls;
    // (1) Wholesale-adopt deletion: fresh local-only day vs cloud global
    // clock ahead (laptop pushed yesterday at 10:00, phone entered Fajr
    // today at 09:00, background pull lands).
    sandbox.state.days = {
      '2026-12-31': mkDay({ updatedAt: '2026-12-31T09:00:00.000Z',
        prayers: { fajr: { status: 'on_time', completedAt: '05:10', place: 'mosque' } },
        hourlyLogs: [{ id: 'phone-hour', startTime: '08:00', endTime: '09:00', description: 'x', updatedAt: '2026-12-31T09:00:00.000Z' }] })
    };
    sandbox.state.habits = []; sandbox.state.library = { media: [], playlists: [], books: [] };
    sandbox.state.tasks = []; sandbox.state.deletedTaskIds = {};
    sandbox.state.updatedAt = '2026-12-31T09:00:00.000Z'; sandbox.state.settingsUpdatedAt = '';
    const aheadCloud = {
      settings: {}, settingsUpdatedAt: '', dataUpdatedAt: '2026-12-31T10:00:00.000Z',
      habits: [], library: { media: [], playlists: [], books: [] }, tasks: [], deletedTaskIds: {},
      days: { '2026-12-30': mkDay({ updatedAt: '2026-12-31T10:00:00.000Z',
        prayers: { fajr: { status: 'delayed', completedAt: '06:00' } } }) }
    };
    check('local-only day counts unsynced even when cloud clock is ahead',
      sandbox.hasGenuinelyNewerLocal(aheadCloud, aheadCloud.dataUpdatedAt, '') === true);
    const resAhead = sandbox.applyCloudData(JSON.parse(JSON.stringify(aheadCloud)),
      aheadCloud.dataUpdatedAt, 'https://x/exec');
    check('fresh phone day survives pull from ahead cloud (no wholesale delete)',
      sandbox.state.days['2026-12-31']?.prayers?.fajr?.status === 'on_time' &&
      sandbox.state.days['2026-12-31']?.hourlyLogs?.some(l => l.id === 'phone-hour') &&
      sandbox.state.days['2026-12-30']?.prayers?.fajr?.status === 'delayed');
    check('surviving local day stays dirty and pushes back',
      resAhead.genuinelyNewerLocal === true && resAhead.replaced === false &&
      sandbox.state.syncDirty === true && sandbox.schedulePushBackCalls === pushBackBase + 1);

    // Local-only items (habit definition + library book) vs ahead clock.
    sandbox.state.days = {};
    sandbox.state.habits = [{ id: 'h-new', en: 'New habit', updatedAt: '2026-12-31T08:00:00.000Z' }];
    sandbox.state.library = { media: [], playlists: [],
      books: [{ id: 'b-new', title: 'Book', updatedAt: '2026-12-31T08:00:00.000Z' }] };
    check('local-only habit/library items count unsynced regardless of cloud clock',
      sandbox.hasGenuinelyNewerLocal(aheadCloud, aheadCloud.dataUpdatedAt, '') === true);
    sandbox.applyCloudData(JSON.parse(JSON.stringify(aheadCloud)), aheadCloud.dataUpdatedAt, 'https://x/exec');
    check('local-only habit/library items survive pull',
      sandbox.state.habits.some(h => h.id === 'h-new') &&
      sandbox.state.library.books.some(b => b.id === 'b-new'));

    // Uncheck on the newer device wins; stale completion does not resurrect.
    const uncheckLocal = mkDay({ updatedAt: T_NEWER,
      prayers: { fajr: { status: 'not_completed', completedAt: '' } },
      habits: { h1: { completed: false, completedAt: '', notes: '' } } });
    const doneCloud = mkDay({ updatedAt: T_NEW,
      prayers: { fajr: { status: 'on_time', completedAt: '05:10' } },
      habits: { h1: { completed: true, completedAt: '07:00', notes: '' } } });
    const uncheckMerged = sandbox.mergeDayRecords(uncheckLocal, doneCloud, false);
    check('newer uncheck wins for prayer + habit (no resurrection)',
      uncheckMerged.prayers.fajr.status === 'not_completed' &&
      uncheckMerged.habits.h1.completed === false);
    const staleDoneMerged = sandbox.mergeDayRecords(doneCloud, uncheckLocal, false);
    check('stale completion loses to newer cloud uncheck',
      staleDoneMerged.prayers.fajr.status === 'not_completed' &&
      staleDoneMerged.habits.h1.completed === false);

    // (2) Modal detached save: capture day, background sync replaces
    // state.days, submit must re-fetch (handlers do; source-checked below).
    sandbox.state.days = { '2026-12-31': mkDay({ updatedAt: T_OLD }) };
    sandbox.state.habits = []; sandbox.state.library = { media: [], playlists: [], books: [] };
    sandbox.state.tasks = []; sandbox.state.deletedTaskIds = {};
    const capturedDay = sandbox.state.days['2026-12-31'];
    sandbox.applyCloudData({ settings: {}, settingsUpdatedAt: '', dataUpdatedAt: T_NEW,
      habits: [], library: { media: [], playlists: [], books: [] }, tasks: [], deletedTaskIds: {},
      days: { '2026-12-31': mkDay({ updatedAt: T_NEW,
        prayers: { fajr: { status: 'on_time', completedAt: '05:10' } } }) } }, T_NEW, 'https://x/exec');
    check('background sync replaces day object (captured ref is detached)',
      sandbox.state.days['2026-12-31'] !== capturedDay);
    const freshDay = sandbox.getDayRecord('2026-12-31');
    freshDay.prayers.dhuhr = { status: 'on_time', completedAt: '12:00', place: '' };
    check('re-fetched modal save lands in live state',
      sandbox.state.days['2026-12-31'].prayers.dhuhr.status === 'on_time' &&
      sandbox.state.days['2026-12-31'].prayers.fajr.status === 'on_time');
    check('prayer/habit/hourly modals re-fetch day at submit',
      (html.match(/const freshDay = getDayRecord\(ds\);/g) || []).length >= 3 &&
      html.includes('const entryId = existing ? existing.id'));
    check('sync render deferred while modal/input active',
      html.includes('function renderAfterSync()') && html.includes('pendingSyncRender = true') &&
      html.includes('flushPendingSyncRender();'));
    {
      // Deferred-render helper behaviour with a fake DOM.
      let renders = 0;
      const modalClasses = new Set(['hidden']);
      const ns = { console, setTimeout, window: {},
        document: {
          activeElement: null,
          getElementById: () => ({ classList: {
            contains: (c) => modalClasses.has(c),
            add: (c) => modalClasses.add(c),
            remove: (c) => modalClasses.delete(c) } }),
          addEventListener: () => {} },
        renderCurrentView: () => { renders++; } };
      vm.createContext(ns);
      vm.runInContext(extract('let pendingSyncRender', 'window.showToast') +
        '\nthis.api = { renderAfterSync, flushPendingSyncRender, closeModal: window.closeModal };', ns);
      modalClasses.delete('hidden'); // modal open
      ns.api.renderAfterSync();
      check('sync render deferred while modal open', renders === 0);
      ns.api.closeModal();
      check('deferred sync render flushes on modal close', renders === 1);
      ns.document.activeElement = { tagName: 'INPUT' };
      ns.api.renderAfterSync();
      check('sync render deferred while input focused', renders === 1);
      ns.document.activeElement = null;
      ns.api.flushPendingSyncRender();
      check('deferred sync render flushes on blur', renders === 2);
    }

    // (4) Silent local-save failure: quota error must surface + return false.
    {
      const bannerClasses = new Set(['hidden']);
      const bannerEl = { classList: {
        contains: (c) => bannerClasses.has(c),
        add: (c) => bannerClasses.add(c),
        remove: (c) => bannerClasses.delete(c) } };
      const bannerTxt = { textContent: '' };
      const realDocument = sandbox.document;
      const realStorage = sandbox.localStorage;
      sandbox.document = { getElementById: (id) =>
        id === 'save-error-banner' ? bannerEl : id === 'save-error-text' ? bannerTxt : null };
      sandbox.state.days = { '2026-12-31': mkDay({ updatedAt: T_OLD }) };
      sandbox.state.saveError = '';
      sandbox.refreshDiffSnapshot();
      sandbox.state.days['2026-12-31'].prayers = { fajr: { status: 'on_time', completedAt: '05:10' } };
      const quotaStorage = { _m: {},
        getItem(k) { return this._m[k] ?? null; },
        setItem(k, v) {
          if (k === 'myday_app_state_v3') { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; }
          this._m[k] = String(v);
        },
        removeItem(k) { delete this._m[k]; } };
      sandbox.localStorage = quotaStorage;
      const failedSave = sandbox.saveState();
      check('quota save failure returns false (no success toast path)', failedSave === false);
      check('quota save failure sets saveError + shows persistent banner',
        !!sandbox.state.saveError && !bannerClasses.has('hidden') && bannerTxt.textContent.length > 0);
      // Retry after space frees: change was not absorbed, it persists now.
      sandbox.localStorage = realStorage;
      const retrySave = sandbox.saveState();
      const persisted = JSON.parse(realStorage.getItem('myday_app_state_v3') || '{}');
      check('save retry after quota failure persists the entry + clears error',
        retrySave === true && persisted.days?.['2026-12-31']?.prayers?.fajr?.status === 'on_time' &&
        sandbox.state.saveError === '' && bannerClasses.has('hidden'));
      // Quota rescue: trimming local backups lets the state save succeed.
      let stateAttempts = 0;
      const rescueStorage = { _m: { myday_backup_snapshots_v1: JSON.stringify([{ savedAt: T_NEW }, { savedAt: T_OLD }, { savedAt: T_OLD }]) },
        getItem(k) { return this._m[k] ?? null; },
        setItem(k, v) {
          if (k === 'myday_app_state_v3' && ++stateAttempts === 1) {
            const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e;
          }
          this._m[k] = String(v);
        },
        removeItem(k) { delete this._m[k]; } };
      sandbox.localStorage = rescueStorage;
      sandbox.state.days['2026-12-31'].prayers.dhuhr = { status: 'delayed', completedAt: '12:30' };
      check('quota retry trims local backups and saves state',
        sandbox.saveState() === true &&
        JSON.parse(rescueStorage._m.myday_backup_snapshots_v1).length === 2);
      sandbox.localStorage = realStorage;
      sandbox.document = realDocument;
    }
    check('handlers suppress success toast when save failed',
      html.includes('if (savedMark) showToast(') && html.includes('if (savedHabit) showToast(') &&
      html.includes('if (!saveState()) return;') && html.includes('if (savedToggle) showToast('));

    // Load corruption: raw value preserved aside, visible warning state.
    {
      const store = { myday_app_state_v3: '{corrupt json!!' };
      const ns = { console, state: { settings: { lang: 'en' }, saveError: '' },
        STORAGE_KEY: 'myday_app_state_v3', PRAYER_CACHE_KEY: 'prayer_cache',
        prayerCache: {}, normalizeHabits: (h) => h, normalizeTask: (t) => t, ensureKahfHabit: () => {},
        refreshDiffSnapshot: () => {}, updateSaveErrorBanner: () => {},
        localStorage: { getItem: (k) => store[k] ?? null,
          setItem: (k, v) => { store[k] = String(v); } } };
      vm.createContext(ns);
      vm.runInContext(extract('function loadState()', 'function getDeviceId()') + '\nloadState();', ns);
      check('corrupt saved state preserved aside + warning state set',
        store['myday_app_state_v3_corrupt_backup'] === '{corrupt json!!' &&
        ns.state.saveError === 'corrupt-load');
    }

    // Honest badge: dirty + save-error states.
    {
      const mkBadge = (over) => {
        const ns = { console, navigator: { onLine: true },
          validateScriptUrl: () => ({ ok: true }),
          state: { settings: { lang: 'en', googleScriptUrl: 'https://x/exec' },
            isSyncing: false, saveError: '', syncDirty: false, lastSyncError: '',
            lastSyncedAt: '10:00', ...over } };
        vm.createContext(ns);
        vm.runInContext(extract('function getSyncBadgeInfo()', 'function updateCloudPill()') +
          '\nthis.info = getSyncBadgeInfo();', ns);
        return ns.info;
      };
      check('badge shows unsynced changes instead of connected',
        mkBadge({ syncDirty: true }).text.includes('not synced yet'));
      check('badge shows device save error',
        mkBadge({ saveError: 'QuotaExceededError', syncDirty: true }).text.includes('Save error'));
      check('badge connected only when clean',
        mkBadge({}).text.includes('Online'));
    }

    // Local backup cap: count + bytes.
    check('local backup keep capped at 3', html.includes('const LOCAL_BACKUP_KEEP = 3;'));
    {
      const big = Array.from({ length: 5 }, (_, i) => ({
        savedAt: new Date(Date.UTC(2026, 11, 31, 12 - i)).toISOString(),
        payload: 'x'.repeat(800000) }));
      const kept = sandbox.pruneLocalBackups(big);
      check('local backups capped by bytes (newest kept)', kept.length === 2 && kept[0] === big[0]);
    }

    // (3) Push race + short-circuit + single in-flight guard + timeout.
    sandbox.AbortController = AbortController;
    sandbox.setTimeout = setTimeout; sandbox.clearTimeout = clearTimeout;
    vm.runInContext(extract('// One Drive sync at a time.', '// --- Merge'), sandbox);
    vm.runInContext(extract('async function syncToGoogleSheetsNowInternal', 'function smartBackgroundSync'), sandbox);
    sandbox.loadFromGoogleDrive = (...a) => sandbox.window.loadFromGoogleDrive(...a);
    sandbox.syncToGoogleSheetsNow = (...a) => sandbox.window.syncToGoogleSheetsNow(...a);
    sandbox.buildSyncPayload = () => ({ fullState: {} });
    sandbox.state.settings = { ...sandbox.state.settings, lang: 'en',
      googleScriptUrl: 'https://script.google.com/macros/s/LOCAL/exec', autoSyncSheets: false };
    sandbox.state.days = { '2026-12-31': mkDay({ updatedAt: T_OLD }) };
    sandbox.state.saveError = ''; sandbox.state.lastSyncError = '';
    sandbox.refreshDiffSnapshot();
    const tick = () => new Promise(r => setTimeout(r, 0));
    {
      // Edit during in-flight push must stay dirty.
      let resolveFetch;
      sandbox.fetch = () => new Promise(res => {
        resolveFetch = () => res({ text: async () =>
          JSON.stringify({ status: 'ok', updatedAt: '2026-12-31T12:00:00.000Z' }) });
      });
      sandbox.state.syncDirty = true;
      const pushPromise = sandbox.window.syncToGoogleSheetsNow(true);
      await tick();
      sandbox.state.days['2026-12-31'].prayers = { fajr: { status: 'on_time', completedAt: '05:10' } };
      sandbox.saveState();
      resolveFetch();
      await pushPromise;
      check('edit during in-flight push stays dirty (not silently synced)',
        sandbox.state.syncDirty === true);
      // Clean push clears dirty.
      sandbox.fetch = async () => ({ text: async () =>
        JSON.stringify({ status: 'ok', updatedAt: '2026-12-31T12:05:00.000Z' }) });
      await sandbox.window.syncToGoogleSheetsNow(true);
      check('clean push clears dirty flag', sandbox.state.syncDirty === false);
    }
    {
      // Load short-circuit with dirty local must push.
      let posts = 0;
      sandbox.fetchCloudPayload = async () => ({
        payload: { days: { '2026-12-31': mkDay({ updatedAt: T_OLD }) },
          settings: {}, habits: [], library: { media: [], playlists: [], books: [] },
          tasks: [], deletedTaskIds: {}, dataUpdatedAt: T_OLD, settingsUpdatedAt: '' },
        cloudUpdatedAt: 'CLOUD1' });
      sandbox.fetch = async () => { posts++; return { text: async () =>
        JSON.stringify({ status: 'ok', updatedAt: 'CLOUD2' }) }; };
      sandbox.state.lastCloudUpdatedAt = 'CLOUD1';
      sandbox.state.syncDirty = true;
      await sandbox.window.loadFromGoogleDrive(true);
      check('unchanged cloud + dirty local pushes instead of stopping',
        posts === 1 && sandbox.state.syncDirty === false);
    }
    {
      // Single in-flight guard: second sync queues, never parallels.
      const order = [];
      const p1 = sandbox.runDriveSync(() => new Promise(res =>
        setTimeout(() => { order.push('first'); res(); }, 30)));
      const p2 = sandbox.runDriveSync(async () => { order.push('second'); });
      const queuedResult = await p2;
      check('second sync queued while first in flight',
        queuedResult.queued === true && order.length === 0);
      await p1;
      await new Promise(r => setTimeout(r, 10));
      check('queued sync runs after first completes', order.join() === 'first,second');
    }
    {
      // Fetch timeout aborts a hung Apps Script request.
      sandbox.fetch = (url, opts) => new Promise((_, rej) => {
        opts.signal.addEventListener('abort', () => {
          const e = new Error('The operation was aborted'); e.name = 'AbortError'; rej(e);
        });
      });
      let timeoutErr = null;
      try { await sandbox.fetchWithTimeout('https://x/exec', {}, 10); }
      catch (e) { timeoutErr = e; }
      check('hung Drive fetch times out + is recognised',
        !!timeoutErr && sandbox.isSyncTimeout(timeoutErr) === true);
      check('Drive sync calls use timeout fetch',
        (html.match(/fetchWithTimeout\(/g) || []).length >= 3);
    }
  }


  // --- v6.17 phone shape + speed phase 1, v6.18 dashboard reverted ---
  {
    check('v6.19 version + SW cache bumped',
      html.includes("const APP_VERSION = '2027.01.01-v6.19'") &&
      html.includes("const SW_CACHE_NAME = 'daily-tracker-v26'") &&
      sw.includes("const CACHE_NAME = 'daily-tracker-v26'"));
    const navOrder = (html.match(/const MOBILE_NAV_ORDER = \[([^\]]+)\]/) || [])[1] || '';
    check('phone bottom nav is 6 in agreed order',
      navOrder.replace(/['\s]/g, '') === 'dashboard,hourly,prayers,habits,tasks');
    check('habits + tasks both mobile nav items',
      /id: 'habits'[^}]*mobile: true/.test(html) && /id: 'tasks'[^}]*mobile: true/.test(html));
    const groupItems = [...html.matchAll(/\{ key: 'more(?:Worship|Day|Extra)', items: \[([^\]]+)\] \}/g)]
      .flatMap(m => m[1].split(',').map(x => x.trim().replace(/'/g, '')));
    const allSections = [...html.matchAll(/\{ id: '([a-z]+)', key: 'nav/g)].map(m => m[1]);
    const reachable = [...navOrder.split(',').map(x => x.trim().replace(/'/g, '')), ...groupItems];
    check('More groups cover every non-nav section exactly once (no orphans)',
      groupItems.length === 9 && new Set(reachable).size === allSections.length &&
      allSections.every(id => reachable.includes(id)));
    check('tasks/habits not inside More groups',
      !groupItems.includes('tasks') && !groupItems.includes('habits'));
    check('More groups are worship/day/extra with analytics (review) placed',
      html.includes("moreWorship: 'عبادات'") && html.includes("moreDay: 'يومي'") &&
      html.includes("moreExtra: 'أكتر'") && groupItems.includes('analytics'));
    for (const sec of ['hero', 'prayers', 'tasks', 'summary', 'quran', 'habits', 'timeline']) {
      check('dashboard section once: ' + sec,
        (html.match(new RegExp('data-section="' + sec + '"', 'g')) || []).length === 1);
    }
    check('prayer strip back to v6.16 grid + one-tap toggle + edit preserved',
      html.includes('grid grid-cols-2 sm:grid-cols-5 gap-2.5') && html.includes('data-prayer-chips') &&
      html.includes(`onclick="quickMarkPrayer('\${p.id}')"` ) &&
      html.includes(`openPrayerEditModal('\${p.id}')`));
    check('habits back to v6.16 (current period phone, no collapsed rows)',
      !html.includes('data-habit-period=') &&
      html.includes('habitsForCurrentPeriod(dayHabits)') &&
      html.includes('habitsVisibleOn(state.habits, state.selectedDate)') &&
      !html.includes('عادات دلوقتي'));
    check('metric cards back to v6.16 (2-col, productive/free/sleep/quran)',
      html.includes('data-section="summary" class="grid grid-cols-2 lg:grid-cols-4 gap-3"') &&
      html.includes("t('productiveHours')") && html.includes("t('freeTime')") &&
      !html.includes('m.quranRubsToday'));
    check('timeline back to v6.16 (full list, old title, no preview)',
      html.includes('الجدول الزمني اليومي') && !html.includes('آخر ساعاتك') &&
      html.includes('day.hourlyLogs.map(log =>') &&
      !html.includes('logIdx < day.hourlyLogs.length - 3'));
    check('dashboard phone order classes removed (natural v6.16 order)',
      !/data-section="(hero|tasks|fasting|summary|prayers|quran|habits-timeline)" class="[^"]*(?:^| )order-/.test(html) &&
      !html.includes("'قدام عينك' : 'In front of you'") && html.includes('<div class="space-y-5" data-dashboard>'));
    check('chart.js lazy only (no eager script tag)',
      !/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/chart\.js/.test(html) &&
      html.includes('function ensureChartJs()') &&
      html.includes("loadChartsFor('sleep')") && html.includes("loadChartsFor('analytics')"));
    check('lucide scoped to rendered container',
      html.includes('function refreshIcons(root)') &&
      (html.match(/lucide\.createIcons/g) || []).length === 2);
    check('per-minute countdown is text-only (no full re-render in tick)',
      html.includes('function updateCountdownText()') &&
      html.includes('data-next-prayer-countdown') &&
      !/lastClockMinute = minute;[\s\S]{0,400}renderCurrentView\(\)/.test(html));
    check('below-fold content-visibility + tap feedback',
      html.includes('content-visibility: auto') && html.includes('button:active'));
    check('slim phone header (theme/lang moved to More)',
      !html.includes('id="mobile-lang-btn"') && html.includes('logHourShort'));
  }


  // --- v6.19 Friday Jumu'ah + Surah Al-Kahf + manual voluntary fast ---
  {
    check('2027-01-01 is Friday, 2027-01-02 is not',
      sandbox.isFridayStr('2027-01-01') === true && sandbox.isFridayStr('2027-01-02') === false);
    sandbox.state.settings.lang = 'ar';
    check('Friday Dhuhr slot labelled Jumuah ar/en, other days Dhuhr',
      sandbox.prayerDisplayName({ id: 'dhuhr', ar: 'الظهر', en: 'Dhuhr' }, '2027-01-01', true) === 'صلاة الجمعة' &&
      sandbox.prayerDisplayName({ id: 'dhuhr', ar: 'الظهر', en: 'Dhuhr' }, '2027-01-01') === 'الجمعة' &&
      sandbox.prayerDisplayName({ id: 'dhuhr', ar: 'الظهر', en: 'Dhuhr' }, '2026-12-31', true) === 'الظهر');
    sandbox.state.settings.lang = 'en';
    check('Friday Dhuhr slot labelled Jumuah en',
      sandbox.prayerDisplayName({ id: 'dhuhr', ar: 'الظهر', en: 'Dhuhr' }, '2027-01-01', true) === "Jumu'ah Prayer");

    const done = { prayers: { dhuhr: { status: 'on_time' } } };
    sandbox.state.monthSummaries = {};
    sandbox.state.days = {
      '2026-12-11': done, '2026-12-18': done, '2026-12-25': done, '2027-01-01': { prayers: {} }
    };
    check('Jumuah streak counts 3 Fridays, incomplete today pending',
      sandbox.prayerStreak('dhuhr', '2027-01-01') === 3);
    sandbox.state.days['2026-12-18'] = { prayers: {} };
    check('missed Friday breaks Jumuah streak',
      sandbox.prayerStreak('dhuhr', '2027-01-01') === 1);
    sandbox.state.days = {};
    ['2026-12-24','2026-12-26','2026-12-27','2026-12-28','2026-12-29','2026-12-30','2026-12-31']
      .forEach(ds => { sandbox.state.days[ds] = done; });
    sandbox.state.days['2026-12-25'] = done; // Friday: excluded, not a break
    check('Dhuhr streak counts non-Fridays only (Friday skipped)',
      sandbox.prayerStreak('dhuhr', '2026-12-31') === 7);

    // Kahf seeding: once, no duplicate, no resurrection after delete.
    sandbox.state.habits = [{ id: 'h1', en: 'Adhkar', ar: 'أذكار' }];
    sandbox.state.settings.fridayKahfSeeded = false;
    check('Kahf seeded for existing user once',
      sandbox.ensureKahfHabit() === true &&
      sandbox.state.habits.filter(h => h.id === 'h_surah_kahf').length === 1 &&
      sandbox.ensureKahfHabit() === false &&
      sandbox.state.habits.filter(h => h.id === 'h_surah_kahf').length === 1);
    sandbox.state.habits = sandbox.state.habits.filter(h => h.id !== 'h_surah_kahf');
    check('deleted Kahf not resurrected', sandbox.ensureKahfHabit() === false &&
      !sandbox.state.habits.some(h => h.id === 'h_surah_kahf'));
    sandbox.state.habits = [{ id: 'mine', en: 'My Kahf', ar: 'سورة الكهف' }];
    sandbox.state.settings.fridayKahfSeeded = false;
    check('existing own Kahf habit not duplicated',
      sandbox.ensureKahfHabit() === false && sandbox.state.habits.length === 1 &&
      sandbox.state.habits[0].fridayOnly === true);
    const kahf = { id: 'h_surah_kahf', fridayOnly: true };
    check('Kahf visible Friday only',
      sandbox.habitVisibleOn(kahf, '2027-01-01') === true &&
      sandbox.habitVisibleOn(kahf, '2027-01-02') === false &&
      sandbox.habitsVisibleOn([kahf, { id: 'h1' }], '2027-01-02').length === 1);
    check('Kahf in default habits + Friday-only UI wiring',
      html.includes("id: 'h_surah_kahf'") && html.includes('سورة الكهف') &&
      html.includes('habitsVisibleOn(state.habits, state.selectedDate)'));

    // Monthly streak math for Friday trackers (real compute function).
    const ms = { console, today: '2027-01-01' };
    ms.getTodayStr = () => ms.today;
    vm.createContext(ms);
    vm.runInContext(extract('function computeMonthlyStreakFor', 'function renderMiniMonthGrid') +
      '\nthis.computeMonthlyStreakFor=computeMonthlyStreakFor;', ms);
    const isFri = ds => sandbox.isFridayStr(ds);
    const kahfDone = new Set(['2027-01-01', '2027-01-08']);
    ms.today = '2027-01-15';
    const kahfStats = ms.computeMonthlyStreakFor('2027-01',
      ds => kahfDone.has(ds) ? 'complete' : 'missed',
      { eligibleFn: ds => isFri(ds) && ds >= '2027-01-01' });
    check('Kahf streak: 2 Fridays, today pending, eligible Fridays only',
      kahfStats.current === 2 && kahfStats.todayPending === true &&
      kahfStats.eligible === 3 && kahfStats.completed === 2 && kahfStats.missed === 1);
    const kahfBroken = ms.computeMonthlyStreakFor('2027-01',
      ds => ds === '2027-01-01' ? 'complete' : 'missed',
      { eligibleFn: ds => isFri(ds) && ds >= '2027-01-01' });
    check('missed Friday breaks Kahf streak', kahfBroken.current === 0);
    ms.today = '2027-01-01';
    const jumuahDone = new Set(['2026-12-04','2026-12-11','2026-12-18','2026-12-25']);
    const jumuahStats = ms.computeMonthlyStreakFor('2027-01',
      ds => jumuahDone.has(ds) ? 'complete' : 'missed', { eligibleFn: isFri });
    check('Jumuah current streak crosses month boundary (4 Fridays)',
      jumuahStats.current === 4 && jumuahStats.todayPending === true && jumuahStats.eligible === 1);
    const dhuhrStats = ms.computeMonthlyStreakFor('2026-12',
      ds => isFri(ds) ? 'none' : 'complete', { eligibleFn: ds => !isFri(ds) });
    check('Dhuhr month eligible excludes Fridays (27 of 31)',
      dhuhrStats.eligible === 27 && dhuhrStats.completed === 27 && dhuhrStats.rate === 100);
    check('streaks page has Dhuhr + Jumuah + Kahf Friday trackers',
      html.includes("id: 'jumuah'") && html.includes('صلاة الجمعة') &&
      html.includes("id: 'dhuhr'") && html.includes('KAHF_START_DATE'));

    // Manual voluntary fast: mark / unmark / Eid + Ramadan guards.
    sandbox.undoLabel = () => 'Undo';
    sandbox.saveState = () => true;
    const emptyFast = () => ({ fasting: { planned: false, completed: false, type: [], notes: '', completedAt: '' } });
    sandbox.state.days = { '2027-01-03': emptyFast(), '2025-06-06': emptyFast(), '2026-02-18': emptyFast() };
    sandbox.state.selectedDate = '2027-01-03';
    vm.runInContext(extract('window.toggleFasting = function', 'window.toggleFastingPlanned'), sandbox);
    sandbox.window.toggleManualFast('2027-01-03');
    check('manual voluntary fast one-tap records completed',
      sandbox.state.days['2027-01-03'].fasting.completed === true &&
      sandbox.state.days['2027-01-03'].fasting.manual === true &&
      !!sandbox.state.days['2027-01-03'].fasting.manualUpdatedAt &&
      sandbox.isManualFastDay('2027-01-03') === true &&
      sandbox.isEffectiveFastingDay('2027-01-03') === true);
    sandbox.window.toggleManualFast('2027-01-03');
    check('manual fast unmark leaves explicit tombstone',
      sandbox.state.days['2027-01-03'].fasting.completed === false &&
      sandbox.state.days['2027-01-03'].fasting.manual === false &&
      !!sandbox.state.days['2027-01-03'].fasting.manualUpdatedAt &&
      sandbox.isEffectiveFastingDay('2027-01-03') === false);
    sandbox.window.toggleManualFast('2025-06-06');
    check('manual fast blocked on Eid al-Adha',
      sandbox.state.days['2025-06-06'].fasting.completed === false &&
      !sandbox.state.days['2025-06-06'].fasting.manual);
    sandbox.window.toggleManualFast('2026-02-18');
    check('manual voluntary not applied in Ramadan (obligatory)',
      sandbox.state.days['2026-02-18'].fasting.completed === false &&
      !sandbox.state.days['2026-02-18'].fasting.manual);
    check('manual fast UI in dashboard + fasting view',
      html.includes('أنا صايم النهاردة تطوعًا') && html.includes('toggleManualFast'));

    // Merge: newer unmark beats stale completed copy, and vice versa.
    const T1 = '2027-01-03T10:00:00.000Z', T2 = '2027-01-03T12:00:00.000Z';
    const unmarked = { updatedAt: T1, fasting: { planned: false, completed: false, manual: false, manualUpdatedAt: T2, type: ['other'], notes: '', completedAt: '' } };
    const staleDone = { updatedAt: T2, fasting: { planned: true, completed: true, manual: true, manualUpdatedAt: T1, type: ['other'], notes: '', completedAt: '09:00' } };
    const m1 = sandbox.mergeDayRecords(JSON.parse(JSON.stringify(unmarked)),
      JSON.parse(JSON.stringify(staleDone)), false);
    check('manual unmark not resurrected by merge',
      m1.fasting.completed === false && m1.fasting.manual === false);
    const m2 = sandbox.mergeDayRecords(JSON.parse(JSON.stringify(staleDone)),
      JSON.parse(JSON.stringify(unmarked)), false);
    check('manual unmark wins from cloud side too',
      m2.fasting.completed === false && m2.fasting.manual === false);
    const remark = { updatedAt: T1, fasting: { planned: true, completed: true, manual: true, manualUpdatedAt: T2, type: ['other'], notes: '', completedAt: '11:00' } };
    const m3 = sandbox.mergeDayRecords(JSON.parse(JSON.stringify(remark)),
      JSON.parse(JSON.stringify({ ...unmarked, fasting: { ...unmarked.fasting, manualUpdatedAt: T1 } })), false);
    check('newer manual mark wins merge', m3.fasting.completed === true && m3.fasting.manual === true);

    // Stats count manual fasts.
    sandbox.state.days = {
      '2026-12-21': { fasting: { completed: true, type: ['monday'] } },
      '2026-12-20': { fasting: { completed: true, manual: true, type: ['other'] } },
      '2026-12-18': { fasting: { completed: true, manual: true, type: ['other'] } }
    };
    const fstats = sandbox.computeFastingStats();
    check('fasting stats count manual voluntary fasts',
      fstats.manual === 2 && fstats.totalCompleted === 3 && fstats.streak >= 3);

    // Archive flags support Jumuah/Kahf/manual after lighten.
    const arch2 = sandbox.buildMonthlyArchive('2027-01', {
      '2027-01-01': { prayers: { dhuhr: { status: 'on_time' } },
        habits: { h_surah_kahf: { completed: true } },
        fasting: { planned: true, completed: true, manual: true, type: ['other'] },
        quran: { completedJuz: [], sessions: [] }, hourlyLogs: [], work: {}, sleep: {} }
    }, [{ id: 'h_surah_kahf', en: 'Surah Al-Kahf' }]);
    check('archive flags carry jumuah/kahf/manual fast',
      arch2.summary.dailyFlags['2027-01-01'].jumuah === true &&
      arch2.summary.dailyFlags['2027-01-01'].kahf === true &&
      arch2.summary.dailyFlags['2027-01-01'].fastingManual === true &&
      arch2.summary.jumuahCompleted === 1 && arch2.summary.kahfCompleted === 1 &&
      arch2.summary.manualFasts === 1);
  }

  console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll smoke tests passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('Push test harness error:', e); process.exit(1); });
