// עבודה מול Google Drive API v3. כל ההעתקות נעשות בשרתי Google:
// שום קובץ לא עובר דרך המחשב, אלא אם מבקשים במפורש "הורד".

import { getScriptKey } from './script-key.js';

const API = 'https://www.googleapis.com/drive/v3';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';

const FILE_FIELDS =
  'id,name,mimeType,size,resourceKey,trashed,webViewLink,shortcutDetails(targetId,targetMimeType,targetResourceKey),capabilities(canCopy,canDownload)';

export class DriveError extends Error {
  constructor(status, reason, message) {
    super(message || reason || `HTTP ${status}`);
    this.status = status;
    this.reason = reason;
  }
}

// ---------- שתי דרכי חיבור ----------
// 1. Apps Script: אם הוגדרה כתובת סקריפט – מקבלים ממנו אסימון (לא צריך Google Cloud).
// 2. ישיר: chrome.identity עם ה-Client ID שב-manifest.json.

async function getScriptUrl() {
  return (await chrome.storage.local.get('scriptUrl')).scriptUrl || '';
}

function hasClientId() {
  const id = chrome.runtime.getManifest().oauth2?.client_id || '';
  return !!id && !id.startsWith('PASTE_');
}

/** איזו שיטה פעילה: 'script' | 'direct' | null */
export async function getMode() {
  if (await getScriptUrl()) return 'script';
  return hasClientId() ? 'direct' : null;
}

export async function isConfigured() {
  return !!(await getMode());
}

let scriptToken = null; // { token, exp, email }

async function getScriptToken(url) {
  if (scriptToken && scriptToken.url === url && scriptToken.exp > Date.now() + 60000) return scriptToken.token;
  const key = await getScriptKey();
  let res, data;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ key, action: 'token' }),
    });
  } catch (e) {
    throw new DriveError(0, 'network', e.message);
  }
  const text = await res.text();
  try {
    data = JSON.parse(text);
  } catch {
    // קיבלנו דף HTML (למשל דף התחברות) – הגישה לסקריפט לא פתוחה
    throw new DriveError(401, 'scriptAccess');
  }
  if (!data.ok) throw new DriveError(401, data.error === 'badKey' ? 'scriptKey' : 'scriptError', data.error);
  scriptToken = { url, token: data.token, email: data.email, exp: Date.now() + (data.expiresIn || 3000) * 1000 };
  return data.token;
}

/** מבטל אסימון שפג (אחרי שגיאת 401) */
export async function invalidateToken(token) {
  if (scriptToken?.token === token) scriptToken = null;
  else await chrome.identity.removeCachedAuthToken({ token }).catch(() => {});
}

/** מחזיר אסימון גישה. interactive=true פותח חלון התחברות אם צריך */
export async function getToken(interactive = false) {
  const scriptUrl = await getScriptUrl();
  if (scriptUrl) return getScriptToken(scriptUrl);
  if (!hasClientId()) throw new DriveError(0, 'notConfigured');
  try {
    const res = await chrome.identity.getAuthToken({ interactive });
    const token = typeof res === 'string' ? res : res?.token;
    if (!token) throw new DriveError(401, 'noToken');
    return token;
  } catch (e) {
    if (e instanceof DriveError) throw e;
    throw new DriveError(401, 'authFailed', e?.message);
  }
}

