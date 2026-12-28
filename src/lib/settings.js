// הגדרות המשתמש (נשמרות בחשבון Chrome ומסתנכרנות בין מחשבים)

export const DEFAULTS = {
  folderName: 'הועתק מקישורים',
  autoDownload: false,
  exportFormat: 'office', // office = Word/Excel/PowerPoint, pdf = PDF
  duplicates: 'ask', // ask = להתריע אם כבר הועתק, copy = להעתיק תמיד
  notifications: true,
};

export async function getSettings() {
  return { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) };
}

export function saveSettings(patch) {
  return chrome.storage.sync.set(patch);
}
