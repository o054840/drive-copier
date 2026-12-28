// מחבר את המאגר ב-GitHub לדרייב שלך, כמעט בלי הקלדה:
//  1. קורא את קובץ client_secret_*.json שהורד מ-Google (בתיקיית הפרויקט או בתיקייה שמעליה)
//  2. פותח את דף האישור של Google
//  3. מזהה לבד את דף "OAuth 2.0 Playground" שנפתח בדפדפן אחרי האישור (לא צריך להעתיק כלום)
//  4. שומר את שלושת המפתחות כסודות במאגר
// שום מפתח לא מוצג על המסך ולא נשמר בקובץ. היומן connect-google.log כולל רק את שלבי ההתקדמות.
// הרצה: node tools/connect-google.mjs   (בדיקה בלבד, בלי לשנות כלום: --check)
// חשבון Google נוסף, לקריאת קבצים שפתוחים רק לו: node tools/connect-google.mjs --account 2   (או 3)
import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_REPO } from '../src/lib/github.js';

const REDIRECT = 'https://developers.google.com/oauthplayground';
const SCOPE = 'https://www.googleapis.com/auth/drive';
const READ_ONLY = 'https://www.googleapis.com/auth/drive.readonly';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

class Stop extends Error {}

function say(text, forLog = text) {
  console.log(text);
  appendFileSync(join(root, 'connect-google.log'), `${new Date().toISOString()} ${forLog.trim()}\n`);
}

export function findClient(dirs = [root, join(root, '..')]) {
  for (const dir of dirs) {
    for (const f of readdirSync(dir).filter((n) => /^client_secret.*\.json$/.test(n))) {
      const web = JSON.parse(readFileSync(join(dir, f), 'utf8')).web;
      if (web?.client_secret && web.redirect_uris?.includes(REDIRECT)) return { id: web.client_id, secret: web.client_secret };
    }
  }
  throw new Stop('לא מצאתי את קובץ client_secret של Google ליד הפרויקט.');
}

export function authUrl(id, scope = SCOPE) {
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: id, redirect_uri: REDIRECT, response_type: 'code', scope, access_type: 'offline', prompt: 'select_account consent',
  });
}

/** שולף את קוד האישור מתוך הכתובת שהועתקה */
export function codeFrom(text) {
  const m = String(text).match(/oauthplayground\/?\?\S*?\bcode=([^&\s]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

/** תיאור שגיאה ליומן, בלי שום דבר שנראה כמו מפתח */
export function describe(e) {
  return [e?.name, e?.message, e?.cause?.code, e?.cause?.message].filter(Boolean).join(' | ')
    .replace(/[\w./-]{20,}/g, '***').slice(0, 300);
}

/** בקשה ל-Google עם ניסיונות חוזרים. החיבור נסגר בכל פעם, כי סינון או פרוקסי עלולים לנתק חיבור ישן בזמן ההמתנה */
export async function call(step, url, opts = {}, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { ...opts, headers: { ...opts.headers, Connection: 'close' }, signal: AbortSignal.timeout(20_000) });
      const text = await res.text();
      try { return { ok: res.ok, status: res.status, data: JSON.parse(text) }; } catch {
        const e = new Error(`התקבל דף במקום תשובה (קוד ${res.status}, סוג ${res.headers.get('content-type')}${/netfree/i.test(text) ? ', דף של נטפרי' : ''})`);
        e.page = true;
        throw e;
      }
    } catch (e) {
      say(`  תקלה זמנית, מנסה שוב (${i})...`, `${step}: ניסיון ${i} נכשל: ${e.page ? e.message : describe(e)}`);
      if (i >= tries) throw new Stop(`אין תשובה תקינה מ-Google בשלב "${step}".`);
      await new Promise((r) => setTimeout(r, 1000 * i));
    }
  }
}

function exchange(client, code) {
  return call('קבלת המפתח', 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: client.id, client_secret: client.secret, code, redirect_uri: REDIRECT, grant_type: 'authorization_code' }),
  });
}

// סורק רק חלונות דפדפן שהכותרת שלהם היא דף האישור של Google, וגם את הלוח (אם בכל זאת העתיקו).
// מדפיס כל כתובת חדשה פעם אחת. מה שהיה פתוח לפני ההתחלה – לא נחשב.
const WATCH = `
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $A = [System.Windows.Automation.AutomationElement]
  $edits = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
  $re = 'oauthplayground/?\\?\\S*code='
  $seen = @{}
  function Get-Found {
    $t = Get-Clipboard -Raw -ErrorAction SilentlyContinue
    if ($t -match $re) { $t.Trim() }
    foreach ($w in $A::RootElement.FindAll('Children', [System.Windows.Automation.Condition]::TrueCondition)) {
      try {
        if ($w.Current.Name -notlike '*OAuth 2.0 Playground*') { continue }
        foreach ($e in $w.FindAll('Descendants', $edits)) {
          $p = $null
          if ($e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p) -and $p.Current.Value -match $re) { $p.Current.Value; break }
        }
      } catch {}
    }
  }
  Get-Found | ForEach-Object { $seen[$_] = 1 }
  [Console]::Out.WriteLine('READY')
  $end = (Get-Date).AddMinutes(15)
  while ((Get-Date) -lt $end) {
    Get-Found | ForEach-Object { if (-not $seen[$_]) { $seen[$_] = 1; [Console]::Out.WriteLine($_) } }
    Start-Sleep -Milliseconds 500
  }`;

