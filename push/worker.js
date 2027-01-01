// Honda's Day — Web Push server (single file, no dependencies).
//
// Runs on Cloudflare Workers (free tier) with one KV namespace bound as
// PUSH_KV and a cron trigger of "* * * * *" (every minute). It stores each
// device's push subscription + reminder preferences, and once a minute
// checks whose prayer / iftar / suhoor / fasting-eve reminder is due *now*
// in that device's own timezone, then sends a real Web Push (VAPID +
// aes128gcm payload encryption, RFC 8291/8292) implemented with WebCrypto
// only — so the whole file can be pasted into the Cloudflare dashboard.
//
// Secrets (Cloudflare dashboard -> Worker -> Settings -> Variables and
// Secrets, or `wrangler secret put`):
//   VAPID_PUBLIC_KEY   base64url uncompressed P-256 public key (65 bytes)
//   VAPID_PRIVATE_KEY  base64url raw P-256 private scalar (32 bytes)
//   VAPID_SUBJECT      e.g. mailto:you@example.com
//   TEST_SECRET        any long random string; required for POST /test
// Generate the VAPID pair with push/keygen.html (runs locally in your
// browser; the private key never leaves your machine except into the
// Cloudflare secret). Never commit a real private key to git.
//
// Endpoints:
//   GET  /health            -> { ok: true }
//   GET  /vapid-public-key  -> { publicKey }
//   POST /subscribe         { subscription, prefs }  (upsert by endpoint)
//   POST /unsubscribe       { endpoint }
//   POST /test              { endpoint } + header x-test-secret
//
// Honest limits: cron granularity is 1 minute and the final delivery
// moment is up to the browser vendor's push service (usually seconds).
// A 1-minute catch-up is allowed (cron can land a few seconds late);
// KV sent-keys dedupe so nothing is delivered twice.

const PRAYERS = [
  { id: 'fajr', timing: 'Fajr', en: 'Fajr', ar: 'الفجر' },
  { id: 'dhuhr', timing: 'Dhuhr', en: 'Dhuhr', ar: 'الظهر' },
  { id: 'asr', timing: 'Asr', en: 'Asr', ar: 'العصر' },
  { id: 'maghrib', timing: 'Maghrib', en: 'Maghrib', ar: 'المغرب' },
  { id: 'isha', timing: 'Isha', en: 'Isha', ar: 'العشاء' }
];
const METHOD_IDS = { egypt: 5, mwl: 3, makkah: 4, isna: 2, karachi: 1 };
const CATCHUP_MIN = 1; // send if due this minute or 1 minute ago (dedupe guards repeats)

