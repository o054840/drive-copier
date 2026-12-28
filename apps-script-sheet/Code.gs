/**
 * העתקה לדרייב שלי – גרסת גיליון Google.
 *
 * איך מקימים (פעם אחת):
 *  1. יוצרים גיליון חדש ב-Google Sheets.
 *  2. תוספים (Extensions) ← Apps Script. מוחקים את מה שכתוב, מדביקים את כל הקוד הזה ושומרים (Ctrl+S).
 *  3. חוזרים לגיליון ומרעננים את הדף. למעלה יופיע התפריט "📥 העתקה לדרייב".
 *  4. בתפריט בוחרים "הגדרה ראשונית" ומאשרים את ההרשאות.
 *
 * איך משתמשים:
 *  מדביקים קישורי דרייב בעמודה A (קישור בכל שורה), ובוחרים בתפריט "העתק את הקישורים החדשים".
 *  אפשר גם להפעיל "העתקה אוטומטית": כל קישור שמודבק מועתק מעצמו.
 *  הכול רץ בשרתי Google. תיקייה גדולה ממשיכה לבד ברקע, גם כשהגיליון סגור.
 */

const DEST_NAME = 'הועתק מקישורים';
const SHEET_NAME = 'קישורים';
const COL = { LINK: 1, STATUS: 2, NAME: 3, COPY: 4, NOTE: 5, ID: 6 };
const HEADERS = ['קישור לדרייב', 'מצב', 'שם', 'קישור לעותק', 'הערות', 'מזהה'];
const PROPS = PropertiesService.getDocumentProperties();

// ---------- תפריט ----------

function onOpen() {
  const auto = PROPS.getProperty('auto') === '1';
  SpreadsheetApp.getUi().createMenu('📥 העתקה לדרייב')
    .addItem('העתק את הקישורים החדשים', 'menuCopy')
    .addItem('📂 פתח את תיקיית היעד', 'menuOpenDest')
    .addSeparator()
    .addItem(auto ? '⏸ כבה העתקה אוטומטית' : '▶ הפעל העתקה אוטומטית כשמדביקים', 'menuToggleAuto')
    .addItem('בטל עבודות שרצות', 'menuCancel')
    .addSeparator()
    .addItem('הגדרה ראשונית', 'menuSetup')
    .addToUi();
}

function menuSetup() {
  setupSheet_();
  getDest_();
  ScriptApp.getProjectTriggers(); // מבקש גם את הרשאת הטריגרים
  SpreadsheetApp.getUi().alert(
    'הכול מוכן ✓\n\nמדביקים קישורי דרייב בעמודה A, ובתפריט "📥 העתקה לדרייב" בוחרים "העתק את הקישורים החדשים".\n' +
    'העותקים נשמרים בתיקייה "' + DEST_NAME + '" בדרייב שלך.'
  );
}

function menuCopy() {
  const s = runSheet_(5 * 60 * 1000);
  toast_(s.active
    ? 'הועתקו ' + s.finished + ' פריטים. יש עוד עבודה – היא ממשיכה ברקע לבד.'
    : s.finished ? 'סיום ✓ – הועתקו ' + s.finished + ' פריטים.' : 'אין קישורים חדשים להעתקה (עמודה A, שורות שהמצב שלהן ריק).');
}

function menuOpenDest() {
  const url = getDest_().getUrl();
  const html = HtmlService.createHtmlOutput(
    '<script>window.open(' + JSON.stringify(url) + ',"_blank");google.script.host.close();</script>' +
    '<p dir="rtl" style="font-family:Arial">אם התיקייה לא נפתחה: <a href="' + url + '" target="_blank">לחץ כאן</a></p>'
  ).setWidth(300).setHeight(80);
  SpreadsheetApp.getUi().showModalDialog(html, 'פותח את תיקיית היעד...');
}

function menuToggleAuto() {
  const on = PROPS.getProperty('auto') !== '1';
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'autoOnEdit') ScriptApp.deleteTrigger(t);
  });
  if (on) ScriptApp.newTrigger('autoOnEdit').forSpreadsheet(SpreadsheetApp.getActive()).onEdit().create();
  PROPS.setProperty('auto', on ? '1' : '0');
  onOpen();
  toast_(on ? 'העתקה אוטומטית הופעלה: כל קישור שתדביק בעמודה A יועתק מעצמו.' : 'העתקה אוטומטית כובתה.');
}

function menuCancel() {
  let n = 0;
  getJobIds_().forEach(function (id) {
    const j = loadJob_(id);
    if (j && isActive_(j)) { PROPS.setProperty('cancel_' + id, '1'); n++; }
  });
  toast_(n ? 'מבטל ' + n + ' עבודות...' : 'אין עבודות שרצות כרגע.');
  if (n) runSheet_(20 * 1000);
}

