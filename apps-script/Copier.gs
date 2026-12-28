/**
 * מנוע ההעתקה – רץ כולו בשרתי Google.
 * קישורים חדשים נכנסים ל"תיבת דואר", והמנוע מעבד אותם בתור.
 * תיקייה גדולה מועתקת בחלקים: כל הרצה עובדת עד מגבלת זמן, וטריגר כל דקה ממשיך מאיפה שעצר,
 * גם כשהדף סגור. ההעתקה בטוחה להמשך: קובץ שכבר הועתק לא יועתק פעמיים.
 */
const DEST_NAME = 'הועתק מקישורים';
const MAX_JOBS = 25;
const PROPS = PropertiesService.getScriptProperties();

// ---------- פונקציות שהדף קורא להן (google.script.run) ----------

function addLinks(key, text) {
  checkKey_(key);
  const links = parseLinks_(text);
  if (!links.length) throw new Error('לא מצאתי קישור של Google Drive בטקסט.');
  links.forEach(function (l) {
    PROPS.setProperty('in_' + Date.now() + '_' + Utilities.getUuid(), JSON.stringify(l));
  });
  ensureTrigger_();
  return getStatus_();
}

function work(key) {
  checkKey_(key);
  runQueue_(25 * 1000);
  return getStatus_();
}

function getStatus(key) {
  checkKey_(key);
  return getStatus_();
}

function clearFinished(key) {
  checkKey_(key);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) throw new Error('המערכת באמצע עבודה – נסה שוב בעוד רגע.');
  try {
    const ids = getJobIds_().filter(function (id) {
      const j = loadJob_(id);
      if (j && (j.status === 'queued' || j.status === 'running')) return true;
      PROPS.deleteProperty('job_' + id);
      PROPS.deleteProperty('tasks_' + id);
      return false;
    });
    PROPS.setProperty('jobIds', JSON.stringify(ids));
  } finally {
    lock.releaseLock();
  }
  return getStatus_();
}

function cancelJob(key, id) {
  checkKey_(key);
  PROPS.setProperty('cancel_' + id, '1');
  return getStatus_();
}

// טריגר הזמן מפעיל את זה כל דקה כל עוד יש עבודה
function continueJobs() {
  runQueue_(4.5 * 60 * 1000);
}

// ---------- התור ----------

function runQueue_(budgetMs) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(500)) return; // הרצה אחרת כבר עובדת
  const deadline = Date.now() + budgetMs;
  try {
    drainInbox_();
    const ids = getJobIds_().slice().reverse(); // הישנים קודם
    for (let i = 0; i < ids.length && Date.now() < deadline; i++) {
      const job = loadJob_(ids[i]);
      if (!job || (job.status !== 'queued' && job.status !== 'running')) continue;
      processJob_(job, deadline);
      saveJob_(job);
    }
    if (!hasActive_()) removeTrigger_();
  } finally {
    lock.releaseLock();
  }
}

function drainInbox_() {
  const all = PROPS.getProperties();
  const keys = Object.keys(all).filter(function (k) { return k.indexOf('in_') === 0; }).sort();
  if (!keys.length) return;
  let ids = getJobIds_();
  keys.forEach(function (k) {
    const link = JSON.parse(all[k]);
    PROPS.deleteProperty(k);
    const active = ids.some(function (id) {
      const j = loadJob_(id);
      return j && j.src === link.id && (j.status === 'queued' || j.status === 'running');
    });
    if (active) return;
    const job = {
      id: Utilities.getUuid(), src: link.id, rk: link.rk || null, link: link.url,
      name: null, isFolder: false, status: 'queued', msg: 'ממתין בתור...',
      done: 0, failed: 0, foldersLeft: 0, errors: [], url: null, created: Date.now(),
    };
    saveJob_(job);
    ids.unshift(job.id);
  });
  // שומרים רק את האחרונים
  ids.slice(MAX_JOBS).forEach(function (id) {
    PROPS.deleteProperty('job_' + id);
    PROPS.deleteProperty('tasks_' + id);
  });
  PROPS.setProperty('jobIds', JSON.stringify(ids.slice(0, MAX_JOBS)));
}