// ---------------------------------------------------------------------------
// Small helpers (pure; unit-tested from tests/smoke.js)
// ---------------------------------------------------------------------------
function timeToMin(s) {
  const m = String(s || '').match(/(\d{1,2}):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
function addDaysStr(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}
function weekdayOf(dateStr) { // 0 Sun .. 6 Sat, for a YYYY-MM-DD calendar date
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

// Same rules as getFastingInfo() in index.html, fed with the Hijri
// day/month from the Aladhan response instead of the offline calendar.
function fastingInfo(weekday, hijriDay, hijriMonth) {
  const types = [];
  if (weekday === 1) types.push('monday');
  if (weekday === 4) types.push('thursday');
  if ([13, 14, 15].includes(hijriDay)) types.push('white');
  const isRamadan = hijriMonth === 9;
  const isEidFitr = hijriMonth === 10 && hijriDay === 1;
  const isEidAdha = hijriMonth === 12 && hijriDay === 10;
  const isTashreeq = hijriMonth === 12 && [11, 12, 13].includes(hijriDay);
  const forbidden = isEidFitr || isEidAdha || isTashreeq;
  if (isRamadan) types.push('ramadan');
  if (isEidFitr) types.push('eid_fitr');
  if (isEidAdha) types.push('eid_adha');
  if (isTashreeq) types.push('tashreeq');
  const isMakeup = hijriMonth === 12 && hijriDay === 16;
  if (isMakeup) types.push('makeup');
  const voluntary = !forbidden && !isRamadan &&
    (types.includes('monday') || types.includes('thursday') || types.includes('white') || isMakeup);
  return {
    types,
    recommended: voluntary,
    obligatory: isRamadan && !forbidden,
    forbidden,
    isFastingDay: voluntary || (isRamadan && !forbidden)
  };
}
function fastingLabel(types, isAr) {
  const labels = {
    monday: isAr ? 'صيام الاثنين' : 'Monday fast',
    thursday: isAr ? 'صيام الخميس' : 'Thursday fast',
    white: isAr ? 'الأيام البيض' : 'White Day',
    ramadan: isAr ? 'صيام رمضان (فرض)' : 'Ramadan fast (obligatory)',
    makeup: isAr ? 'يوم تعويضي (بدل 13 ذي الحجة)' : 'Make-up day (for 13 Dhul-Hijjah)'
  };
  return types.filter(t => labels[t]).map(t => labels[t]).join(' • ');
}

// Which reminders are due at `nowMin` (minutes since local midnight) on
// `dateStr`? `today`/`tomorrow` are { timings:{Fajr:'05:15',...},
// hijriDay, hijriMonth } or null when prayer data is unavailable.
// Returns [{ key, title, body, tag, action }] — key is the dedupe key.
function dueReminders(prefs, dateStr, nowMin, today, tomorrow) {
  const out = [];
  const isAr = prefs.lang === 'ar';
  const due = (targetMin) => {
    if (targetMin === null || targetMin === undefined) return false;
    const diff = ((nowMin - targetMin) % 1440 + 1440) % 1440;
    return diff <= CATCHUP_MIN;
  };
  const weekday = weekdayOf(dateStr);

  // Hourly check-in at the top of the hour (outside quiet hours).
  // Tapping opens the app straight to the quick-log popup for the
  // hour that just ended (deep link carries the end hour).
  if (prefs.hourlyReminders) {
    const hour = Math.floor(nowMin / 60) % 24;
    const inQuiet = (() => {
      const s = timeToMin(prefs.quietStart || '23:00');
      const e = timeToMin(prefs.quietEnd || '07:00');
      if (s === null || e === null || s === e) return false;
      return s < e ? (nowMin >= s && nowMin < e) : (nowMin >= s || nowMin < e);
    })();
    if (!inQuiet && due(hour * 60)) {
      const pad = (n) => String(n).padStart(2, '0');
      out.push({
        key: `hourly_${dateStr}_${hour}`,
        title: isAr ? 'تذكير ساعي' : 'Hourly check-in',
        body: isAr
          ? `ماذا فعلت من ${pad((hour + 23) % 24)}:00 لـ ${pad(hour)}:00؟ دوس وسجّلها على طول.`
          : `What did you do ${pad((hour + 23) % 24)}:00–${pad(hour)}:00? Tap to log it right away.`,
        tag: 'hondas-day-hourly',
        action: 'log-hour',
        hour,
        lang: prefs.lang,
        url: `./?action=log-hour&hour=${hour}`
      });
    }
  }

  if (today && prefs.prayerReminders !== false) {
    for (const p of PRAYERS) {
      const t = today.timings[p.timing];
      if (due(timeToMin(t))) {
        const name = p.id === 'dhuhr' && weekday === 5
          ? (isAr ? 'الجمعة' : "Jumu'ah") : (isAr ? p.ar : p.en);
        out.push({
          key: `prayer_${dateStr}_${p.id}`,
          title: isAr ? `حان وقت صلاة ${name}` : `${name} Prayer Time`,
          body: isAr ? `الأذان الآن (${t}). اضغط لتسجيل الصلاة في وقتها.`
                     : `Adhan is at ${t}. Tap to mark it on time.`,
          tag: 'hondas-day-prayer-' + p.id,
          action: 'prayer-' + p.id
        });
      }
    }
  }

  if (today) {
    const info = fastingInfo(weekday, today.hijriDay, today.hijriMonth);
    if (info.isFastingDay) {
      const fajr = today.timings.Fajr;
      const maghrib = today.timings.Maghrib;
      if (prefs.fastingSuhoorReminder && due((timeToMin(fajr) - 30 + 1440) % 1440)) {
        out.push({
          key: `fasting_suhoor_${dateStr}`,
          title: isAr ? '🌙 وقت السحور' : '🌙 Suhoor time',
          body: isAr ? `الفجر ${fajr} — تسحروا فإن في السحور بركة.`
                     : `Fajr is at ${fajr} — take suhoor, there is blessing in it.`,
          tag: 'hondas-day-fasting-suhoor',
          action: 'fasting'
        });
      }
      const before = Number(prefs.fastingIftarReminderMinBefore ?? 15);
      if (prefs.fastingIftarReminder !== false && due((timeToMin(maghrib) - before + 1440) % 1440)) {
        out.push({
          key: `fasting_iftar_${dateStr}`,
          title: isAr ? '🌙 اقترب وقت الإفطار' : '🌙 Iftar is soon',
          body: isAr ? `باقي ${before} دقيقة على أذان المغرب (${maghrib}) — تقبل الله صيامك.`
                     : `${before} minutes to Maghrib (${maghrib}) — may Allah accept your fast.`,
          tag: 'hondas-day-fasting-iftar',
          action: 'fasting'
        });
      }
    }
  }

  // Task reminders: prefs.taskReminders = [{id,title,date,time,
  // durationMin,reminderMinBefore}] for the next ~14 days, refreshed by
  // the app whenever tasks change. Reminder moment may fall on the
  // previous calendar day (e.g. 00:10 task, 60 min before).
  for (const task of (prefs.taskReminders || [])) {
    const startMin = timeToMin(task.time);
    if (startMin === null || !task.date) continue;
    const total = startMin - Number(task.reminderMinBefore || 0);
    const remindDate = addDaysStr(task.date, Math.floor(total / 1440));
    const remindMin = ((total % 1440) + 1440) % 1440;
    if (remindDate !== dateStr || !due(remindMin)) continue;
    out.push({
      key: `task_${task.id}_${task.date}_${task.time}_${task.reminderMinBefore}`,
      title: isAr ? `⏰ تاسك: ${task.title}` : `⏰ Task: ${task.title}`,
      body: isAr
        ? `الساعة ${task.time} - ${task.durationMin || 30} دقيقة. دوس عشان تفتح التاسكس.`
        : `At ${task.time} - ${task.durationMin || 30} min. Tap to open tasks.`,
      tag: 'daily-tracker-task-' + task.id,
      action: 'tasks',
      url: './?action=tasks'
    });
  }

  // Evening-before advance reminder (only when tomorrow is a fasting day).
  if (tomorrow && prefs.fastingReminders !== false &&
      due(timeToMin(prefs.fastingReminderTime || '20:00'))) {
    const tomorrowStr = addDaysStr(dateStr, 1);
    const tInfo = fastingInfo(weekdayOf(tomorrowStr), tomorrow.hijriDay, tomorrow.hijriMonth);
    if (tInfo.isFastingDay) {
      out.push({
        key: `fasting_eve_${tomorrowStr}`,
        title: isAr ? '🌙 غداً يوم صيام' : '🌙 Tomorrow is a fasting day',
        body: isAr
          ? `${fastingLabel(tInfo.types, true)} — السحور قبل الفجر ${tomorrow.timings.Fajr}، والإفطار ${tomorrow.timings.Maghrib}.`
          : `${fastingLabel(tInfo.types, false)} — suhoor before Fajr ${tomorrow.timings.Fajr}, iftar ${tomorrow.timings.Maghrib}.`,
        tag: 'hondas-day-fasting-eve',
        action: 'fasting'
      });
    }
  }
  return out;
}

// Local date/time parts for an instant in an IANA timezone (DST-safe).
function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(date);
  const get = (t) => parts.find(p => p.type === t).value;
  const dateStr = `${get('year')}-${get('month')}-${get('day')}`;
  const minutes = (Number(get('hour')) % 24) * 60 + Number(get('minute'));
  return { dateStr, minutes };
}

function sanitizePrefs(raw) {
  const p = (raw && typeof raw === 'object') ? raw : {};
  const loc = (p.location && typeof p.location === 'object') ? p.location : {};
  const num = (v, dflt) => (Number.isFinite(Number(v)) ? Number(v) : dflt);
  return {
    lang: p.lang === 'ar' ? 'ar' : 'en',
    timezone: typeof p.timezone === 'string' && p.timezone ? p.timezone : 'Africa/Cairo',
    location: {
      name: String(loc.name || '').slice(0, 80),
      lat: num(loc.lat, 30.0444),
      lng: num(loc.lng, 31.2357)
    },
    prayerMethod: METHOD_IDS[p.prayerMethod] ? p.prayerMethod : 'egypt',
    prayerReminders: p.prayerReminders !== false,
    hourlyReminders: !!p.hourlyReminders,
    quietStart: /^\d{2}:\d{2}$/.test(p.quietStart || '') ? p.quietStart : '23:00',
    quietEnd: /^\d{2}:\d{2}$/.test(p.quietEnd || '') ? p.quietEnd : '07:00',
    fastingReminders: p.fastingReminders !== false,
    fastingReminderTime: /^\d{2}:\d{2}$/.test(p.fastingReminderTime || '') ? p.fastingReminderTime : '20:00',
    fastingSuhoorReminder: !!p.fastingSuhoorReminder,
    fastingIftarReminder: p.fastingIftarReminder !== false,
    fastingIftarReminderMinBefore: Math.min(120, Math.max(0, num(p.fastingIftarReminderMinBefore, 15))),
    taskReminders: (Array.isArray(p.taskReminders) ? p.taskReminders : [])
      .filter(t => t && typeof t === 'object' && t.id &&
        /^\d{4}-\d{2}-\d{2}$/.test(t.date || '') && /^\d{2}:\d{2}$/.test(t.time || ''))
      .slice(0, 50)
      .map(t => ({
        id: String(t.id).slice(0, 80),
        title: String(t.title || '').slice(0, 120),
        date: t.date, time: t.time,
        durationMin: Math.min(1440, Math.max(1, num(t.durationMin, 30))),
        reminderMinBefore: Math.min(1440, Math.max(0, num(t.reminderMinBefore, 15)))
      }))
  };
}

// ---------------------------------------------------------------------------
// base64url + WebCrypto plumbing
// ---------------------------------------------------------------------------
function b64urlToBytes(s) {
  const b64 = String(s).replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - b64.length % 4) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64url(bytes) {
  let bin = '';
  bytes.forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const enc = new TextEncoder();
function concatBytes(...arrays) {
  const total = arrays.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) { out.set(a, off); off += a.length; }
  return out;
}
async function hkdf(ikmBytes, saltBytes, infoBytes, length) {
  const key = await crypto.subtle.importKey('raw', ikmBytes, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: saltBytes, info: infoBytes }, key, length * 8);
  return new Uint8Array(bits);
}

// RFC 8291 aes128gcm payload encryption. Returns the full request body:
// salt(16) || record-size(4, BE) || key-id length(1) || sender public
// key(65) || AES-128-GCM ciphertext (tag appended by WebCrypto).
async function encryptPayload(subscription, plaintextBytes) {
  const uaPublic = b64urlToBytes(subscription.keys.p256dh); // 65 bytes
  const authSecret = b64urlToBytes(subscription.keys.auth); // 16 bytes

  const senderKeys = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const senderPublic = new Uint8Array(
    await crypto.subtle.exportKey('raw', senderKeys.publicKey)); // 65 bytes
  const uaKey = await crypto.subtle.importKey(
    'raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const sharedSecret = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaKey }, senderKeys.privateKey, 256));

  // IKM = HKDF(salt=auth, ikm=shared, info="WebPush: info\0"||ua||sender)
  const keyInfo = concatBytes(enc.encode('WebPush: info\0'), uaPublic, senderPublic);
  const ikm = await hkdf(sharedSecret, authSecret, keyInfo, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(ikm, salt, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(ikm, salt, enc.encode('Content-Encoding: nonce\0'), 12);

  // Single record: payload || 0x02 delimiter (no extra padding needed).
  const padded = concatBytes(plaintextBytes, new Uint8Array([2]));
  const aesKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128 }, aesKey, padded));

  const header = new Uint8Array(16 + 4 + 1 + 65);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096); // record size
  header[20] = 65; // key id length
  header.set(senderPublic, 21);
  return concatBytes(header, ciphertext);
}