// טריגר: נקרא כשעורכים את הגיליון (אם הופעלה העתקה אוטומטית)
function autoOnEdit(e) {
  if (e && e.range && e.range.getColumn() > COL.LINK) return;
  runSheet_(60 * 1000);
}

// טריגר זמן: ממשיך עבודות גדולות כל דקה
function continueSheet() {
  runSheet_(4.5 * 60 * 1000);
}

// ---------- הלב: סריקת הגיליון ועיבוד העבודות ----------

function runSheet_(budgetMs) {
  const result = { finished: 0, active: false };
  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(1000)) { result.active = true; return result; }
  const deadline = Date.now() + budgetMs;
  try {
    const sheet = setupSheet_();
    enqueueNewRows_(sheet);
    const ids = getJobIds_();
    for (let i = 0; i < ids.length && Date.now() < deadline; i++) {
      const job = loadJob_(ids[i]);
      if (!job || !isActive_(job)) continue;
      processJob_(job, deadline);
      saveJob_(job);
      writeRow_(sheet, job);
      if (!isActive_(job)) result.finished++;
    }
    result.active = getJobIds_().some(function (id) { const j = loadJob_(id); return j && isActive_(j); });
    if (result.active) ensureTrigger_(); else removeTrigger_();
  } finally {
    lock.releaseLock();
  }
  return result;
}

/** הופך שורות חדשות (יש קישור, אין מצב) לעבודות בתור */
function enqueueNewRows_(sheet) {
  const last = sheet.getLastRow();
  if (last < 2) return;
  const rows = sheet.getRange(2, 1, last - 1, COL.ID).getValues();
  const ids = getJobIds_();
  const copiedBySrc = {}; // לזיהוי כפילויות בתוך הגיליון
  rows.forEach(function (r, i) {
    const p = parseUrl_(String(r[COL.LINK - 1]).trim());
    if (p && /^✓/.test(String(r[COL.STATUS - 1])) && r[COL.COPY - 1]) copiedBySrc[p.id] = { row: i + 2, url: r[COL.COPY - 1] };
  });

  rows.forEach(function (r, i) {
    const rowNum = i + 2;
    const link = String(r[COL.LINK - 1]).trim();
    if (!link || String(r[COL.STATUS - 1]).trim()) return;
    const p = parseUrl_(link) || (/^[-\w]{25,80}$/.test(link) ? { id: link, rk: null } : null);
    if (!p) {
      sheet.getRange(rowNum, COL.STATUS).setValue('✗ זה לא קישור של Google Drive');
      return;
    }
    const prev = copiedBySrc[p.id];
    if (prev) {
      sheet.getRange(rowNum, COL.STATUS, 1, 3).setValues([['ℹ כבר הועתק (שורה ' + prev.row + ')', '', prev.url]]);
      return;
    }
    const job = {
      id: Utilities.getUuid().slice(0, 8), src: p.id, rk: p.rk || null,
      name: '', isFolder: false, status: 'queued', done: 0, failed: 0, errors: [], url: '',
    };
    saveJob_(job);
    ids.push(job.id);
    sheet.getRange(rowNum, COL.ID).setValue(job.id);
    writeRow_(sheet, job, rowNum);
  });
  // שומרים מזהים רק של עבודות פעילות (הסתיימו = כבר כתובות בגיליון)
  PROPS.setProperty('jobIds', JSON.stringify(ids.filter(function (id) {
    const j = loadJob_(id);
    if (j && isActive_(j)) return true;
    PROPS.deleteProperty('job_' + id);
    PROPS.deleteProperty('tasks_' + id);
    return false;
  })));
}

function processJob_(job, deadline) {
  try {
    if (PROPS.getProperty('cancel_' + job.id)) {
      PROPS.deleteProperty('cancel_' + job.id);
      PROPS.deleteProperty('tasks_' + job.id);
      job.status = 'cancelled';
      return;
    }
    if (job.status === 'queued') {
      const found = getItem_(job.src, job.rk);
      const dest = getDest_();
      job.name = found.item.getName();
      if (found.kind === 'file') {
        job.url = found.item.makeCopy(job.name, dest).getUrl();
        job.done = 1;
        job.status = 'done';
        return;
      }
      job.isFolder = true;
      const top = dest.createFolder(job.name);
      job.url = top.getUrl();
      saveTasks_(job.id, [{ s: found.item.getId(), rk: job.rk, d: top.getId(), p: job.name }]);
      job.status = 'running';
    }

    let tasks = loadTasks_(job.id);
    while (tasks.length && Date.now() < deadline) {
      if (PROPS.getProperty('cancel_' + job.id)) return processJob_(job, deadline);
      const t = tasks[tasks.length - 1];
      if (!copyFolderFiles_(job, t, deadline)) break; // נגמר הזמן – ממשיכים בפעם הבאה
      tasks.pop();
      tasks = tasks.concat(createSubfolders_(job, t));
      saveTasks_(job.id, tasks);
    }
    saveTasks_(job.id, tasks);
    job.foldersLeft = tasks.length;
    if (!tasks.length) {
      PROPS.deleteProperty('tasks_' + job.id);
      job.status = job.failed ? 'partial' : 'done';
    }
  } catch (e) {
    job.status = 'error';
    job.errors = [{ p: '', m: explain_(e) }];
    PROPS.deleteProperty('tasks_' + job.id);
  }
}

