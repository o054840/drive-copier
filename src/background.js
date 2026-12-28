// רקע התוסף: תור העבודות, העתקה, הורדה, תפריט קליק ימני, קיצור מקלדת והתראות.
import { DRIVE_URL_PATTERNS, extractDriveLinks, parseDriveUrl } from './lib/links.js';
import {
  DriveError, FOLDER_MIME, SHORTCUT_MIME, copyFile, createFolder, downloadPlan, ensureFolder,
  getAbout, getFile, getMode, getToken, isConfigured, listChildren, sanitizeName, signOut,
} from './lib/drive.js';
import { getSettings } from './lib/settings.js';
import { newKey } from './lib/seal.js';
import { DEFAULT_REPO, cancelRun, deleteRun, dispatch, explainGh, findRun, getGithub, getResult, getRun, testGithub } from './lib/github.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MAX_PARALLEL_JOBS = 2; // כמה קישורים מועתקים במקביל
const FILES_PER_FOLDER = 4; // כמה קבצים במקביל בתוך תיקייה
const MAX_JOBS_KEPT = 100;
const RETRY_EVERY = 60 * 60_000; // הגבלה זמנית של Google – מנסים שוב לבד כל שעה
const MAX_AUTO_RETRIES = 24;
const ICON = chrome.runtime.getURL('icons/icon128.png');

// ---------- מצב ושמירה ----------

const state = { jobs: [] };
const ready = (async () => {
  const { jobs = [] } = await chrome.storage.local.get('jobs');
  for (const j of jobs) {
    // ריצה ב-GitHub ממשיכה לרוץ גם כשהדפדפן סגור – רק חוזרים לעקוב אחריה
    if (j.status === 'running' && j.ghRunId) continue;
    if (j.status === 'queued' && j.notBefore) continue; // ממתין לניסיון חוזר מתוזמן
    if (['queued', 'running'].includes(j.status)) {
      j.status = 'error';
      j.message = 'הפעולה נקטעה באמצע (אולי הדפדפן נסגר). לחץ "נסה שוב".';
    }
    if (j.download?.status === 'running') {
      j.download.status = 'error';
      j.download.message = 'ההורדה נקטעה.';
    }
  }
  state.jobs = jobs;
  updateBadge();
})();

// ניסיונות חוזרים מתוזמנים (גם אחרי שהדפדפן נסגר ונפתח)
const scheduleRetry = (j) => chrome.alarms.create(`retry:${j.id}`, { when: Math.max(j.notBefore, Date.now() + 1000) });
chrome.alarms.onAlarm.addListener(() => { ready.then(pump); });
ready.then(() => state.jobs.filter((j) => j.status === 'queued' && j.notBefore).forEach(scheduleRetry));

// חידוש מעקב אחרי ריצות GitHub שהיו באמצע
ready.then(async () => {
  const cfg = await getGithub();
  const pending = state.jobs.filter((j) => j.status === 'running' && j.ghRunId);
  if (!pending.length) return;
  if (!cfg) {
    pending.forEach((j) => { j.status = 'error'; j.message = 'החיבור ל-GitHub הוסר באמצע.'; });
    return save(true);
  }
  keepAlive(true);
  await Promise.all(pending.map((j) => followGithubRun(j, cfg)));
  if (!running) keepAlive(false);
});

let saveTimer = null;
function save(now = false) {
  clearTimeout(saveTimer);
  const write = () => chrome.storage.local.set({ jobs: state.jobs.slice(0, MAX_JOBS_KEPT) });
  if (now) write();
  else saveTimer = setTimeout(write, 150);
  updateBadge();
}

const findJob = (id) => state.jobs.find((j) => j.id === id);

function updateBadge() {
  const active = state.jobs.filter((j) => j.status === 'queued' || j.status === 'running').length;
  const unseenError = state.jobs.some((j) => j.status === 'error' && !j.seen);
  if (active) {
    chrome.action.setBadgeBackgroundColor({ color: '#1a73e8' });
    chrome.action.setBadgeText({ text: String(active) });
  } else if (unseenError) {
    chrome.action.setBadgeBackgroundColor({ color: '#d93025' });
    chrome.action.setBadgeText({ text: '!' });
  } else {
    chrome.action.setBadgeText({ text: '' });
  }
}

