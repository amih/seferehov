// The privacy page (/privacy), in Hebrew and English: used by the app (views/privacy.js) and by the
// server-rendered page (server/src/seo.js). Written from the code on 3 Dec 2026: when what the app
// collects, keeps or sends changes, change this page and its date with it.

export const PRIVACY_UPDATED = { he: '3 בדצמבר 2026', en: '3 December 2026' };

const he = `
<p class="small">עודכן: ${PRIVACY_UPDATED.he}</p>
<p>ספרחוב מופעלת על ידי עמי היינס. שאלות ובקשות: <a href="mailto:ami@seferehov.com">ami@seferehov.com</a>.</p>
<p><strong>בקצרה:</strong> אין פרסומות, ואין מעקב של חברות אחרות. מודלי הבינה המלאכותית שקוראים את הספרים רצים על המחשבים שלנו, ולא בענן. כתובת המייל שלכם לא מוצגת לאף אחד. ספרים מהבית נשארים פרטיים, אלא אם בוחרים לשתף אותם.</p>

<h2>בלי חשבון</h2>
<ul>
<li><strong>סטטיסטיקת ביקורים:</strong> Matomo, בשרת שלנו, בלי עוגיות. נשמרים הדף, הדף שממנו הגעתם, סוג הדפדפן והמכשיר ומקום משוער. כתובת ה־IP מקוצרת לפני שהיא נשמרת, ורשומות הביקור נמחקות אחרי כשנה.</li>
<li><strong>עוגייה אחת</strong>, <code>seferehov_first</code>: הדף הראשון שבו נכנסתם, מאיפה הגעתם ובאיזו שפה, כדי לדעת איך אנשים מוצאים את האפליקציה. אנחנו משתמשים בה רק כשנרשמים, והיא נמחקת מהדפדפן אחרי שנה.</li>
<li><strong>המפה</strong> נטענת מ־OpenFreeMap (ואם הוא לא זמין, מ־OpenStreetMap). הם מקבלים את כתובת ה־IP ואת אזור המפה שמוצג, כמו כל אתר שמציג מפה.</li>
<li><strong>כריכות ספרים</strong> נשמרות בשרת שלנו ונטענות ממנו.</li>
<li>הטלפון שומר הגדרות (שפה, אזור המפה האחרון) אצלו, ולא שולח אותן.</li>
</ul>

<h2>עם חשבון</h2>
<ul>
<li><strong>כניסה:</strong> כתובת מייל, או חשבון Google (אז Google מעבירה אלינו את המייל ואת תמונת הפרופיל, ואנחנו שומרים עותק של התמונה). הכינוי שבחרתם והתמונה מוצגים לאחרים. המייל לא מוצג.</li>
<li><strong>הגנה מספאם:</strong> בהרשמה, בכניסה ובביקור האחרון נשמרים כתובת ה־IP, המקום המשוער שלה (מדינה ועיר, לפי נתוני DB-IP בשרת שלנו) וסוג הדפדפן.</li>
<li><strong>מיקום:</strong> כששולחים צילום או דיווח מספרייה, הטלפון שולח את המיקום שלו, ונשמר המרחק מהספרייה (דיווח מרחוק נבדק לפני שהוא מתפרסם). אצל קוראים חדשים נשמר גם המיקום עצמו, גם כשמצלמים בבית, כדי לזהות דיווחים מזויפים. הוא לא מוצג לאף אחד, ונמחק אחרי 90 יום. את המקומות שסימנתם כבית הטלפון שומר אצלו.</li>
<li><strong>תמונות מהגלריה:</strong> האפליקציה קוראת מתי ואיפה צולמו, כדי לדעת אם צולמו ליד הספרייה. המיקום הזה לא מוצג לאף אחד, לא נשמר לתמונות מהבית, ונמחק אחרי 90 יום.</li>
<li><strong>התראות:</strong> מייל, והתראות לטלפון אם הפעלתם אותן (הן עוברות דרך שירות ההתראות של יצרן הטלפון או הדפדפן). אפשר לכבות אותן בהגדרות.</li>
<li><strong>דוחות מצלמה:</strong> דגם הטלפון, המסך, הגדרות המצלמה וזמני השליחה, כדי לתקן בעיות צילום. נשמרים שנה.</li>
</ul>

<h2>צילומים</h2>
<ul>
<li>הקובץ המקורי נמחק אחרי שהספרים נקראו. מה שנשמר הוא עותק בלי נתוני המצלמה ובלי מיקום.</li>
<li>עותק ישר של צילום המדף נשמר שנה, כדי לקרוא אותו שוב כשהקריאה משתפרת. שדרות הספרים שנגזרו מהצילום מוצגות באפליקציה.</li>
<li>צילומים שבהם הקריאה תוקנה או נדחתה נשמרים לבדיקת איכות הקריאה, ונמחקים אחרי 90 יום.</li>
<li>צילומים של ספריות רחוב ציבוריות עשויים לשמש לאימון ולבדיקה של המודלים. צילומים מהבית משמשים לאימון רק ברשות מי שצילם. תמונות ושדרות מתפרסמות כנתונים פתוחים רק ברשות מי שצילם אותן.</li>
</ul>

<h2>מה גלוי לכולם</h2>
<ul>
<li>הכינוי, התמונה, הנקודות, הביקורות והצילומים של ספריות רחוב.</li>
<li>ספרים מהבית: רק אם סימנתם אותם כציבוריים, ואז עם הכינוי והעיר, אף פעם לא עם הכתובת.</li>
<li><strong>הודעות על ספרים שהוצעו</strong> עוברות רק דרך האפליקציה. מקבל ההודעה מקבל מייל שמחכה לו הודעה, בלי כתובת המייל שלכם, ועונה באפליקציה. אף משתמש לא מקבל את כתובת המייל של משתמש אחר.</li>
</ul>

<h2>מי עוד מקבל מידע</h2>
<ul>
<li>Google, אם נכנסים דרכה. OpenFreeMap לתצוגת המפה. שירות ההתראות של הטלפון, אם הפעלתם התראות.</li>
<li>קטלוגים של ספרים (הספרייה הלאומית, Open Library, Google Books) מקבלים רק שמות ספרים ומספרי ISBN, אף פעם לא פרטים עליכם.</li>
<li>המיילים נשלחים מהשרת שלנו. אין שירותי בינה מלאכותית בענן: המודלים רצים על המחשבים שלנו.</li>
<li>אנחנו לא מוכרים ולא מעבירים מידע אישי לאף אחד.</li>
</ul>

<h2>הזכויות שלכם</h2>
<p>אפשר לבקש לדעת מה שמור עליכם, לתקן או למחוק, כולל מחיקת החשבון כולו, במייל ל־<a href="mailto:ami@seferehov.com">ami@seferehov.com</a>. נענה תוך 30 יום. את הכינוי, התמונה, הספרים, ההצעות, הביקורות וההתראות אפשר לשנות ולמחוק בעצמכם באפליקציה. אפשר גם לפנות לרשות להגנת הפרטיות, ובאיחוד האירופי לרשות להגנת המידע במדינה שלכם.</p>
<p class="small">כשהדף משתנה, התאריך למעלה משתנה איתו.</p>`;

