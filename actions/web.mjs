// הורדה דרך דף ההורדה הרגיל של Google – אותו דף שהדפדפן פותח בלחיצה על "הורדה".
// עובד רק לקבצים שפתוחים לכל מי שיש לו את הקישור: השרת לא מחובר לחשבון בדפדפן,
// ולא מעבירים אליו עוגיות התחברות. אם גם הדף הזה אומר שהמכסה נגמרה – לא מתעקשים.
const PAGE = 'https://drive.usercontent.google.com/download';

const attr = (tag, name) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1]?.replace(/&amp;/g, '&');

/** kind: file (התחיל לרדת) | quota (המכסה נגמרה) | login (לא פתוח לכולם) | other */
export async function openWeb(id, { rk, from = 0, fetchImpl = fetch } = {}) {
  let url = new URL(PAGE);
  url.search = new URLSearchParams({ id, export: 'download', ...(rk ? { resourcekey: rk } : {}) });
  for (let step = 0; step < 2; step++) {
    const res = await fetchImpl(url, { headers: from ? { Range: `bytes=${from}-` } : {} });
    if (/^https:\/\/accounts\.google\.com\//.test(res.url || '')) return { kind: 'login', status: res.status };
    if (res.ok && res.headers.get('content-disposition')) return { kind: 'file', status: res.status, res };
    const html = await res.text();
    if (/quota exceeded|too many users have viewed or downloaded/i.test(html)) return { kind: 'quota', status: res.status };
    // קובץ גדול: Google מציגה דף "אי אפשר לסרוק לווירוסים" עם כפתור המשך
    const form = html.match(/<form[^>]*id="download-form"[^>]*>/)?.[0];
    if (!form || step) return { kind: res.status === 401 || res.status === 403 || res.status === 404 ? 'login' : 'other', status: res.status };
    const next = new URL(attr(form, 'action'));
    if (next.origin !== new URL(PAGE).origin) return { kind: 'other', status: res.status };
    for (const input of html.match(/<input[^>]*type="hidden"[^>]*>/g) || []) next.searchParams.set(attr(input, 'name'), attr(input, 'value') || '');
    url = next;
  }
  return { kind: 'other', status: 0 };
}