export async function signOut() {
  scriptToken = null;
  if (await getScriptUrl()) return;
  try {
    const token = await getToken(false);
    await chrome.identity.removeCachedAuthToken({ token });
    await fetch(`https://oauth2.googleapis.com/revoke?token=${token}`, { method: 'POST' }).catch(() => {});
  } catch { /* כבר מנותק */ }
  await chrome.identity.clearAllCachedAuthTokens?.();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** בקשה כללית, עם ניסיונות חוזרים על עומס ורענון אסימון שפג */
export async function request(path, { method = 'GET', query = {}, body, resourceKeys, interactive = true } = {}) {
  const url = new URL(API + path);
  for (const [k, v] of Object.entries({ supportsAllDrives: true, ...query })) {
    if (v !== undefined && v !== null) url.searchParams.set(k, v);
  }
  let token = await getToken(interactive);
  let refreshed = false;

  for (let attempt = 0; ; attempt++) {
    const headers = { Authorization: `Bearer ${token}` };
    if (body) headers['Content-Type'] = 'application/json';
    if (resourceKeys?.length) headers['X-Goog-Drive-Resource-Keys'] = resourceKeys.join(',');

    let res;
    try {
      res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    } catch (e) {
      if (attempt < 4) { await sleep(1000 * 2 ** attempt); continue; }
      throw new DriveError(0, 'network', e.message);
    }
    if (res.ok) return res.status === 204 ? null : res.json();

    let reason = '';
    let message = '';
    try {
      const err = (await res.json()).error;
      reason = err?.errors?.[0]?.reason || err?.status || '';
      message = err?.message || '';
    } catch { /* אין גוף */ }

    if (res.status === 401 && !refreshed) {
      await invalidateToken(token);
      token = await getToken(interactive);
      refreshed = true;
      continue;
    }
    const retryable =
      res.status === 429 || res.status >= 500 ||
      (res.status === 403 && /rateLimit|userRateLimit/i.test(reason));
    if (retryable && attempt < 6) {
      await sleep(Math.min(32000, 1000 * 2 ** attempt) + Math.random() * 500);
      continue;
    }
    throw new DriveError(res.status, reason, message);
  }
}

const rk = (id, key) => (key ? [`${id}/${key}`] : undefined);

export function getAbout() {
  return request('/about', { query: { fields: 'user(displayName,emailAddress,photoLink),storageQuota' }, interactive: false });
}

export function getFile(id, resourceKey, fields = FILE_FIELDS) {
  return request(`/files/${id}`, { query: { fields }, resourceKeys: rk(id, resourceKey) });
}

export function copyFile(id, { name, parentId, resourceKey }) {
  return request(`/files/${id}/copy`, {
    method: 'POST',
    query: { fields: 'id,name,mimeType,size,webViewLink' },
    body: { name, parents: [parentId] },
    resourceKeys: rk(id, resourceKey),
  });
}

export function createFolder(name, parentId) {
  return request('/files', {
    method: 'POST',
    query: { fields: 'id,name,webViewLink' },
    body: { name, mimeType: FOLDER_MIME, parents: [parentId] },
  });
}

export async function listChildren(folderId, resourceKey) {
  const out = [];
  let pageToken;
  do {
    const res = await request('/files', {
      query: {
        q: `'${folderId}' in parents and trashed=false`,
        fields: `nextPageToken,files(${FILE_FIELDS})`,
        pageSize: 1000,
        includeItemsFromAllDrives: true,
        pageToken,
      },
      resourceKeys: rk(folderId, resourceKey),
    });
    out.push(...(res.files || []));
    pageToken = res.nextPageToken;
  } while (pageToken);
  return out;
}

const escapeQ = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

/** מוצא או יוצר את תיקיית היעד הקבועה בשורש הדרייב */
export async function ensureFolder(name, cachedId) {
  if (cachedId) {
    try {
      const f = await getFile(cachedId, null, 'id,trashed,mimeType,name');
      if (!f.trashed && f.mimeType === FOLDER_MIME) return f.id;
    } catch { /* נמחקה – ניצור מחדש */ }
  }
  const res = await request('/files', {
    query: {
      q: `name='${escapeQ(name)}' and mimeType='${FOLDER_MIME}' and 'root' in parents and trashed=false`,
      fields: 'files(id)',
      pageSize: 1,
    },
  });
  if (res.files?.[0]) return res.files[0].id;
  return (await createFolder(name, 'root')).id;
}

// ---------- הורדה ----------

const EXPORTS = {
  'application/vnd.google-apps.document': {
    office: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
    pdf: ['application/pdf', 'pdf'],
  },
  'application/vnd.google-apps.spreadsheet': {
    office: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
    pdf: ['application/pdf', 'pdf'],
  },
  'application/vnd.google-apps.presentation': {
    office: ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
    pdf: ['application/pdf', 'pdf'],
  },
  'application/vnd.google-apps.drawing': {
    office: ['image/png', 'png'],
    pdf: ['application/pdf', 'pdf'],
  },
};

export function sanitizeName(name) {
  const clean = String(name || 'ללא שם')
    .replace(/[\\/:*?"<>|~\u0000-\u001f]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 150);
  return clean || 'ללא שם';
}

/** מחזיר {url, filename} להורדה, או null אם לא ניתן להוריד (למשל טופס) */
export function downloadPlan(file, format = 'office') {
  const name = sanitizeName(file.name);
  if (file.mimeType?.startsWith('application/vnd.google-apps.')) {
    const ex = EXPORTS[file.mimeType]?.[format];
    if (!ex) return null;
    const filename = name.toLowerCase().endsWith('.' + ex[1]) ? name : `${name}.${ex[1]}`;
    return {
      url: `${API}/files/${file.id}/export?mimeType=${encodeURIComponent(ex[0])}`,
      filename,
    };
  }
  return { url: `${API}/files/${file.id}?alt=media&supportsAllDrives=true`, filename: name };
}