function processJob_(job, deadline) {
  try {
    if (PROPS.getProperty('cancel_' + job.id)) {
      PROPS.deleteProperty('cancel_' + job.id);
      PROPS.deleteProperty('tasks_' + job.id);
      job.status = 'cancelled';
      job.msg = 'בוטל.';
      return;
    }

    if (job.status === 'queued') {
      const found = getItem_(job.src, job.rk);
      const item = found.item;
      const dest = getDest_();
      job.name = item.getName();
      if (found.kind === 'folder') {
        job.isFolder = true;
        const top = dest.createFolder(job.name);
        job.url = top.getUrl();
        saveTasks_(job.id, [{ s: item.getId(), rk: job.rk, d: top.getId(), p: job.name }]);
        job.status = 'running';
        job.msg = 'מעתיק...';
      } else {
        const copy = item.makeCopy(item.getName(), dest);
        job.url = copy.getUrl();
        job.done = 1;
        job.status = 'done';
        job.msg = 'הועתק לדרייב שלך';
        return;
      }
    }

    // תיקייה: מעבדים משימות (כל משימה = תיקייה אחת) עד שנגמר הזמן
    let tasks = loadTasks_(job.id);
    while (tasks.length && Date.now() < deadline) {
      if (PROPS.getProperty('cancel_' + job.id)) return processJob_(job, deadline);
      const t = tasks[tasks.length - 1];
      const finished = copyFolderFiles_(job, t, deadline);
      if (!finished) break;
      tasks.pop();
      tasks = tasks.concat(createSubfolders_(job, t));
      saveTasks_(job.id, tasks);
      saveJob_(job);
    }
    saveTasks_(job.id, tasks);
    job.foldersLeft = tasks.length;

    if (!tasks.length) {
      PROPS.deleteProperty('tasks_' + job.id);
      job.status = job.failed ? 'partial' : 'done';
      job.msg = 'הועתקו ' + job.done + ' קבצים' + (job.failed ? ', ' + job.failed + ' נכשלו' : '');
    } else {
      job.msg = 'הועתקו ' + job.done + ' קבצים עד עכשיו · נשארו ' + tasks.length + ' תיקיות לעבור · ממשיך ברקע';
    }
  } catch (e) {
    job.status = 'error';
    job.msg = explain_(e);
    PROPS.deleteProperty('tasks_' + job.id);
  }
}

