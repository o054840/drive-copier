// סימולציה של מנוע ההעתקה שבענן (apps-script/*.gs) מול DriveApp מדומה
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const FOLDER = 'application/vnd.google-apps.folder';
let clock = 1_000_000;
const items = new Map();
let seq = 0;
const iter = (arr) => { let i = 0; return { hasNext: () => i < arr.length, next: () => arr[i++] }; };

function mk(o) {
  const id = o.id || `id${String(++seq).padStart(28, '0')}`;
  const it = {
    id, name: o.name, mime: o.mime || 'text/plain', parent: o.parent, trashed: false, locked: !!o.locked,
    getId: () => id, getName: () => it.name, getMimeType: () => it.mime, getUrl: () => `https://drive/${id}`,
    isTrashed: () => it.trashed,
    makeCopy(name, dest) {
      clock += 10_000; // כל העתקה "לוקחת" 10 שניות
      if (it.locked) throw new Error('This file cannot be copied: download disabled');
      return mk({ name, mime: it.mime, parent: dest.id });
    },
    createFolder: (name) => mk({ name, mime: FOLDER, parent: id }),
    getFiles: () => iter([...items.values()].filter((x) => x.parent === id && x.mime !== FOLDER)),
    getFolders: () => iter([...items.values()].filter((x) => x.parent === id && x.mime === FOLDER)),
    getFoldersByName: (n) => iter([...items.values()].filter((x) => x.parent === id && x.mime === FOLDER && x.name === n)),
  };
  items.set(id, it);
  return it;
}
const ROOT = mk({ id: 'root', name: 'הדרייב שלי', mime: FOLDER });
const SRC_FILE = mk({ name: 'דוח.pdf', mime: 'application/pdf', parent: 'x' });
const SRC_DIR = mk({ name: 'שיעורים', mime: FOLDER, parent: 'x' });
for (let i = 1; i <= 5; i++) mk({ name: `שיעור ${i}.mp3`, parent: SRC_DIR.id });
const SUB = mk({ name: 'סיכומים', mime: FOLDER, parent: SRC_DIR.id });
mk({ name: 'א.docx', parent: SUB.id });
mk({ name: 'נעול.pdf', parent: SUB.id, locked: true });

const get = (id) => { const it = items.get(id); if (!it) throw new Error('No item with the given ID could be found'); return it; };
const props = {};
const triggers = [];
const ctx = {
  Date: { now: () => clock },
  JSON, Object, String, RegExp, Error, decodeURIComponent,
  MimeType: { FOLDER, SHORTCUT: 'application/vnd.google-apps.shortcut' },
  PropertiesService: { getScriptProperties: () => ({
    getProperty: (k) => (k in props ? props[k] : null),
    setProperty: (k, v) => { props[k] = String(v); },
    deleteProperty: (k) => { delete props[k]; },
    getProperties: () => ({ ...props }),
  }) },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  Utilities: { getUuid: () => `u${++seq}` },
  Session: { getEffectiveUser: () => ({ getEmail: () => 'me@example.com' }) },
  ScriptApp: {
    getProjectTriggers: () => triggers,
    newTrigger: (fn) => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => triggers.push({ getHandlerFunction: () => fn }) }) }) }),
    deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
  },
  DriveApp: {
    getRootFolder: () => ROOT,
    getFileById: get, getFolderById: get,
    getFileByIdAndResourceKey: get, getFolderByIdAndResourceKey: get,
  },
};
vm.createContext(ctx);
for (const f of ['Code.gs', 'Copier.gs']) vm.runInContext(readFileSync(new URL(`../apps-script/${f}`, import.meta.url), 'utf8').replace("'PASTE_YOUR_SECRET_KEY'", "'test-secret'"), ctx);
const KEY = vm.runInContext('SECRET', ctx);
const status = () => ctx.getStatus(KEY);
const children = (id) => [...items.values()].filter((x) => x.parent === id).map((x) => x.name).sort();

test('מפתח שגוי נדחה', () => {
  assert.throws(() => ctx.addLinks('wrong', 'https://drive.google.com/file/d/abc'), /מפתח שגוי/);
});

test('קובץ יחיד מועתק לתיקייה הקבועה, בשם המקורי', () => {
  ctx.addLinks(KEY, `https://drive.google.com/file/d/${SRC_FILE.id}/view`);
  assert.equal(status().jobs[0].status, 'queued');
  assert.equal(triggers.length, 1, 'נוצר טריגר להמשך ברקע');
  ctx.work(KEY);
  const j = status().jobs[0];
  assert.equal(j.status, 'done', j.msg);
  const dest = [...items.values()].find((x) => x.name === 'הועתק מקישורים');
  assert.equal(dest.parent, 'root');
  assert.deepEqual(children(dest.id), ['דוח.pdf']);
  assert.equal(triggers.length, 0, 'הטריגר נמחק כשאין עבודה');
});

test('תיקייה גדולה: נעצרת במגבלת הזמן, ממשיכה בטריגר בלי כפילויות', () => {
  ctx.addLinks(KEY, `שלום https://drive.google.com/drive/folders/${SRC_DIR.id}?usp=sharing`);
  ctx.work(KEY); // תקציב 25 שניות = רק כמה קבצים
  let j = status().jobs[0];
  assert.equal(j.status, 'running');
  assert.ok(j.done > 0 && j.done < 6, `הועתקו ${j.done}`);
  assert.equal(triggers.length, 1);
  ctx.work(KEY); // עוד סבב מהדף
  ctx.continueJobs(); // הטריגר משלים
  j = status().jobs[0];
  assert.equal(j.status, 'partial', j.msg);
  assert.equal(j.done, 6);
  assert.equal(j.failed, 1);
  assert.match(j.errors[0].m, /חסם העתקה/);
  const top = [...items.values()].find((x) => x.name === 'שיעורים' && x.parent !== 'x');
  assert.deepEqual(children(top.id), ['סיכומים', 'שיעור 1.mp3', 'שיעור 2.mp3', 'שיעור 3.mp3', 'שיעור 4.mp3', 'שיעור 5.mp3'].sort());
  const sub = [...items.values()].find((x) => x.name === 'סיכומים' && x.parent === top.id);
  assert.deepEqual(children(sub.id), ['א.docx']);
  assert.equal(triggers.length, 0);
});

test('קישור שלא קיים – הודעה ברורה', () => {
  ctx.addLinks(KEY, 'https://drive.google.com/file/d/zzzzzzzzzzzzzzzzzzzzzzzzzz/view');
  ctx.work(KEY);
  assert.match(status().jobs[0].msg, /לא נמצא/);
});

test('ניקוי מה שהסתיים', () => {
  ctx.clearFinished(KEY);
  assert.equal(status().jobs.length, 0);
});

test('בלי מפתח אמיתי הסקריפט נעול, גם למי שמכיר את הטקסט שבקוד הציבורי', () => {
  const raw = vm.createContext({});
  vm.runInContext(readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8'), raw);
  assert.equal(raw.validKey_('PASTE_YOUR_SECRET_KEY'), false);
  assert.equal(ctx.validKey_('test-secret'), true);
  assert.equal(ctx.validKey_('x'), false);
});
