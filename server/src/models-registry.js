// Every model and rule that reads a shelf photo, in the order they run: one list for the public page /models
// (src/models.js), the /en page and docs/FEATURES.md. Facts are from the code, docs/VERSIONS.md, the lab's reports
// and the Hugging Face cards (2 Dec 2026); a field nobody measured is null and is not shown.
// Naming (Ami): our own names only for models the lab trained (StairsCutter, ScoutReader 2); ready-made models keep
// their original names (Qwen3-VL 8B, PaddleOCR, Surya, Tesseract, Real-ESRGAN).
import { config } from './config.js';

// origin: 'trained' (trained here from scratch or from a small base), 'fine-tuned' (a ready-made model, adapted here),
// 'ready-made' (used as published), 'rule' (code, no model), 'data' (open catalogues).
export const MODELS = [
  {
    id: 'stairscutter', origin: 'trained',
    name: { he: 'StairsCutter: גוזר השדרות', en: 'StairsCutter: the spine cutter' },
    base: 'YOLO11n-OBB', weights: { he: '2.7 מיליון (5.7 MB)', en: '2.7 million (5.7 MB)' }, runs: { he: 'המעבד', en: 'the CPU' },
    arrived: { he: 'גוזר שדרות מ־v0.15 (18 בנובמבר 2026); StairsCutter מ־28 בנובמבר, הגרסה הנוכחית מ־18 בדצמבר', en: 'a spine cutter since v0.15 (18 Nov 2026); StairsCutter since 28 Nov, this version since 18 Dec' },
    text: {
      he: 'מוצא כל שדרת ספר בתמונת מדף ומסמן אותה במלבן מוטה, כך שגם ספר נוטה נגזר ישר ונקרא לבד. רץ על המעבד בפחות מעשירית שנייה לתמונה. אומן במעבדה על מדפים מצוירים בתוכנה ועל שדרות אמיתיות שאדם בדק.',
      en: 'Finds every book spine in a shelf photo and draws a tilted box around it, so even a leaning book is cut out straight and read on its own. It runs on the CPU in under a tenth of a second a photo. The lab trained it on shelves drawn by a program and on real spines a person checked.',
    },
    lab: { he: '311 מתוך 338 שדרות נגזרו נכון (317 אחרי המתאים) (מבחן v2: 30 תמונות שאדם בדק, לא בשימוש באימון)', en: '311 of 338 spines cut right (317 after the fitter) (test v2: 30 photos checked by a person, never used in training)' },
    enabled: () => !!config.spinesUrl, setting: 'SPINES_URL',
    source: 'spines/spine_server.py', hf: 'https://huggingface.co/amih/stairscutter',
    posts: ['train-small-ai-models-without-customer-data', 'seferehov-measured-version-by-version'],
  },
  {
    id: 'fitter', origin: 'trained',
    name: { he: 'המתאים: קצוות הספר', en: 'The fitter: the book\'s own edges' },
    base: 'MobileNetV3-Small', weights: { he: '2.7 מיליון', en: '2.7 million' }, runs: { he: 'המעבד, בתוך הגוזר', en: 'the CPU, inside the cutter' },
    arrived: { he: '28 בנובמבר 2026 (v0.18)', en: '28 Nov 2026 (v0.18)' },
    text: {
      he: 'מסתכל שוב על גזירות חשודות (רחבות מדי, או בשורה של ספרים נוטים) ומזיז את הקווים אל שני הקצוות הארוכים של הספר עצמו, כדי שפס משדרת השכן לא ייכנס. רץ על המעבד, בתוך הגוזר.',
      en: 'Looks again at cuts that seem wrong (too wide, or in a row of leaning books) and moves the lines to the book\'s own two long edges, so no sliver of the neighbour gets in. It runs on the CPU, inside the cutter.',
    },
    lab: { he: 'תיקן 13 גזירות ולא קלקל אף אחת: מ־303 ל־316 שדרות נכונות מתוך 338', en: 'fixed 13 cuts and broke none (303 → 316 of 338)' },
    enabled: () => !!config.spinesUrl, setting: 'SPINES_FITTER',
    source: 'spines/fitter_app.py', hf: 'https://huggingface.co/amih/stairscutter',
    posts: [],
  },
  {
    id: 'scoutreader-2', origin: 'fine-tuned',
    name: { he: 'ScoutReader 2: הקורא המהיר', en: 'ScoutReader 2: the fast reader' },
    base: 'Qwen3-VL 2B + LoRA', weights: { he: '2.13 מיליארד, אחרי מיזוג תוספת ה־LoRA (קובץ של 4.3 GB)', en: '2.13 billion, with the LoRA add-on merged in (a 4.3 GB file)' }, runs: { he: 'הכרטיס הגרפי (GTX 1080, 8 GB), דרך תור הכרטיס', en: 'the graphics card (GTX 1080, 8 GB), through the card\'s queue' },
    arrived: { he: '1 בדצמבר 2026 (v0.18)', en: '1 Dec 2026 (v0.18)' },
    text: {
      he: 'קורא כל שדרה ראשון, בפחות משנייה, על הכרטיס הגרפי. כשקטלוג מכיר את מה שקרא וה־OCR מוצא את זה על השדרה, השדרה מסודרת בלי המודל הגדול. אומן במעבדה על שורות כותרת בעברית שצוירו בתוכנה ועל כמה מאות שדרות אמיתיות.',
      en: 'Reads every spine first, in under a second, on the graphics card. When a catalogue knows what it read and the OCR finds it on the spine, the spine is settled without the big model. The lab fine-tuned it on Hebrew title lines drawn by a program and a few hundred real spines.',
    },
    lab: { he: '85.9% מכותרות העברית נכונות, 0.79 שניות לשדרה (198 שדרות אמיתיות במבחן)', en: '85.9% of Hebrew titles right, 0.79 s a spine (198 real test spines)' },
    enabled: () => !!config.fastReader, setting: 'FAST_READER',
    source: 'fastread/fast_read.py', hf: 'https://huggingface.co/amih/scoutreader-2',
    posts: ['train-small-ai-models-without-customer-data'],
  },
  {
    id: 'paddleocr-hebrew', origin: 'ready-made',
    name: { he: 'PaddleOCR לעברית', en: 'PaddleOCR Hebrew' },
    base: 'PaddleOCR (Rivok/paddleocr-hebrew)', weights: { he: '45 מיליון ב־4 קבצים: מוצא מילים וקורא (182 MB)', en: '45 million in 4 files: a word finder and a reader (182 MB)' }, runs: { he: 'המעבד: עד 16 ליבות מתוך 40, בעדיפות נמוכה', en: 'the CPU: up to 16 of 40 cores, at low priority' },
    arrived: { he: 'v0.16 (21 בנובמבר 2026)', en: 'v0.16 (21 Nov 2026)' },
    text: {
      he: 'מזהה אותיות (OCR) שאומן לעברית על ידי אחרים. בודק על כל שדרה שמה שהמודלים קראו באמת כתוב עליה, וכך עוצר כותרות שהומצאו. רץ על המעבד.',
      en: 'A text recogniser (OCR) trained for Hebrew by others. On every spine it checks that what the models read is really printed there, which stops made-up titles. It runs on the CPU.',
    },
    lab: null,
    enabled: () => !!config.spineOcrUrl, setting: 'SPINE_OCR_URL',
    source: 'ocr/paddle_server.py', hf: 'https://huggingface.co/Rivok/paddleocr-hebrew',
    posts: ['seferehov-measured-version-by-version'],
  },
  {
    id: 'qwen3-vl-8b', origin: 'ready-made',
    name: { he: 'Qwen3-VL 8B: המודל הגדול', en: 'Qwen3-VL 8B: the big model' },
    base: 'Qwen3-VL 8B Instruct (Ollama)', weights: { he: '8.8 מיליארד (קובץ של 6.1 GB ב־Ollama)', en: '8.8 billion (a 6.1 GB file in Ollama)' }, runs: { he: 'הכרטיס הגרפי (GTX 1080, 8 GB), דרך תור הכרטיס', en: 'the graphics card (GTX 1080, 8 GB), through the card\'s queue' },
    arrived: { he: 'מודל ראייה קורא מדפים מ־v0.2 (15 באוקטובר 2026)', en: 'a vision model reads shelves since v0.2 (15 Oct 2026)' },
    text: {
      he: 'מודל כללי שרואה תמונה וכותב מה עליה. קורא כל שדרה שהקורא המהיר לא סידר, בשני הכיוונים, וגם עוזר לסדר כריכות. ההנחיות נכתבו לשדרות ספרים, המודל עצמו לא אומן כאן.',
      en: 'A general model that looks at a picture and writes what is on it. It reads every spine the fast reader did not settle, both ways up, and helps sort cover photos. The prompts were written for book spines; the model itself was not trained here.',
    },
    lab: { he: '90.6% מכותרות העברית נכונות, 5.71 שניות לשדרה (אותן 198 שדרות)', en: '90.6% of Hebrew titles right, 5.71 s a spine (the same 198 spines)' },
    enabled: () => !!config.vision.url, setting: 'VISION_MODEL',
    source: 'server/src/vision.js', hf: 'https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct',
    posts: ['seferehov-local-ai-8gb-gpu-claude-code', 'one-8gb-graphics-card-six-business-jobs'],
  },
  {
    id: 'surya', origin: 'ready-made',
    name: { he: 'Surya OCR', en: 'Surya OCR' },
    base: 'Surya', weights: { he: '758 מיליון: מוצא שורות (38 מיליון) וקורא (719 מיליון), 1.5 GB', en: '758 million: a line finder (38 million) and a reader (719 million), 1.5 GB' }, runs: { he: 'המעבד: עד 36 ליבות מתוך 40, בעדיפות הכי נמוכה (כ־30 שניות לכריכה)', en: 'the CPU: up to 36 of 40 cores, at the lowest priority (about 30 s a cover)' },
    arrived: { he: 'v0.4 (18 באוקטובר 2026)', en: 'v0.4 (18 Oct 2026)' },
    text: {
      he: 'מזהה אותיות שני. קורא את הטקסט בכריכות, ובודק שוב שדרה כש־PaddleOCR לא אישר את הקריאה.',
      en: 'A second text recogniser. It reads the text on covers, and checks a spine again when PaddleOCR did not confirm the reading.',
    },
    lab: { he: '98% מהמילים נכונות ב־60 כריכות אחוריות בעברית (צילום נקי)', en: '98% of words right on 60 Hebrew back covers (clean photos)' },
    enabled: () => !!config.ocrUrl, setting: 'OCR_URL',
    source: 'ocr/surya_server.py', hf: null,
    posts: ['seferehov-local-ai-8gb-gpu-claude-code'],
  },
  {
    id: 'tesseract', origin: 'ready-made',
    name: { he: 'Tesseract', en: 'Tesseract' },
    base: 'Tesseract (heb+eng)', weights: { he: 'לא מפורסם; קובצי השפה: עברית 0.96 MB, אנגלית 4.1 MB (Tesseract 4.1.1)', en: 'not published; language files: Hebrew 0.96 MB, English 4.1 MB (Tesseract 4.1.1)' }, runs: { he: 'המעבד', en: 'the CPU' },
    arrived: null,
    text: {
      he: 'מזהה האותיות הוותיק. שובר שוויון כשלא ברור באיזה כיוון השדרה מודפסת, וקורא כריכה כשהאחרים לא קראו כלום.',
      en: 'The veteran text recogniser. It breaks ties when it is unclear which way up a spine is printed, and reads a cover when the others read nothing.',
    },
    lab: { he: '72% מהמילים נכונות באותן 60 כריכות', en: '72% of words right on the same 60 covers' },
    enabled: () => true, setting: null,
    source: 'server/src/vision.js', hf: null,
    posts: ['seferehov-ten-days-later-measured'],
  },
  {
    id: 'script-guard', origin: 'rule',
    name: { he: 'שומר הכתב', en: 'The script guard' },
    base: null, weights: null,
    arrived: { he: 'v0.17 (23 בנובמבר 2026)', en: 'v0.17 (23 Nov 2026)' },
    text: {
      he: 'שדרה עברית שנקראה עם מילה באותיות לטיניות או ערביות נקראת שוב, והמילה נכתבת באותיות עבריות כמו שהיא מודפסת.',
      en: 'A Hebrew spine read with a word in Latin or Arabic letters is read again, and the word is written in Hebrew letters as printed.',
    },
    lab: null,
    enabled: () => config.scriptGuard, setting: 'SCRIPT_GUARD',
    source: 'server/src/vision.js', hf: null,
    posts: [],
  },
  {
    id: 'catalogues', origin: 'data',
    name: { he: 'קטלוגים: האם זה ספר אמיתי?', en: 'Catalogues: is it a real book?' },
    base: null, weights: null,
    arrived: { he: 'v0.2 (15 באוקטובר 2026)', en: 'v0.2 (15 Oct 2026)' },
    text: {
      he: 'כל קריאה נבדקת מול קטלוגים פתוחים, כדי שהקורא יקבל ספר אמיתי ולא ניחוש. Open Library הוא קטלוג חופשי של ה־Internet Archive שכל אחד יכול לערוך: 38.8 מיליון מהדורות מכל העולם, מעט מהן בעברית. עותק טרי שלו יורד ב־5 בכל חודש, והחיפוש בו נעשה על השרת. לעברית יש אינדקס כותרות מקומי מוויקיפדיה העברית, ויקינתונים ופרויקט בן־יהודה (מתעדכן ב־8 בכל חודש) ומאתרי הוצאות (נבדקים כל יום). הספרייה הלאומית, Google Books ו־Open Library ברשת נשאלים אחרונים, במתינות. למה כל כך הרבה? אף קטלוג חופשי לא מכיר את רוב הספרים בעברית, וכל אחד מוצא ספרים שהאחרים לא מכירים. כולם חינמיים ומרשים בדיקה אוטומטית (סימניה הוצאה כי התנאים שלה אוסרים בוטים).',
      en: 'Every reading is checked against open catalogues, so the reader gets a real book, not a guess. Open Library is a free catalogue run by the Internet Archive that anyone can edit: 38.8 million editions from all over the world, few of them in Hebrew. A fresh copy is downloaded on the 5th of every month and searched on the server. For Hebrew there is a local title index from Hebrew Wikipedia, Wikidata and Project Ben-Yehuda (refreshed on the 8th of every month) and from publishers\' sites (checked daily). The National Library of Israel, Google Books and Open Library online are asked last, gently. Why so many? No free catalogue knows most Hebrew books, and each finds books the others don\'t. All are free and allow automatic lookups (Simania was dropped because its terms forbid bots).',
    },
    lab: null,
    enabled: () => true, setting: null,
    source: 'server/src/books.js', hf: null,
    posts: ['seferehov-ten-days-later-measured'],
  },
  {
    id: 'confidence', origin: 'rule',
    name: { he: 'ביטחון ואישור אוטומטי', en: 'Confidence and automatic approval' },
    base: null, weights: null,
    arrived: { he: 'v0.10 (5 בנובמבר 2026); אישור אוטומטי מ־v0.13', en: 'v0.10 (5 Nov 2026); automatic approval since v0.13' },
    text: {
      he: 'כל ספר מקבל ציון ביטחון לפי מה שתמך בו: קטלוג, OCR, תיקון. הכללים כוילו על 218 החלטות של קוראים. ספר עם ציון גבוה מאושר לבד, והשאר מחכים לקורא.',
      en: 'Every book gets a confidence score from what backs it: a catalogue, the OCR, a correction. The rules were calibrated on 218 decisions by readers. A book with a high score is approved by itself; the rest wait for a reader.',
    },
    lab: null,
    enabled: () => true, setting: 'AUTO_APPROVE_AT',
    source: 'server/src/confidence.js', hf: null,
    posts: ['seferehov-app-works-for-you', 'seferehov-ten-days-later-measured'],
  },
  {
    id: 'real-esrgan', origin: 'ready-made',
    name: { he: 'Real-ESRGAN: מחדד התמונות', en: 'Real-ESRGAN: the sharpener' },
    base: 'realesrgan-x4plus', weights: { he: '16.7 מיליון (קובץ של 33 MB)', en: '16.7 million (a 33 MB file)' }, runs: { he: 'הכרטיס הגרפי (Vulkan)', en: 'the graphics card (Vulkan)' },
    arrived: null,
    text: {
      he: 'מחדד צילומי כריכות ושדרות להצגה, אחרי שהטקסט כבר נקרא מהצילום המקורי. רץ על הכרטיס הגרפי.',
      en: 'Sharpens cover and spine photos for showing, after their text was read from the photo as taken. It runs on the graphics card.',
    },
    lab: null,
    enabled: () => !!config.enhanceBin, setting: 'ENHANCE_BIN',
    source: 'server/src/enhance.js', hf: null,
    posts: ['one-8gb-graphics-card-six-business-jobs'],
  },
];

