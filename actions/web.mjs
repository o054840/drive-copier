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

/**
 * קורא קובץ ברצף מדף ההורדה, ומחזיר אותו בחלקים לפי בקשה.
 * הורדה אחת רציפה לכל הקובץ; אם החיבור נופל – ממשיכים מאותה נקודה.
 */
export function webReader(id, { rk, fetchImpl = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let stream = null;
  let pos = 0;
  let rest = null; // מה שהגיע ועוד לא נמסר

  async function open(from) {
    await close();
    const w = await openWeb(id, { rk, from, fetchImpl });
    if (w.kind !== 'file') throw Object.assign(new Error(w.kind), { webKind: w.kind });
    stream = w.res.body.getReader();
    pos = w.res.status === 206 ? from : 0; // אם השרת התעלם מהבקשה להמשיך – מדלגים על מה שכבר יש
  }
  async function close() {
    const s = stream;
    stream = null;
    rest = null;
    await s?.cancel().catch(() => {});
  }

  return {
    close,
    async read(from, to) {
      const out = new Uint8Array(to - from + 1);
      let have = 0;
      for (let fails = 0; have < out.length;) {
        try {
          if (!stream || pos > from + have) await open(from + have);
          if (!rest) {
            const { done, value } = await stream.read();
            if (done) throw new Error('ended');
            rest = value;
          }
          const skip = Math.min(rest.length, from + have - pos);
          const take = Math.min(rest.length - skip, out.length - have);
          out.set(rest.subarray(skip, skip + take), have);
          have += take;
          pos += skip + take;
          rest = skip + take < rest.length ? rest.subarray(skip + take) : null;
          if (take) fails = 0;
        } catch (e) {
          await close();
          if (['quota', 'login'].includes(e.webKind) || ++fails > 5) throw e;
          await wait(1000 * 2 ** fails);
        }
      }
      return out;
    },
  };
}
