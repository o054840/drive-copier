// העתקת קישורי Google Drive לדרייב שלך – רץ בשרת של GitHub Actions.
// קורא את הקישורים מקובץ האירוע של GitHub ואת המפתחות מהסודות של המאגר.
// המאגר ציבורי, ולכן היומן והסיכום גלויים לכולם: מדפיסים רק מספרים וסיבות כלליות,
// ואת הפירוט (שמות וקישורים) שולחים לתוסף מוצפן.
// ההעתקה נעשית בשרתי Google (files.copy) – שום קובץ לא יורד, גם לא לשרת של GitHub.
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { extractDriveLinks } from '../src/lib/links.js';
import { seal } from '../src/lib/seal.js';

const API = 'https://www.googleapis.com/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';
const FIELDS = 'id,name,mimeType,resourceKey,webViewLink,shortcutDetails(targetId,targetMimeType,targetResourceKey),capabilities(canCopy)';
const PARALLEL = 6;
const PATIENCE = 60 * 60_000; // כמה זמן לחכות להגבלת קצב באמצע תיקייה, במקום לוותר על קבצים

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** הגבלה זמנית של Google – לא בעיית הרשאה, ואפשר לנסות שוב אחר כך */
export const isLimit = (e) => e?.status === 429 || /rateLimit|dailyLimit|downloadQuota/i.test(e?.reason || '');

/** details=false: בלי הטקסט המקורי של השגיאה, שעלול לכלול מזהה או שם קובץ */
export function explain(e, details = true) {
  const r = e?.reason || '';
  const s = e?.status;
  if (isLimit(e)) return 'Google הגבילה זמנית את ההעתקות. זו לא בעיית הרשאה – כדאי לנסות שוב מאוחר יותר';
  if (r === 'cannotCopyFile') return 'בעל הקובץ חסם העתקה של הקובץ הזה';
  if (/storageQuotaExceeded|quotaExceeded/i.test(r)) return 'אין מספיק מקום פנוי בדרייב שלך';
  if (s === 404) return 'הקובץ לא נמצא, או שאין לך הרשאת צפייה בו';
  if (r === 'invalid_grant') return 'המפתח (GOOGLE_REFRESH_TOKEN) פג תוקף או בוטל – צריך ליצור מפתח חדש';
  if (s === 403) return 'אין הרשאה' + (details && e.message ? ` (${e.message})` : /^[a-z]{3,50}$/i.test(r) ? ` (${r})` : '');
  return details ? 'שגיאה: ' + (e?.message || 'לא ידועה') : `שגיאה${s ? ` (קוד ${s})` : ''}`;
}

class DriveError extends Error {
  constructor(status, reason, message) { super(message || reason); this.status = status; this.reason = reason; }
}

