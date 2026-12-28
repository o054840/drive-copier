// בדיקה של סקריפט ה-GitHub Actions (actions/copy.mjs) מול Google מדומה
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyLink, createDrive, main } from '../actions/copy.mjs';
import { parseResult } from '../src/lib/github.js';
import { newKey } from '../src/lib/seal.js';

const FOLDER = 'application/vnd.google-apps.folder';
let seq = 0;
const files = new Map();
const add = (f) => { const id = f.id || `g${String(++seq).padStart(26, '0')}`; files.set(id, { capabilities: { canCopy: true }, ...f, id, webViewLink: `https://drive/${id}` }); return id; };
const FILE = add({ name: 'מסמך.docx', mimeType: 'application/msword', parents: ['x'] });
const DIR = add({ name: 'אלבום', mimeType: FOLDER, parents: ['x'] });
for (let i = 1; i <= 30; i++) add({ name: `תמונה ${i}.jpg`, mimeType: 'image/jpeg', parents: [DIR] });
const SUB = add({ name: 'וידאו', mimeType: FOLDER, parents: [DIR] });
add({ name: 'סרט.mp4', mimeType: 'video/mp4', parents: [SUB] });
add({ name: 'חסום.mp4', mimeType: 'video/mp4', parents: [SUB], capabilities: { canCopy: false } });

const res = (status, body) => ({ ok: status < 300, status, json: async () => body });
let tokenCalls = 0;
async function fakeFetch(url, opts = {}) {
  const u = new URL(url);
  if (u.hostname === 'oauth2.googleapis.com') {
    tokenCalls++;
    const p = new URLSearchParams(opts.body);
    return p.get('refresh_token') === 'good' ? res(200, { access_token: 'AT', expires_in: 3600 }) : res(400, { error: 'invalid_grant' });
  }
  assert.equal(opts.headers.Authorization, 'Bearer AT');
  const body = opts.body ? JSON.parse(opts.body) : null;
  const path = u.pathname.replace('/drive/v3', '');
  let m;
  if ((m = path.match(/^\/files\/([^/]+)\/copy$/))) {
    const s = files.get(m[1]);
    if (!s.capabilities.canCopy) return res(403, { error: { errors: [{ reason: 'cannotCopyFile' }] } });
    const id = add({ ...s, id: undefined, name: body.name, parents: body.parents });
    return res(200, files.get(id));
  }
  if ((m = path.match(/^\/files\/([^/]+)$/))) return files.has(m[1]) ? res(200, files.get(m[1])) : res(404, { error: { errors: [{ reason: 'notFound' }] } });
  if (path === '/files' && opts.method === 'POST') return res(200, files.get(add({ name: body.name, mimeType: body.mimeType, parents: body.parents })));
  const q = u.searchParams.get('q');
  const parent = q.match(/'([^']+)' in parents/)[1];
  const name = q.match(/name='([^']+)'/)?.[1];
  return res(200, { files: [...files.values()].filter((f) => f.parents?.includes(parent) && (!name || (f.name === name && f.mimeType === FOLDER))) });
}

// כמו ב-GitHub: הקלט מגיע מקובץ האירוע ולא ממשתני סביבה
const event = (inputs) => { const f = join(mkdtempSync(join(tmpdir(), 'ev-')), 'event.json'); writeFileSync(f, JSON.stringify({ inputs })); return f; };
const env = ({ LINKS, KEY = '', ...extra } = {}) => ({
  GITHUB_EVENT_PATH: event({ links: LINKS, folder_name: '', reply_key: KEY }),
  GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'sec', GOOGLE_REFRESH_TOKEN: 'good',
  GITHUB_STEP_SUMMARY: join(mkdtempSync(join(tmpdir(), 'gh-')), 'summary.md'), ...extra,
});
const quiet = (fn) => async () => { const log = console.log; console.log = () => {}; try { await fn(); } finally { console.log = log; } };

test('חסרים סודות – הודעה ברורה ויציאה עם שגיאה', quiet(async () => {
  assert.equal(await main({ LINKS: 'x' }, fakeFetch), 1);
}));

test('מפתח שפג – יציאה עם שגיאה', quiet(async () => {
  assert.equal(await main(env({ LINKS: `https://drive.google.com/file/d/${FILE}/view`, GOOGLE_REFRESH_TOKEN: 'bad' }), fakeFetch), 1);
}));