// The creator's blog posts about the app (amiheines.com), with the day each goes live (12:00 Israel time) and
// whether it has a Hebrew version (<slug>-he). Shown only once live.
export const POSTS = {
  'seferehov-local-ai-8gb-gpu-claude-code': { date: '2026-10-28', he: false, title: { en: 'Local AI on an 8 GB GPU: how I built Seferehov with Claude Code in two weeks' } },
  'seferehov-ten-days-later-measured': { date: '2026-11-08', he: true, title: { en: 'Seferehov, ten days later: from 45% to 85% correct matches on the same 8 GB GPU', he: 'ספרחוב, עשרה ימים אחרי: מ־45% ל־85% התאמות נכונות, על אותו כרטיס גרפי של 8GB' } },
  'seferehov-night-shift-shaky-hands': { date: '2026-11-15', he: true, title: { en: 'Seferehov: a night shift for Claude Code, and a camera for shaky hands', he: 'ספרחוב: משמרת לילה ל־Claude Code, ומצלמה לידיים רועדות' } },
  'seferehov-app-works-for-you': { date: '2026-11-24', he: true, title: { en: 'Seferehov: an app that works for you, not the other way round', he: 'ספרחוב: אפליקציה שעובדת בשבילכם, ולא להפך' } },
  'seferehov-measured-version-by-version': { date: '2026-12-01', he: true, title: { en: 'Seferehov, measured version by version: more books, a third less time per book', he: 'ספרחוב, נמדד גרסה אחר גרסה: יותר ספרים, שליש פחות זמן לכל ספר' } },
  'one-8gb-graphics-card-six-business-jobs': { date: '2026-12-03', he: true, title: { en: 'One 8 GB graphics card, six business jobs', he: 'כרטיס גרפי אחד של 8 GB, שש עבודות לעסק' } },
  'train-small-ai-models-without-customer-data': { date: '2026-12-08', he: true, title: { en: 'Train AI on your own work, without your customers’ data', he: 'לאמן בינה מלאכותית על העבודה שלכם, בלי המידע של הלקוחות' } },
};
const BLOG = 'https://amiheines.com/blog';
// Israel is UTC+2 in winter; a summer post would show an hour late, never early enough to matter.
export const postLive = (slug, now = Date.now()) => !!POSTS[slug] && Date.parse(`${POSTS[slug].date}T12:00:00+02:00`) <= now;
export function postLink(slug, lng) {
  const p = POSTS[slug];
  const he = lng === 'he' && p.he;
  return { url: `${BLOG}/${slug}${he ? '-he' : ''}/`, title: (he && p.title.he) || p.title.en, lang: he ? 'he' : 'en' };
}