// RFC 8292 VAPID: ES256 JWT signed with the raw private scalar. The
// public key's x/y are recovered from the uncompressed point.
async function vapidJwt(endpoint, env) {
  const pub = b64urlToBytes(env.VAPID_PUBLIC_KEY);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error('VAPID_PUBLIC_KEY must be a 65-byte uncompressed P-256 point');
  const jwk = {
    kty: 'EC', crv: 'P-256',
    x: bytesToB64url(pub.slice(1, 33)),
    y: bytesToB64url(pub.slice(33, 65)),
    d: env.VAPID_PRIVATE_KEY
  };
  const key = await crypto.subtle.importKey(
    'jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const header = bytesToB64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = bytesToB64url(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: env.VAPID_SUBJECT || 'mailto:admin@example.com'
  })));
  const signingInput = `${header}.${payload}`;
  const signature = new Uint8Array(await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(signingInput)));
  return `${signingInput}.${bytesToB64url(signature)}`;
}

async function sendPush(subscription, payloadObj, env) {
  const body = await encryptPayload(subscription, enc.encode(JSON.stringify(payloadObj)));
  const jwt = await vapidJwt(subscription.endpoint, env);
  const res = await fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      'TTL': '3600',
      'Urgency': 'high',
      'Authorization': `vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY}`
    },
    body
  });
  return res.status;
}

