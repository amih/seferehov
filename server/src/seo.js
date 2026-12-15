// Pages for search engines. Every app URL gets index.html with its own <title>, meta,
// canonical/hreflang, JSON-LD and readable HTML inside <main>; the app replaces that HTML
// when it starts. Rendered from the live database on each request (60 s cache), so new
// libraries and book reports show up right away.
//   /             home: what Seferehov is + towns in Israel + countries
//   /places       countries
//   /c/:cc        towns in one country
//   /p/:id-:slug  one town: its libraries and the books on them
//   /l/:code      one library
//   /b/:id-:slug  one book: its covers, the text printed on them, its codes, where it is,
//                 and what readers wrote about it
//   /r/:id-:slug  one reader: the books they read, rated and recommend
//   /s/:id        one shelf photo: the books read off it, outlined and linked
// Also /robots.txt and /sitemap.xml (+ /sitemaps/*.xml).
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.js';
import { one, many } from './db.js';
import { escapeHtml as esc } from './util.js';
import { PRESENT_BOOKS_SQL, TAKEN_BOOKS_SQL } from './locations.js';
import { normTitle } from './vision.js';
import { BOOK_REVIEWS_SQL, READER_REVIEWS_SQL, QUESTIONS, hasText } from './reviews.js';
import { OFFERS_SQL } from './offers.js';
import { nliCredit, nliRecordUrl } from './books.js';
import { translate } from '../../web/src/i18n.js';
import { privacyHtml } from '../../web/src/privacy-text.js';
import { comicHtml, comicText, comicImages, COMIC_CARD } from '../../web/src/comic.js';
import { levelOf } from '../../web/src/levels.js';
import { modelsHtml, modelsTitle, modelsDesc, cachedStats, deployedCommit } from './models.js';

const LANGS = ['he', 'en'];

// A library page is worth a search engine's time only once there is something of its own on
// it: readers added, checked, edited or reported books there, or it is in Israel. The ~48k
// untouched OpenStreetMap shelves abroad all read the same, so they get noindex and stay out
// of the sitemap (Google folded them together as duplicates).
export const LIB_INDEXED = `(l.source = 'user' OR l.last_checked_at IS NOT NULL
  OR EXISTS (SELECT 1 FROM sightings s WHERE s.location_id = l.id AND s.status = 'approved')
  OR EXISTS (SELECT 1 FROM location_checks c WHERE c.location_id = l.id)
  OR EXISTS (SELECT 1 FROM location_edits e WHERE e.location_id = l.id AND e.status = 'approved')
  OR l.place_id IN (SELECT id FROM places WHERE country = 'IL'))`;
const SITEMAP_CHUNK = 40000;
const CACHE_MS = 60_000;

// ---- index.html from the web build, re-read after a deploy
let shell = { mtime: 0, html: '' };
function indexHtml() {
  const file = join(config.webDist, 'index.html');
  const { mtimeMs } = statSync(file);
  if (mtimeMs !== shell.mtime) shell = { mtime: mtimeMs, html: readFileSync(file, 'utf8') };
  return shell.html;
}

const cache = new Map();
// Concurrent requests for one page share the computation in flight.
function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && hit.at > Date.now() - CACHE_MS) return hit.p;
  const p = Promise.resolve().then(fn);
  cache.set(key, { at: Date.now(), p });
  p.catch(() => cache.delete(key));
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  return p;
}

// A page changed (a review was written): drop its cached copies, in both languages.
export function forgetPages(path) {
  for (const key of cache.keys()) {
    const p = key.slice(2);
    if (p === path || p.startsWith(`${path}-`)) cache.delete(key);
  }
}

const countryName = (cc, lng) => {
  try { return new Intl.DisplayNames([lng], { type: 'region' }).of(cc) ?? cc; } catch { return cc; }
};
const placeName = (p, lng) => (lng === 'he' && p.name_he) || p.name;
const placePath = (p) => `/p/${p.id}-${p.slug}`;
const withLang = (path, lng) => (lng === 'he' ? path : `${path}?lang=en`);
const fmtDate = (d, lng) => new Date(d).toLocaleDateString(lng === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

// Latest report per (library, book); a book is "on the shelf" if that report is seen/added.
const PRESENT_CTE = `present AS (
  SELECT * FROM (
    SELECT DISTINCT ON (s.location_id, s.book_id) s.location_id, s.book_id, s.kind, s.created_at
      FROM sightings s
     WHERE s.status = 'approved' AND s.location_id = ANY($1)
     ORDER BY s.location_id, s.book_id, s.created_at DESC) x
   WHERE kind IN ('seen', 'added'))`;

function libList(libs, T, lng) {
  return `<ul>${libs.map((l) => `<li><a href="${withLang(`/l/${l.code}`, lng)}">${esc(l.name || T('free_library'))}</a>${
    l.books ? ` — ${T('seo.n_books', { n: l.books })}` : ''}</li>`).join('')}</ul>`;
}
// A book's own page: /b/<id>-<title words> (Hebrew letters kept; the words are ignored).
export const bookSlug = (title) => normTitle(title).split(' ').filter(Boolean).slice(0, 8).join('-').slice(0, 80);
export const readerPath = (u) => `/r/${u.id}${bookSlug(u.screen_name) ? `-${encodeURIComponent(bookSlug(u.screen_name))}` : ''}`;
const stars = (n) => (n ? `<span class="stars" aria-label="${n}/5">${'★'.repeat(n)}${'☆'.repeat(5 - n)}</span>` : '');
// One review: the stars, then each guided question the reader answered, with the question.
function reviewHtml(r, T, lng, { who = true } = {}) {
  const a = r.answers ?? {};
  return `<article class="review">
    <p class="review-head">${who ? `<a href="${withLang(readerPath({ id: r.user_id, screen_name: r.screen_name }), lng)}">${esc(r.screen_name)}</a> ` : ''}${stars(r.rating)}
      <span class="muted small">${hasText(a) ? '' : `${T('review.read_it_short')} · `}${fmtDate(r.updated_at, lng)}</span></p>
    ${QUESTIONS.filter((k) => a[k]).map((k) => `<p><span class="q">${T(`review.q_${k}`)}</span><br><bdi dir="auto">${esc(a[k]).replace(/\n/g, '<br>')}</bdi></p>`).join('')}
  </article>`;
}
const reviewBody = (a) => QUESTIONS.filter((k) => a?.[k]).map((k) => a[k]).join('\n\n');
// ---- Does a book's page show the book readers photographed? (12 Nov 2026)
// Old catalogue matches that were approved by mistake would otherwise be indexed under the
// wrong title: book 95, a cover reading "ארוחת הערב / הרמן קוך", was shown as a 1988 dinner
// booklet. The main title (before ':') must be found in what was read off the book's own
// photos: its spine readings and its cover text. A page that fails gets noindex and stays
// out of the sitemap until a person fixes the book (scripts/book-fit.js lists them).
// Nothing read (a barcode, a reader typed it): trusted.
export const BOOK_EVIDENCE_SQL = `
  SELECT b.id, b.title, b.authors, concat_ws(' ',
    (SELECT string_agg(concat_ws(' ', i.title, i.author), ' ') FROM scan_items i
      WHERE i.book_id = b.id AND i.decision = 'approved'),
    (SELECT string_agg(p.ocr_text, ' ') FROM photos p WHERE p.ocr_text IS NOT NULL AND p.kind IN ('cover', 'back') AND p.id IN (
      SELECT unnest(ARRAY[s.photo_id, s.back_photo_id]) FROM sightings s WHERE s.book_id = b.id AND s.status = 'approved'
      UNION SELECT unnest(ARRAY[m.photo_id, m.back_photo_id]) FROM my_books m WHERE m.book_id = b.id))) AS evidence
    FROM books b WHERE b.id = ANY($1::bigint[])`;

export function titleFits(title, evidence, authors = []) {
  const norm = (t) => normTitle(t).replace(/יי/g, 'י').replace(/וו/g, 'ו'); // היהודייה / היהודיה
  const ev = ` ${norm(evidence)} `;
  if (ev.trim().length < 3) return true;
  // A word counts if found as is, without its first letter (Hebrew prefixes ה/ו/ב/ל, and
  // OCR's look-alike first letters: "חרמן" for "הרמן") or without its last ("ויטיאל").
  const has = (w) => ev.includes(w) || (w.length >= 4 && (ev.includes(w.slice(1)) || ev.includes(w.slice(0, -1))));
  const share = (t) => {
    const words = norm(t).split(' ').filter((w) => w.length >= 2).slice(0, 6);
    return words.length ? { n: words.length, fit: words.filter(has).length / words.length } : null;
  };
  // Any part of the title will do: the main title, or a subtitle of two words or more
  // ("You Can Win: Winners Don't Do Different Things", "Penguin Readers: The Knight's Tale").
  const parts = String(title ?? '').split(/[:;]| [-–—] /).map(share).filter(Boolean);
  if (!parts.length) return true;
  if (parts.some((p, i) => (i === 0 || p.n >= 2) && p.fit >= 0.6)) return true;
  // Half the main title, and an author's name: "Eleanor & Park" read as "Park / Rainbow Rowell".
  const author = (authors ?? []).some((a) => norm(a).split(' ').some((w) => w.length >= 3 && has(w)));
  return parts[0].fit >= 0.5 && author;
}

// Ids of the given books whose page fails titleFits.
export async function doubtfulBooks(ids) {
  if (!ids.length) return new Set();
  const rows = await many(BOOK_EVIDENCE_SQL, [ids]);
  return new Set(rows.filter((r) => !titleFits(r.title, r.evidence, r.authors)).map((r) => Number(r.id)));
}

export const bookPath = (b) => `/b/${b.id}${bookSlug(b.title) ? `-${encodeURIComponent(bookSlug(b.title))}` : ''}`;
function bookList(books, lng = 'he') {
  return `<ul>${books.map((b) => {
    const href = b.id ? withLang(bookPath(b), lng) : b.code ? `/l/${b.code}` : null;
    return `<li>${href ? `<a href="${href}">` : ''}<strong>${esc(b.title)}</strong>${href ? '</a>' : ''}${
      b.authors?.length ? ` — ${esc(b.authors.join(', '))}` : ''}${b.year ? ` (${b.year})` : ''}</li>`;
  }).join('')}</ul>`;
}
function placeLinks(places, T, lng) {
  return `<ul class="place-links">${places.map((p) => `<li><a href="${withLang(placePath(p), lng)}">${esc(placeName(p, lng))}</a> (${T('seo.n_libs', { n: p.n })})</li>`).join('')}</ul>`;
}
const breadcrumbs = (items) => ({
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: config.baseUrl + path })),
});

