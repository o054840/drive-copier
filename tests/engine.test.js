// סימולציה מלאה של רקע התוסף מול "דרייב מדומה": Chrome מדומה + שרת Drive מדומה.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seal } from '../src/lib/seal.js';

// ---------- דרייב מדומה ----------
const FOLDER = 'application/vnd.google-apps.folder';
let seq = 0;
const files = new Map();
const add = (f) => { const id = f.id || `gen${String(++seq).padStart(24, '0')}`; files.set(id, { trashed: false, capabilities: { canCopy: true }, ...f, id }); return id; };
const SRC_FILE = add({ id: 'srcfile000000000000000000001', name: 'דוח.pdf', mimeType: 'application/pdf', size: '2048', parents: ['x'] });
const LOCKED = add({ id: 'locked00000000000000000000001', name: 'נעול.pdf', mimeType: 'application/pdf', parents: ['x'], capabilities: { canCopy: false } });
const SRC_DIR = add({ id: 'srcdir0000000000000000000001', name: 'תיקייה', mimeType: FOLDER, parents: ['x'] });
add({ name: 'a.txt', mimeType: 'text/plain', parents: [SRC_DIR] });
add({ name: 'b.docx', mimeType: 'application/msword', parents: [SRC_DIR] });
const SUB = add({ name: 'משנה', mimeType: FOLDER, parents: [SRC_DIR] });
add({ name: 'c.jpg', mimeType: 'image/jpeg', parents: [SUB] });
add({ name: 'd-locked.jpg', mimeType: 'image/jpeg', parents: [SUB], capabilities: { canCopy: false } });
const calls = [];

const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
let scriptCalls = 0;
globalThis.fetch = async (url, opts = {}) => {
  if (String(url).endsWith('src/lib/local-key.json')) return json(200, { scriptKey: 'test-secret' });
  const u = new URL(url);
  const method = opts.method || 'GET';
  const body = opts.body ? JSON.parse(opts.body) : null;
  // GitHub מדומה
  if (u.hostname === 'api.github.com') return fakeGithub(u, method, body, opts);
  // Apps Script מדומה
  if (u.hostname === 'script.google.com') {
    scriptCalls++;
    const text = body?.key === 'test-secret'
      ? JSON.stringify({ ok: true, token: 'script-tok', email: 'me@example.com', expiresIn: 3000 })
      : JSON.stringify({ ok: false, error: 'badKey' });
    return { ok: true, status: 200, text: async () => text };
  }
  if (store.local.scriptUrl && opts.headers?.Authorization !== 'Bearer script-tok') {
    return json(401, { error: { errors: [{ reason: 'authError' }] } });
  }
  calls.push(`${method} ${u.pathname}`);
  const path = u.pathname.replace('/drive/v3', '');
  let m;
  if (path === '/about') return json(200, { user: { emailAddress: 'me@example.com', displayName: 'Me' } });
  if ((m = path.match(/^\/files\/([^/]+)\/copy$/))) {
    const src = files.get(m[1]);
    if (!src) return json(404, { error: { errors: [{ reason: 'notFound' }] } });
    if (!src.capabilities.canCopy) return json(403, { error: { errors: [{ reason: 'cannotCopyFile' }], message: 'x' } });
    const id = add({ ...src, id: undefined, name: body.name, parents: body.parents, capabilities: { canCopy: true } });
    return json(200, { id, name: body.name, mimeType: src.mimeType });
  }
  if ((m = path.match(/^\/files\/([^/]+)$/))) {
    const f = files.get(m[1]);
    return f ? json(200, f) : json(404, { error: { errors: [{ reason: 'notFound' }] } });
  }
  if (path === '/files' && method === 'POST') {
    const id = add({ name: body.name, mimeType: body.mimeType, parents: body.parents });
    return json(200, { id, name: body.name });
  }
  if (path === '/files') {
    const q = u.searchParams.get('q');
    let list = [...files.values()].filter((f) => !f.trashed);
    const parent = q.match(/'([^']+)' in parents/)?.[1];
    if (parent) list = list.filter((f) => f.parents?.includes(parent));
    const name = q.match(/name='([^']+)'/)?.[1];
    if (name) list = list.filter((f) => f.name === name && f.mimeType === FOLDER);
    return json(200, { files: list });
  }
  return json(400, { error: { message: 'unexpected ' + path } });
};

