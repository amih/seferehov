import { resolve } from 'node:path';

const env = process.env;

export const config = {
  port: Number(env.PORT || 3870),
  host: env.HOST || '127.0.0.1',
  baseUrl: (env.BASE_URL || 'http://localhost:5173').replace(/\/$/, ''),
  databaseUrl: env.DATABASE_URL || 'postgres://seferehov:seferehov@127.0.0.1:5470/seferehov',
  uploadDir: resolve(env.UPLOAD_DIR || './uploads'),
  // Spine outlines the lab's spine finder suggests for /admin/outlines (a JSON file it writes).
  outlineSuggestions: env.OUTLINE_SUGGESTIONS || '',
  // The cut-outs the lab asks the admin to tag on /admin/spine-check (a JSON file it writes).
  spineCheck: env.SPINE_CHECK || '',
  webDist: resolve(env.WEB_DIST || '../web/dist'),
  adminEmails: (env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  minClientBuild: Number(env.MIN_CLIENT_BUILD || 0),
  // IndexNow (Bing, Yandex, Seznam…): changed book/library/town pages are pushed to search
  // engines every 15 minutes. 8–128 hex chars of your choosing. Empty = off.
  indexNowKey: /^[a-zA-Z0-9-]{8,128}$/.test(env.INDEXNOW_KEY || '') ? env.INDEXNOW_KEY : '',
  // Google Books API key (free, 1000 lookups/day). Optional but the keyless quota runs out.
  googleBooksKey: env.GOOGLE_BOOKS_API_KEY || '',
  // 1 = every new library and every library change waits for a reviewer (admins excepted).
  reviewAllLocations: (env.REVIEW_ALL_LOCATIONS ?? '1') === '1',
  // Admins get one email per this many minutes when something waits for review. 0 = off.
  notifyAdminMinutes: Number(env.NOTIFY_ADMIN_MINUTES ?? 10),
  // Books whose confidence (src/confidence.js) is at least this are approved without the reader;
  // 0 = off. AUTO_APPROVE_SURE=1 alone means 92 ("sure"). Ami 24 Nov 2026: 90 (catalogue + OCR), then 75 (corrected, then found in the catalogue).
  autoApproveAt: Number(env.AUTO_APPROVE_AT ?? (env.AUTO_APPROVE_SURE === '1' ? 92 : 0)),
  // Help check (src/help.js): books left unchecked this many days at a public library can be
  // checked by other volunteers. 0 = off.
  helpAfterDays: Number(env.HELP_AFTER_DAYS ?? 3),
  // Never merge two readings that the catalogue matched to different books: a catalogue subtitle
  // holding another book's title merged #759 into #758 (lab 062). SAFE_MERGE=0 turns it off.
  safeMerge: env.SAFE_MERGE !== '0',
  // A library saved without a name gets one from what is near it on the map (src/autoname.js). Off by default.
  libraryAutoname: env.LIBRARY_AUTONAME === '1',
  // A surely-Hebrew spine read with a word in Latin or Arabic letters is read again (lab 064).
  scriptGuard: env.SCRIPT_GUARD !== '0',
  vision: {
    url: (env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, ''),
    model: env.VISION_MODEL || 'qwen3-vl:8b-instruct',
    // Includes any wait in a GPU queue in front of Ollama (OLLAMA_URL may point at one).
    timeoutMs: Number(env.VISION_TIMEOUT_MS || 120_000),
  },
  // SearXNG (docker-compose service "search"): a spine misread by the OCR is looked up
  // on the web, and the spelling the web gives is kept. Empty = no web check.
  searchUrl: (env.SEARCH_URL ?? 'http://127.0.0.1:8895').replace(/\/$/, ''),
  // Surya OCR service (ocr/surya_server.py) for Hebrew cover text.
  ocrUrl: (env.OCR_URL || 'http://127.0.0.1:3872').replace(/\/$/, ''),
  // OCR that checks the vision model's reading of each spine cut-out first (readCrop): PaddleOCR
  // trained for Hebrew (ocr/paddle_server.py); Surya (OCR_URL) only when it does not confirm the
  // reading. Empty: Surya alone.
  spineOcrUrl: (env.SPINE_OCR_URL ?? 'http://127.0.0.1:3878').replace(/\/$/, '') || null,
  // Spine cutter (spines/spine_server.py, the lab's YOLO model 051): cuts every spine out of a
  // shelf photo in a fraction of a second. Empty, or the service down: the vision model finds
  // the spines (the way before 18 Nov 2026).
  spinesUrl: (env.SPINES_URL ?? 'http://127.0.0.1:3876').replace(/\/$/, ''),
  // Real-ESRGAN (realesrgan-ncnn-vulkan, its models/ beside it) sharpens cover photos
  // for showing. Unset = covers are shown as taken.
  enhanceBin: env.ENHANCE_BIN || '',
  // Optional: run it through gpu-lease (github.com/amih/gpu-queue) so it waits its turn on the GPU.
  enhanceLease: env.ENHANCE_LEASE || '',
  // The fast spine reader (lab 065 A5, fastread/fast_read.py): the command that runs it, e.g.
  // "<venv>/bin/python <app>/fastread/fast_read.py" (run through ENHANCE_LEASE's gpu-lease when set). Empty = off.
  fastReader: env.FAST_READER || '',
  // Lab 089: a spine already read surely in the previous photo of a scan is not read again (SIFT on the spine
  // service). SAME_SPINE_SKIP=0 turns it off; SAME_SPINE_IOU is the overlap the two cuts need (lab: 0.25).
  sameSpineSkip: env.SAME_SPINE_SKIP !== '0',
  sameSpineIou: Number(env.SAME_SPINE_IOU || 0.25),
  fastScripts: env.FAST_READER_SCRIPTS || 'all', // 'hebrew': only Hebrew readings may settle a spine
  fastReaderClient: env.FAST_READER_CLIENT || 'seferehov', // its name in the GPU queue
  // Share of the spines it settles that the big model reads anyway (its reading kept), to compare the two.
  fastShadow: Number(env.FAST_READER_SHADOW ?? 0.2),
  // OCR guard (lab 092): a fast reading settles a spine only when the Hebrew PaddleOCR finds at least this share of it
  // on the cut-out (fastBook's score; 0.5 = the bar for "confirmed by OCR"); else the big model reads it. 0 = off.
  fastOcrGuard: Number(env.FAST_READER_OCR_GUARD || 0),
  // Checks public texts for door codes, phone numbers etc. Same model = no GPU swap.
  privacyModel: env.PRIVACY_MODEL || env.VISION_MODEL || 'qwen3-vl:8b-instruct',
  google: {
    clientId: env.GOOGLE_CLIENT_ID || '',
    clientSecret: env.GOOGLE_CLIENT_SECRET || '',
  },
  smtp: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 587),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.MAIL_FROM || 'Seferehov <noreply@example.com>',
  },
  // Visitor numbers on /admin: a view-only Matomo token for the Seferehov site. Optional.
  matomo: {
    url: (env.MATOMO_URL || '').replace(/\/$/, ''),
    siteId: env.MATOMO_SITE_ID || '',
    token: env.MATOMO_TOKEN || '',
  },
  // Phone notifications (Web Push): npx web-push generate-vapid-keys. Optional.
  vapid: {
    publicKey: env.VAPID_PUBLIC || '',
    privateKey: env.VAPID_PRIVATE || '',
    subject: env.VAPID_SUBJECT || 'mailto:admin@example.com',
  },
  // Sightings reported from farther than this go to review even for trusted users.
  maxReportDistanceM: 300,
};