// ---- page renderers: each returns { title, description, html, jsonld } or null (404)

async function homePage(lng, T) {
  const il = await many(
    `SELECT p.id, p.slug, p.name, p.name_he, count(*)::int AS n
       FROM locations l JOIN places p ON p.id = l.place_id
      WHERE l.status = 'approved' AND p.country = 'IL'
      GROUP BY p.id ORDER BY n DESC, p.population DESC`);
  const countries = await countryCounts();
  return {
    title: T('seo.home_title'),
    description: T('seo.home_desc'),
    html: `<h1>${T('seo.home_h1')}</h1><p>${T('seo.home_lead')}</p>
      <p>${T('shelves.note_html')}</p>
      <h2>${T('seo.israel')}</h2>${placeLinks(il, T, lng)}
      <h2>${T('seo.world')}</h2>${countryLinks(countries.slice(0, 30), T, lng)}
      <p><a href="${withLang('/places', lng)}">${T('seo.all_countries')}</a></p>`,
    jsonld: [{
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: T('app.name'),
      alternateName: ['ספרחוב', 'Seferehov', 'ספר רחוב'],
      url: config.baseUrl + '/',
      inLanguage: lng,
      description: T('seo.home_desc'),
      publisher: { '@type': 'Person', name: 'Ami Heines', email: 'ami@seferehov.com' },
    }],
  };
}

function countryCounts() {
  return cached('countries', () => many(
    `SELECT p.country AS cc, count(*)::int AS n, count(DISTINCT p.id)::int AS places
       FROM locations l JOIN places p ON p.id = l.place_id
      WHERE l.status = 'approved' GROUP BY p.country ORDER BY n DESC`));
}
function countryLinks(rows, T, lng) {
  return `<ul class="place-links">${rows.map((c) => `<li><a href="${withLang(`/c/${c.cc.toLowerCase()}`, lng)}">${esc(countryName(c.cc, lng))}</a> (${T('seo.n_libs', { n: c.n })})</li>`).join('')}</ul>`;
}

async function placesPage(lng, T) {
  const rows = await countryCounts();
  const n = rows.reduce((a, c) => a + c.n, 0);
  return {
    title: T('seo.places_title'),
    description: T('seo.places_lead', { n, countries: rows.length }),
    html: `<h1>${T('seo.places_h1')}</h1><p>${T('seo.places_lead', { n, countries: rows.length })}</p>${countryLinks(rows, T, lng)}`,
    jsonld: [breadcrumbs([[T('app.name'), '/'], [T('seo.places_h1'), '/places']])],
  };
}

async function countryPage(lng, T, cc) {
  cc = cc.toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return null;
  const rows = await many(
    `SELECT p.id, p.slug, p.name, p.name_he, count(*)::int AS n, bool_or(${LIB_INDEXED}) AS indexed
       FROM locations l JOIN places p ON p.id = l.place_id
      WHERE l.status = 'approved' AND p.country = $1
      GROUP BY p.id ORDER BY n DESC, p.population DESC LIMIT 2000`, [cc]);
  if (!rows.length) return null;
  const country = countryName(cc, lng);
  const inCountry = T('seo.in', country);
  const n = rows.reduce((a, p) => a + p.n, 0);
  return {
    title: T('seo.country_title', { inCountry }),
    description: T('seo.country_lead', { n, places: rows.length, inCountry }),
    noindex: !rows.some((p) => p.indexed),
    html: `<h1>${T('seo.country_h1', { inCountry })}</h1><p>${T('seo.country_lead', { n, places: rows.length, inCountry })}</p>${placeLinks(rows, T, lng)}`,
    jsonld: [breadcrumbs([[T('app.name'), '/'], [T('seo.places_h1'), '/places'], [country, `/c/${cc.toLowerCase()}`]])],
  };
}

async function placePage(lng, T, id) {
  const p = await one('SELECT *, ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lon FROM places WHERE id = $1', [id]);
  if (!p) return null;
  const libs = await many(
    `SELECT l.id, l.code, l.name, l.created_at, ${LIB_INDEXED} AS indexed,
            (SELECT max(s.created_at) FROM sightings s WHERE s.location_id = l.id AND s.status = 'approved') AS last_report
       FROM locations l WHERE l.place_id = $1 AND l.status = 'approved'
      ORDER BY l.name NULLS LAST, l.id LIMIT 500`, [id]);
  if (!libs.length) return null;
  const ids = libs.map((l) => l.id);
  const books = await many(
    `WITH ${PRESENT_CTE}
     SELECT b.id, b.title, b.authors, b.year, l.code, pr.location_id
       FROM present pr JOIN books b ON b.id = pr.book_id JOIN locations l ON l.id = pr.location_id
      ORDER BY pr.created_at DESC LIMIT 300`, [ids]);
  const perLib = new Map();
  for (const b of books) perLib.set(b.location_id, (perLib.get(b.location_id) ?? 0) + 1);
  for (const l of libs) l.books = perLib.get(l.id) ?? 0;
  libs.sort((a, b) => b.books - a.books);
  const nearby = await many(
    `SELECT p.id, p.slug, p.name, p.name_he, count(*)::int AS n
       FROM places p JOIN locations l ON l.place_id = p.id AND l.status = 'approved'
      WHERE p.id <> $1 AND ST_DWithin(p.geom, ST_MakePoint($2, $3)::geography, 40000)
      GROUP BY p.id ORDER BY min(p.geom::geometry <-> ST_SetSRID(ST_MakePoint($2, $3), 4326)) LIMIT 12`, [id, p.lon, p.lat]);
  const name = placeName(p, lng);
  const inPlace = T('seo.in', name);
  const country = countryName(p.country, lng);
  const updated = [...libs.map((l) => l.last_report ?? l.created_at)].sort().pop();
  return {
    title: T('seo.place_title', { inPlace }),
    description: T('seo.place_desc', { n: libs.length, inPlace }),
    lastmod: updated,
    noindex: !libs.some((l) => l.indexed),
    html: `<h1>${T('seo.place_h1', { inPlace })}</h1>
      <p>${T('seo.place_lead', { n: libs.length, books: books.length, inPlace })}</p>
      <p class="muted small">${T('seo.updated', { date: fmtDate(updated, lng) })} · <a href="${withLang(`/c/${p.country.toLowerCase()}`, lng)}">${esc(country)}</a> ·
        <a href="/?at=${p.lat.toFixed(4)},${p.lon.toFixed(4)},14">${T('seo.open_map')}</a></p>
      <h2>${T('seo.libraries')}</h2>${libList(libs, T, lng)}
      ${books.length ? `<h2>${T('seo.books_now', { inPlace })}</h2>${bookList(books, lng)}` : ''}
      ${nearby.length ? `<h2>${T('seo.nearby')}</h2>${placeLinks(nearby, T, lng)}` : ''}
      <hr><p class="small">${T('shelves.note_html')}</p>`,
    jsonld: [
      breadcrumbs([[T('app.name'), '/'], [country, `/c/${p.country.toLowerCase()}`], [name, placePath(p)]]),
      {
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        name: T('seo.place_h1', { inPlace }),
        itemListElement: libs.slice(0, 100).map((l, i) => ({ '@type': 'ListItem', position: i + 1, url: `${config.baseUrl}/l/${l.code}`, name: l.name || T('free_library') })),
      },
    ],
  };
}