// שומר את ה-service worker ער כל עוד יש עבודה רצה
let keepAliveTimer = null;
function keepAlive(on) {
  if (on && !keepAliveTimer) keepAliveTimer = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  if (!on && keepAliveTimer) { clearInterval(keepAliveTimer); keepAliveTimer = null; }
}

// ---------- הסבר שגיאות בעברית ----------

function explain(e) {
  if (e?.gh) return explainGh(e);
  const r = e?.reason || '';
  const s = e?.status;
  if (e?.message === 'cancelled') return 'בוטל.';
  if (r === 'notConfigured') return 'התוסף עדיין לא חובר ל-Google. ראה מדריך ההקמה בהגדרות.';
  if (r === 'scriptAccess') return 'אין גישה לסקריפט. ודא שבפריסה נבחר "Who has access: Anyone", ושהכתובת נגמרת ב-/exec.';
  if (r === 'scriptKey') return 'המפתח הסודי בסקריפט לא תואם לתוסף. העתק שוב את קוד הסקריפט מההגדרות ופרוס מחדש.';
  if (r === 'scriptError') return 'הסקריפט החזיר שגיאה: ' + (e.message || '') + '. ודא שהרצת את authorize ופרסת מחדש.';
  if (r === 'authFailed' || r === 'noToken' || s === 401) return 'לא הצלחתי להתחבר לחשבון Google. פתח את התוסף ולחץ "התחברות".';
  if (r === 'cannotCopyFile') return 'בעל הקובץ חסם העתקה של הקובץ הזה.';
  if (/storageQuotaExceeded|quotaExceeded/i.test(r)) return 'אין מספיק מקום פנוי בדרייב שלך.';
  if (s === 404 || r === 'notFound') return 'הקובץ לא נמצא, או שאין לך הרשאת צפייה בו.';
  if (s === 403) return 'אין לך הרשאה לקובץ הזה' + (e.message ? ` (${e.message})` : '.');
  if (r === 'network') return 'אין חיבור לאינטרנט.';
  return 'שגיאה: ' + (e?.message || 'לא ידועה');
}

// ---------- היסטוריית העתקות (לזיהוי כפילויות) ----------

async function getCopied() {
  return (await chrome.storage.local.get('copied')).copied || {};
}
async function rememberCopy(job) {
  const copied = await getCopied();
  copied[job.sourceId] = {
    copyId: job.result.id, name: job.name, isFolder: job.isFolder,
    webViewLink: job.result.webViewLink, at: Date.now(),
  };
  const keys = Object.keys(copied);
  if (keys.length > 3000) {
    keys.sort((a, b) => copied[a].at - copied[b].at).slice(0, keys.length - 3000).forEach((k) => delete copied[k]);
  }
  await chrome.storage.local.set({ copied });
}
async function stillExists(copyId) {
  try {
    const f = await getFile(copyId, null, 'id,trashed');
    return !f.trashed;
  } catch {
    return false;
  }
}

// ---------- תיקיית היעד ----------

let destInflight = null;
function getDestFolder() {
  if (!destInflight) {
    destInflight = (async () => {
      const { folderName } = await getSettings();
      const { destFolderId, destFolderName } = await chrome.storage.local.get(['destFolderId', 'destFolderName']);
      const id = await ensureFolder(folderName, destFolderName === folderName ? destFolderId : null);
      await chrome.storage.local.set({ destFolderId: id, destFolderName: folderName });
      return id;
    })().finally(() => { destInflight = null; });
  }
  return destInflight;
}

// ---------- הוספת עבודות ----------

function newJob(link, opts = {}) {
  return {
    id: crypto.randomUUID(),
    sourceId: link.id,
    resourceKey: link.resourceKey || null,
    sourceUrl: link.url || `https://drive.google.com/open?id=${link.id}`,
    kind: link.kind || 'file',
    name: null,
    mimeType: null,
    isFolder: link.kind === 'folder',
    status: 'queued',
    message: 'ממתין בתור...',
    total: 0, done: 0, failed: 0, folders: 0,
    errors: [],
    result: null,
    download: null,
    autoDownload: !!opts.download,
    createdAt: Date.now(),
  };
}

