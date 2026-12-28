// זיהוי קישורי Google Drive / Docs ושליפת מזהה הקובץ מתוכם.

const DRIVE_HOSTS = new Set([
  'drive.google.com',
  'docs.google.com',
  'drive.usercontent.google.com',
]);

const ID_RE = /^[-\w]{20,}$/;

/** מתאים לתפריט הקליק הימני: מופיע רק על קישורים כאלה */
export const DRIVE_URL_PATTERNS = [
  '*://drive.google.com/*',
  '*://docs.google.com/*',
  '*://drive.usercontent.google.com/*',
  '*://www.google.com/url*',
  '*://google.com/url*',
];

/** מפענח קישור יחיד. מחזיר {id, resourceKey, kind, url} או null */
export function parseDriveUrl(input) {
  let u;
  try {
    u = new URL(String(input).trim());
  } catch {
    return null;
  }

  // קישורים עטופים בהפניה של Google (למשל ממיילים ומצ'אט)
  if (/(^|\.)google\.com$/.test(u.hostname) && u.pathname === '/url') {
    const inner = u.searchParams.get('q') || u.searchParams.get('url');
    return inner ? parseDriveUrl(inner) : null;
  }

  if (!DRIVE_HOSTS.has(u.hostname)) return null;

  const path = u.pathname;
  let id = null;
  let kind = 'file';

  const folder = path.match(/\/folders\/([-\w]{20,})/);
  const dPath = path.match(/\/d\/([-\w]{20,})/);
  if (folder) {
    id = folder[1];
    kind = 'folder';
  } else if (dPath) {
    id = dPath[1];
    if (path.includes('/document/')) kind = 'document';
    else if (path.includes('/spreadsheets/')) kind = 'spreadsheet';
    else if (path.includes('/presentation/')) kind = 'presentation';
    else if (path.includes('/drawings/')) kind = 'drawing';
    else if (path.includes('/forms/')) kind = 'form';
  } else {
    const q = u.searchParams.get('id');
    if (q && ID_RE.test(q)) id = q;
  }
  if (!id) return null;

  return {
    id,
    resourceKey: u.searchParams.get('resourcekey') || null,
    kind,
    url: u.toString(),
  };
}

/** שולף את כל קישורי הדרייב מתוך טקסט חופשי (גם כמה שורות). ללא כפילויות. */
export function extractDriveLinks(text) {
  const found = new Map();
  const str = String(text || '');
  for (const m of str.matchAll(/https?:\/\/[^\s<>"'`]+/g)) {
    const raw = m[0].replace(/[),.;!?\]]+$/, '');
    const p = parseDriveUrl(raw);
    if (p && !found.has(p.id)) found.set(p.id, p);
  }
  // שורה שהיא רק מזהה קובץ (בלי קישור)
  for (const line of str.split(/\s+/)) {
    if (ID_RE.test(line) && line.length >= 25 && line.length <= 80 && !found.has(line)) {
      found.set(line, { id: line, resourceKey: null, kind: 'file', url: null });
    }
  }
  return [...found.values()];
}

export function isDriveUrl(url) {
  return !!parseDriveUrl(url);
}