const en = `
<p class="small">Last updated: ${PRIVACY_UPDATED.en}</p>
<p>Seferehov is run by Ami Heines. Questions and requests: <a href="mailto:ami@seferehov.com">ami@seferehov.com</a>.</p>
<p><strong>In short:</strong> no advertising and no tracking by other companies. The AI models that read the books run on our own computers, not in the cloud. Your e-mail address is never shown to anyone. Books at home stay private unless you choose to share them.</p>

<h2>Without an account</h2>
<ul>
<li><strong>Visit statistics:</strong> Matomo, on our own server, with no cookies. It records the page, the page you came from, your browser and device type, and a rough location. Your IP address is shortened before it is stored, and visit records are deleted after about a year.</li>
<li><strong>One cookie</strong>, <code>seferehov_first</code>: the first page you opened, where you came from and your language, so we know how people find the app. We use it only when you sign up, and it leaves your browser after a year.</li>
<li><strong>The map</strong> comes from OpenFreeMap (or OpenStreetMap when it is down). They receive your IP address and the map area shown, as with any site that shows a map.</li>
<li><strong>Book covers</strong> are kept on our own server and load from it.</li>
<li>Your phone keeps settings (language, the last map area) to itself and does not send them.</li>
</ul>

<h2>With an account</h2>
<ul>
<li><strong>Signing in:</strong> an e-mail address, or a Google account (Google then sends us your e-mail and profile picture, and we keep a copy of the picture). Your screen name and picture are shown to others. Your e-mail is not.</li>
<li><strong>Spam protection:</strong> at sign-up, at sign-in and on your latest visit we keep your IP address, its rough place (country and city, from DB-IP data on our own server) and your browser type.</li>
<li><strong>Location:</strong> when you send a photo or a report from a library, your phone sends its position, and we keep the distance from the library (a report from far away is checked before it is shown). For new readers we also keep the position itself, also for photos taken at home, to catch fake reports. It is shown to no one, and is deleted after 90 days. The places you marked as home stay on your phone.</li>
<li><strong>Photos from your gallery:</strong> the app reads when and where they were taken, to know whether they were taken at the library. That location is shown to no one, is not kept for photos taken at home, and is deleted after 90 days.</li>
<li><strong>Notifications:</strong> e-mail, and phone notifications if you turn them on (they go through your phone's or browser's push service). You can turn them off in Settings.</li>
<li><strong>Camera reports:</strong> your phone's model, screen, camera settings and upload times, to fix camera problems. Kept for a year.</li>
</ul>

<h2>Photos</h2>
<ul>
<li>The original file is deleted once the books are read. What is kept is a copy without camera data or location.</li>
<li>An upright copy of a shelf photo is kept for a year, to read it again when reading improves. The book spines cut out of it are shown in the app.</li>
<li>Photos where a reading was corrected or declined are kept to check reading quality, and are deleted after 90 days.</li>
<li>Photos of public street libraries may be used to train and test the models. Photos taken at home are used for training only with the permission of whoever took them. Photos and spines are published as open data only with the permission of whoever took them.</li>
</ul>

<h2>What is public</h2>
<ul>
<li>Your screen name, picture, points, reviews, and your photos of street libraries.</li>
<li>Books at home: only those you mark public, shown with your screen name and town, never your address.</li>
<li><strong>Messages about offered books</strong> go only through the app. The recipient gets an e-mail that a message is waiting, without your e-mail address, and answers in the app. No user ever receives another user's e-mail address.</li>
</ul>

<h2>Who else receives data</h2>
<ul>
<li>Google, if you sign in with it. OpenFreeMap, to show the map. Your phone's push service, if you turn on notifications.</li>
<li>Book catalogues (the National Library of Israel, Open Library, Google Books) receive only book titles and ISBNs, never anything about you.</li>
<li>E-mails are sent from our own mail server. There are no cloud AI services: the models run on our own computers.</li>
<li>We do not sell or pass on personal data to anyone.</li>
</ul>

<h2>Your rights</h2>
<p>You can ask what we hold about you, to correct it, or to delete it, including your whole account: write to <a href="mailto:ami@seferehov.com">ami@seferehov.com</a>. We answer within 30 days. Your screen name, picture, books, offers, reviews and notifications you can change or delete yourself in the app. You can also contact Israel's Privacy Protection Authority, or in the European Union your country's data protection authority.</p>
<p class="small">When this page changes, the date at the top changes with it.</p>`;

export const privacyHtml = (lng) => (lng === 'he' ? he : en);