function copyFolderFiles_(job, t, deadline) {
  let src, dest;
  try {
    src = getFolder_(t.s, t.rk);
    dest = DriveApp.getFolderById(t.d);
  } catch (e) {
    addError_(job, t.p, e);
    return true;
  }
  const existing = {};
  const di = dest.getFiles();
  while (di.hasNext()) existing[di.next().getName()] = true;

  const files = src.getFiles();
  while (files.hasNext()) {
    if (Date.now() > deadline) return false;
    const f = files.next();
    const name = f.getName();
    if (existing[name]) continue;
    existing[name] = true;
    try {
      const file = f.getMimeType() === MimeType.SHORTCUT ? DriveApp.getFileById(f.getTargetId()) : f;
      if (file.getMimeType() === MimeType.FOLDER) continue;
      file.makeCopy(name, dest);
      job.done++;
    } catch (e) {
      addError_(job, t.p + '/' + name, e);
    }
  }
  return true;
}

function createSubfolders_(job, t) {
  const out = [];
  try {
    const src = getFolder_(t.s, t.rk);
    const dest = DriveApp.getFolderById(t.d);
    const subs = src.getFolders();
    while (subs.hasNext()) {
      const s = subs.next();
      const name = s.getName();
      const found = dest.getFoldersByName(name);
      const d = found.hasNext() ? found.next() : dest.createFolder(name);
      out.push({ s: s.getId(), rk: null, d: d.getId(), p: t.p + '/' + name });
    }
  } catch (e) {
    addError_(job, t.p, e);
  }
  return out;
}

// ---------- כתיבה לגיליון ----------

function statusText_(j) {
  switch (j.status) {
    case 'queued': return '⏳ ממתין...';
    case 'running': return '⏳ מעתיק... ' + j.done + ' קבצים עד עכשיו' + (j.foldersLeft ? ' (נשארו ' + j.foldersLeft + ' תיקיות)' : '');
    case 'done': return j.isFolder ? '✓ הועתקו ' + j.done + ' קבצים' : '✓ הועתק';
    case 'partial': return '⚠ הועתקו ' + j.done + ', ' + j.failed + ' נכשלו';
    case 'cancelled': return '— בוטל';
    default: return '✗ ' + ((j.errors[0] && j.errors[0].m) || 'שגיאה');
  }
}

function writeRow_(sheet, job, rowNum) {
  rowNum = rowNum || findRow_(sheet, job.id);
  if (!rowNum) return;
  const note = job.status === 'error' ? '' : job.errors.map(function (e) { return e.p + ' – ' + e.m; }).join('\n');
  sheet.getRange(rowNum, COL.STATUS, 1, 4).setValues([[statusText_(job), (job.isFolder ? '📁 ' : '') + (job.name || ''), job.url || '', note]]);
}

function findRow_(sheet, id) {
  const last = sheet.getLastRow();
  if (last < 2) return 0;
  const ids = sheet.getRange(2, COL.ID, last - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === id) return i + 2;
  return 0;
}

function setupSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (sheet) return sheet;
  sheet = ss.getSheets()[0];
  sheet.setName(SHEET_NAME);
  sheet.setRightToLeft(true);
  sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS])
    .setFontWeight('bold').setBackground('#1a73e8').setFontColor('#ffffff');
  sheet.setFrozenRows(1);
  sheet.setColumnWidth(COL.LINK, 380);
  sheet.setColumnWidth(COL.STATUS, 230);
  sheet.setColumnWidth(COL.NAME, 220);
  sheet.setColumnWidth(COL.COPY, 300);
  sheet.setColumnWidth(COL.NOTE, 300);
  sheet.hideColumns(COL.ID);
  const st = sheet.getRange('B2:B');
  sheet.setConditionalFormatRules([
    SpreadsheetApp.newConditionalFormatRule().whenTextStartsWith('✓').setBackground('#e6f4ea').setFontColor('#188038').setRanges([st]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenTextStartsWith('✗').setBackground('#fce8e6').setFontColor('#d93025').setRanges([st]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenTextStartsWith('⚠').setBackground('#fef7e0').setFontColor('#b06000').setRanges([st]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenTextStartsWith('⏳').setBackground('#e8f0fe').setFontColor('#1557b0').setRanges([st]).build(),
  ]);
  return sheet;
}

function toast_(msg) {
  SpreadsheetApp.getActive().toast(msg, '📥 העתקה לדרייב', 8);
}

// ---------- Drive ----------

function getItem_(id, rk) {
  let f;
  try {
    f = rk ? DriveApp.getFileByIdAndResourceKey(id, rk) : DriveApp.getFileById(id);
  } catch (e) {
    return { kind: 'folder', item: getFolder_(id, rk) };
  }
  const mime = f.getMimeType();
  if (mime === MimeType.SHORTCUT) return getItem_(f.getTargetId(), null);
  if (mime === MimeType.FOLDER) return { kind: 'folder', item: getFolder_(id, rk) };
  return { kind: 'file', item: f };
}

function getFolder_(id, rk) {
  return rk ? DriveApp.getFolderByIdAndResourceKey(id, rk) : DriveApp.getFolderById(id);
}

function getDest_() {
  const id = PROPS.getProperty('destId');
  if (id) {
    try {
      const f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) return f;
    } catch (e) { /* נמחקה */ }
  }
  const found = DriveApp.getRootFolder().getFoldersByName(DEST_NAME);
  const dest = found.hasNext() ? found.next() : DriveApp.getRootFolder().createFolder(DEST_NAME);
  PROPS.setProperty('destId', dest.getId());
  return dest;
}

// ---------- אחסון ----------

function isActive_(j) { return j.status === 'queued' || j.status === 'running'; }
function getJobIds_() { return JSON.parse(PROPS.getProperty('jobIds') || '[]'); }
function loadJob_(id) { const s = PROPS.getProperty('job_' + id); return s ? JSON.parse(s) : null; }
function saveJob_(j) { PROPS.setProperty('job_' + j.id, JSON.stringify(j)); }
function loadTasks_(id) { return JSON.parse(PROPS.getProperty('tasks_' + id) || '[]'); }
function saveTasks_(id, t) { PROPS.setProperty('tasks_' + id, JSON.stringify(t)); }

function addError_(job, path, e) {
  job.failed++;
  if (job.errors.length < 8) job.errors.push({ p: path, m: explain_(e) });
}

function ensureTrigger_() {
  const exists = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'continueSheet'; });
  if (!exists) ScriptApp.newTrigger('continueSheet').timeBased().everyMinutes(1).create();
}
function removeTrigger_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'continueSheet') ScriptApp.deleteTrigger(t);
  });
}

function explain_(e) {
  const m = String((e && e.message) || e);
  if (/storage|quota|limit exceeded/i.test(m)) return 'אין מספיק מקום פנוי בדרייב, או שנגמרה המכסה היומית של Google.';
  if (/copy|download/i.test(m) && /not|disabled|restricted|forbidden/i.test(m)) return 'בעל הקובץ חסם העתקה של הקובץ הזה.';
  if (/not found|no item|access denied|permission|unexpected error while getting/i.test(m)) return 'הקובץ לא נמצא, או שאין לך הרשאת צפייה בו.';
  return 'שגיאה: ' + m;
}

// ---------- זיהוי קישורים ----------

function parseUrl_(url) {
  const m = String(url).match(/^https?:\/\/([^\/?#]+)([^?#]*)(\?[^#]*)?/);
  if (!m) return null;
  const host = m[1].toLowerCase();
  const path = m[2] || '';
  const query = m[3] || '';
  const param = function (name) {
    const r = query.match(new RegExp('[?&]' + name + '=([^&]*)'));
    return r ? decodeURIComponent(r[1].replace(/\+/g, ' ')) : null;
  };
  if (/(^|\.)google\.com$/.test(host) && path === '/url') {
    const inner = param('q') || param('url');
    return inner ? parseUrl_(inner) : null;
  }
  if (['drive.google.com', 'docs.google.com', 'drive.usercontent.google.com'].indexOf(host) < 0) return null;
  const folder = path.match(/\/folders\/([-\w]{20,})/);
  const d = path.match(/\/d\/([-\w]{20,})/);
  let id = folder ? folder[1] : d ? d[1] : null;
  if (!id) {
    const q = param('id');
    if (q && /^[-\w]{20,}$/.test(q)) id = q;
  }
  return id ? { id: id, rk: param('resourcekey') } : null;
}
