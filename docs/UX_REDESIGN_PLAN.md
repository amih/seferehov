# Plan: Seferehov mobile UX redesign (map search, one-tap libraries, bigger pictures, goodwill tone, re-cut old spines)

## Context
Ami asked for a mobile UX review of seferehov.com with four goals:
- find flows that surprise or confuse users;
- make adding a library, adding shelves and rescanning easy;
- make clear that partial scans are welcome, with positive feedback for every action that helps;
- a Google-Maps-style search on the map, one tap to open a library, a smaller menu, larger pictures and spines, a fix for the "missing covers" label, and re-cut old spines.

Evidence:
- a walk through production on a simulated iPhone 13 in Hebrew (screenshots in the scratchpad `ux/`);
- 3 code explorations.

### What surprises or confuses users today (found)
1. **Two taps to open a library.** A tap opens a Leaflet popup ("open ←"), then a second tap is needed (`web/src/views/map.js:117-120`, `bindPopup`).
2. **Search is a separate form page.** It is not on the map (`views/search.js`).
   - The distance chips wrap badly: "בכל מקום" sits alone on a second row.
   - The "אזור המפה" field is unclear.
   - Results are a list with no map.
   - Libraries can't be searched by name or street.
3. **The comic banner covers the top of the map** on every first visit. The install banner covers the bottom of the search page.
4. **The library page is about 20,000 px tall** for 29 books.
   - Every row has 3 actions (still here / I took it / not there).
   - Every row says "📷 חסר צילום כריכות", even rows that show a cover.
   - Books known only from a spine show 📖 and no picture, although the spine crop exists.
   - Some rows repeat a long "not seen in the last photo…" sentence.
5. **The "missing covers" bug:**
   - The flag is `book_lacks_front OR book_lacks_back` (`server/src/locations.js:49`, `db/migrations/048`). Catalogue records almost never have a back cover, so the flag is nearly always on.
   - The list shows only `books.cover_url` (`PRESENT_BOOKS_SQL`, locations.js:40-58). Readers' cover photos and spine crops are never shown.
6. **No visible way to add a new library.** `/add` (`add-location.js`) exists, but nothing links to it since commit e0657f1. A library gets created only when the 📸 button's location guess offers "new library".
7. **"היא עדיין כאן"** beside "הוספת ספרים" is ambiguous: is the library here, or the books?
8. **Texts that demand too much or sound like an employer** (i18n.js):
   - `check.more_photos`: "צריך לצלם את כל המדף — לפחות 3 תמונות"
   - `addbook.shelf_title`: "צילום של כל המדף"
   - `capture.sent`: "כל ספר יחכה לאישור"
   - `check.fresh_lead`: "הוציאו כל אחד מהמדף…"
   - `addbook.shelf_lead`: "ונבקש מכם לאשר"
   - `loc.covers_invite`: a long instruction that also claims front and back are both missing
   - `check.confirmed_none`, which reads like a failure
9. **The menu has 11 items for anonymous readers and up to 16 when signed in** (`web/src/menu.js:22-39`). There's no bottom navigation, so the map, the search and "my books" compete in a drawer.
10. **Spines are small and blurry.** Stored crops are capped at 1200×300 webp q80 (`saveCropThumb`, `server/src/scans.js:537-542`), shown at 54×80 or 160 px high. Crops made before the spine cutter (before 18 Nov, v0.15) are often cut badly.

## The redesign (recommended; a big improvement, done in 4 stages, each deployed and reviewed by Ami)

### Stage 1: Map home in the Google Maps style
- **Search bar on the map** (new `web/src/views/mapsearch.js`, mounted by `map.js`).
  - A rounded box floating at the top with ☰ at the start and the avatar or sign-in at the end. It replaces the brown header on the map screen only; other screens keep the header.
  - Placeholder: "חיפוש ספר, סופר, ספרייה או עיר".
  - Suggestions as you type (debounced 250 ms).
  - The comic banner moves out of the map: a "first time here?" item in the sheet's empty state, and the menu's About.