// Karma. Generous at the start on purpose: a reader reaches the second level on the
// first day with one full shelf. Levels are in levels.js.
export const POINTS = {
  location: 100, // a new library
  sighting: 10, // a book on a shelf, or left there
  taken: 10, // "I took it"
  gone: 50, // a book that is no longer there: keeps the map honest
  check: 50, // the library's state, standing by it (once a day per library)
  shelf: 150, // three or more books reported at one library (once a day per library)
  edit: 20, // a change to a library, once approved
  review: 10, // a reviewer's decision
  bookReview: 30, // a written review of a book (once per book)
  spine: 20, // a spine found in no catalogue, once someone photographed that book's covers
  spineCovers: 50, // the covers of a book whose spine another reader found
  coverFront: 30, // the first photo of a book's front cover (it had no picture of it)
  coverBack: 40, // the first photo of a book's back cover (its blurb, its barcode)
  fix: 5, // a correction to a book, once it is live
  invite: 100, // a reader you invited made their first contribution, or accepted the books you catalogued for them
  fixKept: 5, // ... and again when nobody undid it for FIX_KEEP_DAYS
  fixVote: 2, // a vote on another reader's correction
  helpCheck: 5, // a quick check of a book another reader photographed (help check), every vote
  helpDecided: 10, // ... and again to each volunteer whose vote agreed with what was decided
  sticker: 50, // a Seferehov sticker placed on a street library that had none (stickers.js)
};
// Admins get points divided by this.
export const ADMIN_POINTS_DIVISOR = 10;
export const KARMA_DAY_CAP = 1000;