async function addLinks(links, opts = {}) {
  await ready;
  const settings = await getSettings();
  const copied = await getCopied();
  const viaGithub = !!(await getGithub()); // בשיטת GitHub אין לתוסף גישה לדרייב לבדיקת כפילויות
  const added = [];
  for (const link of links) {
    // כבר בתור או רץ כרגע – לא מוסיפים שוב
    if (state.jobs.some((j) => j.sourceId === link.id && ['queued', 'running'].includes(j.status))) continue;

    const job = newJob(link, opts);
    const prev = copied[link.id];
    if (!opts.force && !viaGithub && settings.duplicates === 'ask' && prev && (await stillExists(prev.copyId))) {
      job.status = 'duplicate';
      job.name = prev.name;
      job.isFolder = prev.isFolder;
      job.result = { id: prev.copyId, webViewLink: prev.webViewLink };
      job.message = 'הקובץ הזה כבר הועתק בעבר.';
      job.prevAt = prev.at;
      notify(job);
    }
    state.jobs.unshift(job);
    added.push(job);
  }
  save(true);
  pump();
  return added;
}

// ---------- מריץ התור ----------

let running = 0;
function pump() {
  while (running < MAX_PARALLEL_JOBS) {
    const job = [...state.jobs].reverse().find((j) => j.status === 'queued' && !(j.notBefore > Date.now()));
    if (!job) break;
    running++;
    job.status = 'running';
    job.notBefore = null;
    keepAlive(true);
    runJob(job).finally(() => {
      running--;
      if (!running) keepAlive(false);
      pump();
    });
  }
}

function checkCancel(job) {
  if (job.cancel) throw new Error('cancelled');
}

async function runJob(job) {
  const ghCfg = await getGithub();
  if (ghCfg) return runGithubJob(job, ghCfg);
  job.message = 'מתחבר ל-Drive...';
  save();
  try {
    const settings = await getSettings();
    let srcKey = job.resourceKey;
    let meta = await getFile(job.sourceId, srcKey);

    // קיצור דרך – מעתיקים את מה שהוא מצביע עליו
    if (meta.mimeType === SHORTCUT_MIME && meta.shortcutDetails?.targetId) {
      srcKey = meta.shortcutDetails.targetResourceKey || null;
      meta = await getFile(meta.shortcutDetails.targetId, srcKey);
    }
    job.name = meta.name;
    job.mimeType = meta.mimeType;
    job.isFolder = meta.mimeType === FOLDER_MIME;
    job.size = Number(meta.size) || null;
    checkCancel(job);

    const destRoot = await getDestFolder();
    checkCancel(job);

    if (job.isFolder) {
      await copyFolderTree(job, meta, srcKey, destRoot);
    } else {
      if (meta.capabilities?.canCopy === false) throw new DriveError(403, 'cannotCopyFile');
      job.total = 1;
      job.message = 'מעתיק...';
      save();
      job.result = await copyFile(meta.id, { name: meta.name, parentId: destRoot, resourceKey: srcKey });
      job.done = 1;
    }

    job.status = job.failed ? 'partial' : 'done';
    job.message = job.isFolder
      ? `הועתקו ${job.done} קבצים` + (job.failed ? `, ${job.failed} נכשלו` : '')
      : 'הועתק לדרייב שלך';
    job.finishedAt = Date.now();
    save(true);
    await rememberCopy(job);
    notify(job);
    if (job.autoDownload || settings.autoDownload) startDownload(job.id);
  } catch (e) {
    job.status = e?.message === 'cancelled' ? 'cancelled' : 'error';
    job.message = explain(e);
    job.finishedAt = Date.now();
    save(true);
    if (job.status === 'error') notify(job);
  }
}

