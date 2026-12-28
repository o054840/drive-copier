// המפתח הסודי שמשותף לתוסף ולסקריפט ב-Apps Script.
// הוא לא כתוב בקוד: כל התקנה יוצרת מפתח משלה, והוא נשמר רק בתוך התוסף.
// הכפתור "העתק את קוד הסקריפט" בהגדרות מכניס אותו לבד לקוד שמועתק.
// אפשר לקבוע מפתח קיים בקובץ המקומי src/lib/local-key.json (הקובץ לא עולה ל-GitHub).

export const KEY_PLACEHOLDER = 'PASTE_YOUR_SECRET_KEY';

export async function getScriptKey() {
  const { scriptKey } = await chrome.storage.local.get('scriptKey');
  if (scriptKey) return scriptKey;
  let key = '';
  try { key = (await (await fetch(chrome.runtime.getURL('src/lib/local-key.json'))).json()).scriptKey || ''; } catch { /* אין קובץ מקומי */ }
  if (!key) key = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
  await chrome.storage.local.set({ scriptKey: key });
  return key;
}