async function libraryPage(lng, T, code) {
  const l = await one(
    `SELECT l.*, ST_Y(l.geom::geometry) AS lat, ST_X(l.geom::geometry) AS lon,
            p.id AS pid, p.slug AS pslug, p.name AS pname, p.name_he AS pname_he, p.country,
            ${LIB_INDEXED} AS indexed
       FROM locations l LEFT JOIN places p ON p.id = l.place_id
      WHERE l.code = $1 AND l.status = 'approved'`, [code.toUpperCase()]);
  if (!l) return null;
  const books = await many(PRESENT_BOOKS_SQL, [l.id]);
  const taken = await many(TAKEN_BOOKS_SQL, [l.id]);
  const nearby = await many(
    `SELECT l2.code, l2.name, 0 AS books FROM locations l2
      WHERE l2.status = 'approved' AND l2.id <> $1 AND ST_DWithin(l2.geom, $2::geography, 5000)
      ORDER BY EXISTS (SELECT 1 FROM sightings s WHERE s.location_id = l2.id AND s.status = 'approved') DESC,
               l2.geom::geometry <-> $2::geometry LIMIT 8`, [l.id, l.geom]);
  const shelves = await shelvesOf('location_id = $1', [l.id], 12);
  const place = l.pid ? { id: l.pid, slug: l.pslug, name: l.pname, name_he: l.pname_he } : null;
  const pName = place ? placeName(place, lng) : null;
  const inPlace = pName ? T('seo.in', pName) : '';
  const country = l.country ? countryName(l.country, lng) : '';
  // Unnamed (most OpenStreetMap shelves): "Street library in <town>", plus the code so titles differ.
  const name = l.name || (inPlace ? T('seo.unnamed', { inPlace }) : T('free_library'));
  const updated = books[0]?.last_seen ?? l.last_checked_at ?? l.created_at;
  return {
    title: l.name ? T('seo.lib_title', { name, inPlace }) : `${name} · ${l.code} | ${T('app.name')}`,
    description: T('seo.lib_desc', { inPlace, books: books.length }),
    lastmod: updated,
    noindex: !l.indexed,
    html: `<h1>${esc(name)}</h1>
      <p>${T('seo.lib_lead', { inPlace, country: esc(country) })}</p>
      ${l.description ? `<p>${esc(l.description)}</p>` : ''}
      <p class="muted small">${T('seo.updated', { date: fmtDate(updated, lng) })}${place ? ` · <a href="${withLang(placePath(place), lng)}">${esc(T('seo.place_h1', { inPlace }))}</a>` : ''}
        · <a href="https://www.google.com/maps/dir/?api=1&amp;destination=${l.lat},${l.lon}">${T('loc.directions')}</a></p>
      <h2>${T('loc.shelf')} (${books.length})</h2>
      ${books.length ? bookList(books, lng) : `<p>${T('loc.no_books')}</p>`}
      ${shelves.length ? `<h2>${T('seo.lib_shelves')}</h2>${shelfThumbs(shelves, T, lng, name)}` : ''}
      ${taken.length ? `<h2>${T('loc.taken_title')} (${taken.length})</h2>${bookList(taken, lng)}` : ''}
      ${nearby.length ? `<h2>${T('seo.nearby_libs')}</h2>${libList(nearby, T, lng)}` : ''}
      <hr><p class="small">${T('shelves.note_html')}</p>`,
    jsonld: [
      ...(place ? [breadcrumbs([[T('app.name'), '/'], [country, `/c/${l.country.toLowerCase()}`], [pName, placePath(place)], [name, `/l/${l.code}`]])] : []),
      {
        '@context': 'https://schema.org',
        '@type': 'Place',
        name,
        description: T('seo.lib_lead', { inPlace, country }),
        url: `${config.baseUrl}/l/${l.code}`,
        geo: { '@type': 'GeoCoordinates', latitude: l.lat, longitude: l.lon },
        ...(place ? { containedInPlace: { '@type': 'City', name: pName, url: config.baseUrl + placePath(place) } } : {}),
        isAccessibleForFree: true,
        publicAccess: true,
      },
    ],
  };
}

// Cover photos that may be shown publicly: those reported at a library, and those taken
// at home only when they were cut out to the cover itself (nothing of the home shows).
export const BOOK_PHOTOS_SQL = `
  SELECT p.id, p.kind, p.path, p.thumb_path, p.ocr_text, p.ocr_status, p.created_at FROM photos p
   WHERE p.id IN (
     SELECT unnest(ARRAY[s.photo_id, s.back_photo_id]) FROM sightings s JOIN locations l ON l.id = s.location_id
      WHERE s.book_id = $1 AND s.status = 'approved' AND l.status = 'approved'
     UNION
     SELECT unnest(ARRAY[m.photo_id, m.back_photo_id]) FROM my_books m WHERE m.book_id = $1)
     AND p.kind IN ('cover', 'back')
     AND (COALESCE(p.orig_path, p.path) ~ '_c[a-z0-9]+\\.webp$' OR EXISTS (SELECT 1 FROM sightings s WHERE s.book_id = $1 AND s.status = 'approved' AND p.id IN (s.photo_id, s.back_photo_id)))
   ORDER BY p.created_at DESC`;

// The text read from the book's public cover photos (newest of each side), once it may be
// shown: Latin-script reads at once, Hebrew ones after an admin approved them.
export async function coverTexts(bookId) {
  const photos = await many(BOOK_PHOTOS_SQL, [bookId]);
  const pick = (kind) => photos.find((p) => p.kind === kind && ['auto', 'approved'].includes(p.ocr_status) && p.ocr_text)?.ocr_text ?? null;
  return { front: pick('cover'), back: pick('back') };
}

// Where else to read about the book: by ISBN when there is one, else by title.
function bookLinks(b) {
  const q = encodeURIComponent(`${b.title} ${b.authors?.[0] ?? ''}`.trim());
  const ol = b.isbn13 ? `https://openlibrary.org/isbn/${b.isbn13}`
    : b.source_ids?.openlibrary ? `https://openlibrary.org${b.source_ids.openlibrary}` : `https://openlibrary.org/search?q=${q}`;
  const links = [
    ['Open Library', ol],
    ['Google Books', b.isbn13 ? `https://books.google.com/books?vid=ISBN${b.isbn13}` : `https://www.google.com/search?tbm=bks&q=${q}`],
    ['WorldCat', b.isbn13 ? `https://search.worldcat.org/isbn/${b.isbn13}` : `https://search.worldcat.org/search?q=${q}`],
  ];
  if (b.danacode || /[֐-׿]/.test(b.title)) links.unshift(['סימניה · Simania', `https://simania.co.il/searchBooks.php?query=${q}`]);
  return links;
}

// "Book details from: The National Library of Israel", only for books whose details came from there.
function nliLine(b, T, lng) {
  const c = nliCredit(b);
  if (!c) return '';
  return `<p class="small nli-credit">${T('book.nli_credit')}${c.record ? ` · <a href="${esc(nliRecordUrl(c.record, lng))}" rel="noopener" target="_blank">${T('book.nli_record')}</a>` : ''}</p>`;
}

const isbnShown = (isbn) => (isbn ? `${isbn.slice(0, 3)}-${isbn.slice(3)}` : '');
const danacodeShown = (d) => (d ? `${Number(d.slice(0, 4))}-${Number(d.slice(4, 11))}` : '');

