// יוצר מפתח ציבורי לתוסף כדי שמזהה התוסף (Extension ID) יהיה קבוע תמיד,
// בכל מחשב ובכל תיקייה. בלי זה, Chrome נותן מזהה שונה לפי מיקום התיקייה,
// וההרשאה של Google (OAuth) מפסיקה לעבוד.
// הרצה: node tools/make-key.mjs   (מעדכן את manifest.json)
import { generateKeyPairSync, createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = join(root, 'manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

export function idFromKey(b64) {
  const der = Buffer.from(b64, 'base64');
  const hex = createHash('sha256').update(der).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

if (!manifest.key || process.argv.includes('--force')) {
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  manifest.key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
}
console.log('Extension ID:', idFromKey(manifest.key));