// ---------- GitHub מדומה ----------
const gh = { runs: [], dispatched: [], polls: 0 };
function fakeGithub(u, method, body, opts) {
  const p = u.pathname.replace('/repos/me/repo', '');
  if (opts.headers.Authorization !== 'Bearer pat') return json(401, { message: 'Bad credentials' });
  if (p === '/actions/workflows/copy-to-drive.yml' && method === 'GET') return json(200, { name: 'העתקה' });
  if (p.endsWith('/dispatches')) {
    gh.dispatched.push(body);
    gh.runs.push({ id: 77, display_title: `[${body.inputs.request_id}] העתקה לדרייב`, html_url: 'https://github.com/run/77', status: 'queued' });
    return { ok: true, status: 204, json: async () => null };
  }
  if (p === '/actions/runs/77' && method === 'DELETE') { gh.deleted = (gh.deleted || 0) + 1; return { ok: true, status: 204, json: async () => null }; }
  if (p.endsWith('/runs')) return json(200, { workflow_runs: gh.runs });
  if (p === '/actions/runs/77') {
    gh.polls++;
    return json(200, { ...gh.runs.at(-1), status: gh.polls > 1 ? 'completed' : 'in_progress' });
  }
  if (p === '/actions/runs/77/jobs') return json(200, { jobs: [{ id: 5 }] });
  if (p === '/actions/jobs/5/logs') {
    const result = gh.result || [{ name: 'שיעורים', isFolder: true, ok: false, id: 'copyDir', url: 'https://drive/copyDir', done: 9, failed: 1, errors: ['שיעורים/נעול.pdf: בעל הקובץ חסם העתקה של הקובץ הזה'] }];
    return { ok: true, status: 200, text: async () => `2026-12-21T10:00:00Z ✓ ...\n2026-12-21T10:00:01Z RESULT_SEALED:${await seal(result, gh.dispatched.at(-1).inputs.reply_key)}\n` };
  }
  return json(404, { message: 'Not Found ' + p });
}

// ---------- Chrome מדומה ----------
const store = { local: {}, sync: {}, session: {} };
const listeners = {};
const ev = (name) => ({ addListener: (fn) => ((listeners[name] ||= []).push(fn)) });
const area = (name) => ({
  get: async (keys) => {
    const s = store[name];
    if (keys == null) return { ...s };
    if (typeof keys === 'string') return keys in s ? { [keys]: s[keys] } : {};
    if (Array.isArray(keys)) return Object.fromEntries(keys.filter((k) => k in s).map((k) => [k, s[k]]));
    return Object.fromEntries(Object.entries(keys).map(([k, d]) => [k, k in s ? s[k] : d]));
  },
  set: async (o) => { Object.assign(store[name], structuredClone(o)); },
  remove: async (k) => { delete store[name][k]; },
});
const notifications = [];
const downloads = [];
const alarms = [];
const tabs = [];
globalThis.chrome = {
  runtime: {
    getManifest: () => ({ oauth2: { client_id: 'test.apps.googleusercontent.com' } }),
    getURL: (p) => `chrome-extension://x/${p}`, id: 'x',
    onInstalled: ev('installed'), onMessage: ev('message'), getPlatformInfo: async () => ({}),
  },
  identity: { getAuthToken: async () => ({ token: 'tok' }), removeCachedAuthToken: async () => {} },
  storage: { local: area('local'), sync: area('sync'), session: area('session'), onChanged: ev('changed') },
  action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
  contextMenus: { removeAll: (cb) => cb(), create() {}, onClicked: ev('menu') },
  notifications: { create: (id, o) => notifications.push({ id, ...o }), clear() {}, onButtonClicked: ev('nbtn'), onClicked: ev('nclick') },
  downloads: { download: async (o) => (downloads.push(o), downloads.length), onChanged: ev('dl') },
  alarms: { create: (name, o) => alarms.push({ name, ...o }), onAlarm: ev('alarm') },
  commands: { onCommand: ev('cmd') },
  scripting: { executeScript: async () => [] },
  tabs: { create: (o) => tabs.push(o.url) },
};