export function createDrive({ clientId, clientSecret, refreshToken, fetchImpl = fetch, wait = sleep, now = Date.now }) {
  let limitedSince = 0;
  let token = null;
  let tokenExp = 0;

  async function getToken() {
    if (token && Date.now() < tokenExp - 60_000) return token;
    const res = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }),
    });
    const data = await res.json();
    if (!res.ok) throw new DriveError(res.status, data.error, data.error_description);
    token = data.access_token;
    tokenExp = Date.now() + (data.expires_in || 3600) * 1000;
    return token;
  }

  async function request(path, { method = 'GET', query = {}, body, rk, patient = false } = {}) {
    const url = new URL(API + path);
    for (const [k, v] of Object.entries({ supportsAllDrives: true, ...query })) if (v != null) url.searchParams.set(k, v);
    for (let attempt = 0; ; attempt++) {
      const headers = { Authorization: `Bearer ${await getToken()}` };
      if (body) headers['Content-Type'] = 'application/json';
      if (rk) headers['X-Goog-Drive-Resource-Keys'] = rk;
      const res = await fetchImpl(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
      if (res.ok) { if (patient) limitedSince = 0; return res.json(); }
      let reason = '', message = '';
      try { const err = (await res.json()).error; reason = err?.errors?.[0]?.reason || ''; message = err?.message || ''; } catch {}
      if (res.status === 401 && attempt === 0) { token = null; continue; }
      const retry = res.status === 429 || res.status >= 500 || (res.status === 403 && /rateLimit/i.test(reason));
      if (retry && patient) {
        limitedSince ||= now();
        if (now() - limitedSince < PATIENCE) { await wait(Math.min(300_000, 1000 * 2 ** attempt)); continue; }
      }
      if (retry && !patient && attempt < 6) { await wait(Math.min(32_000, 1000 * 2 ** attempt)); continue; }
      throw new DriveError(res.status, reason, message);
    }
  }

  const key = (id, k) => (k ? `${id}/${k}` : undefined);
  return {
    getFile: (id, rk) => request(`/files/${id}`, { query: { fields: FIELDS }, rk: key(id, rk) }),
    copy: (id, name, parent, rk, patient) => request(`/files/${id}/copy`, {
      method: 'POST', query: { fields: 'id,name,webViewLink' }, body: { name, parents: [parent] }, rk: key(id, rk), patient,
    }),
    mkdir: (name, parent) => request('/files', { method: 'POST', query: { fields: 'id,name,webViewLink' }, body: { name, mimeType: FOLDER, parents: [parent] } }),
    async list(folderId, rk) {
      const out = [];
      let pageToken;
      do {
        const r = await request('/files', {
          query: { q: `'${folderId}' in parents and trashed=false`, fields: `nextPageToken,files(${FIELDS})`, pageSize: 1000, includeItemsFromAllDrives: true, pageToken },
          rk: key(folderId, rk),
        });
        out.push(...(r.files || []));
        pageToken = r.nextPageToken;
      } while (pageToken);
      return out;
    },
    async findOrCreateRootFolder(name) {
      const q = `name='${name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' and mimeType='${FOLDER}' and 'root' in parents and trashed=false`;
      const r = await request('/files', { query: { q, fields: 'files(id,webViewLink)', pageSize: 1 } });
      return r.files?.[0] || this.mkdir(name, 'root');
    },
  };
}