async function bookPage(lng, T, id) {
  const b = await one('SELECT * FROM books WHERE id = $1', [id]);
  if (!b) return null;
  const libs = await many(
    `SELECT * FROM (
       SELECT DISTINCT ON (s.location_id) l.code, l.name, s.kind, s.created_at, p.name AS pname, p.name_he AS pname_he
         FROM sightings s JOIN locations l ON l.id = s.location_id LEFT JOIN places p ON p.id = l.place_id
        WHERE s.book_id = $1 AND s.status = 'approved' AND l.status = 'approved'
        ORDER BY s.location_id, s.created_at DESC) x
      ORDER BY created_at DESC LIMIT 50`, [id]);
  const owned = await one('SELECT 1 FROM my_books WHERE book_id = $1 LIMIT 1', [id]);
  const homes = await many(PUBLIC_HOMES_SQL, [id]);
  const reviewed = await one('SELECT 1 FROM book_reviews WHERE book_id = $1 AND NOT hidden LIMIT 1', [id]);
  if (!libs.length && !owned && !reviewed) return null; // only books readers reported or read have pages
  const photos = await many(BOOK_PHOTOS_SQL, [id]);
  const reviews = await many(BOOK_REVIEWS_SQL, [id]);
  const offers = await many(`${OFFERS_SQL} AND m.book_id = $1 ORDER BY m.offer, m.price NULLS FIRST LIMIT 30`, [id]);
  // Other books now on the shelves this one was seen on: links from book to book, so a
  // search engine that finds one book page finds the others (15 Nov 2026).
  const neighbours = await many(
    `WITH present AS (
       SELECT * FROM (
         SELECT DISTINCT ON (s.location_id, s.book_id) s.location_id, s.book_id, s.kind, s.created_at
           FROM sightings s
          WHERE s.status = 'approved' AND s.location_id IN (
            SELECT location_id FROM sightings WHERE book_id = $1 AND status = 'approved')
          ORDER BY s.location_id, s.book_id, s.created_at DESC) x
        WHERE kind IN ('seen', 'added') AND book_id <> $1)
     SELECT b.id, b.title, b.authors, b.year FROM present pr JOIN books b ON b.id = pr.book_id
      GROUP BY b.id ORDER BY max(pr.created_at) DESC LIMIT 24`, [id]);
  const hidden = await doubtfulBooks(neighbours.map((n) => n.id));
  const shelves = (await many(
    `SELECT x.*, l.name, u.screen_name FROM (${SHELVES_SQL}) x
       LEFT JOIN locations l ON l.id = x.location_id LEFT JOIN users u ON u.id = x.user_id AND x.home
      WHERE x.frame_path IN (SELECT i.frame_path FROM scan_items i
                               LEFT JOIN sightings s ON s.id = i.sighting_id AND s.status = 'approved'
                               LEFT JOIN my_books m ON m.id = i.my_book_id AND m.public
                              WHERE i.decision = 'approved' AND (s.book_id = $1 OR m.book_id = $1))
      ORDER BY x.lastmod DESC LIMIT 6`, [id])).map((sh) => ({ ...sh, name: sh.home ? T('seo.home_lib', { name: sh.screen_name }) : sh.name }));
  const shelfMates = neighbours.filter((n) => !hidden.has(Number(n.id))).slice(0, 12);
  const rated = reviews.filter((r) => r.rating);
  const avg = rated.length ? rated.reduce((a, r) => a + r.rating, 0) / rated.length : null;
  const written = reviews.filter((r) => hasText(r.answers));
  const front = photos.find((p) => p.kind === 'cover');
  const back = photos.find((p) => p.kind === 'back');
  const frontUrl = front ? `/uploads/${front.path}` : b.front_url || b.cover_url;
  const backUrl = back ? `/uploads/${back.path}` : b.back_url;
  const shown = (p) => p && ['auto', 'approved'].includes(p.ocr_status) && p.ocr_text;
  const texts = [['seo.book_front_text', photos.find((p) => p.kind === 'cover' && shown(p))],
    ['seo.book_back_text', photos.find((p) => p.kind === 'back' && shown(p))]].filter(([, p]) => p);
  const here = libs.filter((l) => ['seen', 'added'].includes(l.kind));
  const authors = (b.authors ?? []).join(', ');
  const blurb = b.description || texts.find(([k]) => k === 'seo.book_back_text')?.[1].ocr_text || '';
  // Titles and descriptions in the words people search with: the book, its author, and
  // where it can be had (12 Nov 2026; was "title — author | Seferehov" and the blurb).
  const short = (t, n) => (t.length <= n ? t : `${t.slice(0, n).replace(/\s+\S*$/, '')}…`);
  const townOf = (x) => (x ? (lng === 'he' && x.pname_he) || x.pname : null);
  const town = townOf(here.find((l) => l.pname)) ?? null;
  const give = offers.find((o) => o.offer === 'give'), sale = offers.find((o) => o.offer !== 'give');
  const offerTown = (o) => (o ? (lng === 'he' && o.place_he) || o.place || null : null);
  const homeTown = (h) => (h ? (lng === 'he' && h.pname_he) || h.pname || null : null);
  const where = give ? T('seo.book_where_give', { town: offerTown(give) }) : here.length ? T('seo.book_where_lib', { town })
    : sale ? T('seo.book_where_sale', { town: offerTown(sale) })
    : homes.length ? T('seo.book_where_home', { town: homeTown(homes.find((h) => h.pname)) }) : null;
  const name = T('seo.book_name', { title: short(b.title, 60), authors: short(authors, 30) });
  const lead = T('seo.book_lead', { name: T('seo.book_name', { title: b.title, authors }), where, n: here.length });
  const description = `${lead}${blurb ? ` ${blurb.replace(/\s+/g, ' ')}` : ''}`.slice(0, 155);
  const abs = (u) => (u?.startsWith('/') ? config.baseUrl + u : u);
  const doubtful = (await doubtfulBooks([b.id])).has(Number(b.id));
  return {
    title: `${name}${where ? ` — ${where}` : ''} | ${T('app.name')}`,
    description,
    noindex: doubtful,
    canonical: bookPath(b),
    lastmod: latest(libs[0]?.created_at, homes[0]?.public_at) ?? b.details_at ?? b.created_at,
    html: `<article class="book-public">
      <h1 dir="auto">${esc(b.title)}</h1>
      ${authors ? `<p class="lead" dir="auto">${esc(authors)}</p>` : ''}
      <div id="fix-box"></div>
      ${frontUrl || backUrl ? `<div class="book-covers">${[[frontUrl, T('seo.book_front')], [backUrl, T('seo.book_back')]].filter(([u]) => u)
        .map(([u, cap]) => `<figure><a href="${esc(u)}"><img src="${esc(u)}" alt="${esc(`${cap}: ${b.title}`)}" loading="lazy"></a><figcaption>${cap}</figcaption></figure>`).join('')}</div>` : ''}
      <dl class="book-facts">
        ${b.isbn13 ? `<dt>ISBN</dt><dd dir="ltr">${isbnShown(b.isbn13)}</dd>` : ''}
        ${b.danacode ? `<dt>${T('seo.danacode')}</dt><dd dir="ltr">${danacodeShown(b.danacode)}</dd>` : ''}
        ${b.publisher ? `<dt>${T('seo.publisher')}</dt><dd dir="auto">${esc(b.publisher)}</dd>` : ''}
        ${b.year ? `<dt>${T('seo.year')}</dt><dd>${b.year}</dd>` : ''}
        ${b.language ? `<dt>${T('fix.f.language')}</dt><dd><a href="${`/search?all=1&language=${b.language}${lng === 'he' ? '' : '&lang=en'}`}">${T(`language.${b.language}`)}</a></dd>` : ''}
        ${b.genre ? `<dt>${T('fix.f.genre')}</dt><dd><a href="${`/search?all=1&genre=${b.genre}${lng === 'he' ? '' : '&lang=en'}`}">${T(`genre.${b.genre}`)}</a></dd>` : ''}
      </dl>
      <h2>${T('review.title')}</h2>
      ${reviews.length ? `<p class="review-sum">${T('review.n_read', { n: reviews.length })}${avg ? ` · ${stars(Math.round(avg))} ${avg.toFixed(1)} (${T('review.n_rated', { n: rated.length })})` : ''}</p>
        ${written.map((r) => reviewHtml(r, T, lng)).join('')}
        ${reviews.length > written.length ? `<p class="small">${T('review.also_read')} ${reviews.filter((r) => !hasText(r.answers))
          .map((r) => `<a href="${withLang(readerPath({ id: r.user_id, screen_name: r.screen_name }), lng)}">${esc(r.screen_name)}</a>${r.rating ? ` ${stars(r.rating)}` : ''}`).join(' · ')}</p>` : ''}`
        : `<p class="muted">${T('review.none_yet')}</p>`}
      <div id="review-box"></div>
      ${b.description ? `<h2>${T('seo.book_about')}</h2><p class="blurb" dir="auto">${esc(b.description)}</p>` : ''}
      ${texts.map(([k, p]) => `<h2>${T(k)}</h2><div class="cover-text" dir="auto">${esc(p.ocr_text).replace(/\n{2,}/g, '</p><p>').replace(/\n/g, '<br>').replace(/^/, '<p>')}</p></div>`).join('')}
      <h2>${T('seo.book_where')}</h2>
      ${here.length ? `<ul>${here.map((l) => `<li><a href="${withLang(`/l/${l.code}`, lng)}">${esc(l.name || T('free_library'))}</a>${
        l.pname ? ` · ${esc((lng === 'he' && l.pname_he) || l.pname)}` : ''} · ${T('seo.seen_on', { date: fmtDate(l.created_at, lng) })}</li>`).join('')}</ul>`
        : homes.length ? '' : `<p>${T('seo.book_nowhere')}</p>`}
      ${homes.length ? `<ul class="homes">${homes.map((h) => `<li>${T('seo.on_shelf_of', {
        name: `<a href="${withLang(readerPath({ id: h.user_id, screen_name: h.screen_name }), lng)}">${esc(h.screen_name)}</a>`,
        town: homeTown(h) ? esc(homeTown(h)) : null })}</li>`).join('')}</ul>` : ''}
      ${offers.length ? `<h2>${T('offer.on_page')}</h2><ul class="offers">${offers.map((o) => `<li>
        <b>${o.offer === 'give' ? `🎁 ${T('offer.give')}` : `🏷️ ${T('offer.sale')} · ₪${o.price}`}</b>${o.condition ? ` · ${T(`offer.cond_${o.condition}`)}` : ''}${
        o.place ? ` · ${esc((lng === 'he' && o.place_he) || o.place)}` : ''} · <a href="${withLang(readerPath({ id: o.user_id, screen_name: o.screen_name }), lng)}">${esc(o.screen_name)}</a> · ${fmtDate(o.offered_at, lng)}
        ${o.offer_note ? `<br><span class="small" dir="auto">${esc(o.offer_note)}</span>` : ''}
        <br><button class="btn small" data-offer-contact="${o.id}" data-give="${o.offer === 'give' ? 1 : 0}">✉️ ${T(o.offer === 'give' ? 'offer.contact_give' : 'offer.contact_sale')}</button></li>`).join('')}</ul>` : ''}
      ${shelves.length ? `<h2>${T('seo.book_shelves')}</h2>${shelfThumbs(shelves, T, lng, '', `#b${b.id}`)}` : ''}
      ${shelfMates.length ? `<h2>${T('seo.book_neighbours')}</h2>${bookList(shelfMates, lng)}` : ''}
      <h2>${T('seo.book_more')}</h2>
      <ul class="ext-links">${bookLinks(b).map(([n, u]) => `<li><a href="${esc(u)}" rel="noopener nofollow" target="_blank">${esc(n)}</a></li>`).join('')}</ul>
      ${nliLine(b, T, lng)}
      <hr><p class="small">${T('shelves.note_html')}</p></article>`,
    jsonld: [{
      '@context': 'https://schema.org',
      '@type': 'Book',
      name: b.title,
      ...(authors ? { author: (b.authors ?? []).map((a) => ({ '@type': 'Person', name: a })) } : {}),
      ...(b.isbn13 ? { isbn: b.isbn13 } : {}),
      ...(b.publisher ? { publisher: { '@type': 'Organization', name: b.publisher } } : {}),
      ...(b.year ? { datePublished: String(b.year) } : {}),
      ...(b.language ? { inLanguage: b.language } : {}),
      ...(frontUrl ? { image: abs(frontUrl) } : {}),
      ...(blurb ? { description: blurb.slice(0, 1000) } : {}),
      url: config.baseUrl + bookPath(b),
      ...(b.isbn13 ? { sameAs: [`https://openlibrary.org/isbn/${b.isbn13}`] } : {}),
      ...(offers.length ? { offers: offers.map((o) => ({ '@type': 'Offer', price: o.offer === 'give' ? 0 : o.price, priceCurrency: 'ILS',
        itemCondition: `https://schema.org/${o.condition === 'new' ? 'NewCondition' : 'UsedCondition'}`, availability: 'https://schema.org/InStock',
        ...(o.place ? { availableAtOrFrom: { '@type': 'Place', name: o.place } } : {}) })) } : {}),
      ...(avg ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: avg.toFixed(1), ratingCount: rated.length, bestRating: 5, worstRating: 1 } } : {}),
      ...(written.length ? { review: written.slice(0, 20).map((r) => ({
        '@type': 'Review',
        author: { '@type': 'Person', name: r.screen_name, url: config.baseUrl + readerPath({ id: r.user_id, screen_name: r.screen_name }) },
        datePublished: new Date(r.created_at).toISOString().slice(0, 10),
        reviewBody: reviewBody(r.answers),
        ...(r.rating ? { reviewRating: { '@type': 'Rating', ratingValue: r.rating, bestRating: 5, worstRating: 1 } } : {}),
      })) } : {}),
    }],
  };
}