// ---------------------------------------------------------------------------
// Storage + prayer data
// ---------------------------------------------------------------------------
async function endpointHash(endpoint) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(endpoint));
  return bytesToB64url(new Uint8Array(digest)).slice(0, 32);
}

async function getPrayerDay(env, prefs, dateStr) {
  const { lat, lng } = prefs.location;
  const methodId = METHOD_IDS[prefs.prayerMethod] || 5;
  const cacheKey = `aladhan:${dateStr}:${lat.toFixed(3)}:${lng.toFixed(3)}:${methodId}`;
  const cached = await env.PUSH_KV.get(cacheKey, 'json');
  if (cached) return cached;
  const [y, m, d] = dateStr.split('-');
  const url = `https://api.aladhan.com/v1/timings/${d}-${m}-${y}` +
    `?latitude=${lat}&longitude=${lng}&method=${methodId}` +
    `&timezonestring=${encodeURIComponent(prefs.timezone)}`;
  try {
    const res = await fetch(url, { headers: { 'Accept': 'application/json' } });
    if (!res.ok) return null;
    const json = await res.json();
    const t = json && json.data && json.data.timings;
    const h = json && json.data && json.data.date && json.data.date.hijri;
    if (!t || !h) return null;
    const clean = (v) => String(v || '').match(/\d{1,2}:\d{2}/)?.[0] || '';
    const day = {
      timings: {
        Fajr: clean(t.Fajr), Dhuhr: clean(t.Dhuhr), Asr: clean(t.Asr),
        Maghrib: clean(t.Maghrib), Isha: clean(t.Isha)
      },
      hijriDay: Number(h.day),
      hijriMonth: Number(h.month && h.month.number)
    };
    await env.PUSH_KV.put(cacheKey, JSON.stringify(day), { expirationTtl: 2 * 86400 });
    return day;
  } catch (e) {
    return null; // Aladhan unreachable: skip this minute, retry next cron
  }
}

