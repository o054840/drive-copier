import { extractDriveLinks, parseDriveUrl } from '../lib/links.js';

const $ = (id) => document.getElementById(id);
const send = (type, data = {}) => chrome.runtime.sendMessage({ type, ...data });

let jobs = [];
const openDetails = new Set();

// ---------- חיבור לחשבון ----------

async function refreshStatus() {
  const st = await send('status');
  $('setupCard').hidden = st.configured;
  $('signinCard').hidden = !st.configured || !!st.user || st.mode === 'github';
  $('account').textContent = !st.configured
    ? 'לא הוגדר עדיין'
    : st.mode === 'github' ? `מעתיק דרך GitHub (${st.ghRepo})`
    : st.user ? `מחובר: ${st.user.emailAddress}` : 'לא מחובר';
  if (st.mode === 'script' && !st.user) {
    // בחיבור דרך Apps Script אין "התחברות" – מציגים מה לא תקין ומפנים להגדרות
    $('signinText').textContent = st.authError || 'החיבור לסקריפט לא עובד.';
    $('signIn').textContent = 'להגדרות החיבור';
    $('signIn').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html#script') });
  }
}

$('signIn').onclick = async () => {
  $('signIn').disabled = true;
  const r = await send('signIn');
  $('signIn').disabled = false;
  if (!r.ok) alert(r.error);
  refreshStatus();
};
$('openSetup').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html#script') });
$('openOptions').onclick = () => chrome.runtime.openOptionsPage();
$('openDest').onclick = async () => {
  const r = await send('openDest');
  if (!r.ok) alert(r.error);
};

// ---------- הוספת קישורים ----------

function updateDetected() {
  const n = extractDriveLinks($('input').value).length;
  $('detected').textContent = $('input').value.trim()
    ? n ? `זוהו ${n} קישורים` : 'לא זוהה קישור של דרייב'
    : '';
  if (n === 1) $('detected').textContent = 'זוהה קישור אחד';
}
$('input').addEventListener('input', () => { $('addError').hidden = true; updateDetected(); });
$('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) add(false);
});

async function add(download, text = $('input').value) {
  const r = await send('add', { text, download });
  if (!r.ok || r.error) {
    $('addError').textContent = r.error;
    $('addError').hidden = false;
    return false;
  }
  if (text === $('input').value) { $('input').value = ''; updateDetected(); }
  return true;
}
$('copy').onclick = () => add(false);
$('copyDl').onclick = () => add(true);

// ---------- הצעות חכמות ----------

async function buildSuggestions() {
  const box = $('suggestions');
  box.innerHTML = '';
  const known = new Set(jobs.map((j) => j.sourceId));

  // הלשונית הנוכחית היא קובץ/תיקייה בדרייב
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabLink = tab?.url && parseDriveUrl(tab.url);
  if (tabLink && !known.has(tabLink.id)) {
    const name = (tab.title || '').replace(/ - Google (Drive|Docs|Sheets|Slides|Forms|Drawings)$/i, '');
    box.append(suggestCard('הלשונית הפתוחה', name || tab.url, () => add(false, tab.url)));
  }

  // קישור שהועתק ללוח
  try {
    const clip = await navigator.clipboard.readText();
    const links = extractDriveLinks(clip).filter((l) => !known.has(l.id) && l.id !== tabLink?.id);
    if (links.length) {
      const label = links.length === 1 ? 'נמצא קישור שהעתקת' : `נמצאו ${links.length} קישורים שהעתקת`;
      box.append(suggestCard(label, links.length === 1 ? links[0].url || links[0].id : clip.trim().split(/\s+/)[0] + ' ...',
        () => add(false, links.map((l) => l.url || l.id).join('\n'))));
    }
  } catch { /* אין גישה ללוח */ }
}

function suggestCard(label, name, onCopy) {
  const el = document.createElement('div');
  el.className = 'suggest';
  el.innerHTML = `<div class="s-text"><div class="s-label"></div><div class="s-name"></div></div>
    <button class="btn primary small">העתק לדרייב</button>`;
  el.querySelector('.s-label').textContent = label;
  el.querySelector('.s-name').textContent = name;
  el.querySelector('.s-name').title = name;
  el.querySelector('button').onclick = async () => { if (await onCopy()) el.remove(); };
  return el;
}

// ---------- רשימת העבודות ----------

const STATUS = {
  queued: 'בתור', running: 'בתהליך', done: 'הושלם', partial: 'הושלם חלקית',
  duplicate: 'כבר קיים', error: 'נכשל', cancelled: 'בוטל',
};

function iconFor(j) {
  const m = j.mimeType || '';
  if (j.isFolder) return '📁';
  if (m.includes('document') || j.kind === 'document') return '📝';
  if (m.includes('spreadsheet') || j.kind === 'spreadsheet') return '📊';
  if (m.includes('presentation') || j.kind === 'presentation') return '📽️';
  if (m.startsWith('image/')) return '🖼️';
  if (m.startsWith('video/')) return '🎬';
  if (m.startsWith('audio/')) return '🎵';
  if (m === 'application/pdf') return '📕';
  if (m.includes('zip') || m.includes('compressed')) return '🗜️';
  return '📄';
}

function timeAgo(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'עכשיו';
  if (s < 3600) return `לפני ${Math.round(s / 60)} דק'`;
  if (s < 86400) return `לפני ${Math.round(s / 3600)} שע'`;
  return new Date(ts).toLocaleDateString('he-IL');
}