/** מעתיק קישור אחד. מחזיר {name, ok, url, done, failed, errors, error} */
export async function copyLink(drive, link, destId) {
  const r = { name: link.url || link.id, ok: false, url: null, done: 0, failed: 0, errors: [] };
  try {
    let rk = link.resourceKey;
    let meta = await drive.getFile(link.id, rk);
    if (meta.mimeType === SHORTCUT && meta.shortcutDetails?.targetId) {
      rk = meta.shortcutDetails.targetResourceKey;
      meta = await drive.getFile(meta.shortcutDetails.targetId, rk);
    }
    r.name = meta.name;
    r.id = meta.id;
    r.mimeType = meta.mimeType;

    if (meta.mimeType !== FOLDER) {
      if (meta.capabilities?.canCopy === false) throw new DriveError(403, 'cannotCopyFile');
      const c = await drive.copy(meta.id, meta.name, destId, rk);
      r.url = c.webViewLink;
      r.id = c.id;
      r.done = 1;
      r.ok = true;
      return r;
    }

    const top = await drive.mkdir(meta.name, destId);
    r.url = top.webViewLink;
    r.id = top.id;
    r.isFolder = true;
    const tasks = [];
    const queue = [{ id: meta.id, rk, dest: top.id, path: meta.name }];
    while (queue.length) {
      const f = queue.shift();
      let kids;
      try { kids = await drive.list(f.id, f.rk); } catch (e) { r.failed++; r.errors.push(`${f.path}: ${explain(e)}`); continue; }
      for (const c of kids) {
        const path = `${f.path}/${c.name}`;
        if (c.mimeType === FOLDER) {
          try { const nf = await drive.mkdir(c.name, f.dest); queue.push({ id: c.id, rk: c.resourceKey, dest: nf.id, path }); }
          catch (e) { r.failed++; r.errors.push(`${path}: ${explain(e)}`); }
        } else if (c.mimeType === SHORTCUT) {
          const t = c.shortcutDetails;
          if (t?.targetId && t.targetMimeType !== FOLDER) tasks.push({ id: t.targetId, rk: t.targetResourceKey, name: c.name, dest: f.dest, path });
        } else {
          tasks.push({ id: c.id, rk: c.resourceKey, name: c.name, dest: f.dest, path, canCopy: c.capabilities?.canCopy });
        }
      }
    }
    let i = 0;
    const worker = async () => {
      while (i < tasks.length) {
        const t = tasks[i++];
        try {
          if (t.canCopy === false) throw new DriveError(403, 'cannotCopyFile');
          await drive.copy(t.id, t.name, t.dest, t.rk, true);
          r.done++;
        } catch (e) {
          r.failed++;
          r.errors.push(`${t.path}: ${explain(e)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, tasks.length) }, worker));
    r.ok = r.failed === 0;
  } catch (e) {
    r.error = explain(e);
    r.publicError = explain(e, false);
    r.retryLater = isLimit(e); // התוסף ינסה שוב לבד
  }
  return r;
}

/** מצב של קישור אחד, בלי שום פרט מזהה */
export function publicStatus(r) {
  if (r.error) return `✗ ${r.publicError}`;
  if (!r.isFolder) return '✓ הועתק';
  return `${r.ok ? '✓' : '⚠'} הועתקו ${r.done} קבצים${r.failed ? `, ${r.failed} נכשלו` : ''}`;
}

export function summaryMarkdown(results) {
  return [
    '## 📥 העתקה לדרייב שלי',
    '',
    '| קישור | מצב |',
    '|---|---|',
    ...results.map((r, n) => `| ${n + 1} | ${publicStatus(r)} |`),
    '',
    'הקבצים נמצאים בתיקיית היעד בדרייב שלך. שמות וקישורים לא מוצגים כאן, כי הדף הזה גלוי לכולם.',
    '',
  ].join('\n');
}

/** הקלט נקרא מקובץ האירוע ולא ממשתני סביבה, כי GitHub מדפיס את משתני הסביבה ביומן */
function readInputs(env) {
  if (!env.GITHUB_EVENT_PATH) return {};
  return JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).inputs || {};
}

export async function main(env = process.env, fetchImpl = fetch) {
  const missing = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'].filter((k) => !env[k]);
  if (missing.length) {
    console.log(`✗ חסרים סודות במאגר: ${missing.join(', ')}. מוסיפים אותם ב-Settings ← Secrets and variables ← Actions.`);
    return 1;
  }
  const inputs = readInputs(env);
  const links = extractDriveLinks(inputs.links || '');
  if (!links.length) {
    console.log('✗ לא מצאתי קישור של Google Drive בטקסט שהודבק.');
    return 1;
  }
  const drive = createDrive({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, refreshToken: env.GOOGLE_REFRESH_TOKEN, fetchImpl });
  const folderName = (inputs.folder_name || '').trim() || 'הועתק מקישורים';
  let dest;
  try {
    dest = await drive.findOrCreateRootFolder(folderName);
  } catch (e) {
    console.log(`✗ לא הצלחתי להתחבר לדרייב: ${explain(e, false)}`);
    return 1;
  }
  console.log(`נמצאו ${links.length} קישורים. מעתיק...`);
  const results = [];
  for (const link of links) {
    const r = await copyLink(drive, link, dest.id);
    results.push(r);
    console.log(`קישור ${results.length}: ${publicStatus(r)}`);
  }

  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summaryMarkdown(results));
  // שורה מוצפנת שהתוסף לכרום קורא מהיומן כדי להציג את התוצאה
  if (inputs.reply_key) console.log('RESULT_SEALED:' + await seal(results.map((r) => ({ ...r, errors: r.errors.slice(0, 30) })), inputs.reply_key));
  const bad = results.filter((r) => r.error || r.failed).length;
  console.log(`\nסיום: ${results.length - bad} הצליחו, ${bad} עם בעיות.`);
  return bad ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  // שגיאה לא צפויה: לא מדפיסים אותה כמו שהיא, כדי שלא יופיעו ביומן קישורים או שמות
  main().then((code) => process.exit(code), () => { console.log('✗ שגיאה לא צפויה בהעתקה.'); process.exit(1); });
}