async function runCron(env, now = new Date()) {
  const list = await env.PUSH_KV.list({ prefix: 'sub:' });
  let sent = 0;
  for (const entry of list.keys) {
    const record = await env.PUSH_KV.get(entry.name, 'json');
    if (!record || !record.subscription || !record.prefs) continue;
    const prefs = sanitizePrefs(record.prefs);
    let parts;
    try { parts = zonedParts(now, prefs.timezone); }
    catch (e) { parts = zonedParts(now, 'Africa/Cairo'); }
    const today = await getPrayerDay(env, prefs, parts.dateStr);
    // Tomorrow is only needed for the evening-before reminder; fetch it
    // lazily around that time to save Aladhan/KV calls.
    let tomorrow = null;
    const eveMin = timeToMin(prefs.fastingReminderTime);
    if (prefs.fastingReminders && eveMin !== null &&
        ((parts.minutes - eveMin) % 1440 + 1440) % 1440 <= CATCHUP_MIN) {
      tomorrow = await getPrayerDay(env, prefs, addDaysStr(parts.dateStr, 1));
    }
    const due = dueReminders(prefs, parts.dateStr, parts.minutes, today, tomorrow);
    const hash = entry.name.slice(4);
    for (const reminder of due) {
      const sentKey = `sent:${hash}:${reminder.key}`;
      if (await env.PUSH_KV.get(sentKey)) continue;
      // Mark before sending so a slow push service cannot double-deliver
      // on the next cron tick; a failed send is retried only if the push
      // service says the subscription is gone (handled below).
      await env.PUSH_KV.put(sentKey, '1', { expirationTtl: 2 * 86400 });
      try {
        const status = await sendPush(record.subscription, {
          title: reminder.title, body: reminder.body,
          tag: reminder.tag, action: reminder.action,
          url: reminder.url || './', hour: reminder.hour, lang: reminder.lang || prefs.lang
        }, env);
        if (status === 404 || status === 410) {
          await env.PUSH_KV.delete(entry.name); // subscription expired
        } else if (status >= 200 && status < 300) {
          sent++;
        } else {
          await env.PUSH_KV.delete(sentKey); // transient: allow retry next minute
        }
      } catch (e) {
        await env.PUSH_KV.delete(sentKey);
      }
    }
  }
  return sent;
}