// ---- shelf photos (15 Nov 2026): /s/<id>, id = the first scan item read off that photo
// (scan_items.frame_path). A street library's photo is shown once a book read off it was
// approved at an approved library (the app shows the same photos on its library book
// view). A home photo only when its reader made it public (scans.public, 16 Nov 2026), and
// only with the books of theirs that are public: the reader's name and town, no address.
export const shelfPath = (id) => `/s/${id}`;
// A book of the reader's own, shown in public.
const PUBLIC_MY_BOOK = `m.public AND m.owner = 'mine' AND m.placed_at IS NULL`;
// One row per shelf photo with a book to show.
const SHELVES_FROM = `
    FROM scan_items i JOIN scans sc ON sc.id = i.scan_id
    LEFT JOIN locations l ON l.id = sc.location_id
    LEFT JOIN my_books m ON m.id = i.my_book_id
   WHERE i.frame_path IS NOT NULL AND sc.source IN ('photo', 'video')
     AND ((sc.location_id IS NOT NULL AND l.status = 'approved')
       OR (sc.location_id IS NULL AND sc.public AND sc.owner = 'mine'))`;
export const SHELVES_SQL = `
  SELECT min(i.id) AS id, i.frame_path, min(l.id) AS location_id, min(sc.user_id) AS user_id,
         bool_or(sc.location_id IS NULL) AS home,
         GREATEST(max(sc.created_at), max(i.decided_at), max(sc.public_at)) AS lastmod
    ${SHELVES_FROM}
   GROUP BY i.frame_path
  HAVING bool_or(i.decision = 'approved' AND (i.sighting_id IS NOT NULL OR (${PUBLIC_MY_BOOK})))`;
// The approved books on one photo, with their outlines (0..1 of the photo's size).
const SHELF_BOOKS_SQL = `
  SELECT DISTINCT ON (b.id) b.id, b.title, b.authors, b.year, i.spot
    FROM scan_items i
    LEFT JOIN sightings s ON s.id = i.sighting_id AND s.status = 'approved'
    LEFT JOIN my_books m ON m.id = i.my_book_id AND ${PUBLIC_MY_BOOK}
    JOIN books b ON b.id = coalesce(s.book_id, m.book_id)
   WHERE i.frame_path = $1 AND i.decision = 'approved'
   ORDER BY b.id, (i.spot->'poly') IS NULL, i.id`;
// Readers who show a book on their shelves at home: screen name and town only.
export const PUBLIC_HOMES_SQL = `
  SELECT * FROM (
    SELECT DISTINCT ON (u.id) u.id AS user_id, u.screen_name, p.name AS pname, p.name_he AS pname_he, m.public_at
      FROM my_books m JOIN users u ON u.id = m.user_id LEFT JOIN places p ON p.id = u.home_place_id
     WHERE m.book_id = $1 AND ${PUBLIC_MY_BOOK} AND u.screen_name IS NOT NULL
     ORDER BY u.id, m.public_at DESC) x
   ORDER BY public_at DESC LIMIT 20`;
const latest = (...dates) => dates.filter(Boolean).sort((x, y) => new Date(y) - new Date(x))[0];

async function shelfBooks(framePath) {
  const rows = await many(SHELF_BOOKS_SQL, [framePath]);
  const doubtful = await doubtfulBooks(rows.map((r) => r.id));
  return rows.filter((r) => !doubtful.has(Number(r.id)));
}

// Photos that a given book is in (for its page) or of a given library (for its page).
const shelvesOf = (where, params, limit) => many(
  `SELECT * FROM (${SHELVES_SQL}) x WHERE ${where} ORDER BY lastmod DESC LIMIT ${limit}`, params);

// hash: "#b<book id>" from a book's page, so the shelf page outlines that book.
function shelfThumbs(shelves, T, lng, name, hash = '') {
  return `<ul class="shelf-thumbs">${shelves.map((sh) => `<li><figure><a href="${withLang(shelfPath(sh.id), lng)}${hash}">
    <img src="/uploads/${esc(sh.frame_path)}" alt="${esc(T('seo.shelf_alt', { name: sh.name || name }))}" loading="lazy"></a>
    <figcaption>${sh.name ? `${esc(sh.name)} · ` : ''}${fmtDate(sh.lastmod, lng)}</figcaption></figure></li>`).join('')}</ul>`;
}