/** מעתיק את הקבצים של תיקייה אחת. מחזיר false אם נגמר הזמן באמצע */
function copyFolderFiles_(job, t, deadline) {
  let src, dest;
  try {
    src = getFolder_(t.s, t.rk);
    dest = DriveApp.getFolderById(t.d);
  } catch (e) {
    addError_(job, t.p, e);
    return true;
  }
  // שמות שכבר קיימים ביעד – כדי שהמשך אחרי הפסקה לא ישכפל
  const existing = {};
  const di = dest.getFiles();
  while (di.hasNext()) existing[di.next().getName()] = true;

  const files = src.getFiles();
  while (files.hasNext()) {
    if (Date.now() > deadline) return false;
    const f = files.next();
    const name = f.getName();
    if (existing[name]) continue;
    try {
      // קיצור דרך לקובץ – מעתיקים את הקובץ שהוא מצביע עליו
      const file = f.getMimeType() === MimeType.SHORTCUT ? DriveApp.getFileById(f.getTargetId()) : f;
      if (file.getMimeType() === MimeType.FOLDER) continue; // קיצור דרך לתיקייה – מדלגים (מונע לולאות)
      file.makeCopy(name, dest);
      existing[name] = true;
      job.done++;
    } catch (e) {
      existing[name] = true; // לא לנסות שוב בלולאה
      addError_(job, t.p + '/' + name, e);
    }
    job.msg = 'מעתיק... ' + job.done + ' קבצים';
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

// ---------- Drive ----------

/** מחזיר { kind: 'file'|'folder', item } לפי מזהה */
function getItem_(id, rk) {
  let f;
  try {
    f = rk ? DriveApp.getFileByIdAndResourceKey(id, rk) : DriveApp.getFileById(id);
  } catch (e) {
    return { kind: 'folder', item: getFolder_(id, rk) }; // אם גם זה נכשל – השגיאה עולה למעלה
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
    } catch (e) { /* נמחקה – ניצור מחדש */ }
  }
  const found = DriveApp.getRootFolder().getFoldersByName(DEST_NAME);
  const dest = found.hasNext() ? found.next() : DriveApp.getRootFolder().createFolder(DEST_NAME);
  PROPS.setProperty('destId', dest.getId());
  return dest;
}

// ---------- אחסון ----------

function getJobIds_() {
  return JSON.parse(PROPS.getProperty('jobIds') || '[]');
}
function loadJob_(id) {
  const s = PROPS.getProperty('job_' + id);
  return s ? JSON.parse(s) : null;
}
function saveJob_(job) {
  PROPS.setProperty('job_' + job.id, JSON.stringify(job));
}
function loadTasks_(id) {
  return JSON.parse(PROPS.getProperty('tasks_' + id) || '[]');
}
function saveTasks_(id, tasks) {
  PROPS.setProperty('tasks_' + id, JSON.stringify(tasks));
}
function hasActive_() {
  const all = PROPS.getProperties();
  if (Object.keys(all).some(function (k) { return k.indexOf('in_') === 0; })) return true;
  return getJobIds_().some(function (id) {
    const j = loadJob_(id);
    return j && (j.status === 'queued' || j.status === 'running');
  });
}

function getStatus_() {
  const all = PROPS.getProperties();
  const inbox = Object.keys(all).filter(function (k) { return k.indexOf('in_') === 0; }).sort().reverse()
    .map(function (k) {
      const l = JSON.parse(all[k]);
      return { id: k, status: 'queued', name: null, link: l.url, msg: 'ממתין בתור...', done: 0, failed: 0, errors: [] };
    });
  const jobs = getJobIds_().map(loadJob_).filter(Boolean);
  const destId = PROPS.getProperty('destId');
  return {
    jobs: inbox.concat(jobs),
    destUrl: destId ? 'https://drive.google.com/drive/folders/' + destId : null,
    email: Session.getEffectiveUser().getEmail(),
  };
}

function addError_(job, path, e) {
  job.failed++;
  if (job.errors.length < 8) job.errors.push({ p: path, m: explain_(e) });
}

// ---------- טריגר ----------

function ensureTrigger_() {
  const exists = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'continueJobs'; });
  if (!exists) ScriptApp.newTrigger('continueJobs').timeBased().everyMinutes(1).create();
}
function removeTrigger_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'continueJobs') ScriptApp.deleteTrigger(t);
  });
}

// ---------- עזרים ----------

function checkKey_(key) {
  if (!validKey_(key)) throw new Error('מפתח שגוי.');
}

function explain_(e) {
  const m = String((e && e.message) || e);
  if (/storage|quota|limit exceeded/i.test(m)) return 'אין מספיק מקום פנוי בדרייב, או שנגמרה המכסה היומית של Google.';
  if (/copy|download/i.test(m) && /not|disabled|restricted|forbidden/i.test(m)) return 'בעל הקובץ חסם העתקה של הקובץ הזה.';
  if (/not found|no item|access denied|permission|unexpected error while getting/i.test(m)) return 'הקובץ לא נמצא, או שאין לך הרשאת צפייה בו.';
  return 'שגיאה: ' + m;
}

/** שולף מזהי קבצים/תיקיות מטקסט חופשי (אותה לוגיקה כמו בתוסף) */
function parseLinks_(text) {
  const found = {};
  const out = [];
  const str = String(text || '');
  const urls = str.match(/https?:\/\/[^\s<>"'`]+/g) || [];
  urls.forEach(function (raw) {
    const p = parseUrl_(raw.replace(/[),.;!?\]]+$/, ''));
    if (p && !found[p.id]) { found[p.id] = true; out.push(p); }
  });
  str.split(/\s+/).forEach(function (w) {
    if (/^[-\w]{25,80}$/.test(w) && !found[w]) { found[w] = true; out.push({ id: w, rk: null, url: null }); }
  });
  return out;
}

function parseUrl_(url) {
  const m = url.match(/^https?:\/\/([^\/?#]+)([^?#]*)(\?[^#]*)?/);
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
  let id = null;
  const folder = path.match(/\/folders\/([-\w]{20,})/);
  const d = path.match(/\/d\/([-\w]{20,})/);
  if (folder) id = folder[1];
  else if (d) id = d[1];
  else {
    const q = param('id');
    if (q && /^[-\w]{20,}$/.test(q)) id = q;
  }
  return id ? { id: id, rk: param('resourcekey'), url: url } : null;
}
