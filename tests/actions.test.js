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