/** פותח את url ומחזיר את התוצאה הראשונה ש-accept מקבל מתוך הקודים שזוהו */
export async function watchForCode(url, accept) {
  const ps = spawn('powershell', ['-NoProfile', '-Command', WATCH], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    for await (const line of createInterface({ input: ps.stdout })) {
      if (line === 'READY') {
        spawnSync('powershell', ['-NoProfile', '-Command', 'Start-Process $env:AUTH_URL'], { env: { ...process.env, AUTH_URL: url } });
        continue;
      }
      const code = codeFrom(line);
      const result = code && await accept(code);
      if (result) return result;
    }
  } finally {
    ps.kill();
  }
  throw new Stop('עברו 15 דקות בלי אישור. מריצים שוב.');
}

export function setSecret(name, value) {
  // הערך עובר בקלט הסמוי של הפקודה, ולא בשורת הפקודה
  const r = spawnSync('gh', ['secret', 'set', name, '-R', DEFAULT_REPO], { input: value, encoding: 'utf8' });
  if (r.status !== 0) throw new Stop(`השמירה של ${name} ב-GitHub נכשלה: ${(r.stderr || '').trim()}`);
  say(`  ✓ ${name}`);
}

export async function main(checkOnly, { save = setSecret, pageUrl = authUrl, account = 1 } = {}) {
  const scope = account === 1 ? SCOPE : READ_ONLY;
  const client = findClient();
  say('✓ קובץ המפתח של Google נמצא');
  if (spawnSync('gh', ['secret', 'list', '-R', DEFAULT_REPO]).status !== 0) throw new Stop('אין חיבור ל-GitHub במחשב הזה.');
  say(`✓ יש חיבור למאגר ${DEFAULT_REPO}`);
  // קוד מומצא: אם Google דוחה רק את הקוד, סימן שקובץ המפתח עצמו עדיין בתוקף
  const probe = await exchange(client, 'check');
  if (probe.data.error !== 'invalid_grant') throw new Stop(`Google לא מקבלת את קובץ המפתח (${probe.data.error}).`);
  say('✓ קובץ המפתח עדיין בתוקף');
  if (checkOnly) return;

  say(account === 1 ? '\nעכשיו ייפתח דף של Google. בוחרים את החשבון ומאשרים.'
    : '\nעכשיו ייפתח דף של Google. בוחרים את החשבון ה*נוסף* (לא הראשי) ומאשרים. הגישה אליו היא לקריאה בלבד.');
  say('אחרי האישור ייפתח דף באנגלית: לא לוחצים בו על כלום ולא מעתיקים כלום. משאירים אותו פתוח כמה שניות.');
  say('ממתין לאישור...\n');
  const data = await watchForCode(pageUrl(client.id, scope), async (code) => {
    const r = await exchange(client, code);
    if (r.ok) return r.data;
    say(`  זוהה דף אישור, אבל Google דחתה את הקוד (${r.data.error}). ממשיך לחכות לאישור חדש...`);
    return null;
  });
  if (!data.refresh_token) throw new Stop('Google לא החזירה מפתח קבוע. מריצים שוב.');

  say('✓ המפתח התקבל מ-Google');
  if (!String(data.scope).split(' ').includes(scope)) throw new Stop('האישור התקבל בלי גישה לדרייב. מריצים שוב ומסמנים את התיבה של הדרייב.');

  say('שומר במאגר:');
  if (account === 1) {
    save('GOOGLE_CLIENT_ID', client.id);
    save('GOOGLE_CLIENT_SECRET', client.secret);
  }
  save(account === 1 ? 'GOOGLE_REFRESH_TOKEN' : `GOOGLE_REFRESH_TOKEN_${account}`, data.refresh_token);
  if (data.refresh_token_expires_in) {
    say(`\n⚠ המפתח יפוג בעוד ${Math.round(data.refresh_token_expires_in / 86400)} ימים, כי האפליקציה במצב Testing.`);
    say('  כדי שלא יפוג: לוחצים Publish app בדף https://console.cloud.google.com/auth/audience ומריצים שוב.');
  }
  say('\n✓ הסתיים בהצלחה.');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const i = process.argv.indexOf('--account');
  const account = i < 0 ? 1 : Number(process.argv[i + 1]);
  if (![1, 2, 3].includes(account)) { console.log('✗ אחרי --account כותבים 2 או 3.'); process.exit(1); }
  main(process.argv.includes('--check'), { account }).catch((e) => {
    if (e instanceof Stop) say('✗ ' + e.message);
    else say('✗ שגיאה לא צפויה. כתוב ל-Claude "נכשל", והוא יראה את הסיבה ביומן.', '✗ ' + describe(e) + ' @ ' + String(e?.stack).split('\n').slice(1, 4).map((l) => l.match(/[\w-]+\.mjs:\d+|node:[\w/]+:\d+/)?.[0]).join(' < '));
    process.exitCode = 1;
  });
}