// ---------------------------------------------------------------------------
// HTTP API
// ---------------------------------------------------------------------------
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-test-secret'
};
function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status, headers: { 'Content-Type': 'application/json', ...CORS }
  });
}
function validSubscription(sub) {
  return sub && typeof sub.endpoint === 'string' &&
    sub.endpoint.startsWith('https://') &&
    sub.keys && typeof sub.keys.p256dh === 'string' && typeof sub.keys.auth === 'string';
}

async function handleFetch(request, env) {
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  if (url.pathname === '/health' && request.method === 'GET') {
    return jsonResponse({ ok: true, service: "honda's-day-push" });
  }
  if (url.pathname === '/vapid-public-key' && request.method === 'GET') {
    if (!env.VAPID_PUBLIC_KEY) return jsonResponse({ error: 'VAPID_PUBLIC_KEY not configured' }, 500);
    return jsonResponse({ publicKey: env.VAPID_PUBLIC_KEY });
  }
  if (url.pathname === '/subscribe' && request.method === 'POST') {
    const body = await request.json().catch(() => null);
    if (!body || !validSubscription(body.subscription)) {
      return jsonResponse({ error: 'invalid subscription' }, 400);
    }
    const hash = await endpointHash(body.subscription.endpoint);
    await env.PUSH_KV.put('sub:' + hash, JSON.stringify({
      subscription: body.subscription,
      prefs: sanitizePrefs(body.prefs),
      updatedAt: new Date().toISOString()
    }));
    return jsonResponse({ ok: true });
  }
  if (url.pathname === '/unsubscribe' && request.method === 'POST') {
    const body = await request.json().catch(() => null);
    if (!body || typeof body.endpoint !== 'string') {
      return jsonResponse({ error: 'endpoint required' }, 400);
    }
    await env.PUSH_KV.delete('sub:' + await endpointHash(body.endpoint));
    return jsonResponse({ ok: true });
  }
  if (url.pathname === '/test' && request.method === 'POST') {
    if (!env.TEST_SECRET || request.headers.get('x-test-secret') !== env.TEST_SECRET) {
      return jsonResponse({ error: 'unauthorized' }, 401);
    }
    const body = await request.json().catch(() => null);
    if (!body || typeof body.endpoint !== 'string') {
      return jsonResponse({ error: 'endpoint required' }, 400);
    }
    const record = await env.PUSH_KV.get('sub:' + await endpointHash(body.endpoint), 'json');
    if (!record) return jsonResponse({ error: 'subscription not found; enable push first' }, 404);
    const isAr = record.prefs && record.prefs.lang === 'ar';
    const status = await sendPush(record.subscription, {
      title: isAr ? '🔔 إشعار تجريبي — Honda\'s Day' : "🔔 Test push — Honda's Day",
      body: isAr ? 'الـ Push شغال! هتوصلك تذكيرات الأذان حتى لو التطبيق مقفول.'
                 : 'Push works! Adhan reminders will reach you even with the app closed.',
      tag: 'hondas-day-test-push', action: '', url: './'
    }, env);
    return jsonResponse({ ok: status >= 200 && status < 300, pushStatus: status },
      status >= 200 && status < 300 ? 200 : 502);
  }
  return jsonResponse({ error: 'not found' }, 404);
}

export default {
  fetch: handleFetch,
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runCron(env, new Date(event.scheduledTime || Date.now())));
  }
};

// Named exports for the Node smoke tests (ignored by Cloudflare).
export {
  dueReminders, fastingInfo, zonedParts, sanitizePrefs,
  encryptPayload, vapidJwt, b64urlToBytes, bytesToB64url, timeToMin
};