- **Bottom sheet** (new `web/src/sheet.js`, reused across the app). Three heights:
  - peek: about 120 px;
  - half: 50% of the screen;
  - full.
  Drag, keyboard and screen-reader friendly. Back closes or lowers it, reusing `backCloses()` in `web/src/nav.js:81-94`.
- **One search endpoint**, `GET /api/search?q&bbox&lat&lon` in a new `server/src/search.js`, built from existing queries:
  - **Books:** reuse `finder.js` (trigram `word_similarity`, PostGIS). Add `ST_Y/ST_X(l.geom)` to `places[]` so every holding library can be put on the map.
  - **Libraries by name, street or code:** a new trigram query on `locations.name` and the address fields.
  - **Places (towns):** reuse `/api/places/search` (local `places` table, already returns lat/lon).
  - No external geocoding: everything stays on the app's own data.
- **Results:**
  - On the map, the libraries that hold matching books get a highlighted pin with a count badge; the other pins fade.
  - In the half sheet, a list grouped as "ספרים" (each with its nearest library and distance) / "ספריות" / "מקומות".
  - Tapping a result moves the map and opens it.
  - A "חיפוש באזור הזה" button appears after the map is panned, as in Google Maps. It replaces the km chips.
  - **Later (Ami, 2 Dec 2026):** the old search page's filters and sorting come back as advanced options behind ⋯ next to the search box.
  - `/search?...` deep links open the map with the search filled in; the old page is retired.
- **One tap on a library** opens the sheet at half height with its details: name, book count, when last photographed, a strip of its latest shelf photo or spines, and 3 buttons:
  - 📷 צילום מדף
  - 🧭 ניווט
  - ⋯ (edit details, the library is gone, print sign)

  Swiping up shows the full library page inside the sheet. The URL becomes `/l/:code`, so links and Back still work. `bindPopup` is removed.
- **New library:**
  - a long press on the map, or "➕ ספרייה חדשה כאן" in the sheet when nothing is within 50 m;
  - this opens the existing `add-location.js` flow, pre-filled with the point.

### Stage 2: Library page, pictures and covers
- **Server.** `PRESENT_BOOKS_SQL` (locations.js:40-58) returns for each book:
  - `img`: the best picture, in this order: a reader's front photo (`sightings.photo_id`), `front_url`, `cover_url`;
  - `spine`: the best shown crop, through `scan_items.sighting_id` and `CROP_SHOWN_SQL` from `confidence.js`;
  - `lacks_front` and `lacks_back` as separate fields, instead of `needs_covers`.
