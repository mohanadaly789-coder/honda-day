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
check('manifest name', manifest.name === "Honda's Day");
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
  extract('const HIJRI_MONTHS_EN', '// Offline Astronomical Fallback'),
  extract('function tsMs(v)', 'function getDayRecord'),
  extract('function mergeDayRecords', 'async function fetchCloudPayload'),
  extract('const BACKUP_INTERVAL_MS', 'window.testDriveConnection')
].join('\n');
const sandbox = {
  console,
  state: {
    settings: {
      lang: 'en', hijriOffset: 0, prayerMethod: 'egypt',
      location: { name: 'Cairo / Giza, Egypt', tzName: 'Africa/Cairo', lat: 30.0444, lng: 31.2357, tz: 2 },
      theme: 'light', googleScriptUrl: 'https://script.google.com/macros/s/LOCAL/exec',
      autoSyncSheets: true, userEmail: 'local@example.com'
    },
    habits: [{ id: 'h1', en: 'Local habit' }],
    days: {},
    library: { media: [], playlists: [], books: [] },
    updatedAt: '', settingsUpdatedAt: '', lastBackupAt: '', syncDirty: false
  },
  DEVICE_LOCAL_SETTINGS: ['theme', 'lang', 'googleScriptUrl', 'autoSyncSheets', 'pushServerUrl', 'pushVapidPublicKey', 'pushTestSecret'],
  preserveDeviceSettings: (incoming) => ({ ...sandbox.state.settings, ...(incoming || {}),
    theme: sandbox.state.settings.theme, lang: sandbox.state.settings.lang,
    googleScriptUrl: sandbox.state.settings.googleScriptUrl, autoSyncSheets: sandbox.state.settings.autoSyncSheets }),
  normalizeHabits: (h) => h,
  getDayRecord: (ds) => sandbox.state.days[ds],
  syncWorkBlockToTimeline: () => {}, syncSleepBlockToTimeline: () => {},
  snapshotLocalBackup: () => null,
  getCurrentHHMM: () => '15:50',
  applyThemeAndLang: () => {}, renderCurrentView: () => {},
  updateCloudPill: () => {}, autoSyncIfEnabled: () => {}, syncPushPrefsDebounced: () => {},
  schedulePushBackCalls: 0,
  STORAGE_KEY: 'myday_app_state_v3', BACKUP_ROTATION_KEY: 'myday_backup_snapshots_v1',
  window: {}, navigator: { onLine: true }, document: { getElementById: () => null },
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
  settings: { lang: 'ar', theme: 'dark', googleScriptUrl: 'https://script.google.com/macros/s/CLOUD/exec', prayerOnTimeThreshold: 20 },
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
check('stale laptop is not genuinely newer', sandbox.hasGenuinelyNewerLocal(phoneCloud, T_NEW, T_NEW) === false);
let res = sandbox.applyCloudData(JSON.parse(JSON.stringify(phoneCloud)), T_NEW, 'https://x/exec');
check('stale laptop adopts cloud wholesale, no push-back',
  res.replaced === true && res.genuinelyNewerLocal === false && sandbox.schedulePushBackCalls === 0 && sandbox.state.syncDirty === false);
check('yesterday completions do not leak into today',
  sandbox.state.days['2026-12-21'].prayers.dhuhr.status === 'not_completed' &&
  sandbox.state.days['2026-12-21'].habits.h1.completed === false);
check('stale work/sleep do not overwrite phone',
  sandbox.state.days['2026-12-21'].work.startTime === '13:00' &&
  sandbox.state.days['2026-12-21'].sleep.bedtime === '23:30');
check('stale-only log discarded with cloud adoption',
  sandbox.state.days['2026-12-21'].hourlyLogs.map(l => l.id).join() === 'phone1');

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
check('genuine merge pushes back', res.genuinelyNewerLocal === true && sandbox.schedulePushBackCalls === 1 && sandbox.state.syncDirty === true);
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
const gasSandbox = { console };
vm.createContext(gasSandbox);
vm.runInContext(scriptTpl.replace('const scriptCode = `', '').replace(/`;$/, '') +
  '\nthis.staleSaveReason_=staleSaveReason_;', gasSandbox);
check('server guard rejects stale save', gasSandbox.staleSaveReason_(
  { days: { '2026-12-21': { updatedAt: T_OLD } }, dataUpdatedAt: T_OLD },
  { days: { '2026-12-21': { updatedAt: T_NEW }, '2026-12-20': { updatedAt: T_OLD } }, dataUpdatedAt: T_NEW }) === 'older-days');
check('server guard allows newer save', gasSandbox.staleSaveReason_(
  { days: { '2026-12-21': { updatedAt: T_NEWER }, '2026-12-20': { updatedAt: T_OLD } }, dataUpdatedAt: T_NEWER },
  { days: { '2026-12-21': { updatedAt: T_NEW }, '2026-12-20': { updatedAt: T_OLD } }, dataUpdatedAt: T_NEW }) === '');
check('replace button + backup UI present',
  html.includes('replaceLocalWithCloud()') && html.includes('backupNow()') &&
  html.includes('loadCloudBackupList()') && html.includes('استبدال بيانات هذا الجهاز بنسخة السحابة'));
check('version v6.2 + SW cache v9', html.includes("APP_VERSION = '2026.12.21-v6.2'") && sw.includes('hondas-day-v9'));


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
check('device-local settings list', html.includes("const DEVICE_LOCAL_SETTINGS = ['theme', 'lang', 'googleScriptUrl', 'autoSyncSheets', 'pushServerUrl', 'pushVapidPublicKey', 'pushTestSecret']"));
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

console.log('Web Push (client + service worker)');
for (const f of ['push/worker.js', 'push/wrangler.toml', 'push/README.md', 'push/keygen.html']) {
  check(f + ' exists', fs.existsSync(path.join(root, f)));
}
check('push settings UI present', html.includes('إشعارات Push (حتى لو التطبيق مقفول)') && html.includes('enablePushNotifications') && html.includes('testPushNotification') && html.includes('disablePushNotifications'));
check('push prefs sync on change', html.includes('syncPushPrefsDebounced') && html.includes("pushFetch('/subscribe'"));
check('push fields device-local in merge', html.includes('pushServerUrl: state.settings.pushServerUrl'));
check('no committed VAPID private key', !/VAPID_PRIVATE_KEY\s*=\s*['"][A-Za-z0-9_-]{40,}['"]/.test(html + sw));
check('SW push handler + resubscribe', sw.includes("addEventListener('push'") && sw.includes('pushsubscriptionchange') && sw.includes('showNotification'));
const workerSrc = fs.readFileSync(path.join(root, 'push/worker.js'), 'utf8');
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

  console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll smoke tests passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('Push test harness error:', e); process.exit(1); });