async function copyFolderTree(job, meta, srcKey, destRoot) {
  job.message = 'סורק את התיקייה...';
  save();
  const top = await createFolder(meta.name, destRoot);
  job.result = { id: top.id, name: top.name, webViewLink: top.webViewLink, mimeType: FOLDER_MIME };

  const tasks = [];
  const queue = [{ id: meta.id, key: srcKey, dest: top.id, path: meta.name }];
  const fail = (path, e) => {
    job.failed++;
    if (job.errors.length < 50) job.errors.push({ name: path, message: explain(e) });
  };

  // שלב 1: סריקה ויצירת מבנה התיקיות
  while (queue.length) {
    checkCancel(job);
    const f = queue.shift();
    let children;
    try {
      children = await listChildren(f.id, f.key);
    } catch (e) {
      fail(f.path, e);
      continue;
    }
    for (const c of children) {
      checkCancel(job);
      const path = `${f.path}/${c.name}`;
      if (c.mimeType === FOLDER_MIME) {
        try {
          const nf = await createFolder(c.name, f.dest);
          job.folders++;
          queue.push({ id: c.id, key: c.resourceKey, dest: nf.id, path });
        } catch (e) { fail(path, e); }
      } else if (c.mimeType === SHORTCUT_MIME) {
        // קיצורי דרך לתיקיות מדלגים (מונע לולאות); לקבצים מעתיקים את המקור
        const t = c.shortcutDetails;
        if (t?.targetId && t.targetMimeType !== FOLDER_MIME) {
          tasks.push({ id: t.targetId, key: t.targetResourceKey, name: c.name, dest: f.dest, path });
        }
      } else {
        tasks.push({ id: c.id, key: c.resourceKey, name: c.name, dest: f.dest, path, canCopy: c.capabilities?.canCopy });
      }
    }
    job.total = tasks.length;
    job.message = `סורק... נמצאו ${tasks.length} קבצים`;
    save();
  }

  // שלב 2: העתקת הקבצים במקביל
  job.total = tasks.length;
  let i = 0;
  const worker = async () => {
    while (i < tasks.length) {
      checkCancel(job);
      const t = tasks[i++];
      try {
        if (t.canCopy === false) throw new DriveError(403, 'cannotCopyFile');
        await copyFile(t.id, { name: t.name, parentId: t.dest, resourceKey: t.key });
        job.done++;
      } catch (e) {
        if (e?.message === 'cancelled') throw e;
        fail(t.path, e);
      }
      job.message = `מעתיק ${job.done + job.failed} מתוך ${job.total}`;
      save();
    }
  };
  await Promise.all(Array.from({ length: Math.min(FILES_PER_FOLDER, tasks.length) }, worker));
}

// ---------- העתקה דרך GitHub Actions ----------

async function runGithubJob(job, cfg) {
  try {
    const { folderName } = await getSettings();
    const requestId = crypto.randomUUID().slice(0, 8); // מזהה חדש בכל ניסיון, אחרת נמצא את הריצה הקודמת
    job.via = 'github';
    job.ghKey = newKey(); // התוצאה חוזרת מוצפנת, כי היומן של GitHub גלוי לכולם
    job.message = 'שולח ל-GitHub...';
    save();
    await dispatch(cfg, { links: job.sourceUrl, folderName, requestId, replyKey: job.ghKey });

    // GitHub יוצר את הריצה תוך כמה שניות – מחפשים אותה לפי המזהה
    job.message = 'ממתין שהשרת של GitHub יתחיל...';
    save();
    let run = null;
    for (let i = 0; i < 40 && !run; i++) {
      checkCancel(job);
      await sleep(i < 5 ? 2000 : 4000);
      run = await findRun(cfg, requestId);
    }
    if (!run) throw new Error('GitHub לא התחיל את הריצה. בדוק בדף Actions של המאגר.');
    job.ghRunId = run.id;
    job.ghRunUrl = run.html_url;
    save(true);
    await followGithubRun(job, cfg);
  } catch (e) {
    job.status = e?.message === 'cancelled' ? 'cancelled' : 'error';
    job.message = e?.gh || e?.reason || e?.message === 'cancelled' ? explain(e) : e.message;
    job.finishedAt = Date.now();
    save(true);
    if (job.status === 'error') notify(job);
  }
}

