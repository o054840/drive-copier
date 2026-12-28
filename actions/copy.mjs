// העתקת קישורי Google Drive לדרייב שלך – רץ בשרת של GitHub Actions.
// קורא את הקישורים מקובץ האירוע של GitHub ואת המפתחות מהסודות של המאגר.
// המאגר ציבורי, ולכן היומן והסיכום גלויים לכולם: מדפיסים רק מספרים וסיבות כלליות,
// ואת הפירוט (שמות וקישורים) שולחים לתוסף מוצפן.
// ההעתקה נעשית בשרתי Google (files.copy). רק אם Google מגבילה העתקות, הקובץ עובר דרך
// הזיכרון של השרת (הורדה והעלאה במקביל) – הוא לא נשמר בו ולא במאגר.
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { extractDriveLinks } from '../src/lib/links.js';
import { seal } from '../src/lib/seal.js';
import { openWeb, webReader } from './web.mjs';
import { createHash } from 'node:crypto';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const CHUNK = 32 * 1024 * 1024; // גודל חלק בהעברה (חייב להיות כפולה של 256KB)
const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';
const FIELDS = 'id,name,mimeType,size,md5Checksum,resourceKey,webViewLink,shortcutDetails(targetId,targetMimeType,targetResourceKey),capabilities(canCopy,canDownload)';
const PARALLEL = 6;
// מסמכי Google אי אפשר להוריד כמו שהם: מייצאים לקובץ Office, ו-Google הופכת אותו בחזרה למסמך
const OFFICE = 'application/vnd.openxmlformats-officedocument.';
const EXPORT = {
  'application/vnd.google-apps.document': OFFICE + 'wordprocessingml.document',
  'application/vnd.google-apps.spreadsheet': OFFICE + 'spreadsheetml.sheet',
  'application/vnd.google-apps.presentation': OFFICE + 'presentationml.presentation',
};
const PATIENCE = 60 * 60_000; // כמה זמן לחכות להגבלת קצב באמצע תיקייה, במקום לוותר על קבצים

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** הגבלה זמנית של Google – לא בעיית הרשאה, ואפשר לנסות שוב אחר כך */
export const isLimit = (e) => e?.status === 429 || /rateLimit|dailyLimit|downloadQuota/i.test(e?.reason || '');

