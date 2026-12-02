// The one search box on the map (docs/UX_REDESIGN_PLAN.md, stage 1): books, libraries and towns
// in one answer, from the app's own data only (no outside geocoding).
//
//   GET /api/search?q=<words>&lat=&lon=&bbox=w,s,e,n&lang=he|en
//   - q: a title, an author, a library's name, street or code, or a town.
//   - lat/lon: distances are measured from here (the reader, or the middle of the map).
//   - bbox: "search this area": only books and libraries inside the box. With a box and no
//     words: the books on the shelves in that area, newest first.
//
// The answer: books (each with the libraries that have it, nearest first, with their place on
// the map), libraries, places, and pins: the libraries that hold matching books, with how many.
//
// Privacy, the same rules as the book search (finder.js): only approved reports at approved
// libraries; never a home shelf (my_books), a library waiting for review, or a merged one.
import { many } from './db.js';
import { parseLatLon } from './util.js';
import { searchBooks, searchPlaces } from './finder.js';

const MAX_Q = 100;
const BOOKS = 30;
const LIBRARIES = 10;
const PLACES = 5;

// "w,s,e,n" → { w, s, e, n } inside the world, or null.
export function parseBbox(raw) {
  const n = String(raw ?? '').split(',').map(Number);
  if (n.length !== 4 || n.some((x) => !Number.isFinite(x))) return null;
  const clamp = (x, lim) => Math.min(Math.max(x, -lim), lim);
  const box = { w: clamp(n[0], 180), s: clamp(n[1], 90), e: clamp(n[2], 180), n: clamp(n[3], 90) };
  return box.w < box.e && box.s < box.n ? box : null;
}

export const inBox = (p, box) => !box || (p.lat >= box.s && p.lat <= box.n && p.lon >= box.w && p.lon <= box.e);

// The box's middle, and the distance from it to a corner in km (rounded up): the "within N km"
// that covers the whole box for the no-words search.
export function boxCircle(box) {
  const lat = (box.s + box.n) / 2, lon = (box.w + box.e) / 2;
  const dy = (box.n - box.s) / 2 * 111.32;
  const dx = (box.e - box.w) / 2 * 111.32 * Math.cos(lat * Math.PI / 180);
  return { pos: { lat, lon }, km: Math.max(1, Math.ceil(Math.hypot(dx, dy))) };
}

// The libraries holding the books found (on the shelf now), with how many of the books each has.
export function pinsOf(books) {
  const pins = new Map();
  for (const b of books) {
    for (const p of b.places) {
      if (!p.present || p.lat == null) continue;
      const pin = pins.get(p.code) ?? { code: p.code, name: p.name, lat: p.lat, lon: p.lon, n: 0 };
      pin.n++;
      pins.set(p.code, pin);
    }
  }
  return [...pins.values()].sort((a, b) => b.n - a.n);
}

const LIBRARIES_SQL = `
  WITH q AS (SELECT search_norm($1) AS s)
  SELECT l.code, l.name, ST_Y(l.geom::geometry) AS lat, ST_X(l.geom::geometry) AS lon,
         p.name AS place, p.name_he AS place_he,
         word_similarity(q.s, location_search(l.name, l.description, l.code, l.auto_name)) AS score,
         (SELECT count(DISTINCT s.book_id) FROM sightings s WHERE s.location_id = l.id AND s.status = 'approved')::int AS books,
         CASE WHEN $2::float8 IS NULL THEN NULL
              ELSE ST_Distance(l.geom, ST_MakePoint($3::float8, $2::float8)::geography)::int END AS distance_m
    FROM q, locations l LEFT JOIN places p ON p.id = l.place_id
   WHERE l.status = 'approved' AND l.merged_into IS NULL
     AND (q.s <% location_search(l.name, l.description, l.code, l.auto_name)
          OR location_search(l.name, l.description, l.code, l.auto_name) LIKE '%' || q.s || '%')
     AND ($4::float8 IS NULL OR l.geom::geometry && ST_MakeEnvelope($4, $5, $6, $7, 4326))
   ORDER BY (upper($1) = l.code) DESC, score DESC, distance_m NULLS LAST
   LIMIT ${LIBRARIES}`;

export async function searchAll({ text, pos, box, lang = 'he', userId = null }) {
  const label = (r) => (lang === 'he' && r.place_he) || r.place || null;
  let books = [];
  if (text || box) {
    // No words: every book on a shelf within a circle around the box, then only the box.
    const around = !text && box ? boxCircle(box) : null;
    const found = await searchBooks({ text, pos: around?.pos ?? pos, km: around?.km ?? null, lang, userId });
    books = found.books
      .map((b) => ({ ...b, places: b.places.filter((p) => inBox(p, box)) }))
      .filter((b) => b.places.length)
      .slice(0, BOOKS)
      .map(({ id, title, authors, year, cover_url, img, spine, copies, present, places, waiting, last_seen }) =>
        ({ id, title, authors, year, cover_url, img, spine, copies, present, places, waiting, last_seen }));
  }
  const [libraries, places] = text ? await Promise.all([
    many(LIBRARIES_SQL, [text, pos?.lat ?? null, pos?.lon ?? null, box?.w ?? null, box?.s ?? null, box?.e ?? null, box?.n ?? null]),
    box ? [] : searchPlaces(text, { limit: PLACES }),
  ]) : [[], []];
  return {
    books,
    libraries: libraries.map(({ score, place_he, ...l }) => ({ ...l, place: label({ ...l, place_he }) })),
    places: places.map((p) => ({ id: p.id, slug: p.slug, name: (lang === 'he' && p.name_he) || p.name, country: p.country, lat: p.lat, lon: p.lon })),
    pins: pinsOf(books),
  };
}

export default async function searchRoutes(app) {
  app.get('/api/search', {
    // Typing asks after each pause (250 ms): a fast typist stays well under this.
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
  }, async (req) => {
    const text = String(req.query.q ?? '').trim().slice(0, MAX_Q);
    const box = parseBbox(req.query.bbox);
    const empty = { books: [], libraries: [], places: [], pins: [] };
    if (text.length < 2 && !(box && !text)) return empty;
    return searchAll({ text, box, pos: parseLatLon(req.query.lat, req.query.lon), lang: req.query.lang === 'en' ? 'en' : 'he', userId: req.user?.id });
  });
}