/** עוקב אחרי ריצה עד שהיא מסתיימת, ואז קורא את התוצאה מהיומן */
async function followGithubRun(job, cfg) {
  try {
    const started = Date.now();
    for (;;) {
      if (job.cancel) {
        await cancelRun(cfg, job.ghRunId);
        job.status = 'cancelled';
        job.message = 'בוטל (גם הריצה ב-GitHub נעצרה).';
        job.finishedAt = Date.now();
        return save(true);
      }
      const run = await getRun(cfg, job.ghRunId);
      if (run.status === 'completed') break;
      const min = Math.floor((Date.now() - started) / 60000);
      job.message = run.status === 'in_progress'
        ? `מעתיק בשרת של GitHub...${min ? ` (${min} דק')` : ''}`
        : 'בתור בשרת של GitHub...';
      save();
      await sleep(4000);
    }

    const results = await getResult(cfg, job.ghRunId, job.ghKey);
    const r = results?.[0];
    if (!r) throw new Error('הריצה ב-GitHub נכשלה לפני שהתחילה להעתיק. לחץ "פתח ב-GitHub" לפרטים.');
    // התוצאה כבר אצלנו – הריצה נמחקת מ-GitHub. כישלון אמיתי נשאר שם לבירור (בלי שמות וקישורים)
    if (r.error) job.ghOldRuns = [...(job.ghOldRuns || []), job.ghRunId];
    else {
      const ids = [...(job.ghOldRuns || []), job.ghRunId]; // גם הניסיונות הקודמים של אותו קובץ
      await Promise.all(ids.map((id) => deleteRun(cfg, id).catch(() => {})));
      job.ghOldRuns = [];
      job.ghRunUrl = null;
    }
    job.name = r.name;
    job.isFolder = !!r.isFolder;
    job.mimeType = r.mimeType || job.mimeType;
    job.done = r.done || 0;
    job.failed = r.failed || 0;
    job.total = job.done + job.failed;
    job.errors = (r.errors || []).map((s) => {
      const i = s.lastIndexOf(': ');
      return i > 0 ? { name: s.slice(0, i), message: s.slice(i + 2) } : { name: '', message: s };
    });
    if (r.error && r.retryLater && !job.cancel && (job.retries || 0) < MAX_AUTO_RETRIES) {
      job.retries = (job.retries || 0) + 1;
      job.status = 'queued';
      job.ghRunId = null;
      job.notBefore = Date.now() + RETRY_EVERY;
      const at = new Date(job.notBefore).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
      job.message = `${r.error}. אנסה שוב לבד ב-${at}`;
      scheduleRetry(job);
      return save(true);
    }
    if (r.error) {
      job.status = 'error';
      job.message = r.error;
    } else {
      job.result = { id: r.id, webViewLink: r.url, mimeType: r.mimeType };
      job.status = r.failed ? 'partial' : 'done';
      job.message = job.isFolder ? `הועתקו ${job.done} קבצים${job.failed ? `, ${job.failed} נכשלו` : ''}` : 'הועתק לדרייב שלך';
      await rememberCopy(job);
    }
  } catch (e) {
    job.status = 'error';
    job.message = e?.gh ? explain(e) : e.message;
  }
  job.finishedAt = Date.now();
  save(true);
  notify(job);
  if (job.status !== 'error' && (job.autoDownload || (await getSettings()).autoDownload)) startDownload(job.id);
}

// ---------- הורדה למחשב ----------

const dlMap = new Map(); // downloadId -> jobId

function browserDownloadUrl(id, mime = '', format = 'office') {
  const docs = {
    'application/vnd.google-apps.document': ['document', 'docx'],
    'application/vnd.google-apps.spreadsheet': ['spreadsheets', 'xlsx'],
    'application/vnd.google-apps.presentation': ['presentation', 'pptx'],
  }[mime];
  if (docs) return `https://docs.google.com/${docs[0]}/d/${id}/export?format=${format === 'pdf' ? 'pdf' : docs[1]}`;
  return `https://drive.usercontent.google.com/download?id=${id}&export=download`;
}

async function startDownload(jobId) {
  await ready;
  const job = findJob(jobId);
  if (!job?.result?.id) return;
  const { exportFormat } = await getSettings();

  // בשיטת GitHub לתוסף אין גישה לדרייב – פותחים את קישור ההורדה של Google בלשונית (משתמש בחיבור של הדפדפן)
  if (job.via === 'github') {
    if (job.isFolder) {
      job.download = { status: 'error', message: 'בשיטת GitHub אי אפשר להוריד תיקייה שלמה מהתוסף. פתח אותה בדרייב ובחר "הורדה".' };
    } else {
      chrome.tabs.create({ url: browserDownloadUrl(job.result.id, job.mimeType, exportFormat), active: false });
      job.download = { status: 'done', message: 'ההורדה התחילה (בלשונית חדשה)' };
    }
    return save(true);
  }

  job.download = { status: 'running', done: 0, total: 0, failed: 0, skipped: 0, message: 'מכין הורדה...' };
  save();

  try {
    const token = await getToken(true);
    const items = []; // {file, dir}
    if (job.isFolder) {
      const root = sanitizeName(job.name || job.result.name);
      const queue = [{ id: job.result.id, dir: root }];
      while (queue.length) {
        const f = queue.shift();
        for (const c of await listChildren(f.id)) {
          if (c.mimeType === FOLDER_MIME) queue.push({ id: c.id, dir: `${f.dir}/${sanitizeName(c.name)}` });
          else items.push({ file: c, dir: f.dir });
        }
      }
    } else {
      const file = await getFile(job.result.id, null, 'id,name,mimeType');
      items.push({ file, dir: '' });
    }

    const plans = items
      .map(({ file, dir }) => ({ plan: downloadPlan(file, exportFormat), dir }))
      .filter((p) => (p.plan ? true : (job.download.skipped++, false)));
    job.download.total = plans.length;
    job.download.message = plans.length ? `מוריד 0 מתוך ${plans.length}` : 'אין קבצים שאפשר להוריד (למשל טפסים).';
    if (!plans.length) job.download.status = 'done';
    save();

    for (const { plan, dir } of plans) {
      const downloadId = await chrome.downloads.download({
        url: plan.url,
        filename: dir ? `${dir}/${plan.filename}` : plan.filename,
        headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
        conflictAction: 'uniquify',
        saveAs: false,
      });
      dlMap.set(downloadId, jobId);
    }
    await chrome.storage.session.set({ dlMap: [...dlMap] });
  } catch (e) {
    job.download.status = 'error';
    job.download.message = explain(e);
    save(true);
  }
}

chrome.downloads.onChanged.addListener(async (delta) => {
  await ready;
  if (!dlMap.size) {
    const { dlMap: saved = [] } = await chrome.storage.session.get('dlMap');
    saved.forEach(([k, v]) => dlMap.set(k, v));
  }
  const jobId = dlMap.get(delta.id);
  const state_ = delta.state?.current;
  if (!jobId || !state_ || state_ === 'in_progress') return;
  const job = findJob(jobId);
  dlMap.delete(delta.id);
  chrome.storage.session.set({ dlMap: [...dlMap] });
  if (!job?.download) return;
  const d = job.download;
  if (state_ === 'complete') d.done++;
  else d.failed++;
  d.message = `מוריד ${d.done + d.failed} מתוך ${d.total}`;
  if (d.done + d.failed >= d.total) {
    d.status = d.failed ? 'partial' : 'done';
    d.message = d.failed
      ? `ירדו ${d.done}, ${d.failed} נכשלו (קבצי Google גדולים מאוד לא ניתנים לייצוא – הורד אותם מהדרייב)`
      : d.total === 1 ? 'הורד למחשב' : `ירדו ${d.done} קבצים`;
  }
  save();
});

// ---------- התראות ----------

async function notify(job) {
  const { notifications } = await getSettings();
  if (!notifications) return;
  const name = job.name || 'הקובץ';
  let title, message, buttons;
  if (job.status === 'done' || job.status === 'partial') {
    title = job.status === 'done' ? '✓ הועתק לדרייב שלך' : '⚠ הועתק חלקית';
    message = `${name}\n${job.message}`;
    buttons = [{ title: 'פתח בדרייב' }, { title: 'הורד למחשב' }];
  } else if (job.status === 'duplicate') {
    title = 'כבר הועתק בעבר';
    message = name;
    buttons = [{ title: 'פתח את העותק הקיים' }, { title: 'העתק בכל זאת' }];
  } else if (job.status === 'error') {
    title = '✗ ההעתקה נכשלה';
    message = `${job.name ? name + '\n' : ''}${job.message}`;
    buttons = [{ title: 'נסה שוב' }];
  } else return;
  chrome.notifications.clear(job.id);
  chrome.notifications.create(job.id, { type: 'basic', iconUrl: ICON, title, message, buttons, priority: 1 });
}

chrome.notifications.onButtonClicked.addListener(async (nid, idx) => {
  await ready;
  const job = findJob(nid);
  chrome.notifications.clear(nid);
  if (!job) return;
  if (job.status === 'error') return retryJob(job.id);
  if (job.status === 'duplicate') return idx === 0 ? openJob(job) : forceJob(job.id);
  if (idx === 0) openJob(job);
  else startDownload(job.id);
});
chrome.notifications.onClicked.addListener(async (nid) => {
  await ready;
  const job = findJob(nid);
  chrome.notifications.clear(nid);
  if (job?.result) openJob(job);
});

function openJob(job) {
  const id = job.result?.id;
  if (!id) return;
  const url = job.result.webViewLink ||
    (job.isFolder ? `https://drive.google.com/drive/folders/${id}` : `https://drive.google.com/file/d/${id}/view`);
  chrome.tabs.create({ url });
}

// ---------- פעולות על עבודה ----------

function resetJob(job) {
  Object.assign(job, {
    status: 'queued', message: 'ממתין בתור...', total: 0, done: 0, failed: 0, folders: 0,
    errors: [], result: null, download: null, cancel: false, seen: false, notBefore: null, retries: 0, createdAt: Date.now(),
  });
}
function retryJob(id) {
  const job = findJob(id);
  if (!job) return;
  resetJob(job);
  save(true);
  pump();
}
function forceJob(id) {
  retryJob(id);
}

// ---------- תפריט קליק ימני ----------
// מוסיף שורה אחת לתפריט הרגיל של Chrome, ורק על קישורי Drive.
// אתרים עם תפריט משלהם (Google Chat, Docs וכו') לא מושפעים בכלל.

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'copy-link',
      title: 'העתק לדרייב שלי',
      contexts: ['link'],
      targetUrlPatterns: DRIVE_URL_PATTERNS,
    });
    chrome.contextMenus.create({
      id: 'copy-page',
      title: 'העתק את הדף הזה לדרייב שלי',
      contexts: ['page'],
      documentUrlPatterns: ['*://drive.google.com/*', '*://docs.google.com/*'],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const url = info.menuItemId === 'copy-link' ? info.linkUrl : info.pageUrl || tab?.url;
  handleUrl(url);
});