/** details=false: בלי הטקסט המקורי של השגיאה, שעלול לכלול מזהה או שם קובץ */
export function explain(e, details = true) {
  const r = e?.reason || '';
  const s = e?.status;
  if (r === 'downloadQuotaExceeded') {
    const why = { login: 'והוא לא פתוח לכל מי שיש לו את הקישור, אז אפשר להוריד אותו רק מהדפדפן שלך', quota: 'וגם דף ההורדה הרגיל אומר שהמכסה נגמרה' }[e.webKind] || 'וגם דרך דף ההורדה הרגיל לא הצלחתי';
    return `הקובץ הזה הורד יותר מדי פעמים ו-Google חסמה זמנית את ההעתקה, ${why}. בדרך כלל זה משתחרר תוך 24 שעות [${r}]`;
  }
  if (isLimit(e)) return `Google הגבילה זמנית את ההעתקה${e.detail ? `, ${e.detail}` : ''} [${r || s}]`;
  if (r === 'otherAccountDoc') return 'סוג הקובץ הזה פתוח רק לחשבון הנוסף, ואי אפשר להעביר אותו ישירות. שתף אותו עם החשבון הראשי ונסה שוב';
  if (r === 'exportSizeLimitExceeded') return 'מסמך Google גדול מדי להעברה מהחשבון הנוסף. שתף אותו עם החשבון הראשי ונסה שוב';
  if (r === 'cannotCopyFile') return 'בעל הקובץ חסם העתקה של הקובץ הזה';
  if (/storageQuotaExceeded|quotaExceeded/i.test(r)) return 'אין מספיק מקום פנוי בדרייב שלך';
  if (r === 'badDownload' || r === 'badChecksum' || r === 'uploadFailed') return 'ההעברה נקטעה באמצע – כדאי לנסות שוב';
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
  let copyBlockedUntil = 0;
  const key = (id, k) => (k ? `${id}/${k}` : undefined);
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

  /** בקשה אחת עם ניסיונות חוזרים. מחזירה את התשובה הגולמית */
  async function send(url, { method = 'GET', headers = {}, body, rk, patient = false, tries = 6 } = {}) {
    for (let attempt = 0; ; attempt++) {
      const h = { ...headers, Authorization: `Bearer ${await getToken()}` };
      if (rk) h['X-Goog-Drive-Resource-Keys'] = rk;
      const res = await fetchImpl(url, { method, headers: h, body });
      if (res.ok) { if (patient) limitedSince = 0; return res; }
      let reason = '', message = '';
      try { const err = (await res.json()).error; reason = err?.errors?.[0]?.reason || ''; message = err?.message || ''; } catch {}
      if (res.status === 401 && attempt === 0) { token = null; continue; }
      const retry = res.status === 429 || res.status >= 500 || (res.status === 403 && /rateLimit/i.test(reason));
      if (retry && patient) {
        limitedSince ||= now();
        if (now() - limitedSince < PATIENCE) { await wait(Math.min(300_000, 1000 * 2 ** attempt)); continue; }
      }
      if (retry && !patient && attempt < tries) { await wait(Math.min(32_000, 1000 * 2 ** attempt)); continue; }
      throw new DriveError(res.status, reason, message);
    }
  }

  const withQuery = (base, query) => {
    const url = new URL(base);
    for (const [k, v] of Object.entries({ supportsAllDrives: true, ...query })) if (v != null) url.searchParams.set(k, v);
    return url;
  };

  async function request(path, { query, body, ...opts } = {}) {
    const res = await send(withQuery(API + path, query), {
      ...opts, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    return res.json();
  }

  /** שולח חלק אחד להעלאה. אם החיבור נפל – שואל את Google כמה הגיע וממשיך משם */
  async function putPart(session, part, pos, size) {
    let headers = { 'Content-Range': size ? `bytes ${pos}-${pos + part.length - 1}/${size}` : 'bytes */0' };
    let body = part;
    for (let attempt = 0; ; attempt++) {
      let res = null;
      try { res = await fetchImpl(session, { method: 'PUT', headers, body, redirect: 'manual' }); } catch { /* נותק – בודקים מצב */ }
      if (res?.ok) return { file: await res.json() };
      if (res?.status === 308) {
        const got = res.headers.get('range');
        return { next: got ? Number(got.split('-')[1]) + 1 : 0 };
      }
      if (res && res.status < 500 && res.status !== 429) {
        let err; try { err = (await res.json()).error; } catch {}
        throw new DriveError(res.status, err?.errors?.[0]?.reason || '', err?.message || '');
      }
      if (attempt >= 6) throw new DriveError(res?.status || 0, 'uploadFailed');
      await wait(Math.min(32_000, 1000 * 2 ** attempt));
      headers = { 'Content-Range': `bytes */${size}` };
      body = undefined;
    }
  }

  const media = async (id, from, to, rk, patient, tries) => {
    try {
      const res = await send(withQuery(`${API}/files/${id}`, { alt: 'media' }), { headers: { Range: `bytes=${from}-${to}` }, rk: key(id, rk), patient, tries });
      return new Uint8Array(await res.arrayBuffer());
    } catch (e) { throw Object.assign(e, { detail: 'וגם ההורדה מוגבלת' }); }
  };

  /** דרך חלופית: מוריד ומעלה חלק אחר חלק. התוכן עובר בזיכרון בלבד ולא נשמר בשרת */
  async function transfer(f, name, parent, rk, patient, readPart = media, saveAs = f.mimeType) {
    const size = Number(f.size);
    const start = await send(withQuery(UPLOAD + '/files', { uploadType: 'resumable', fields: 'id,name,webViewLink,md5Checksum' }), {
      method: 'POST', patient,
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': f.mimeType, 'X-Upload-Content-Length': String(size) },
      body: JSON.stringify({ name, mimeType: saveAs, parents: [parent] }),
    }).catch((e) => { throw Object.assign(e, { detail: 'וגם ההעלאה לדרייב שלך מוגבלת' }); });
    const session = start.headers.get('location');
    // בכל הגבלה של Google בממשק לתוכנות (מכסה או קצב) – מורידים מדף ההורדה הרגיל, כמו בדפדפן
    let web = null;
    let webFailed = false;
    const readAny = async (from, to) => {
      let limit = null;
      if (!web) {
        // כל עוד יש דרך נוספת, לא מחכים הרבה: שני ניסיונות חוזרים ועוברים לדף ההורדה
        try { return await readPart(f.id, from, to, rk, webFailed && patient, webFailed ? 6 : 2); } catch (e) {
          if (!isLimit(e) || webFailed) throw e;
          limit = e;
          web = webReader(f.id, { rk, fetchImpl, wait });
        }
      }
      try { return await web.read(from, to); } catch (e) {
        await web.close();
        web = null;
        webFailed = true;
        // הגבלת קצב עוברת מהר, אז חוזרים לממשק לתוכנות ומחכים. מכסה שנגמרה – לא
        if (limit?.reason !== 'downloadQuotaExceeded') return readAny(from, to);
        throw Object.assign(limit, { webKind: e.webKind });
      }
    };
    let pos = 0;
    let stuck = 0;
    for (;;) {
      let part = new Uint8Array(0);
      if (size) {
        const end = Math.min(pos + CHUNK, size) - 1;
        part = await readAny(pos, end);
        if (part.length !== end - pos + 1) throw new DriveError(0, 'badDownload');
      }
      const r = await putPart(session, part, pos, size);
      if (!r.file) {
        stuck = r.next > pos ? 0 : stuck + 1;
        if (stuck > 5) throw new DriveError(0, 'uploadFailed');
        pos = r.next;
        continue;
      }
      if (f.md5Checksum && r.file.md5Checksum !== f.md5Checksum) {
        await request(`/files/${r.file.id}`, { method: 'PATCH', body: { trashed: true } }); // עותק פגום שלנו – לאשפה
        throw new DriveError(0, 'badChecksum');
      }
      await web?.close();
      return r.file;
    }
  }

  // מסמכי Google (Docs, Sheets) אי אפשר להוריד כמו שהם, ומה שבעליו חסם להורדה – לא מורידים
  const canTransfer = (f) => f.size != null && !f.mimeType.startsWith('application/vnd.google-apps.') && f.capabilities?.canDownload !== false;

  /** העתקה רגילה, ואם Google מגבילה העתקות – הורדה והעלאה */
  async function copy(f, name, parent, rk, patient = false, reader = null) {
    if (f.capabilities?.canCopy === false) throw new DriveError(403, 'cannotCopyFile');
    const other = canTransfer(f);
    // הקובץ פתוח רק לחשבון אחר שחובר: הוא מוריד, והחשבון הראשי מעלה אליו
    if (reader) {
      if (f.capabilities?.canDownload === false) throw new DriveError(403, 'cannotCopyFile');
      if (EXPORT[f.mimeType]) {
        const bytes = await reader.exportDoc(f.id, EXPORT[f.mimeType], rk);
        const part = async (_id, from, to) => bytes.subarray(from, to + 1);
        return { ...(await transfer({ id: f.id, size: bytes.length, mimeType: EXPORT[f.mimeType] }, name, parent, rk, patient, part, f.mimeType)), otherAccount: true };
      }
      if (!other) throw new DriveError(403, 'otherAccountDoc');
      return { ...(await transfer(f, name, parent, rk, patient, reader.media)), otherAccount: true };
    }
    if (!other || now() >= copyBlockedUntil) {
      try {
        return await request(`/files/${f.id}/copy`, {
          method: 'POST', query: { fields: 'id,name,webViewLink' }, body: { name, parents: [parent] }, rk: key(f.id, rk),
          patient: patient && !other, tries: other ? 2 : 6,
        });
      } catch (e) {
        if (!isLimit(e)) throw e;
        if (!other) {
          const why = f.capabilities?.canDownload === false ? 'ובעל הקובץ חסם הורדה' : 'ואת סוג הקובץ הזה אי אפשר להוריד ולהעלות';
          throw Object.assign(e, { detail: why });
        }
        copyBlockedUntil = now() + 10 * 60_000; // שאר הקבצים עוברים ישר לדרך החלופית
      }
    }
    return { ...(await transfer(f, name, parent, rk, patient)), transferred: true };
  }

  async function findRoot(name) {
    const q = `name='${name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' and mimeType='${FOLDER}' and 'root' in parents and trashed=false`;
    return (await request('/files', { query: { q, fields: 'files(id,webViewLink)', pageSize: 1 } })).files?.[0];
  }

  return {
    getFile: (id, rk) => request(`/files/${id}`, { query: { fields: FIELDS }, rk: key(id, rk) }),
    copy,
    media,
    exportDoc: async (id, mimeType, rk) => new Uint8Array(await (await send(withQuery(`${API}/files/${id}/export`, { mimeType }), { rk: key(id, rk) })).arrayBuffer()),
    /** לפני כמה דקות הגיעו הקבצים האחרונים לתיקיית היעד (מספרים בלבד, בלי שמות) */
    async recent(folderName) {
      const root = await findRoot(folderName);
      if (!root) return [];
      const r = await request('/files', { query: { q: `'${root.id}' in parents and trashed=false`, fields: 'files(createdTime)', orderBy: 'createdTime desc', pageSize: 5 } });
      return r.files.map((f) => Math.round((now() - Date.parse(f.createdTime)) / 60_000));
    },
    whoami: async () => (await request('/about', { query: { fields: 'user(permissionId)' } })).user.permissionId,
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
      return (await findRoot(name)) || this.mkdir(name, 'root');
    },
  };
}

/** מעתיק קישור אחד. מחזיר {name, ok, url, done, failed, errors, error} */
export async function copyLink(drive, link, destId, others = []) {
  let src = drive; // החשבון שקורא את המקור
  let reader = null;
  const open = async (id, rk) => {
    try {
      const f = await src.getFile(id, rk);
      if (reader || f.mimeType === FOLDER || f.capabilities?.canDownload !== false) return f;
      // לחשבון הראשי מותר רק לצפות. אם בעל הקובץ הרשה לחשבון הנוסף להוריד – משתמשים בו
      for (const o of others) {
        const g = await o.getFile(id, rk).catch(() => null);
        if (g && g.capabilities?.canDownload !== false && g.capabilities?.canCopy !== false) { src = reader = o; return g; }
      }
      return f;
    } catch (e) {
      if (reader || isLimit(e) || ![403, 404].includes(e.status)) throw e;
      for (const o of others) {
        try { const f = await o.getFile(id, rk); src = reader = o; return f; } catch { /* גם לחשבון הזה אין גישה */ }
      }
      throw e;
    }
  };
  const r = { name: link.url || link.id, ok: false, url: null, done: 0, failed: 0, errors: [] };
  try {
    let rk = link.resourceKey;
    let meta = await open(link.id, rk);
    if (meta.mimeType === SHORTCUT && meta.shortcutDetails?.targetId) {
      rk = meta.shortcutDetails.targetResourceKey;
      meta = await open(meta.shortcutDetails.targetId, rk);
    }
    r.name = meta.name;
    r.id = meta.id;
    r.mimeType = meta.mimeType;

    if (meta.mimeType !== FOLDER) {
      const c = await drive.copy(meta, meta.name, destId, rk, false, reader);
      r.transferred = c.transferred ? 1 : 0;
      r.otherAccount = !!c.otherAccount;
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
      try { kids = await src.list(f.id, f.rk); } catch (e) { r.failed++; r.errors.push(`${f.path}: ${explain(e)}`); continue; }
      for (const c of kids) {
        const path = `${f.path}/${c.name}`;
        if (c.mimeType === FOLDER) {
          try { const nf = await drive.mkdir(c.name, f.dest); queue.push({ id: c.id, rk: c.resourceKey, dest: nf.id, path }); }
          catch (e) { r.failed++; r.errors.push(`${path}: ${explain(e)}`); }
        } else if (c.mimeType === SHORTCUT) {
          const t = c.shortcutDetails;
          if (t?.targetId && t.targetMimeType !== FOLDER) tasks.push({ target: t.targetId, rk: t.targetResourceKey, name: c.name, dest: f.dest, path });
        } else {
          tasks.push({ file: c, rk: c.resourceKey, name: c.name, dest: f.dest, path });
        }
      }
    }
    let i = 0;
    const worker = async () => {
      while (i < tasks.length) {
        const t = tasks[i++];
        try {
          const file = t.file || await src.getFile(t.target, t.rk); // קיצור דרך: מעתיקים את המקור
          const c = await drive.copy(file, t.name, t.dest, t.rk, true, reader);
          if (c.transferred) r.transferred = (r.transferred || 0) + 1;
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
  if (!r.isFolder && r.otherAccount) return '✓ הועתק (דרך החשבון הנוסף)';
  if (!r.isFolder) return r.transferred ? '✓ הועתק (בהורדה והעלאה, כי Google הגבילה העתקות)' : '✓ הועתק';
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
    (results.some((r) => r.done) ? 'הקבצים נמצאים בתיקיית היעד בדרייב שלך. ' : '') + 'שמות וקישורים לא מוצגים כאן, כי הדף הזה גלוי לכולם.',
    '',
  ].join('\n');
}

/** הקלט נקרא מקובץ האירוע ולא ממשתני סביבה, כי GitHub מדפיס את משתני הסביבה ביומן */
function readInputs(env) {
  if (!env.GITHUB_EVENT_PATH) return {};
  return JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).inputs || {};
}

/** בדיקת חיבור: מריצים עם המילה "בדיקה" במקום קישור. לא מעתיק כלום ולא מציג פרטי חשבון */
async function checkAccounts(env, fetchImpl, folderName) {
  const seen = new Set();
  let bad = 0;
  for (const [name, refreshToken] of [['החשבון הראשי', env.GOOGLE_REFRESH_TOKEN], ['חשבון נוסף 2', env.GOOGLE_REFRESH_TOKEN_2], ['חשבון נוסף 3', env.GOOGLE_REFRESH_TOKEN_3]]) {
    if (!refreshToken) { console.log(`${name}: לא חובר`); continue; }
    try {
      const drive = createDrive({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, refreshToken, fetchImpl });
      const id = await drive.whoami();
      if (seen.has(id)) { bad++; console.log(`${name}: ✗ זה אותו חשבון שכבר חובר`); } else console.log(`${name}: ✓ מחובר ועובד`);
      if (!seen.size) console.log(`הקבצים האחרונים בתיקיית היעד הגיעו לפני (דקות): ${await drive.recent(folderName).then((m) => m.join(', ') || 'אין', () => 'לא ידוע')}`);
      seen.add(id);
    } catch (e) { bad++; console.log(`${name}: ✗ ${explain(e, false)}`); }
  }
  return bad ? 1 : 0;
}

/** בדיקת קישורים: "בדיקה <קישור>". בודק אילו דרכי הורדה פתוחות, בלי להעתיק ובלי להציג פרטים */
async function checkLinks(env, links, fetchImpl, full) {
  const drive = createDrive({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, refreshToken: env.GOOGLE_REFRESH_TOKEN, fetchImpl });
  let n = 0;
  for (const link of links) {
    n++;
    let f = null;
    try {
      f = await drive.getFile(link.id, link.resourceKey);
      console.log(`קישור ${n}: ✓ יש גישה | העתקה מותרת: ${f.capabilities?.canCopy} | הורדה מותרת: ${f.capabilities?.canDownload} | ${f.size ? Math.ceil(f.size / 1048576) + 'MB' : 'בלי גודל'}`);
    } catch (e) { console.log(`קישור ${n}: ✗ ${explain(e, false)}`); }
    for (const [i, t] of [env.GOOGLE_REFRESH_TOKEN_2, env.GOOGLE_REFRESH_TOKEN_3].entries()) {
      if (!t) continue;
      const o = createDrive({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, refreshToken: t, fetchImpl });
      try {
        const g = await o.getFile(link.id, link.resourceKey);
        const got = EXPORT[g.mimeType] ? await o.exportDoc(link.id, EXPORT[g.mimeType], link.resourceKey) : g.size ? await o.media(link.id, 0, 1023, link.resourceKey) : [];
        console.log(`קישור ${n}: חשבון נוסף ${i + 2}: ✓ יש גישה${got.length ? ' והקובץ יורד' : ''}`);
      } catch (e) { console.log(`קישור ${n}: חשבון נוסף ${i + 2}: ✗ ${e.reason || e.status}`); }
    }
    try {
      const part = await drive.media(link.id, 0, full ? Math.min(CHUNK, Number(f?.size) || 1024) - 1 : 1023, link.resourceKey);
      console.log(`קישור ${n}: הורדה דרך הממשק לתוכנות: ✓ (${part.length})`);
    } catch (e) { console.log(`קישור ${n}: הורדה דרך הממשק לתוכנות: ✗ ${e.reason || e.status}`); }
    const w = await openWeb(link.id, { rk: link.resourceKey, fetchImpl });
    await w.res?.body?.cancel();
    console.log(`קישור ${n}: הורדה דרך דף הדפדפן: ${w.kind === 'file' ? '✓' : '✗'} ${w.kind} (${w.status})`);
    if (full && w.kind === 'file' && f?.md5Checksum) {
      const size = Number(f.size);
      const web = webReader(link.id, { rk: link.resourceKey, fetchImpl });
      const hash = createHash('md5');
      const t = Date.now();
      try {
        for (let p = 0; p < size; p += CHUNK) hash.update(await web.read(p, Math.min(p + CHUNK, size) - 1));
        const same = hash.digest('hex') === f.md5Checksum;
        console.log(`קישור ${n}: הורדה מלאה דרך דף הדפדפן: ${same ? '✓ זהה למקור' : '✗ לא זהה למקור'} (${Math.round((Date.now() - t) / 1000)} שניות)`);
      } catch (e) { console.log(`קישור ${n}: הורדה מלאה דרך דף הדפדפן: ✗ ${e.webKind || 'נקטעה'}`); }
      await web.close();
    }
  }
  return 0;
}

export async function main(env = process.env, fetchImpl = fetch) {
  const missing = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'].filter((k) => !env[k]);
  if (missing.length) {
    console.log(`✗ חסרים סודות במאגר: ${missing.join(', ')}. מוסיפים אותם ב-Settings ← Secrets and variables ← Actions.`);
    return 1;
  }
  const inputs = readInputs(env);
  if (/^(check|בדיקה)$/i.test((inputs.links || '').trim())) return checkAccounts(env, fetchImpl, (inputs.folder_name || '').trim() || 'הועתק מקישורים');
  if (/^(check|check-full|בדיקה)\s/i.test((inputs.links || '').trim())) return checkLinks(env, extractDriveLinks(inputs.links), fetchImpl, /^check-full/i.test(inputs.links.trim()));
  const links = extractDriveLinks(inputs.links || '');
  if (!links.length) {
    console.log('✗ לא מצאתי קישור של Google Drive בטקסט שהודבק.');
    return 1;
  }
  const account = (refreshToken) => createDrive({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, refreshToken, fetchImpl });
  const drive = account(env.GOOGLE_REFRESH_TOKEN);
  // חשבונות נוספים, לקריאה בלבד: משמשים רק לקבצים שאינם פתוחים לחשבון הראשי
  const others = [env.GOOGLE_REFRESH_TOKEN_2, env.GOOGLE_REFRESH_TOKEN_3].filter(Boolean).map(account);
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
    const r = await copyLink(drive, link, dest.id, others);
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
