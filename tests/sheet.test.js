// סימולציה של גרסת הגיליון (apps-script-sheet/Code.gs) מול גיליון ודרייב מדומים
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const FOLDER = 'application/vnd.google-apps.folder';
let clock = 1_000_000;
let seq = 0;
const items = new Map();
const iter = (arr) => { let i = 0; return { hasNext: () => i < arr.length, next: () => arr[i++] }; };
function mk(o) {
  const id = o.id || `id${String(++seq).padStart(28, '0')}`;
  const it = {
    id, name: o.name, mime: o.mime || 'text/plain', parent: o.parent, locked: !!o.locked,
    getId: () => id, getName: () => it.name, getMimeType: () => it.mime, getUrl: () => `https://drive/${id}`, isTrashed: () => false,
    makeCopy(name, dest) { clock += 10_000; if (it.locked) throw new Error('This file cannot be copied: download disabled'); return mk({ name, mime: it.mime, parent: dest.id }); },
    createFolder: (name) => mk({ name, mime: FOLDER, parent: id }),
    getFiles: () => iter([...items.values()].filter((x) => x.parent === id && x.mime !== FOLDER)),
    getFolders: () => iter([...items.values()].filter((x) => x.parent === id && x.mime === FOLDER)),
    getFoldersByName: (n) => iter([...items.values()].filter((x) => x.parent === id && x.mime === FOLDER && x.name === n)),
  };
  items.set(id, it);
  return it;
}
const ROOT = mk({ id: 'root', name: 'root', mime: FOLDER });
const FILE = mk({ name: 'מצגת.pptx', parent: 'x' });
const DIR = mk({ name: 'שיעורים', mime: FOLDER, parent: 'x' });
for (let i = 1; i <= 5; i++) mk({ name: `שיעור ${i}.mp3`, parent: DIR.id });
const SUB = mk({ name: 'סיכומים', mime: FOLDER, parent: DIR.id });
mk({ name: 'נעול.pdf', parent: SUB.id, locked: true });
const get = (id) => { const it = items.get(id); if (!it) throw new Error('No item with the given ID could be found'); return it; };

// גיליון מדומה: מערך דו-ממדי
const grid = [];
const cell = (r, c) => (grid[r - 1] || [])[c - 1] ?? '';
const range = (r, c, nr = 1, nc = 1) => ({
  getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => cell(r + i, c + j))),
  setValues(v) { v.forEach((row, i) => row.forEach((x, j) => { (grid[r + i - 1] ||= [])[c + j - 1] = x; })); return this; },
  setValue(x) { return this.setValues([[x]]); },
  setFontWeight() { return this; }, setBackground() { return this; }, setFontColor() { return this; },
});
let sheetName = 'Sheet1';
const sheet = {
  getLastRow: () => grid.length, getRange: (a, b, c, d) => (typeof a === 'string' ? range(1, 1) : range(a, b, c, d)),
  setName: (n) => { sheetName = n; }, setRightToLeft() {}, setFrozenRows() {}, setColumnWidth() {}, hideColumns() {}, setConditionalFormatRules() {},
};
const rule = { whenTextStartsWith() { return rule; }, setBackground() { return rule; }, setFontColor() { return rule; }, setRanges() { return rule; }, build: () => ({}) };
const props = {};
const triggers = [];
const toasts = [];
const ctx = {
  Date: { now: () => clock }, JSON, Object, String, RegExp, Error, decodeURIComponent,
  MimeType: { FOLDER, SHORTCUT: 'application/vnd.google-apps.shortcut' },
  PropertiesService: { getDocumentProperties: () => ({
    getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: (k) => { delete props[k]; },
  }) },
  LockService: { getDocumentLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  Utilities: { getUuid: () => `uuid-${++seq}-xxxx` },
  SpreadsheetApp: {
    getActive: () => ({ getSheetByName: (n) => (n === sheetName ? sheet : null), getSheets: () => [sheet], toast: (m) => toasts.push(m) }),
    newConditionalFormatRule: () => rule,
  },
  ScriptApp: {
    getProjectTriggers: () => triggers,
    newTrigger: (fn) => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => triggers.push({ getHandlerFunction: () => fn }) }) }) }),
    deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
  },
  DriveApp: { getRootFolder: () => ROOT, getFileById: get, getFolderById: get, getFileByIdAndResourceKey: get, getFolderByIdAndResourceKey: get },
};
vm.createContext(ctx);
vm.runInContext(readFileSync(new URL('../apps-script-sheet/Code.gs', import.meta.url), 'utf8'), ctx);
const status = (row) => cell(row, 2);

test('הגיליון מוגדר עם כותרות בעברית', () => {
  ctx.runSheet_(1000);
  assert.equal(sheetName, 'קישורים');
  assert.equal(cell(1, 1), 'קישור לדרייב');
});

test('קובץ, תיקייה, קישור שגוי וכפילות – כל שורה מקבלת מצב נכון', () => {
  grid.push([`https://drive.google.com/file/d/${FILE.id}/view?usp=sharing`]);
  grid.push([`https://drive.google.com/drive/folders/${DIR.id}`]);
  grid.push(['https://example.com/not-drive']);
  ctx.menuCopy(); // 5 דקות – מספיק להכול
  assert.equal(status(2), '✓ הועתק');
  assert.equal(cell(2, 3), 'מצגת.pptx');
  assert.match(cell(2, 4), /^https:\/\/drive\//);
  assert.equal(status(3), '⚠ הועתקו 5, 1 נכשלו');
  assert.match(cell(3, 5), /נעול\.pdf – בעל הקובץ חסם העתקה/);
  assert.match(status(4), /לא קישור של Google Drive/);
  assert.equal(triggers.length, 0);

  grid.push([`https://drive.google.com/open?id=${FILE.id}`]);
  ctx.menuCopy();
  assert.equal(status(5), 'ℹ כבר הועתק (שורה 2)');
});

test('תיקייה גדולה בהעתקה אוטומטית: נעצרת אחרי דקה, הטריגר משלים בלי כפילויות', () => {
  const BIG = mk({ name: 'ארכיון', mime: FOLDER, parent: 'x' });
  for (let i = 1; i <= 20; i++) mk({ name: `קובץ ${i}.pdf`, parent: BIG.id });
  grid.push([`https://drive.google.com/drive/folders/${BIG.id}`]);
  ctx.autoOnEdit({ range: { getColumn: () => 1 } }); // 60 שניות = כ-6 קבצים
  assert.match(status(6), /^⏳ מעתיק\.\.\. \d+ קבצים/);
  assert.equal(triggers.length, 1);
  ctx.continueSheet();
  assert.equal(status(6), '✓ הועתקו 20 קבצים');
  const copy = [...items.values()].find((x) => x.name === 'ארכיון' && x.parent !== 'x');
  assert.equal([...items.values()].filter((x) => x.parent === copy.id).length, 20);
  assert.equal(triggers.length, 0);
});