async function handleUrl(url) {
  const link = parseDriveUrl(url);
  if (!link) {
    chrome.notifications.create({
      type: 'basic', iconUrl: ICON, title: 'לא זוהה קישור של Drive',
      message: 'הקישור הזה לא מוביל לקובץ או לתיקייה ב-Google Drive.',
    });
    return;
  }
  await addLinks([link]);
}

// ---------- קיצור מקלדת: מעתיק את הקישור שמתחת לעכבר ----------
// פתרון לאתרים שהקליק הימני בהם תפוס (כמו Google Chat): מצביעים על הקישור ולוחצים Alt+Shift+D.

function probeLink() {
  const sel = String(getSelection() || '').trim();
  if (sel && /drive\.google\.com|docs\.google\.com/.test(sel)) return { text: sel };
  const hovered = [...document.querySelectorAll(':hover')].pop();
  const a = hovered?.closest?.('a[href]');
  if (a) return { text: a.href };
  return null;
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'copy-hovered' || !tab?.id) return;
  let text = null;
  try {
    const results = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: probeLink });
    const hits = results.map((r) => r.result).filter(Boolean);
    // מעדיפים קישור Drive אמיתי מבין כל המסגרות
    text = (hits.find((h) => extractDriveLinks(h.text).length) || hits[0])?.text || null;
  } catch { /* דף מוגן (כמו chrome://) */ }

  const links = extractDriveLinks(text || '');
  if (!links.length && tab.url) {
    const p = parseDriveUrl(tab.url);
    if (p) links.push(p);
  }
  if (!links.length) {
    chrome.notifications.create({
      type: 'basic', iconUrl: ICON, title: 'לא נמצא קישור של Drive',
      message: 'הצבע עם העכבר על קישור של Drive (או סמן אותו) ולחץ שוב Alt+Shift+D.',
    });
    return;
  }
  await addLinks(links);
  chrome.action.setBadgeText({ text: '+' });
  setTimeout(updateBadge, 800);
});