// Which registry model a trace step is a call to (null: not a model call worth counting). Used when the step is
// written (src/trace.js) and by the backfill (scripts/model-calls-backfill.js), so both count the same way.
export function modelOf(s) {
  if (!s || typeof s !== 'object') return null;
  switch (s.kind) {
    case 'model': case 'cover-side':
      return /qwen3-vl:8b/i.test(String(s.model ?? '')) ? 'qwen3-vl-8b' : null;
    case 'ocr':
      return { 'paddle-hebrew': 'paddleocr-hebrew', surya: 'surya', tesseract: 'tesseract' }[s.engine] ?? null;
    case 'spine-cutter':
      // A step that says the cutter was down is not a call. Before 28 Nov the cutter was yolo-051 (AnchorCutter).
      if (s.W == null) return null;
      return /077T|097c/i.test(String(s.model ?? '')) ? 'stairscutter' : 'anchorcutter';
    case 'script-guard':
      return 'script-guard';
    default:
      return null;
  }
}

// The step's time in ms: its own `ms`, or (traces before 7 Dec 2026) the cutter's time written in its note.
export function msOf(s) {
  if (Number.isFinite(s?.ms)) return Math.round(s.ms);
  const m = s?.kind === 'spine-cutter' && String(s.note ?? '').match(/ in (\d+) ms/);
  return m ? Number(m[1]) : null;
}