async function shelfPage(lng, T, id) {
  const it = await one('SELECT frame_path FROM scan_items WHERE id = $1 AND frame_path IS NOT NULL', [id]);
  if (!it) return null;
  const sh = (await many(`SELECT * FROM (${SHELVES_SQL}) x WHERE frame_path = $1`, [it.frame_path]))[0];
  if (!sh) return null;
  if (sh.home) return homeShelfPage(lng, T, sh);
  const l = await one(
    `SELECT l.code, l.name, p.id AS pid, p.slug AS pslug, p.name AS pname, p.name_he AS pname_he, p.country
       FROM locations l LEFT JOIN places p ON p.id = l.place_id WHERE l.id = $1`, [sh.location_id]);
  const books = await shelfBooks(sh.frame_path);
  const place = l.pid ? { id: l.pid, slug: l.pslug, name: l.pname, name_he: l.pname_he } : null;
  const pName = place ? placeName(place, lng) : null;
  const name = l.name || (pName ? T('seo.unnamed', { inPlace: T('seo.in', pName) }) : T('free_library'));
  const date = fmtDate(sh.lastmod, lng);
  const others = await shelvesOf('location_id = $1 AND id <> $2', [sh.location_id, sh.id], 12);
  const img = `/uploads/${sh.frame_path}`;
  const lead = T('seo.shelf_lead', { books: T('seo.n_books', { n: books.length }), date });
  const titles = books.slice(0, 4).map((b) => b.title).join(', ');
  return {
    title: `${T('seo.shelf_title', { name, date })} | ${T('app.name')}`,
    description: `${lead} ${titles}`.slice(0, 155),
    canonical: shelfPath(sh.id),
    lastmod: sh.lastmod,
    noindex: !books.length,
    image: img,
    imageAlt: T('seo.shelf_alt', { name }),
    html: `<h1 dir="auto">${esc(T('seo.shelf_title', { name, date }))}</h1>
      <p>${esc(lead)}</p>
      <p class="muted small"><a href="${withLang(`/l/${l.code}`, lng)}">${esc(name)}</a>${place ? ` · <a href="${withLang(placePath(place), lng)}">${esc(pName)}</a>` : ''}</p>
      ${shelfFigure(img, books, T('seo.shelf_alt', { name }), lng)}
      <h2>${T('seo.shelf_books')}</h2>${bookList(books, lng)}
      ${others.length ? `<h2>${T('seo.shelf_more')}</h2>${shelfThumbs(others, T, lng, name)}` : ''}
      <hr><p class="small">${T('shelves.note_html')}</p>`,
    jsonld: [
      ...(place ? [breadcrumbs([[T('app.name'), '/'], [countryName(l.country, lng), `/c/${l.country.toLowerCase()}`], [pName, placePath(place)], [name, `/l/${l.code}`], [date, shelfPath(sh.id)]])] : []),
      {
        '@context': 'https://schema.org',
        '@type': 'ImageObject',
        contentUrl: config.baseUrl + img,
        url: config.baseUrl + shelfPath(sh.id),
        name: T('seo.shelf_title', { name, date }),
        caption: lead,
        uploadDate: new Date(sh.lastmod).toISOString(),
        contentLocation: { '@type': 'Place', name, url: `${config.baseUrl}/l/${l.code}` },
        about: books.map((b) => ({ '@type': 'Book', name: b.title, url: config.baseUrl + bookPath(b),
          ...(b.authors?.length ? { author: b.authors.map((a) => ({ '@type': 'Person', name: a })) } : {}) })),
      },
    ],
  };
}

function shelfFigure(img, books, alt, lng) {
  const outlines = books.filter((b) => b.spot?.poly && !b.spot.hidden);
  return `<figure class="shelf-photo"><img src="${esc(img)}" alt="${esc(`${alt}: ${books.map((b) => b.title).join(', ')}`)}">
    ${outlines.length ? `<svg viewBox="0 0 1 1" preserveAspectRatio="none">${outlines.map((b) => `<a href="${withLang(bookPath(b), lng)}" id="b${b.id}"><title>${esc(b.title)}</title>
      <polygon points="${b.spot.poly.map((p) => p.join(',')).join(' ')}"/></a>`).join('')}</svg>` : ''}</figure>`;
}

// A shelf photo a reader made public at home: their screen name and town, no address.
async function homeShelfPage(lng, T, sh) {
  const u = await one(
    `SELECT u.id, u.screen_name, p.name AS pname, p.name_he AS pname_he FROM users u LEFT JOIN places p ON p.id = u.home_place_id
      WHERE u.id = $1 AND u.screen_name IS NOT NULL`, [sh.user_id]);
  if (!u) return null;
  const books = await shelfBooks(sh.frame_path);
  const name = T('seo.home_lib', { name: u.screen_name });
  const town = (lng === 'he' && u.pname_he) || u.pname;
  const date = fmtDate(sh.lastmod, lng);
  const others = await shelvesOf('location_id IS NULL AND user_id = $1 AND id <> $2', [u.id, sh.id], 12);
  const img = `/uploads/${sh.frame_path}`;
  const lead = T('seo.shelf_lead', { books: T('seo.n_books', { n: books.length }), date });
  return {
    title: `${T('seo.shelf_title', { name, date })} | ${T('app.name')}`,
    description: `${lead} ${books.slice(0, 4).map((b) => b.title).join(', ')}`.slice(0, 155),
    canonical: shelfPath(sh.id),
    lastmod: sh.lastmod,
    noindex: !books.length,
    image: img,
    imageAlt: T('seo.shelf_alt', { name }),
    html: `<h1 dir="auto">${esc(T('seo.shelf_title', { name, date }))}</h1>
      <p>${esc(lead)}</p>
      <p class="muted small"><a href="${withLang(readerPath(u), lng)}">${esc(u.screen_name)}</a>${town ? ` · ${esc(town)}` : ''}</p>
      ${shelfFigure(img, books, T('seo.shelf_alt', { name }), lng)}
      <h2>${T('seo.shelf_books')}</h2>${bookList(books, lng)}
      ${others.length ? `<h2>${T('seo.shelf_more')}</h2>${shelfThumbs(others, T, lng, name)}` : ''}
      <hr><p class="small">${T('shelves.note_html')}</p>`,
    jsonld: [{
      '@context': 'https://schema.org',
      '@type': 'ImageObject',
      contentUrl: config.baseUrl + img,
      url: config.baseUrl + shelfPath(sh.id),
      name: T('seo.shelf_title', { name, date }),
      caption: lead,
      uploadDate: new Date(sh.lastmod).toISOString(),
      author: { '@type': 'Person', name: u.screen_name, url: config.baseUrl + readerPath(u) },
      about: books.map((b) => ({ '@type': 'Book', name: b.title, url: config.baseUrl + bookPath(b) })),
    }],
  };
}

