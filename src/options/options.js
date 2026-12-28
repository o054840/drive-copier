import { KEY_PLACEHOLDER, getScriptKey } from '../lib/script-key.js';
import { DEFAULTS, getSettings, saveSettings } from '../lib/settings.js';

const $ = (id) => document.getElementById(id);
const send = (type, data = {}) => chrome.runtime.sendMessage({ type, ...data });

let savedTimer;
function flashSaved() {
  $('saved').hidden = false;
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => ($('saved').hidden = true), 1500);
}

async function loadSettings() {
  const s = await getSettings();
  $('folderName').value = s.folderName;
  $('autoDownload').checked = s.autoDownload;
  $('notifications').checked = s.notifications;
  $('duplicates').value = s.duplicates;
  $('exportFormat').value = s.exportFormat;
}

$('folderName').addEventListener('change', async () => {
  const v = $('folderName').value.trim() || DEFAULTS.folderName;
  $('folderName').value = v;
  await saveSettings({ folderName: v });
  flashSaved();
});
for (const id of ['autoDownload', 'notifications']) {
  $(id).addEventListener('change', async () => { await saveSettings({ [id]: $(id).checked }); flashSaved(); });
}
for (const id of ['duplicates', 'exportFormat']) {
  $(id).addEventListener('change', async () => { await saveSettings({ [id]: $(id).value }); flashSaved(); });
}

$('openDest').onclick = async () => {
  const r = await send('openDest');
  if (!r.ok) alert(r.error);
};
$('shortcuts').onclick = () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
$('clearHistory').onclick = async () => {
  if (!confirm('למחוק את היסטוריית ההעתקות? (הקבצים בדרייב לא יימחקו)')) return;
  await chrome.storage.local.remove('copied');
  alert('ההיסטוריה נמחקה.');
};

// ---------- חשבון ----------

async function refreshAccount() {
  const st = await send('status');
  const { ghRepo = '', ghToken = '' } = await chrome.storage.local.get(['ghRepo', 'ghToken']);
  if (document.activeElement !== $('ghRepo')) $('ghRepo').value = ghRepo;
  if (document.activeElement !== $('ghToken')) $('ghToken').value = ghToken;
  $('ghStatus').innerHTML = '';
  if (st.mode === 'github') {
    const box = document.createElement('div');
    box.className = 'ok';
    box.textContent = `✓ מחובר – ההעתקות רצות ב-GitHub (${st.ghRepo})`;
    $('ghStatus').append(box);
    $('accountText').textContent = `ההעתקה רצה דרך GitHub Actions (${st.ghRepo})`;
    $('signIn').hidden = true;
    $('signOut').hidden = true;
    $('extId').textContent = st.extensionId;
    return;
  }
  const script = st.mode === 'script';
  $('extId').textContent = st.extensionId;
  $('signIn').hidden = !st.configured || !!st.user || script;
  $('signOut').hidden = !st.user || script;
  const via = script ? ' – דרך Apps Script' : st.mode === 'direct' ? ' – חיבור ישיר' : '';
  $('accountText').textContent = !st.configured
    ? 'התוסף עדיין לא חובר ל-Google. ראה למטה.'
    : st.user ? `מחובר כ-${st.user.displayName} (${st.user.emailAddress})${via}` : `לא מחובר${via}`;

  const { scriptUrl = '' } = await chrome.storage.local.get('scriptUrl');
  if (document.activeElement !== $('scriptUrl')) $('scriptUrl').value = scriptUrl;
  $('scriptStatus').innerHTML = '';
  const box = document.createElement('div');
  if (script && st.user) { box.className = 'ok'; box.textContent = `✓ מחובר דרך Apps Script (${st.user.emailAddress})`; }
  else if (script) { box.className = 'notok'; box.textContent = st.authError || 'החיבור לסקריפט לא עובד.'; }
  if (box.className) $('scriptStatus').append(box);

  $('setupStatus').innerHTML = script
    ? '<div class="muted">כרגע פעיל החיבור דרך Apps Script, ולכן החיבור הישיר לא בשימוש.</div>'
    : st.mode === 'direct'
      ? '<div class="ok">✓ מזהה הלקוח מוגדר.</div>'
      : '<div class="notok">לא הוגדר.</div>';
}

$('copyScript').onclick = async () => {
  const code = await (await fetch(chrome.runtime.getURL('apps-script/Code.gs'))).text();
  await navigator.clipboard.writeText(code.replace(`'${KEY_PLACEHOLDER}'`, `'${await getScriptKey()}'`));
  $('copyScript').textContent = '✓ הקוד הועתק – עכשיו הדבק אותו ב-Apps Script';
  setTimeout(() => ($('copyScript').textContent = '📋 העתק את קוד הסקריפט'), 4000);
};

$('saveGh').onclick = async () => {
  $('saveGh').disabled = true;
  $('saveGh').textContent = 'בודק...';
  const r = await send('setGithub', { repo: $('ghRepo').value, token: $('ghToken').value });
  $('saveGh').disabled = false;
  $('saveGh').textContent = 'שמור ובדוק';
  await refreshAccount();
  if (!r.ok || r.error) {
    $('ghStatus').innerHTML = '';
    const box = document.createElement('div');
    box.className = 'notok';
    box.textContent = r.error;
    $('ghStatus').append(box);
  }
};

$('saveScript').onclick = async () => {
  $('saveScript').disabled = true;
  $('saveScript').textContent = 'בודק...';
  const r = await send('setScript', { url: $('scriptUrl').value });
  $('saveScript').disabled = false;
  $('saveScript').textContent = 'שמור ובדוק חיבור';
  await refreshAccount();
  if (!r.ok || r.error) {
    $('scriptStatus').innerHTML = '';
    const box = document.createElement('div');
    box.className = 'notok';
    box.textContent = r.error;
    $('scriptStatus').append(box);
  }
};

$('signIn').onclick = async () => {
  const r = await send('signIn');
  if (!r.ok) alert(r.error);
  refreshAccount();
};
$('signOut').onclick = async () => {
  await send('signOut');
  refreshAccount();
};
$('copyId').onclick = async () => {
  await navigator.clipboard.writeText($('extId').textContent);
  $('copyId').textContent = '✓ הועתק';
  setTimeout(() => ($('copyId').textContent = 'העתק'), 1500);
};

// קיצורי המקלדת בפועל (אם המשתמש שינה אותם)
chrome.commands.getAll((cmds) => {
  for (const c of cmds) {
    if (c.name === 'copy-hovered' && c.shortcut) $('kbdCopy').textContent = c.shortcut;
    if (c.name === '_execute_action' && c.shortcut) $('kbdOpen').textContent = c.shortcut;
  }
});

loadSettings();
refreshAccount();