- **Rows:**
  - Covers grow from 54×80 to 88×130.
  - A book with no cover shows its spine instead, as a full-width strip under the title, turned horizontal, about 56 px high (the review queue's `.spine-wide` pattern).
  - The book page and the shelf check get the same larger sizes.
  - My books and search results use the same `img`/`spine` rule.
- **The "missing covers" label is removed from every row.** It is replaced by:
  - one friendly card at the top: "8 ספרים עוד בלי תמונת כריכה, 29 בלי הכריכה האחורית: כל תמונה מוסיפה X נקודות";
  - a small 📷 icon on rows that lack a front cover only.
  - The texts are fixed so they say *which* cover (`loc.covers_invite`, `loc.needs_covers`).
- **Shorter rows.** The 3 actions per row become a single "לקחתי" chip; "not there" and "still here" move to the book page and the shelf check.
  - The repeated "not seen…" sentence becomes a small grey "❔ לא נראה בביקור האחרון" tag.
- **The top of the library page:**
  - The primary button is "📷 צילום מדף", with a helper line: "אפילו מדף אחד עוזר".
  - "היא עדיין כאן" becomes "✓ הספרייה עדיין כאן".
  - Edit details and print sign move to ⋯.
  - A new **coverage line**: "צולם לאחרונה לפני חודשיים · 29 ספרים ידועים". It is positive and says nothing about what is missing.

### Stage 3: Scanning, rescanning and goodwill feedback
- **The same flow for every case.** Add photos (`add-book.js`) is the same for a new shelf and a rescan. It says so: "צלמו מדף אחד או כמה, מתי שנוח. לא צריך את הכול."
- **A thank-you screen after sending**, instead of the `capture.sent` toast:
  - "תודה! 3 תמונות נשלחו. נקרא את הספרים ונעדכן אתכם";
  - the points just earned and the reader's level (from `levels.js` and `POINTS` in `config.js`);
  - the change to the library's freshness ("הספרייה עכשיו מעודכנת להיום").
- **Shelf-check result** (`shelf-check.js`, `approvals.js` `shelfCheck`) leads with good news: "✓ 12 ספרים עדיין כאן · ✨ 5 חדשים".
  - "Maybe gone" shows only when the photos covered most of the known books. Its wording is soft: "לא ראינו אותם בתמונות הפעם: אולי נלקחו, ואולי פשוט לא צולמו".
  - It never asks for more photos.
- **Rewrite the texts in item 8**, in Hebrew and English: invitations, never requirements, and "אפשר", not "צריך" (Ami's rule "the user is not an employee").
- **Toasts with points** for every helpful action: still here, I took it, a cover photo, a new library, a name fix. Most of these exist (`loc.thanks_*`); add the points earned to each.

### Stage 4: Bigger spines and re-cutting old spines
- **New crops at a higher size.** `saveCropThumb` (`scans.js:541`) goes from 1200×300 q80 to 2400×600 q85.
  - The sharpener's limit (`enhance.js:101`, 1600×400) grows to match.
  - New file names keep caches safe (`/uploads/` is cached for 30 days).
- **Re-cut script** (new `server/scripts/recut-spines.js`). It picks the items to redo:
  - crops made before the spine cutter (no `spot.by`, or the trace shows `detect`/`spine-cut`);
  - or `crop_shape.blank > 0.25`, or a ratio above `WIDE_CROP`;
  - or `decline_why='cutout'`, or a bad `spine_check_answers` code.

  Steps:
  1. Load the kept upright photo `scan-keep/<scan>/<n>.jpg` (kept for 365 days; the frame number comes from `frame_path`).
  2. Run it through today's spine cutter, `/cut` on `seferehov-spines` (yolo-077T plus the fitter). It is a small model, called through the GPU queue as scans do.
  3. Match the new box to the item's `spot.poly` (the best overlap, at least 0.5) and save the new crop under a new name.
  4. Keep the old one in `crop_prev` / `spot.prev`, the same way spots-from-yolo does.

  Modes:
  - `--dry` (default) writes a before/after HTML gallery for Ami;
  - `--apply` writes to the database, with `--limit` and the `--since`/`--before` dates.

  It is idempotent: an item that already has a recut file is skipped. It does not run while a scan is queued or processing.
- **Display:**
  - library rows: spine strips as above;
  - book page: spines at full width;
  - queue `img.crop`: 60 px → 110 px.

### Smaller menu
- **The ☰ menu goes from 11–16 items to 6**, plus admin:
  1. 👤 הפרופיל שלי / כניסה. Inside the profile: my books, watches, invite, settings.
  2. ✅ משימות, only when something is waiting (queue, review, help check).
  3. 🏆 מובילים ואיפה לעזור (top + help merged).
  4. 🏷️ ספרים למסירה.
  5. ℹ️ אודות. Inside About: the comic, how it works, libraries by country and city, feedback.
  6. ⚙️ הגדרות. Also reachable from the profile; kept here for anonymous readers.

  "Map" and "search book" leave the menu: the map is home and search is on it.
- **The country and city pages stay** for search engines, linked from About and the sheet's empty state.

## Critical files
- **web:**
  - `src/views/map.js`, `basemap.js`, the new `sheet.js` and `mapsearch.js`;
  - `src/views/location.js`, `add-book.js`, `shelf-check.js`, `search.js` (retired into a redirect), `add-location.js`;
  - `src/menu.js`, `src/nav.js`, `src/i18n.js` (he and en), `style.css`, `index.html`.
- **server:**
  - the new `src/search.js`, plus `finder.js` and `locations.js` (PRESENT_BOOKS_SQL, `/near`);
  - `approvals.js` (shelfCheck), `scans.js` (`saveCropThumb`), `enhance.js`, `confidence.js` (`CROP_SHOWN_SQL`);
  - the new `scripts/recut-spines.js`;
  - a migration with a trigram index on the locations' name and address, if one is missing.
- **docs:** FEATURES.md plus the PDF (`docs/build-pdf.sh`, then revert `CONFIDENCE_REVIEW.pdf`) at every stage.

## Verification
- **Unit and route tests in `server/test`:**
  - `/api/search` (book, library, place, no hits, Hebrew and Latin);
  - PRESENT_BOOKS_SQL `img`/`spine`/`lacks_front` cases: a catalogue cover only (no row label), spine only (shows the spine), a reader's front photo (shown);
  - recut matching on a fixture photo.
- **Playwright e2e on iPhone 13 and a small Android** (360×740), Hebrew and English:
  - type a title → pins highlighted, half sheet list → tap → library in the sheet with one tap;
  - a long press makes a new library;
  - Back closes the sheet;
  - the library page has no false "missing covers";
  - spine strips are visible;
  - the thank-you screen shows after a test upload;
  - axe accessibility check on map, sheet and library.
- **Before and after screenshots** of the walk-through, sent to Ami; Ami tries it on their phone before each stage is deployed.
- **Re-cut:** a `--dry` gallery of about 50 old items for Ami to approve, then `--apply --limit 200`, check, then the rest.
- **Deploy:** every stage through `deploy/deploy.sh`, only when no scan is queued or processing; commit and push first (the pre-push tests run then).

---

# Part B: "Under the hood" — open the model pipeline to AI researchers (Ami, 1 Dec 2026)

## Context
Ami wants the app to interest AI researchers by showing how each book was read:
- which models ran, in what order, what each one did and how long it took;
- statistics per model, with a click to drill down;
- whether each model was trained or fine-tuned for this app;
- how the models, flows, rules and algorithms changed over time;
- links to the posts on amiheines.com, marked as outside links to the creator's blog.

**What exists today:**
- Every scan writes a trace: `server/src/trace.js`, files `scan-trace/<scan>/trace.json`, kept 365 days.
  - Each step has `kind`, `path`, `at`, and for model calls `model`, `prompt`, `answer`, `ms`.
  - `ms` is recorded only for the big model, Paddle/Surya OCR and the fast reader's batches. It is missing for the cutter, the fitter, Tesseract, the up/down decision, the script guard and catalogue checks in the trace.
- Catalogue timings are in the `lookup_calls` table (`ms` per source) and in the views `evidence_by_source` and `lookup_source_daily`. Fast-reader numbers are in `fast_reads` / `fast_read_batches`.
- Only admins see traces (`/admin/trace`); the scanning reader sees "how this was read" in their queue.
- The only public text about the models is the `/en` page (`server/src/enpage.js:61-66`), and it is out of date: it says Qwen draws the boxes and Surya checks them.
- The version history is in `docs/VERSIONS.md` (v0.1 on 14 Oct to v0.17 on 23 Nov, with fixed-9 numbers from v0.13).

**The pipeline to show:**

| Step | Model | Trained for the app? |
|---|---|---|
| Fast reader | ScoutReader 2: Qwen3-VL 2B + LoRA | yes (lab 088) |
| Spine cutter | StairsCutter: YOLO11n-OBB `spines-077T` | yes |
| Fitter | MobileNetV3-Small `fitter-081` | yes |
| Hebrew OCR | PaddleOCR Hebrew (third-party fine-tune, Rivok), plus the made-up-text guard | no |
| Big reader | Qwen3-VL 8B via Ollama | no |
| Script guard | rule | — |
| OCR re-check | Surya | no |
| Up/down tie-break | Tesseract | no |
| Catalogues | local Open Library copy, National Library, Google Books, Open Library online; local title index (Hebrew Wikipedia, Wikidata, Ben-Yehuda, publishers' sites); SearXNG web check | — |
| Confidence | rules, calibrated on 218 decisions | — |
| Auto-approve | rule | — |
| Sharpener | Real-ESRGAN | no |

## What readers will see

### 1. "How the models read this book", on every public book page
- An open/close panel per spine. It shows a timeline: one bar per step, its length the time it took.
  1. 2 s: the spine cutter found the spine (confidence 0.83), and the fitter moved its edges.
  2. 0.8 s: ScoutReader 2 read "…".
  3. 0.2 s: PaddleOCR read "…"; agreement 0.71.
  4. Up/down: 0.62 against 0.38.
  5. Script: Hebrew.
  6. 5.7 s: Qwen3-VL 8B, with the prompt and answer behind a "show" button.
  7. Catalogues: the local copy 40 ms (no match), the National Library 610 ms (match).
  8. Confidence 92: "catalogue + OCR", approved automatically.
- Each model's name links to its model page.
- Only the spine cut-out is shown, and only when it already passes `CROP_SHOWN_SQL`. No shelf or room photo, reader, user id or home library is shown. Only books approved at public libraries get the panel.

### 2. A page for each model, under `/models`
- **The overview** is one card per model:
  - its role, base model and size;
  - a **badge**: "trained for Seferehov", "fine-tuned for Seferehov", "ready-made" or "rule";
  - the version it arrived in;
  - calls in the last 30 days, median and 90th-percentile time;
  - one quality number with its source:
    - ScoutReader 2: how often the big model agrees (shadow check);
    - OCR guard: the pass rate;
    - catalogues: the hit rate per source from `lookup_source_daily`;
    - confidence: approval rates by band.
- **The detail page** for each model:
  - charts of calls per day and the time distribution, following the dataviz skill;
  - its history: versions, lab experiments with dates and benchmark numbers;
  - for models trained here, the training data, in summary (for example "350,000 synthetic title lines in 24 fonts, 3,000 synthetic shelves, 222 real spines"), the hardware (one GTX 1080, 8 GB) and the pass marks;
  - a link to the matching blog post.
- **Catalogue sources** get their own section: each free, open source with its hit rate, median time and terms (no paid APIs).

### 3. The pipeline and its history, at `/models/pipeline`
- A diagram of the flow, from photo to approved book, with each rule's threshold shown:
  - OCR guard 0.5;
  - blank cut-out above 25% hidden;
  - auto-approve at 75 and above;
  - the confidence table;
  - the 300 m "far scan" rule.
- A timeline of versions v0.1 → today, from `docs/VERSIONS.md` plus the 1 Dec ScoutReader 2 switch, with a chart of books found and seconds per book on the frozen fixed-9 benchmark.
- "What changed and why" entries in plain language, including the failures that were measured and reverted (for example the 2B corrector, and the line recognizer fine-tune 35.6% → 17.8%).

### 4. Outside links to the creator's blog
- On `/models`, `/models/pipeline` and About, a box headed: "Outside links: from Seferehov to the creator's blog (amiheines.com)".
- An ↗ icon, `rel="noopener"`, opening in a new tab. Hebrew readers get the `-he` post where one exists.
- The posts:
  - seferehov-local-ai-8gb-gpu-claude-code (28 Oct)
  - seferehov-ten-days-later-measured (8–9 Nov)
  - seferehov-night-shift-shaky-hands (15 Nov)
  - seferehov-app-works-for-you (24 Nov)
  - seferehov-measured-version-by-version (1 Dec)
  - one-8gb-graphics-card-six-business-jobs (3 Dec)
- A post is shown only after it is live: the list is filtered by date at build or serve time.

## How it is built
1. **One registry of the models** (new `server/src/models-registry.js`). For each model:
   - id, name (our own names only for models we trained), role, base model, size;
   - `origin`: trained / fine-tuned / ready-made / rule;
   - the setting it is controlled by, the version it arrived in, the lab experiments with their numbers, its blog posts.

   The model pages, the book panel, the `/en` page and FEATURES.md all use it.
2. **Time for every step.** In `vision.js`, add `ms` as a field to the trace steps that lack it: spine-cutter (now only inside the note text, line 1087), fitter, Tesseract, crop-read's upright decision, script guard. Also add the catalogue checks as trace steps with `ms`, alongside `lookup_calls`.
3. **A table of model calls**, `model_calls`, written alongside the trace: model id, step kind, ms, ok, scan_id, item_id, at.
   - A small daily roll-up, `model_stats_daily` (calls, median ms, p90), so public pages stay fast.
   - A backfill script, `server/scripts/model-calls-backfill.js`, reads the trace files of the past year (365 days) and is idempotent.
4. **Public read-only API, cached for 10 minutes:**
   - `/api/models`
   - `/api/models/:id` (daily series, time histogram)
   - `/api/models/pipeline` (rules and thresholds read live from `config.js` and `confidence.js`, so they never drift)
   - `/api/books/:id/how`: a cleaned trace for one approved spine at a public library. Steps are allow-listed; meta, user and location, shelf images, test scans (`test-…`) and home libraries are removed.
5. **Web:**
   - new views `models.js`, `model.js`, `pipeline.js`;
   - the panel in `views/book.js`, from the timeline in `web/src/steps.js` (already used in the queue);
   - a menu entry inside About: "🔬 מתחת למכסה המנוע / Under the hood";
   - Hebrew and English texts in `i18n.js`.
6. **For researchers:** a "download the numbers" link on each model page, with CSV and JSON of daily aggregates only (no images, no text read from homes).
7. **Smaller fixes on the way:**
   - update the out-of-date `/en` model description (enpage.js);
   - fix the `/admin/trace` text that says traces are kept 30 days (it is 365);
   - fix the `fast_read.py` docstring that still says A5;
   - update `docs/SCAN_PIPELINE.md` §6 (dated 10 Nov) from the registry.

## Decisions (Ami, 1 Dec 2026)
- **Big model questions and answers:** shown on public book pages, behind a "show" button.
- **Source code:** linked. The app repo github.com/amih/seferehov is public; each model page and pipeline step links to its file (for example spines/spine_server.py, fastread/fast_read.py, server/src/vision.js), pinned to the deployed commit. The lab repo stays private: its experiments are summarised, not linked.
- **Scanning reader's name:** opt-in, month only.
  - A new Settings switch, `users.credit_scans`, off by default: "הציגו את שמי כמי שצילם, בספרים בספריות רחוב".
  - When it is on, the book page shows "צולם על ידי <screen name>, <month year>" on books from street libraries only, never from homes. No day, hour or exact visit.
  - The model timeline itself stays anonymous.
  - The reader page `/r/:id` shows totals, "צילם/ה N ספרים ב־M ספריות", without places or dates.
  - Turning it off removes the name everywhere at once: forget the cached pages and send IndexNow.
  - Test: no name appears on a page or JSON-LD for readers with it off, or for home scans.

## Verification
- **Tests:**
  - unit tests for the trace cleaning: no `user_id`, location, shelf image or home library can come out; test scans are excluded;
  - registry against the env (every enabled model has an entry);
  - backfill idempotence;
  - API caching.
- **Backfill numbers checked by hand** against `fast-reads-report.js` and the `lookup_source_daily` view for the same days.
- **Playwright on a phone, Hebrew and English:** book page → panel → model page → pipeline → outside blog link opens amiheines.com in a new tab. Axe check. Charts checked with the dataviz validator, light and dark.
- **Privacy review:** dump `/api/books/:id/how` for 20 random books and grep for user ids, coordinates, `test-`, and home-library codes.
- **Docs:** FEATURES.md plus the PDF updated. Deploy only when no scan is queued or processing.

---

# Part C: Home libraries, shelves, people with shared interests, and book reviews (Ami, 1 Dec 2026)

## Context
Ami wants the app to make obvious that it is not only for street libraries. It is also for home libraries, private or public:
- a reader can keep some shelves private and others public;
- people can connect over shared interests;
- readers can write a review of a book they read, a recommendation, or a "looking for".

The book's public page then shows their screen name and text, which helps search engines and builds community.

**Much of this already exists but is hidden** (found in the code):
- **Home books:** `my_books`, a row per book, private by default.
  - A whole photo can be made public: `PUT /api/scans/:id/public`, `where.js:72-85`.
  - So can one book: `PUT /api/my-books/:id/public`, `mybooks.js:254-263`.
  - Going public needs a screen name and a home town; the address is never shown.
- **Public pages:**
  - the reader page `/r/:id`, server-rendered with schema.org ProfilePage (`seo.js:697-740`);
  - a shelf photo page `/s/:id` (`seo.js:655-695`);
  - the book page `/b/:id`, which lists "on the shelf of <name>, <town>" (`seo.js:571-577`).
- **Reviews are built:**
  - `book_reviews` holds stars 1–5 and answers (summary / liked / recommend to / when), `server/src/reviews.js`;
  - shown on the book page with schema.org Review and aggregateRating JSON-LD;
  - 30 points for the first review;
  - a check for phone numbers and e-mails, and for text copied from the blurb;
  - admin hiding;
  - sitemaps and IndexNow already include reviewed books.

**What is missing:**
- shelves as their own thing (today a "shelf" is one photo);
- a public "looking for" (watches are private and only match street libraries);
- any way to follow or contact a reader, or to find readers with similar taste;
- a privacy and profanity check on review text, and a "report" button;
- review dates in the sitemap's `lastmod` (`seo.js:888-891`);
- a page for a book found only in private homes, which still gets created (no names leak, but it is still a page).

## What readers will see

### 1. "Your library too": make it obvious
- **The map's empty state, the About page, the comic's last frame and the first sign-in screen** say it in one line: "ספרחוב: ספריות רחוב, וגם הספרייה שלכם בבית. אפשר להשאיר אותה פרטית, או לשתף מדפים ולמצוא קוראים עם טעם דומה."
- **The profile** gets a first tab, **"הספרייה שלי"** (it replaces the flat "my books" list).
  - Shelves appear as cards, each with a 🔒 private / 🌍 public switch, its book count and its latest photo.
- **After a home scan**, the photos go into the last shelf used.
  - No question is asked, per Ami's rule that captures are never blocked by a button.
  - A gentle line offers "להעביר למדף אחר / לשתף את המדף הזה".

### 2. Shelves with privacy
- **A new `shelves` table:** id, user_id, name, `visibility` private/public, sort, cover photo, created_at.
- **Linked:** `scans.shelf_id` and `my_books.shelf_id`.
- **A shelf's privacy sets its books' privacy.** A single book can still differ (the existing `my_books.public` stays as the override).
- **Migration:**
  - each reader with home books gets a shelf "המדף שלי" (private);
  - each public photo becomes a public shelf, named from its date.
- **Public shelf pages** at `/r/:id/shelf/:sid`. They take over from `/s/:id`, which redirects there.
  - They are server-rendered, with schema.org `ItemList` of `Book`.
  - Only the screen name and the town are shown.
- **The reader page `/r/:id`** shows:
  - public shelves;
  - reviews;
  - "looking for";
  - interest tags taken from the authors and subjects on their public shelves.
- **Optional "open to visitors"** for a home library that lends to neighbours: a pin on the map at a rough position the reader chooses (rounded to about 300 m), never the address. Off by default.

### 3. Reviews, recommendations and "looking for"
- **One "my opinion" box on every book page,** in three kinds:
  - ⭐ "קראתי": stars plus text, the existing review;
  - 👍 "ממליץ/ה": a short "for whom" (the existing `recommend_to` answer, made its own kind);
  - 🔎 "מחפש/ת את הספר": public, with an optional note.
- **Prompts at the right moments,** never required:
  - after "לקחתי אותו" at a library: "קראתם? ספרו במשפט";
  - in "הספרייה שלי" on books marked read;
  - after approving books from a scan.
- **"Looking for" builds on watches.** A watch gets `public bool` (a new column on `book_watches`, `finder.js`).
  - The book page shows "3 קוראים מחפשים את הספר".
  - The matching job (`finder.js:220`) now also matches **public home shelves and offers**, not only street libraries. The seeker gets a push or e-mail: "the book is on <name>'s public shelf in <town>, contact?".
- **The public book page** (`seo.js` `bookPage`) shows, under the reviews, two sections:
  - "ממליצים" (screen name, avatar, a link to `/r/`, the text);
  - "מחפשים".
- **For search engines:**
  - Recommendations become `Review` items in the JSON-LD.
  - "Looking for" stays out of the JSON-LD.
  - `lastmod` includes the time of the latest review or recommendation.
  - The page title gains "· המלצות קוראים" when there are any.

### 4. Connecting readers with shared interests
- **"קוראים עם טעם דומה"** on your library tab and on reader pages.
  - The score is overlap: shared books on public shelves, plus shared authors, plus "looking for" ↔ "has it".
  - It uses only public data, computed nightly into a `reader_matches` table.
- **Follow a reader** (a new `follows` table), to be told about their new public shelves and reviews.
  - Notifications are a daily digest, never one per item.
- **Contact through the app, by e-mail relay,** like the existing offers contact (`offers.js:89-108`):
  - the reader's e-mail is never shown;
  - an "allow messages from readers" switch, off by default, in a new privacy section of Settings;
  - a limit through `guard.js` (tighter for new readers);
  - block and report buttons.

### 5. Safety and moderation for user text
- **Every review, note, message and shelf name** is checked by:
  - the existing `patternCheck` (phone numbers, e-mails);
  - the LLM `checkPrivate` already used for library edits (`edits.js:57`), now also run on reviews, offer notes and messages;
  - a small Hebrew and English profanity list.
- **New readers (trust 0)** — their first 3 texts wait in the existing review queue. After that they go live at once.
- **A "report" link** on every review, recommendation and reader page.
  - It feeds the admin list (`/api/admin/reviews`) and the suspicion score (`suspect.js`).
- **Pages for books found only in private homes:** stop creating a public book page for them unless the book also has a public review, shelf or library (`seo.js:404-407`).

### 6. Points (thanks, not work)
- A first review stays at 30.
- A recommendation: 15.
- A first public shelf: 50.
- A "looking for" that was found and handed over: 40 to both readers.
- A toast thanks the reader each time, shown with the points.
- All of them stay under the daily cap (`KARMA_DAY_CAP`).

## Critical files
- **db:** a new migration with `shelves`, `scans.shelf_id`, `my_books.shelf_id`, `book_watches.public`, `follows`, `reader_matches`, `review_reports`, `users.allow_messages` / `users.open_home` / `users.open_home_point`.
- **server:**
  - `mybooks.js`, `where.js`, `seo.js` (`bookPage`, `readerPage`, the shelf page, the sitemap's `lastmod`), `reviews.js` (kinds, checks);
  - `finder.js` (public watches, matching homes and offers), `offers.js` (relay reused);
  - new `shelves.js`, `social.js` (follows, matches, messages);
  - `privacy.js` / `edits.js` (`checkPrivate` reuse), `guard.js`, `suspect.js`, `config.js` POINTS;
  - `capture.js` / `situation.js` (the default shelf).
- **web:**
  - `views/me.js` (the "הספרייה שלי" tab, shelves), `my-books.js`, `views/book.js` and `src/review.js` (the opinion box), `views/settings.js` (privacy);
  - `map.js` (open-home pins, rough position), `menu.js`, `i18n.js` (he and en).
- **docs:** FEATURES.md plus the PDF.

## Decisions (Ami, 1 Dec 2026)
- **"Open to visitors" map pin** for home libraries: yes, but later, after shelves and reviews (off by default, rough position only).
- **Messages between readers:** e-mail relay first.
- **New readers' first 3 texts** wait for review: yes.

## Verification
- **Migration test** on a copy of production:
  - every home book lands on a shelf;
  - public photos become public shelves;
  - no private book becomes public. Compare the public counts before and after: they must be equal.
- **Server tests:**
  - shelf privacy against the per-book override;
  - a public "looking for" matches a public shelf and an offer, but never a private shelf;
  - `checkPrivate` and the profanity filter on reviews;
  - the first-3-texts queue for trust 0;
  - the message relay limit and block;
  - no address and no exact pin ever appear in `/r/` and `/b/` HTML or JSON-LD (grep the test output for coordinates and street words).
- **SEO:**
  - Google's Rich Results Test on a book page with reviews and on a shelf page; `lastmod` changes after a review; IndexNow is sent;
  - home-only books get no page.
- **Playwright on a phone, Hebrew and English:**
  - scan at home → the shelf card appears;
  - make it public → the reader page shows it;
  - another reader marks the same book "looking for" and is told;
  - write a review → it appears on `/b/` with the screen name;
  - report it → it shows in the admin list.
- **Deploy** per stage, only when no scan is queued or processing.