async function readerPage(lng, T, id) {
  const u = await one(
    `SELECT id, screen_name, created_at, (SELECT COALESCE(sum(points), 0)::int FROM karma_events WHERE user_id = users.id) AS karma
       FROM users WHERE id = $1 AND screen_name IS NOT NULL`, [id]);
  if (!u) return null;
  const { level } = levelOf(u.karma);
  const rows = await many(READER_REVIEWS_SQL, [id]);
  // Books the reader shows on their shelves at home (16 Nov 2026).
  const shown = await many(
    `SELECT b.id, b.title, b.authors, b.year, m.public_at FROM my_books m JOIN books b ON b.id = m.book_id
      WHERE m.user_id = $1 AND ${PUBLIC_MY_BOOK} ORDER BY m.public_at DESC LIMIT 500`, [id]);
  const unsure = await doubtfulBooks(shown.map((b) => b.id));
  const onShelves = shown.filter((b) => !unsure.has(Number(b.id)));
  const photos = await shelvesOf('location_id IS NULL AND user_id = $1', [id], 12);
  const town = await one('SELECT p.name, p.name_he FROM users u JOIN places p ON p.id = u.home_place_id WHERE u.id = $1', [id]);
  const recommended = rows.filter((r) => r.rating >= 4);
  const others = rows.filter((r) => !(r.rating >= 4));
  const item = (r) => `<li><a href="${withLang(bookPath({ id: r.book_id, title: r.title }), lng)}" dir="auto"><strong>${esc(r.title)}</strong></a>${
    r.authors?.length ? ` <span dir="auto">— ${esc(r.authors.join(', '))}</span>` : ''} ${stars(r.rating)}
    ${hasText(r.answers) ? `${reviewHtml({ ...r, screen_name: u.screen_name, user_id: u.id }, T, lng, { who: false })}` : ''}</li>`;
  const name = u.screen_name;
  return {
    title: `${T('reader.title', { name })} | ${T('app.name')}`,
    description: T('reader.desc', { name, n: rows.length, rec: recommended.length }),
    canonical: readerPath(u),
    noindex: !rows.length && !onShelves.length, // nothing to read there yet
    lastmod: latest(rows[0]?.updated_at, shown[0]?.public_at),
    html: `<h1 dir="auto">${esc(T('reader.title', { name }))}</h1>
      <p class="level-line">${level.badge} ${T(`level.${level.key}`)}</p>
      <p>${rows.length ? T('reader.lead', { n: rows.length, rec: recommended.length }) : T('reader.none')}</p>
      ${recommended.length ? `<h2>${T('reader.recommends')}</h2><ul class="reader-books">${recommended.map(item).join('')}</ul>` : ''}
      ${others.length ? `<h2>${T('reader.also_read')}</h2><ul class="reader-books">${others.map(item).join('')}</ul>` : ''}
      ${onShelves.length ? `<h2 dir="auto">${esc(T('reader.shelves', { name }))}</h2>
        ${town ? `<p class="muted small">${esc((lng === 'he' && town.name_he) || town.name)}</p>` : ''}
        ${photos.length ? shelfThumbs(photos, T, lng, T('seo.home_lib', { name })) : ''}
        ${bookList(onShelves, lng)}` : ''}
      <hr><p class="small">${T('shelves.note_html')}</p>`,
    jsonld: [{
      '@context': 'https://schema.org',
      '@type': 'ProfilePage',
      mainEntity: { '@type': 'Person', name, url: config.baseUrl + readerPath(u) },
    }],
  };
}

function aboutPage(lng, T) {
  return {
    title: `${T('about.title')} | ${T('app.name')}`,
    description: T('seo.home_desc'),
    html: `<h1>${T('about.title')}</h1><p>${T('about.lead_html')}</p>
      <h2>${T('shelves.title')}</h2><p>${T('shelves.note_html')}</p>
      <h2>${T('how.title')}</h2><p>${T('how.body_html')}</p>
      <h2>${T('who.title')}</h2><p>${T('who.body')}</p>
      <p>${T('contact.body')} <a href="mailto:ami@seferehov.com">ami@seferehov.com</a></p>
      <p><a href="${withLang('/places', lng)}">${T('seo.places_h1')}</a></p>
      <p><a href="${withLang('/privacy', lng)}">${T('privacy.link')}</a></p>
      <p><a href="${withLang('/models', lng)}">${T('models.link')}</a></p>
      <p class="small">${T('who.footnote')}</p>`,
    jsonld: [breadcrumbs([[T('app.name'), '/'], [T('about.title'), '/about']])],
  };
}

function comicPage(lng, T) {
  const c = comicText(lng);
  const images = comicImages(lng);
  return {
    title: `${c.title} | ${T('app.name')}`,
    description: c.desc,
    image: COMIC_CARD,
    imageAlt: images[4].alt,
    html: comicHtml(lng, (p) => withLang(p, lng)),
    jsonld: [
      breadcrumbs([[T('app.name'), '/'], [c.title, '/comic']]),
      {
        '@context': 'https://schema.org',
        '@type': 'ComicStory',
        name: c.title,
        description: c.desc,
        inLanguage: lng,
        url: config.baseUrl + withLang('/comic', lng),
        isPartOf: { '@type': 'WebSite', name: T('app.name'), url: config.baseUrl + '/' },
        author: { '@type': 'Person', name: 'Ami Heines' },
        image: images.map((im, i) => ({
          '@type': 'ImageObject',
          contentUrl: config.baseUrl + im.src,
          name: `${c.title} — ${i + 1}`,
          caption: im.alt,
          width: 960,
          height: 657,
        })),
      },
    ],
  };
}

async function renderPath(path, lng) {
  const T = (key, vars) => translate(lng, key, vars);
  let m;
  if (path === '/') return homePage(lng, T);
  if (path === '/about') return aboutPage(lng, T);
  if (path === '/privacy') return {
    title: `${T('privacy.page_title')} | ${T('app.name')}`, description: T('privacy.link'),
    html: `<h1>${T('privacy.page_title')}</h1>${privacyHtml(lng)}`,
    jsonld: [breadcrumbs([[T('app.name'), '/'], [T('privacy.page_title'), '/privacy']])],
  };
  if (path === '/models') return {
    title: `${modelsTitle(lng)} | ${T('app.name')}`, description: modelsDesc(lng),
    html: modelsHtml(await cachedStats(), lng, { commit: deployedCommit() }),
    jsonld: [breadcrumbs([[T('app.name'), '/'], [modelsTitle(lng), '/models']])],
  };
  if (path === '/comic') return comicPage(lng, T);
  if (path === '/places') return placesPage(lng, T);
  if ((m = path.match(/^\/c\/([a-z]{2})$/i))) return countryPage(lng, T, m[1]);
  if ((m = path.match(/^\/p\/(\d+)(?:-[a-z0-9-]*)?$/))) return placePage(lng, T, Number(m[1]));
  if ((m = path.match(/^\/l\/([A-Za-z0-9]{4,10})$/))) return libraryPage(lng, T, m[1]);
  if ((m = path.match(/^\/b\/(\d+)(?:-[^/]*)?$/))) return bookPage(lng, T, Number(m[1]));
  if ((m = path.match(/^\/r\/(\d+)(?:-[^/]*)?$/))) return readerPage(lng, T, Number(m[1]));
  if ((m = path.match(/^\/s\/(\d+)$/))) return shelfPage(lng, T, Number(m[1]));
  return undefined; // not a page we render: plain app shell
}

function headTags(path, lng, page) {
  path = page.canonical ?? path;
  const url = (l) => config.baseUrl + withLang(path, l);
  const json = (o) => JSON.stringify(o).replace(/</g, '\\u003c');
  return [
    `<link rel="canonical" href="${esc(url(lng))}">`,
    ...LANGS.map((l) => `<link rel="alternate" hreflang="${l}" href="${esc(url(l))}">`),
    `<link rel="alternate" hreflang="x-default" href="${esc(url('he'))}">`,
    `<meta property="og:url" content="${esc(url(lng))}">`,
    ...(page.imageAlt ? [`<meta property="og:image:alt" content="${esc(page.imageAlt)}">`] : []),
    ...(page.image ? ['<meta name="twitter:card" content="summary_large_image">'] : []),
    ...(page.noindex ? ['<meta name="robots" content="noindex">'] : []),
    ...(page.jsonld ?? []).map((o) => `<script type="application/ld+json">${json(o)}</script>`),
  ].join('\n  ');
}

function inject(html, path, lng, page) {
  const replaceMeta = (h, attr, name, value) =>
    h.replace(new RegExp(`(<meta ${attr}="${name}" content=")[^"]*(">)`), `$1${esc(value)}$2`);
  let out = html
    .replace(/<html lang="he" dir="rtl">/, `<html lang="${lng}" dir="${lng === 'he' ? 'rtl' : 'ltr'}">`)
    .replace(/<title>[^<]*<\/title>/, `<title>${esc(page.title)}</title>`);
  out = replaceMeta(out, 'name', 'description', page.description);
  out = replaceMeta(out, 'property', 'og:title', page.title);
  out = replaceMeta(out, 'property', 'og:description', page.description);
  if (lng === 'en') {
    out = replaceMeta(out, 'property', 'og:locale', 'en_US');
    out = replaceMeta(out, 'property', 'og:locale:alternate', 'he_IL');
  }
  if (page.image) out = replaceMeta(out, 'property', 'og:image', config.baseUrl + page.image);
  out = out.replace('</head>', `  ${headTags(path, lng, page)}\n</head>`);
  return out.replace('<main id="view"></main>', `<main id="view"><section class="page seo" data-ssr>${page.html}</section></main>`);
}

// ---- sitemaps
async function sitemapIndex() {
  const { n } = await one(`SELECT count(*)::int AS n FROM locations l WHERE l.status = 'approved' AND ${LIB_INDEXED}`);
  const { n: nb } = await one(`SELECT count(*)::int AS n FROM (${SITEMAP_BOOKS_SQL}) x`);
  const { n: ns } = await one(`SELECT count(*)::int AS n FROM (${SHELVES_SQL}) x`);
  const parts = ['pages', ...Array.from({ length: Math.ceil(n / SITEMAP_CHUNK) }, (_, i) => `libraries-${i + 1}`),
    ...Array.from({ length: Math.ceil(nb / SITEMAP_CHUNK) }, (_, i) => `books-${i + 1}`),
    ...Array.from({ length: Math.ceil(ns / SITEMAP_CHUNK) }, (_, i) => `shelves-${i + 1}`)];
  return `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${parts.map((p) => `  <sitemap><loc>${config.baseUrl}/sitemaps/${p}.xml</loc></sitemap>`).join('\n')}
</sitemapindex>`;
}

