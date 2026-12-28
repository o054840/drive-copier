/**
 * העתקה לדרייב שלי – צד השרת ב-Google Apps Script.
 *
 * הסקריפט רץ בחשבון שלך ונותן לתוסף אסימון גישה זמני (שעה) לדרייב שלך.
 * כל ההעתקה עצמה נעשית בשרתי Google – שום קובץ לא עובר דרך המחשב.
 *
 * הוראות:
 *  1. הדבק את כל הקוד הזה בפרויקט חדש ב-script.google.com
 *  2. בחר למעלה את הפונקציה authorize ולחץ "הפעלה" (Run) – ואשר את ההרשאות.
 *  3. פריסה (Deploy) ← פריסה חדשה ← סוג: אפליקציית אינטרנט (Web app)
 *     הפעלה בתור: אני (Me) · למי יש גישה: כל אחד (Anyone)
 *  4. העתק את כתובת ה-Web app והדבק אותה בהגדרות התוסף.
 *
 * את המפתח הסודי מכניס הכפתור "העתק את קוד הסקריפט" שבהגדרות התוסף.
 * מי שמעתיק את הקובץ ידנית – יכתוב כאן מפתח ארוך ואקראי משלו. בלי זה הסקריפט נשאר נעול.
 */
const SECRET = 'PASTE_YOUR_SECRET_KEY';

function validKey_(key) {
  return SECRET.indexOf('PASTE_') !== 0 && key === SECRET;
}

function doPost(e) {
  let req = {};
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return out_({ ok: false, error: 'badRequest' });
  }
  if (!validKey_(req.key)) return out_({ ok: false, error: 'badKey' });

  if (req.action === 'token') {
    return out_({
      ok: true,
      token: ScriptApp.getOAuthToken(),
      email: Session.getEffectiveUser().getEmail(),
      expiresIn: 3000, // שניות; האסימון תקף כשעה, מחדשים קצת לפני
    });
  }
  return out_({ ok: false, error: 'badAction' });
}

// דף ההעתקה שבענן: <כתובת>/exec?k=<מפתח>
// בדיקת חיים: <כתובת>/exec?ping=1 מחזיר {"ok":true}
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.ping) return out_({ ok: true, app: 'drive-copier' });
  if (!validKey_(p.k)) {
    return HtmlService.createHtmlOutput(
      '<div dir="rtl" style="font-family:Arial;padding:40px;text-align:center">' +
      '<h2>🔒 הדף נעול</h2><p>פתח את הדף מהקישור המלא (עם המפתח) ששמרת במועדפים.</p></div>'
    ).setTitle('העתקה לדרייב שלי');
  }
  const t = HtmlService.createTemplateFromFile('Page');
  t.key = SECRET;
  return t.evaluate()
    .setTitle('העתקה לדרייב שלי')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// מריצים פעם אחת מתוך העורך כדי לאשר גישה לדרייב ולטריגרים
function authorize() {
  DriveApp.getRootFolder().getName();
  ScriptApp.getProjectTriggers();
  Logger.log('ההרשאה אושרה עבור ' + Session.getEffectiveUser().getEmail() + '. עכשיו עשה פריסה (Deploy).');
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
