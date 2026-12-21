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
  extract('function mergeDayRecords', 'function applyCloudData')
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
    library: { media: [], playlists: [], books: [] }
  },
  prayerCache: {},
  PRAYERS: ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'].map(id => ({ id })),
  timeToMin: (s) => { const [h, m] = String(s || '0:0').split(':').map(Number); return h * 60 + (m || 0); },
  getTodayStr: () => '2026-12-21'
};
vm.createContext(sandbox);
vm.runInContext(logic, sandbox);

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
check('device-local settings list', html.includes("const DEVICE_LOCAL_SETTINGS = ['theme', 'lang', 'googleScriptUrl', 'autoSyncSheets']"));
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

console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll smoke tests passed');
process.exit(failures ? 1 : 0);