const urlEntry = (path, lastmod) => `  <url><loc>${config.baseUrl}${path}</loc>${
  LANGS.map((l) => `<xhtml:link rel="alternate" hreflang="${l}" href="${esc(config.baseUrl + withLang(path, l))}"/>`).join('')}${
  lastmod ? `<lastmod>${new Date(lastmod).toISOString().slice(0, 10)}</lastmod>` : ''}</url>`;
const urlset = (entries) => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${entries.join('\n')}
</urlset>`;

// Last change of a library = its newest approved report, check or creation.
export const LIB_LASTMOD = `GREATEST(l.created_at, l.last_checked_at,
  (SELECT max(s.created_at) FROM sightings s WHERE s.location_id = l.id AND s.status = 'approved'))`;

async function sitemapPages() {
  const places = await many(
    `SELECT p.id, p.slug, max(${LIB_LASTMOD}) AS lastmod
       FROM locations l JOIN places p ON p.id = l.place_id
      WHERE l.status = 'approved' AND ${LIB_INDEXED} GROUP BY p.id ORDER BY p.id`);
  const countries = await many(
    `SELECT DISTINCT p.country AS cc FROM locations l JOIN places p ON p.id = l.place_id
      WHERE l.status = 'approved' AND ${LIB_INDEXED} ORDER BY 1`);
  const readers = await many(
    `SELECT u.id, u.screen_name, max(x.at) AS lastmod FROM users u JOIN (
       SELECT user_id, updated_at AS at FROM book_reviews WHERE NOT hidden
       UNION ALL SELECT m.user_id, m.public_at FROM my_books m WHERE ${PUBLIC_MY_BOOK}) x ON x.user_id = u.id
      WHERE u.screen_name IS NOT NULL GROUP BY u.id ORDER BY u.id`);
  return urlset([
    urlEntry('/'), urlEntry('/about'), urlEntry('/privacy'), urlEntry('/models'), urlEntry('/comic').replace('</url>', `${comicImages('he').map((im) => `<image:image><image:loc>${config.baseUrl}${im.src}</image:loc></image:image>`).join('')}</url>`), urlEntry('/places'), `  <url><loc>${config.baseUrl}/en</loc></url>`,
    ...readers.map((u) => urlEntry(readerPath(u), u.lastmod)),
    ...countries.map((c) => urlEntry(`/c/${c.cc.toLowerCase()}`)),
    ...places.map((p) => urlEntry(placePath(p), p.lastmod)),
  ]);
}

// Books with something to show: a library holding it, its covers, or a blurb.
export const SITEMAP_BOOKS_SQL = `
  SELECT b.id, b.title, GREATEST(b.created_at, b.details_at,
         (SELECT max(s.created_at) FROM sightings s WHERE s.book_id = b.id AND s.status = 'approved'),
         (SELECT max(m.public_at) FROM my_books m WHERE m.book_id = b.id AND ${PUBLIC_MY_BOOK})) AS lastmod
    FROM books b
   WHERE EXISTS (SELECT 1 FROM sightings s JOIN locations l ON l.id = s.location_id
                  WHERE s.book_id = b.id AND s.status = 'approved' AND l.status = 'approved')
      OR EXISTS (SELECT 1 FROM book_reviews r WHERE r.book_id = b.id AND NOT r.hidden)
      OR EXISTS (SELECT 1 FROM my_books m JOIN users u ON u.id = m.user_id
                  WHERE m.book_id = b.id AND ${PUBLIC_MY_BOOK} AND u.screen_name IS NOT NULL)
      OR (EXISTS (SELECT 1 FROM my_books m WHERE m.book_id = b.id)
          AND (b.front_url IS NOT NULL OR b.cover_url IS NOT NULL OR b.description IS NOT NULL))`;

async function sitemapBooks(part) {
  const all = await many(`${SITEMAP_BOOKS_SQL} ORDER BY b.id LIMIT $1 OFFSET $2`, [SITEMAP_CHUNK, (part - 1) * SITEMAP_CHUNK]);
  const doubtful = await doubtfulBooks(all.map((r) => r.id));
  const rows = all.filter((r) => !doubtful.has(Number(r.id)));
  return rows.length ? urlset(rows.map((r) => urlEntry(bookPath(r), r.lastmod))) : null;
}

// Shelf photos with a book worth a page, each with its picture for image search.
async function sitemapShelves(part) {
  const rows = await many(`${SHELVES_SQL} ORDER BY min(i.id) LIMIT $1 OFFSET $2`, [SITEMAP_CHUNK, (part - 1) * SITEMAP_CHUNK]);
  const kept = [];
  for (const r of rows) if ((await shelfBooks(r.frame_path)).length) kept.push(r);
  return kept.length ? urlset(kept.map((r) => urlEntry(shelfPath(r.id), r.lastmod)
    .replace('</url>', `<image:image><image:loc>${config.baseUrl}/uploads/${esc(r.frame_path)}</image:loc></image:image></url>`))) : null;
}

async function sitemapLibraries(part) {
  const rows = await many(
    `SELECT l.code, ${LIB_LASTMOD} AS lastmod FROM locations l
      WHERE l.status = 'approved' AND ${LIB_INDEXED} ORDER BY l.id LIMIT $1 OFFSET $2`, [SITEMAP_CHUNK, (part - 1) * SITEMAP_CHUNK]);
  return rows.length ? urlset(rows.map((r) => urlEntry(`/l/${r.code}`, r.lastmod))) : null;
}

export async function renderShell(req) {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const lng = url.searchParams.get('lang') === 'en' ? 'en' : 'he';
  const page = await cached(`${lng}${path}`, () => renderPath(path, lng));
  if (page === null) return { status: 404, html: indexHtml() };
  return { status: 200, html: page ? inject(indexHtml(), path, lng, page) : indexHtml() };
}

export default async function seoRoutes(app) {
  // ClaudeBot (Anthropic's training crawler) opened 61,500 pages on 1 Dec 2026: at most one page every
  // 10 s (about 8,600 a day). A named group replaces the * group, so it repeats the Disallow lines.
  // Claude-SearchBot and Claude-User (Claude's search answers) are not slowed (Ami, 1 Dec 2026).
  const rules = 'Disallow: /api/\nDisallow: /me\nDisallow: /login\nDisallow: /review\nDisallow: /admin\nDisallow: /queue\nDisallow: /help\nDisallow: /books\nDisallow: /scan/\nDisallow: /K/\nAllow: /api/locations/*/sign\n';
  app.get('/robots.txt', async (req, reply) => reply.type('text/plain').send(
    `User-agent: *\n${rules}\nUser-agent: ClaudeBot\nCrawl-delay: 10\n${rules}\nSitemap: ${config.baseUrl}/sitemap.xml\n`));

  // IndexNow proves the site is ours by this file (src/indexnow.js).
  if (config.indexNowKey) app.get(`/${config.indexNowKey}.txt`, async (req, reply) => reply.type('text/plain').send(config.indexNowKey));

  app.get('/sitemap.xml', async (req, reply) =>
    reply.type('application/xml').header('Cache-Control', 'public, max-age=3600').send(await cached('sm', sitemapIndex)));
  app.get('/sitemaps/:name', async (req, reply) => {
    const m = req.params.name.match(/^(pages|(libraries|books|shelves)-(\d+))\.xml$/);
    const build = { books: sitemapBooks, shelves: sitemapShelves, libraries: sitemapLibraries }[m?.[2]];
    const xml = m && await cached(`sm:${m[1]}`, () => (build ? build(Number(m[3])) : sitemapPages()));
    if (!xml) return reply.code(404).send('Not found');
    return reply.type('application/xml').header('Cache-Control', 'public, max-age=3600').send(xml);
  });

  // The app's HTML fragment for a place/country page, so the app shows what search engines see.
  app.get('/api/pages', async (req, reply) => {
    const path = String(req.query.path ?? '');
    const lng = req.query.lang === 'en' ? 'en' : 'he';
    if (!/^\/(models|places|c\/[a-z]{2}|p\/\d+(-[a-z0-9-]*)?|[br]\/\d+(-[^/]*)?|s\/\d+)$/i.test(path)) return reply.code(404).send({ error: 'not_found' });
    const page = await cached(`${lng}${path}`, () => renderPath(path, lng));
    if (!page) return reply.code(404).send({ error: 'not_found' });
    return { title: page.title, html: page.html };
  });
}
