// בדיקות לזיהוי קישורי דרייב
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDriveUrl, extractDriveLinks } from '../src/lib/links.js';

const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456';

test('קישורים נפוצים מזוהים', () => {
  const cases = [
    [`https://drive.google.com/file/d/${ID}/view?usp=sharing`, 'file'],
    [`https://drive.google.com/open?id=${ID}`, 'file'],
    [`https://drive.google.com/uc?id=${ID}&export=download`, 'file'],
    [`https://drive.google.com/drive/folders/${ID}?usp=sharing`, 'folder'],
    [`https://drive.google.com/drive/u/1/folders/${ID}`, 'folder'],
    [`https://docs.google.com/document/d/${ID}/edit`, 'document'],
    [`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=0`, 'spreadsheet'],
    [`https://docs.google.com/presentation/d/${ID}/edit`, 'presentation'],
    [`https://docs.google.com/document/u/0/d/${ID}/edit`, 'document'],
    [`https://drive.usercontent.google.com/download?id=${ID}&export=download`, 'file'],
  ];
  for (const [url, kind] of cases) {
    const p = parseDriveUrl(url);
    assert.ok(p, url);
    assert.equal(p.id, ID, url);
    assert.equal(p.kind, kind, url);
  }
});

test('קישור עטוף בהפניה של Google', () => {
  const inner = `https://drive.google.com/file/d/${ID}/view`;
  const p = parseDriveUrl(`https://www.google.com/url?q=${encodeURIComponent(inner)}&sa=D`);
  assert.equal(p.id, ID);
});

test('resourcekey נשמר', () => {
  const p = parseDriveUrl(`https://drive.google.com/file/d/${ID}/view?resourcekey=0-abc`);
  assert.equal(p.resourceKey, '0-abc');
});

test('קישורים שאינם דרייב נדחים', () => {
  assert.equal(parseDriveUrl('https://example.com/file/d/' + ID), null);
  assert.equal(parseDriveUrl('https://drive.google.com/drive/my-drive'), null);
  assert.equal(parseDriveUrl('https://docs.google.com/forms/d/e/1FAIpQLSf_xxxxxxxxxxxxxxxxxxxxxxx/viewform'), null);
  assert.equal(parseDriveUrl('not a url'), null);
});

test('חילוץ כמה קישורים מטקסט, ללא כפילויות', () => {
  const ID2 = 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzz';
  const text = `שלום, הנה הקבצים:
    https://drive.google.com/file/d/${ID}/view, ועוד אחד (https://docs.google.com/document/d/${ID2}/edit).
    ושוב הראשון https://drive.google.com/open?id=${ID}`;
  const links = extractDriveLinks(text);
  assert.deepEqual(links.map((l) => l.id), [ID, ID2]);
});
