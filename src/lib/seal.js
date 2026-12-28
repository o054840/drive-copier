// הצפנת התוצאה שעוברת דרך היומן של GitHub (AES-GCM).
// במאגר ציבורי כל אחד יכול לקרוא את היומן – לכן התוסף יוצר מפתח חד-פעמי לכל בקשה,
// השרת מצפין איתו את התוצאה, ורק התוסף הזה יודע לפענח.

const toB64 = (bytes) => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const importKey = (key, use) => crypto.subtle.importKey('raw', fromB64(key), 'AES-GCM', false, [use]);

export function newKey() {
  return toB64(crypto.getRandomValues(new Uint8Array(32)));
}

export async function seal(data, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await importKey(key, 'encrypt'), new TextEncoder().encode(JSON.stringify(data)));
  return toB64(iv) + '.' + toB64(new Uint8Array(body));
}

export async function unseal(text, key) {
  const [iv, body] = text.split('.').map(fromB64);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await importKey(key, 'decrypt'), body);
  return JSON.parse(new TextDecoder().decode(plain));
}