function fmtSize(b) {
  if (!b) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(i ? 1 : 0)} ${u[i]}`;
}

function btn(label, onClick, cls = 'btn small') {
  const b = document.createElement('button');
  b.className = cls;
  b.textContent = label;
  b.onclick = onClick;
  return b;
}

function bar(pct, extra = '') {
  const el = document.createElement('div');
  el.className = `bar ${extra}`;
  el.innerHTML = '<i></i>';
  el.firstChild.style.width = `${Math.max(3, Math.min(100, pct))}%`;
  return el;
}

function renderJob(j) {
  const el = document.createElement('div');
  el.className = 'job';
  el.innerHTML = `
    <div class="job-head">
      <div class="job-icon"></div>
      <div class="job-main">
        <div class="row"><div class="job-name"></div><span class="spacer"></span><span class="pill"></span></div>
        <div class="job-msg"></div>
      </div>
      <button class="job-x" title="הסר מהרשימה">✕</button>
    </div>`;
  el.querySelector('.job-icon').textContent = iconFor(j);
  const name = j.name || j.sourceUrl;
  el.querySelector('.job-name').textContent = name;
  el.querySelector('.job-name').title = name;
  if (!j.name) el.querySelector('.job-name').classList.add('url');
  const pill = el.querySelector('.pill');
  pill.className = `pill ${j.status}`;
  pill.textContent = STATUS[j.status] || j.status;

  const extra = [];
  if (j.size && !j.isFolder) extra.push(fmtSize(j.size));
  extra.push(timeAgo(j.finishedAt || j.createdAt));
  el.querySelector('.job-msg').textContent = `${j.message || ''} · ${extra.join(' · ')}`;

  const x = el.querySelector('.job-x');
  if (j.status === 'running') x.hidden = true;
  else x.onclick = () => send('remove', { jobId: j.id });

  const main = el.querySelector('.job-main');

  // פס התקדמות
  if (j.status === 'running') {
    if (j.total > 1) main.append(bar(((j.done + j.failed) / j.total) * 100));
    else main.append(bar(30, 'indet'));
  }

  // שגיאות בתוך תיקייה
  if (j.errors?.length) {
    const d = document.createElement('details');
    d.className = 'errs';
    d.open = openDetails.has(j.id);
    d.ontoggle = () => (d.open ? openDetails.add(j.id) : openDetails.delete(j.id));
    d.innerHTML = `<summary>${j.failed} קבצים לא הועתקו – פרטים</summary><ul></ul>`;
    for (const e of j.errors) {
      const li = document.createElement('li');
      li.innerHTML = '<span class="p"></span> – <span class="m"></span>';
      li.querySelector('.p').textContent = e.name;
      li.querySelector('.m').textContent = e.message;
      d.querySelector('ul').append(li);
    }
    main.append(d);
  }

  // מצב הורדה
  const dl = j.download;
  if (dl) {
    const line = document.createElement('div');
    line.className = 'dl-line';
    line.textContent = `⬇ ${dl.message || ''}`;
    if (dl.status === 'error' || dl.status === 'partial') line.style.color = 'var(--red)';
    if (dl.status === 'done') line.style.color = 'var(--green)';
    main.append(line);
    if (dl.status === 'running' && dl.total > 1) main.append(bar(((dl.done + dl.failed) / dl.total) * 100, 'green'));
  }

  // כפתורים לפי מצב
  const acts = document.createElement('div');
  acts.className = 'job-actions';
  const open = () => send('open', { jobId: j.id });
  switch (j.status) {
    case 'queued':
    case 'running':
      if (j.status === 'queued' && j.notBefore) acts.append(btn('נסה עכשיו', () => send('retry', { jobId: j.id }), 'btn small primary'));
      if (j.status === 'queued' && j.notBefore) acts.append(btn('הורד דרך הדפדפן', () => send('downloadSource', { jobId: j.id })));
      acts.append(btn('ביטול', () => send('cancel', { jobId: j.id })));
      break;
    case 'done':
    case 'partial':
      acts.append(btn(j.isFolder ? 'פתח את התיקייה' : 'פתח בדרייב', open, 'btn small primary'));
      if (dl?.status !== 'running') {
        acts.append(btn(dl?.status === 'done' ? 'הורד שוב' : 'הורד למחשב', () => send('download', { jobId: j.id })));
      }
      if (j.status === 'partial') acts.append(btn('נסה שוב הכול', () => send('retry', { jobId: j.id })));
      break;
    case 'duplicate':
      acts.append(btn('פתח את העותק הקיים', open, 'btn small primary'));
      acts.append(btn('העתק בכל זאת', () => send('force', { jobId: j.id })));
      break;
    case 'error':
    case 'cancelled':
      acts.append(btn('נסה שוב', () => send('retry', { jobId: j.id }), 'btn small primary'));
      if (j.status === 'error') acts.append(btn('הורד דרך הדפדפן', () => send('downloadSource', { jobId: j.id })));
      break;
  }
  if (j.ghRunUrl) acts.append(btn('פתח ב-GitHub', () => chrome.tabs.create({ url: j.ghRunUrl })));
  if (acts.childElementCount) main.append(acts);
  return el;
}

function render() {
  const list = $('jobs');
  list.replaceChildren(...jobs.map(renderJob));
  $('empty').hidden = jobs.length > 0;
  $('clear').hidden = !jobs.some((j) => !['queued', 'running'].includes(j.status));
}

$('clear').onclick = () => send('clearFinished');

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.jobs) {
    jobs = changes.jobs.newValue || [];
    render();
  }
});

// עדכון "לפני X דקות" כל חצי דקה
setInterval(render, 30000);

(async () => {
  jobs = (await chrome.storage.local.get('jobs')).jobs || [];
  render();
  send('seen');
  await Promise.all([refreshStatus(), buildSuggestions()]);
  $('input').focus();
})();