// ---------- הודעות מחלון התוסף ----------

const handlers = {
  async status() {
    const gh = await getGithub();
    if (gh) return { configured: true, mode: 'github', ghRepo: gh.repo, user: null, extensionId: chrome.runtime.id };
    const configured = await isConfigured();
    const mode = await getMode();
    let user = null;
    let authError = null;
    if (configured) {
      try { user = (await getAbout()).user; } catch (e) { authError = explain(e); }
    }
    return { configured, mode, user, authError, extensionId: chrome.runtime.id };
  },
  // שמירת חיבור GitHub ובדיקה מיידית
  async setGithub({ repo, token }) {
    repo = (repo || '').trim() || DEFAULT_REPO;
    token = (token || '').trim();
    if (!token) {
      await chrome.storage.local.remove(['ghToken', 'ghRepo']);
      return {};
    }
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return { error: 'שם המאגר צריך להיות בצורה owner/name' };
    await testGithub({ repo, token });
    await chrome.storage.local.set({ ghRepo: repo, ghToken: token });
    return { repo };
  },
  // שמירת כתובת הסקריפט ובדיקת חיבור מיידית
  async setScript({ url }) {
    url = (url || '').trim();
    if (url && !/^https:\/\/script\.google\.com\/.+\/exec$/.test(url)) {
      return { error: 'הכתובת צריכה להתחיל ב-https://script.google.com/ ולהיגמר ב-/exec' };
    }
    if (url) await chrome.storage.local.set({ scriptUrl: url });
    else await chrome.storage.local.remove('scriptUrl');
    await signOut(); // מנקה אסימון ישן
    if (!url) return {};
    await getToken(true);
    return { user: (await getAbout()).user };
  },
  async signIn() {
    await getToken(true);
    return { user: (await getAbout()).user };
  },
  async signOut() {
    await signOut();
    return {};
  },
  async add({ text, download }) {
    const links = extractDriveLinks(text);
    if (!links.length) return { error: 'לא מצאתי קישור של Google Drive בטקסט.' };
    const added = await addLinks(links, { download });
    return { count: added.length, found: links.length };
  },
  async retry({ jobId }) { retryJob(jobId); return {}; },
  async force({ jobId }) { forceJob(jobId); return {}; },
  async cancel({ jobId }) {
    const job = findJob(jobId);
    if (job?.status === 'queued') { job.status = 'cancelled'; job.message = 'בוטל.'; save(true); }
    else if (job) job.cancel = true;
    return {};
  },
  async remove({ jobId }) {
    state.jobs = state.jobs.filter((j) => j.id !== jobId || j.status === 'running');
    save(true);
    return {};
  },
  async clearFinished() {
    state.jobs = state.jobs.filter((j) => ['queued', 'running'].includes(j.status) || j.download?.status === 'running');
    save(true);
    return {};
  },
  async download({ jobId }) { startDownload(jobId); return {}; },
  // הורדת קובץ המקור דרך הדפדפן, עם החשבון שמחובר בו – כמו לחיצה על "הורדה" בדרייב
  async downloadSource({ jobId }) {
    const j = findJob(jobId);
    if (!j) return {};
    const key = j.resourceKey ? `&resourcekey=${encodeURIComponent(j.resourceKey)}` : '';
    const { exportFormat } = await getSettings();
    const mime = j.mimeType || `application/vnd.google-apps.${j.kind}`;
    chrome.tabs.create({ url: j.isFolder || j.kind === 'folder' ? j.sourceUrl : browserDownloadUrl(j.sourceId, mime, exportFormat) + key });
    return {};
  },
  async open({ jobId }) { const j = findJob(jobId); if (j) openJob(j); return {}; },
  async openDest() {
    const id = await getDestFolder();
    chrome.tabs.create({ url: `https://drive.google.com/drive/folders/${id}` });
    return {};
  },
  async seen() {
    state.jobs.forEach((j) => { if (j.status === 'error') j.seen = true; });
    save();
    return {};
  },
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const fn = handlers[msg?.type];
  if (!fn) return false;
  ready
    .then(() => fn(msg))
    .then((r) => sendResponse({ ok: true, ...r }))
    .catch((e) => sendResponse({ ok: false, error: explain(e) }));
  return true;
});