await import('../src/background.js');
const send = (msg) => new Promise((res) => listeners.message[0](msg, {}, res));
const jobs = () => store.local.jobs || [];
const waitIdle = async () => {
  for (let i = 0; i < 200; i++) {
    await new Promise((r) => setTimeout(r, 20));
    if (jobs().length && !jobs().some((j) => ['queued', 'running'].includes(j.status))) return;
  }
  throw new Error('timeout');
};

test('העתקת קובץ יחיד לתיקייה קבועה', async () => {
  const r = await send({ type: 'add', text: `https://drive.google.com/file/d/${SRC_FILE}/view` });
  assert.equal(r.ok, true);
  await waitIdle();
  const j = jobs()[0];
  assert.equal(j.status, 'done', j.message);
  const copy = files.get(j.result.id);
  assert.equal(copy.name, 'דוח.pdf'); // השם המקורי, בלי "עותק של"
  const dest = files.get(copy.parents[0]);
  assert.equal(dest.name, 'הועתק מקישורים');
  assert.deepEqual(dest.parents, ['root']);
});

test('אותו קובץ שוב – מזוהה ככפילות, ותיקיית היעד לא נוצרת פעמיים', async () => {
  await send({ type: 'add', text: `https://drive.google.com/open?id=${SRC_FILE}` });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(jobs()[0].status, 'duplicate');
  await send({ type: 'force', jobId: jobs()[0].id });
  await waitIdle();
  assert.equal(jobs()[0].status, 'done');
  const destFolders = [...files.values()].filter((f) => f.name === 'הועתק מקישורים');
  assert.equal(destFolders.length, 1);
});

test('קובץ שבעליו חסם העתקה – הודעה ברורה בעברית', async () => {
  await send({ type: 'add', text: `https://drive.google.com/file/d/${LOCKED}/view` });
  await waitIdle();
  assert.equal(jobs()[0].status, 'error');
  assert.match(jobs()[0].message, /חסם העתקה/);
});

test('העתקת תיקייה שלמה עם תתי-תיקיות, כולל דיווח על קובץ שנכשל', async () => {
  await send({ type: 'add', text: `https://drive.google.com/drive/folders/${SRC_DIR}` });
  await waitIdle();
  const j = jobs()[0];
  assert.equal(j.status, 'partial', j.message);
  assert.equal(j.total, 4);
  assert.equal(j.done, 3);
  assert.equal(j.failed, 1);
  assert.match(j.errors[0].name, /d-locked/);
  const top = files.get(j.result.id);
  const kids = [...files.values()].filter((f) => f.parents?.includes(top.id)).map((f) => f.name).sort();
  assert.deepEqual(kids, ['a.txt', 'b.docx', 'משנה'].sort());
});

test('הורדה של תיקייה שהועתקה – שומרת את מבנה התיקיות', async () => {
  const j = jobs()[0];
  downloads.length = 0;
  await send({ type: 'download', jobId: j.id });
  await new Promise((r) => setTimeout(r, 100));
  const names = downloads.map((d) => d.filename).sort();
  assert.deepEqual(names, ['תיקייה/a.txt', 'תיקייה/b.docx', 'תיקייה/משנה/c.jpg'].sort());
  assert.equal(downloads[0].headers[0].value, 'Bearer tok');
  // מדמה סיום של כל ההורדות
  for (let i = 1; i <= downloads.length; i++) await listeners.dl[0]({ id: i, state: { current: 'complete' } });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(jobs()[0].download.status, 'done');
});