test('קובץ + תיקייה עם תתי-תיקיות בהרצה אחת, וסיכום בעברית', quiet(async () => {
  const e = env({ LINKS: `https://drive.google.com/file/d/${FILE}/view https://drive.google.com/drive/folders/${DIR}?usp=sharing` });
  const code = await main(e, fakeFetch);
  assert.equal(code, 1, 'יש קובץ חסום – הריצה מסומנת באדום');
  const dest = [...files.values()].find((f) => f.name === 'הועתק מקישורים');
  assert.deepEqual(dest.parents, ['root']);
  const top = [...files.values()].find((f) => f.name === 'אלבום' && f.parents[0] === dest.id);
  assert.equal([...files.values()].filter((f) => f.parents?.[0] === top.id).length, 31); // 30 תמונות + תיקיית וידאו
  const summary = readFileSync(e.GITHUB_STEP_SUMMARY, 'utf8');
  assert.match(summary, /\| 1 \| ✓ הועתק \|/);
  assert.match(summary, /\| 2 \| ⚠ הועתקו 31 קבצים, 1 נכשלו \|/);
  assert.equal(tokenCalls, 2, 'אסימון אחד לכל הריצה (ועוד אחד מהבדיקה הקודמת)');
}));

test('הכול הצליח – יציאה תקינה, ושימוש בתיקייה הקיימת', quiet(async () => {
  assert.equal(await main(env({ LINKS: `https://docs.google.com/document/d/${FILE}/edit` }), fakeFetch), 0);
  assert.equal([...files.values()].filter((f) => f.name === 'הועתק מקישורים').length, 1);
}));

test('מאגר ציבורי: היומן והסיכום בלי שמות, קישורים או מזהים – והתוסף מפענח את הפירוט', async () => {
  const KEY = newKey();
  const missing = 'missing00000000000000000000001';
  const e = env({ KEY, LINKS: `https://drive.google.com/file/d/${FILE}/view https://drive.google.com/drive/folders/${DIR} https://drive.google.com/file/d/${missing}/view` });
  const failing = async (url, opts) => (String(url).includes(missing)
    ? res(403, { error: { errors: [{ reason: 'forbidden' }], message: `No access to ${missing}` } })
    : fakeFetch(url, opts));
  const lines = [];
  const log = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try { await main(e, failing); } finally { console.log = log; }
  const out = lines.join('\n');
  const open = out + readFileSync(e.GITHUB_STEP_SUMMARY, 'utf8');
  for (const word of ['מסמך', 'אלבום', 'תמונה', 'חסום', 'הועתק מקישורים', 'http', FILE, DIR, missing, KEY]) assert.ok(!open.includes(word), `דלף ליומן: ${word}`);
  assert.match(open, /אין הרשאה/);

  const r = await parseResult(out, KEY);
  assert.equal(r[0].name, 'מסמך.docx');
  assert.match(r[0].url, /^https:/);
  assert.match(r[1].errors[0], /חסום\.mp4: בעל הקובץ חסם העתקה/);
  assert.match(r[2].error, /No access/);
  assert.equal(await parseResult(out, newKey()), null, 'מפתח אחר לא פותח את התוצאה');
});

