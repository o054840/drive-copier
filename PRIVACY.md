# מדיניות פרטיות – העתקה לדרייב שלי (Drive Copier)

עדכון אחרון: 28 בדצמבר 2026

זהו כלי אישי שמעתיק קבצים ותיקיות מקישורי Google Drive לדרייב של המשתמש.

- **לאיזה מידע יש גישה:** באישור המשתמש, הכלי ניגש ל-Google Drive שלו כדי לקרוא את הקבצים שבקישור וליצור מהם עותקים.
- **חשבון נוסף:** המשתמש יכול לחבר חשבון Google נוסף שלו. הגישה אליו היא לקריאה בלבד, ורק כדי להעביר ממנו קבצים לחשבון הראשי.
- **איך נעשית ההעתקה:** בדרך כלל בשרתים של Google. אם Google מגבילה את פעולת ההעתקה, הקובץ עובר דרך הזיכרון של שרת זמני של GitHub Actions ישר לדרייב של המשתמש. הוא לא נשמר בשרת ולא במאגר, והשרת נמחק בסוף הריצה.
- **מה נשמר:** מפתחות הגישה נשמרים כסודות מוצפנים במאגר GitHub של המשתמש. רשימת ההעתקות נשמרת בתוך התוסף, בדפדפן שלו.
- **מחיקה:** אחרי העתקה מוצלחת, הרישום של הריצה והיומן שלה נמחקים מ-GitHub.
- **שיתוף:** המידע לא נמכר, לא מועבר לצד שלישי ולא משמש לפרסום.
- **ביטול הגישה:** בכל רגע, בדף <https://myaccount.google.com/permissions>.
- **יצירת קשר:** דרך <https://github.com/o054840/drive-copier/issues>.

---

# Privacy Policy – Drive Copier

Last updated: December 28, 2026

This is a personal tool that copies files and folders from Google Drive links to the user's own Google Drive.

- **Data accessed:** With the user's consent, the tool accesses their Google Drive to read the linked files and create copies of them.
- **Additional account:** The user may connect another Google account of their own. Access to it is read-only, and used only to transfer files from it to the main account.
- **How copying works:** Copies are normally made on Google's servers. If Google rate-limits the copy operation, the file is streamed through the memory of a temporary GitHub Actions server straight to the user's Drive. It is not stored on that server or in the repository, and the server is destroyed when the run ends.
- **Data stored:** Access credentials are stored as encrypted secrets in the user's GitHub repository. The copy history is stored inside the extension, in the user's browser.
- **Deletion:** After a successful copy, the run record and its log are deleted from GitHub.
- **Sharing:** Data is not sold, shared with third parties, or used for advertising.
- **Revoking access:** At any time, at <https://myaccount.google.com/permissions>.
- **Contact:** <https://github.com/o054840/drive-copier/issues>.
