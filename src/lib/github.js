// חיבור התוסף ל-GitHub Actions: שולח קישור להעתקה בשרת של GitHub ועוקב אחרי הריצה.
// התוסף לא ניגש לדרייב בשיטה הזו – הוא רק לוחץ בשבילך על "Run workflow".

import { unseal } from './seal.js';

export const DEFAULT_REPO = 'o054840/drive-copier';
export const WORKFLOW = 'copy-to-drive.yml';

export class GhError extends Error {
  constructor(status, message) {
    super(message || `HTTP ${status}`);
    this.status = status;
    this.gh = true;
  }
}

/** ההגדרות השמורות, או null אם לא הוגדר טוקן */
export async function getGithub() {
  const { ghRepo, ghToken } = await chrome.storage.local.get(['ghRepo', 'ghToken']);
  return ghToken ? { repo: ghRepo || DEFAULT_REPO, token: ghToken } : null;
}

async function gh(cfg, path, { method = 'GET', body, raw = false } = {}) {
  const res = await fetch(`https://api.github.com/repos/${cfg.repo}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = '';
    try { msg = (await res.json()).message; } catch { /* אין גוף */ }
    throw new GhError(res.status, msg);
  }
  if (raw) return res.text();
  return res.status === 204 ? null : res.json();
}

export function explainGh(e) {
  if (e.status === 401) return 'הטוקן של GitHub לא תקין או שפג תוקפו. צור טוקן חדש בהגדרות.';
  if (e.status === 404) return 'לא מצאתי את המאגר או את קובץ ההעתקה, או שלטוקן אין גישה למאגר הזה.';
  if (e.status === 403) return 'לטוקן אין הרשאה מספיקה. צריך Actions: Read and write.';
  if (e.status === 422) return 'GitHub דחה את הבקשה: ' + e.message;
  return 'שגיאה מול GitHub: ' + e.message;
}

/** בדיקת חיבור: שהמאגר וה-workflow קיימים ושהטוקן עובד */
export function testGithub(cfg) {
  return gh(cfg, `/actions/workflows/${WORKFLOW}`);
}

export function dispatch(cfg, { links, folderName, requestId, replyKey }) {
  return gh(cfg, `/actions/workflows/${WORKFLOW}/dispatches`, {
    method: 'POST',
    body: { ref: 'main', inputs: { links, folder_name: folderName, request_id: requestId, reply_key: replyKey } },
  });
}

/** מחפש את הריצה שנוצרה מהבקשה הזו (לפי המזהה שבשם הריצה) */
export async function findRun(cfg, requestId) {
  const r = await gh(cfg, `/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=30`);
  return (r.workflow_runs || []).find((run) => (run.display_title || run.name || '').includes(`[${requestId}]`)) || null;
}

export function getRun(cfg, runId) {
  return gh(cfg, `/actions/runs/${runId}`);
}

/** קורא את היומן של הריצה, שולף ממנו את שורת התוצאה ומפענח אותה */
export async function getResult(cfg, runId, replyKey) {
  const jobs = await gh(cfg, `/actions/runs/${runId}/jobs`);
  const job = jobs.jobs?.[0];
  if (!job) return null;
  const log = await gh(cfg, `/actions/jobs/${job.id}/logs`, { raw: true });
  return parseResult(log, replyKey);
}

export async function parseResult(log, replyKey) {
  const lines = String(log || '').split('\n').filter((l) => l.includes('RESULT_SEALED:'));
  if (!lines.length || !replyKey) return null;
  try {
    return await unseal(lines[lines.length - 1].split('RESULT_SEALED:')[1].trim(), replyKey);
  } catch {
    return null;
  }
}

/** מוחק את הריצה ואת היומן שלה. צריך את אותה הרשאה שכבר יש לטוקן (Actions: Read and write) */
export function deleteRun(cfg, runId) {
  return gh(cfg, `/actions/runs/${runId}`, { method: 'DELETE' });
}

export function cancelRun(cfg, runId) {
  return gh(cfg, `/actions/runs/${runId}/cancel`, { method: 'POST' }).catch(() => {});
}