test('חיבור דרך Apps Script: כתובת שגויה נדחית, כתובת נכונה מתחברת ומעתיקה', async () => {
  const bad = await send({ type: 'setScript', url: 'https://example.com/x' });
  assert.match(bad.error, /script\.google\.com/);

  const r = await send({ type: 'setScript', url: 'https://script.google.com/macros/s/ABC/exec' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.user.emailAddress, 'me@example.com');
  const st = await send({ type: 'status' });
  assert.equal(st.mode, 'script');

  const before = scriptCalls;
  await send({ type: 'force', jobId: jobs().find((j) => j.sourceId === SRC_FILE).id });
  await waitIdle();
  const j = jobs().find((x) => x.sourceId === SRC_FILE);
  assert.equal(j.status, 'done', j.message);
  assert.equal(scriptCalls, before, 'האסימון נשמר במטמון ולא מבקשים אותו שוב בכל פעולה');

  // מחיקת הכתובת – חוזר לחיבור הישיר
  await send({ type: 'setScript', url: '' });
  assert.equal((await send({ type: 'status' })).mode, 'direct');
});

test('שיטת GitHub: טוקן שגוי נדחה, טוקן נכון – שליחה, מעקב ותוצאה מהיומן', async () => {
  const bad = await send({ type: 'setGithub', repo: 'me/repo', token: 'wrong' });
  assert.match(bad.error, /הטוקן של GitHub לא תקין/);
  const okR = await send({ type: 'setGithub', repo: 'me/repo', token: 'pat' });
  assert.equal(okR.ok, true, okR.error);
  assert.equal((await send({ type: 'status' })).mode, 'github');

  const before = calls.length;
  await send({ type: 'add', text: 'https://drive.google.com/drive/folders/1QqWwEeRrTtYyUuIiOoPpAaSsDdFfGgHh' });
  for (let i = 0; i < 300 && jobs()[0].status === 'running' || jobs()[0].status === 'queued'; i++) await new Promise((r) => setTimeout(r, 50));
  const j = jobs()[0];
  assert.equal(j.status, 'partial', j.message);
  assert.equal(j.done, 9);
  assert.equal(j.errors[0].name, 'שיעורים/נעול.pdf');
  assert.equal(gh.deleted, 1, 'הריצה נמחקת מ-GitHub אחרי שהתוצאה נקראה');
  assert.equal(j.ghRunUrl, null);
  assert.equal(gh.dispatched[0].inputs.folder_name, 'הועתק מקישורים');
  assert.equal(calls.length, before, 'בשיטת GitHub התוסף לא פונה לדרייב בכלל');

  // הגבלה זמנית של Google: לא נכשל, אלא ממתין ומנסה שוב לבד – עם מזהה בקשה חדש
  gh.result = [{ name: 'x', ok: false, error: 'הגבלה', retryLater: true, errors: [] }];
  await send({ type: 'retry', jobId: j.id });
  for (let i = 0; i < 300 && !jobs()[0].notBefore; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(jobs()[0].status, 'queued');
  assert.match(jobs()[0].message, /אנסה שוב לבד/);
  assert.equal(alarms.at(-1).name, `retry:${j.id}`);
  const ids = gh.dispatched.map((d) => d.inputs.request_id);
  assert.equal(new Set(ids).size, 2, 'מזהה חדש בכל ניסיון');
  listeners.alarm[0]();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(gh.dispatched.length, 2, 'לא מנסים לפני הזמן');
  assert.equal(gh.deleted, 1, 'ריצה שלא הצליחה נשארת לבירור');
  await send({ type: 'cancel', jobId: j.id });
  await send({ type: 'setGithub', token: '' });
});

test('הורדת המקור דרך הדפדפן: פותחת את קישור ההורדה הרגיל של Google', async () => {
  const j = jobs().find((x) => x.sourceId === LOCKED);
  await send({ type: 'downloadSource', jobId: j.id });
  assert.equal(tabs.at(-1), `https://drive.usercontent.google.com/download?id=${LOCKED}&export=download`);
});