test('קובץ ההפעלה של GitHub לא מדפיס את הקלט', () => {
  const y = readFileSync(new URL('../.github/workflows/copy-to-drive.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(y, /inputs\.(links|folder_name|reply_key)/);
});

test('הגבלת קצב: קובץ בודד מסומן לניסיון חוזר ולא כ"אין הרשאה"; תיקייה ממתינה וממשיכה', async () => {
  let t = 0;
  let blocked = true;
  const limit = async (url, o) => (blocked && String(url).includes('/copy') ? res(403, { error: { errors: [{ reason: 'userRateLimitExceeded' }], message: 'x' } }) : fakeFetch(url, o));
  const drive = createDrive({ clientId: 'i', clientSecret: 's', refreshToken: 'good', fetchImpl: limit, now: () => t, wait: async (ms) => { t += ms; if (t > 20 * 60_000) blocked = false; } });
  const one = await copyLink(drive, { id: FILE }, 'dest');
  assert.equal(one.retryLater, true);
  assert.match(one.publicError, /הגבילה זמנית/);
  const dir = await copyLink(drive, { id: DIR }, 'dest');
  assert.equal(dir.done, 31, 'אחרי שההגבלה הוסרה כל הקבצים הועתקו');
  assert.equal(dir.failed, 1, 'רק הקובץ שבעליו חסם');
});

// שרת מדומה להורדה והעלאה בחלקים, כולל ניתוק באמצע
function transferServer(data, { md5 = 'M', canDownload = true, uploadedMd5 = md5 } = {}) {
  const st = { got: new Uint8Array(0), ranges: [], drops: 1, copies: 0, trashed: 0, transfers: 0 };
  const file = { id: 'src', name: 'גדול.bin', mimeType: 'application/zip', size: String(data.length), md5Checksum: md5, capabilities: { canCopy: true, canDownload } };
  const hdr = (h) => ({ get: (k) => h[k.toLowerCase()] ?? null });
  st.fetch = async (url, o = {}) => {
    const u = new URL(url);
    if (u.hostname === 'oauth2.googleapis.com') return res(200, { access_token: 'AT', expires_in: 3600 });
    if (u.pathname.endsWith('/copy')) { st.copies++; return res(403, { error: { errors: [{ reason: 'userRateLimitExceeded' }] } }); }
    if (u.pathname.startsWith('/upload')) { st.transfers++; st.got = new Uint8Array(0); assert.equal(JSON.parse(o.body).name, 'גדול.bin'); return { ...res(200, {}), headers: hdr({ location: 'https://up/session' }) }; }
    if (u.hostname === 'up') {
      const [, a, total] = o.headers['Content-Range'].match(/^bytes (\*|\d+-\d+)\/(\d+)$/);
      if (a !== '*') {
        const from = Number(a.split('-')[0]);
        assert.equal(from, st.got.length, 'החלקים ברצף');
        const keep = st.drops && from > 0 ? o.body.slice(0, 262144) : o.body; // בפעם אחת מגיע רק חלק, והחיבור נופל
        st.got = Buffer.concat([st.got, keep]);
        if (st.drops && from > 0) { st.drops--; throw new TypeError('fetch failed'); }
      }
      if (st.got.length === Number(total)) return res(200, { id: 'new', name: 'גדול.bin', webViewLink: 'https://drive/new', md5Checksum: uploadedMd5 });
      return { ok: false, status: 308, headers: hdr({ range: `bytes=0-${st.got.length - 1}` }), json: async () => ({}) };
    }
    if (u.searchParams.get('alt') === 'media') {
      const [a, b] = o.headers.Range.slice(6).split('-').map(Number); st.ranges.push(a);
      return { ok: true, status: 206, arrayBuffer: async () => new Uint8Array(data.slice(a, b + 1)).buffer };
    }
    if (o.method === 'PATCH') { st.trashed++; return res(200, {}); }
    return res(200, file);
  };
  st.drive = createDrive({ clientId: 'i', clientSecret: 's', refreshToken: 'good', fetchImpl: st.fetch, wait: async () => {} });
  return st;
}

test('העתקה מוגבלת: הקובץ עובר בהורדה והעלאה בחלקים, גם אם החיבור נפל באמצע', async () => {
  const data = Buffer.alloc(70 * 1024 * 1024, 0).map((_, i) => i % 251);
  const st = transferServer(data);
  const r = await copyLink(st.drive, { id: 'src' }, 'dest');
  assert.equal(r.ok, true, r.error);
  assert.equal(r.transferred, 1);
  assert.equal(r.url, 'https://drive/new');
  assert.ok(Buffer.from(st.got).equals(data), 'התוכן זהה');
  const before = st.copies;
  await copyLink(st.drive, { id: 'src' }, 'dest');
  assert.equal(st.copies, before, 'בקובץ הבא הולכים ישר לדרך החלופית');
});

test('העברה: קובץ ריק עובד, עותק פגום נזרק, וקובץ שחסום להורדה לא מורידים', async () => {
  assert.equal((await copyLink(transferServer(Buffer.alloc(0)).drive, { id: 'src' }, 'd')).ok, true);
  const bad = transferServer(Buffer.from('abc'), { uploadedMd5: 'other' });
  assert.match((await copyLink(bad.drive, { id: 'src' }, 'd')).error, /נקטעה/);
  assert.equal(bad.trashed, 1);
  const locked = transferServer(Buffer.from('abc'), { canDownload: false });
  const r = await copyLink(locked.drive, { id: 'src' }, 'd');
  assert.equal(r.retryLater, true);
  assert.equal(locked.transfers + locked.ranges.length, 0);
});

test('הודעת ההגבלה אומרת אם נוסתה הורדה ומה חסם אותה', async () => {
  const locked = transferServer(Buffer.from('abc'), { canDownload: false });
  assert.match((await copyLink(locked.drive, { id: 'src' }, 'd')).publicError, /חסם הורדה \[userRateLimitExceeded\]/);
  const s = transferServer(Buffer.from('abc'));
  const drive = createDrive({ clientId: 'i', clientSecret: 's', refreshToken: 'good', wait: async () => {}, fetchImpl: async (u, o) => (String(u).includes('alt=media')
    ? res(403, { error: { errors: [{ reason: 'downloadQuotaExceeded' }] } })
    : String(u).includes('usercontent') ? new Response('<title>Google Drive - Quota exceeded</title>') : s.fetch(u, o)) });
  assert.match((await copyLink(drive, { id: 'src' }, 'd')).publicError, /הורד יותר מדי פעמים.*המכסה נגמרה.*\[downloadQuotaExceeded\]/);
});

test('קובץ שפתוח רק לחשבון הנוסף: הוא מוריד, והחשבון הראשי מעלה', async () => {
  const s = transferServer(Buffer.from('שלום'));
  const make = (refreshToken, fetchImpl) => createDrive({ clientId: 'i', clientSecret: 's', refreshToken, fetchImpl, wait: async () => {} });
  const reads = [];
  const mainAcc = make('a', async (u, o) => (/\/drive\/v3\/files\/src/.test(String(u)) && !String(u).includes('/upload') ? res(404, { error: { errors: [{ reason: 'notFound' }] } }) : s.fetch(u, o)));
  const second = make('b', async (u, o = {}) => { reads.push(o.method || 'GET'); return s.fetch(u, o); });
  assert.equal((await copyLink(mainAcc, { id: 'src' }, 'd')).ok, false, 'בלי חשבון נוסף אין גישה');
  const r = await copyLink(mainAcc, { id: 'src' }, 'd', [second]);
  assert.equal(r.ok, true, r.error);
  assert.equal(Buffer.from(s.got).toString(), 'שלום');
  assert.equal(s.copies, 0);
  assert.deepEqual([...new Set(reads.slice(1))], ['GET'], 'בחשבון הנוסף רק קוראים');
});

test('בדיקת חיבור: מזהה חשבון שחובר פעמיים, ולא מציגה מזהים', async () => {
  const about = (ids) => async (url, o) => (String(url).includes('oauth2')
    ? res(200, { access_token: new URLSearchParams(o.body).get('refresh_token'), expires_in: 3600 })
    : res(200, { user: { permissionId: ids[o.headers.Authorization.slice(7)] } }));
  const lines = [];
  const log = console.log;
  console.log = (x) => lines.push(x);
  try {
    assert.equal(await main(env({ LINKS: 'בדיקה', GOOGLE_REFRESH_TOKEN_2: 'two' }), about({ good: 'id-111', two: 'id-222' })), 0);
    assert.equal(await main(env({ LINKS: 'check', GOOGLE_REFRESH_TOKEN_2: 'two' }), about({ good: 'id-111', two: 'id-111' })), 1);
  } finally { console.log = log; }
  assert.match(lines.join('\n'), /אותו חשבון/);
  assert.doesNotMatch(lines.join('\n'), /id-\d/);
});

test('מכסת ההורדה נגמרה בממשק: יורד מדף ההורדה הרגיל, כולל דף אישור וניתוק באמצע', async () => {
  const data = Buffer.alloc(40 * 1024 * 1024).map((_, i) => i % 253);
  for (const ignoreRange of [false, true]) {
    const s = transferServer(data);
    let opens = 0;
    const fetchImpl = async (u, o = {}) => {
      const url = new URL(u);
      if (url.searchParams.get('alt') === 'media') return res(403, { error: { errors: [{ reason: 'downloadQuotaExceeded' }] } });
      if (url.hostname !== 'drive.usercontent.google.com') return s.fetch(u, o);
      assert.equal(o.headers.Authorization, undefined, 'אסימון הגישה לא נשלח לדף ההורדה');
      if (url.searchParams.get('confirm') !== 't') return new Response('<form id="download-form" action="https://drive.usercontent.google.com/download" method="get"><input type="hidden" name="id" value="src"><input type="hidden" name="confirm" value="t"></form>');
      opens++;
      const from = ignoreRange ? 0 : Number(o.headers.Range?.match(/\d+/)?.[0] || 0);
      let at = from;
      const cut = opens === 1 ? 35 * 1024 * 1024 : Infinity;
      return new Response(new ReadableStream({ pull(c) {
        if (at >= cut) return c.error(new Error('drop'));
        if (at >= data.length) return c.close();
        c.enqueue(new Uint8Array(data.subarray(at, at + 1_000_003))); at += 1_000_003;
      } }), { status: from ? 206 : 200, headers: { 'content-disposition': 'attachment' } });
    };
    const drive = createDrive({ clientId: 'i', clientSecret: 's', refreshToken: 'good', fetchImpl, wait: async () => {} });
    const r = await copyLink(drive, { id: 'src' }, 'd');
    assert.equal(r.ok, true, r.error);
    assert.ok(Buffer.from(s.got).equals(data), 'התוכן זהה');
  }
});

test('הגבלת קצב בהורדה (לא רק מכסה): עובר לדף ההורדה, ואם גם הוא נכשל חוזר לממשק', async () => {
  for (const webWorks of [true, false]) {
    const data = Buffer.from('תוכן הקובץ');
    const s = transferServer(data);
    let web = 0;
    let api = 0;
    const fetchImpl = async (u, o = {}) => {
      const url = new URL(u);
      if (url.searchParams.get('alt') === 'media' && ++api < 6) return res(403, { error: { errors: [{ reason: 'userRateLimitExceeded' }] } });
      if (url.hostname !== 'drive.usercontent.google.com') return s.fetch(u, o);
      web++;
      return webWorks ? new Response(data, { headers: { 'content-disposition': 'attachment' } }) : new Response('<title>Google Drive - Quota exceeded</title>');
    };
    const drive = createDrive({ clientId: 'i', clientSecret: 's', refreshToken: 'good', fetchImpl, wait: async () => {} });
    const r = await copyLink(drive, { id: 'src' }, 'd');
    assert.equal(r.ok, true, r.error);
    assert.ok(web > 0, 'דף ההורדה נוסה');
    assert.ok(Buffer.from(s.got).equals(data));
  }
});

test('חשבון נוסף: מסמך Google עובר דרך ייצוא ונשאר מסמך, וקובץ שהראשי רק צופה בו יורד מהנוסף', async () => {
  const DOC = 'application/vnd.google-apps.document';
  const make = (refreshToken, fetchImpl) => createDrive({ clientId: 'i', clientSecret: 's', refreshToken, fetchImpl, wait: async () => {} });
  const s = transferServer(Buffer.from('docx-bytes'));
  let meta = null;
  const up = async (u, o) => { if (String(u).includes('/upload/')) { meta = JSON.parse(o.body); return s.fetch(u, { ...o, body: JSON.stringify({ name: 'גדול.bin' }) }); } return s.fetch(u, o); };
  const mainAcc = make('a', async (u, o) => (/\/drive\/v3\/files\/src/.test(String(u)) && !String(u).includes('/upload') ? res(404, { error: {} }) : up(u, o)));
  const second = make('b', async (u, o) => {
    if (String(u).includes('oauth2')) return s.fetch(u, o);
    if (String(u).includes('/export')) return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(Buffer.from('docx-bytes')).buffer };
    return res(200, { id: 'src', name: 'מסמך', mimeType: DOC, capabilities: { canCopy: true, canDownload: true } });
  });
  const r = await copyLink(mainAcc, { id: 'src' }, 'd', [second]);
  assert.equal(r.ok, true, r.error);
  assert.equal(meta.mimeType, DOC, 'נשמר כמסמך Google');
  assert.equal(Buffer.from(s.got).toString(), 'docx-bytes');

  const v = transferServer(Buffer.from('abc'), { canDownload: false });
  const full = transferServer(Buffer.from('abc'));
  const viewer = make('a', v.fetch);
  assert.equal((await copyLink(viewer, { id: 'src' }, 'd', [make('b', full.fetch)])).otherAccount, true);
  assert.equal(full.transfers, 0, 'ההעלאה רק מהחשבון הראשי');
  assert.equal((await copyLink(make('a', v.fetch), { id: 'src' }, 'd', [make('b', v.fetch)])).ok, false, 'חסום לכולם – נשאר חסום');
});
