// "The shelf" (/l/:code/shelf): a library's best shelf photo with every approved book's spine
// outlined on it, in shelf order, with the pictures of its front and back covers, so the page
// can pull each book out of the photo and turn it over (web/src/shelfplay.js).
// Only a street library's photos (owner IS NULL), only approved books: no home shelf, no reader.
import { many } from './db.js';
import { CROP_SHOWN_SQL } from './confidence.js';
import { center, extent, overlap } from './where.js';

const SHOWN = `s.location_id = $1 AND s.owner IS NULL AND s.source IN ('photo', 'video')
     AND i.frame_path IS NOT NULL AND i.decision = 'approved' AND g.status = 'approved'
     AND jsonb_typeof(i.spot->'poly') = 'array' AND NOT COALESCE((i.spot->>'hidden')::boolean, false)`;

// The photos of this library that have outlined, approved books: the most books first, then the latest.
const FRAMES_SQL = `
  SELECT i.frame_path, min(i.id)::int AS id, count(DISTINCT g.book_id)::int AS n, max(s.created_at) AS at,
         bool_or(g.book_id = $2) AS has_book
    FROM scan_items i JOIN scans s ON s.id = i.scan_id JOIN sightings g ON g.id = i.sighting_id
   WHERE ${SHOWN}
   GROUP BY i.frame_path
   ORDER BY n DESC, at DESC
   LIMIT 50`;

const SPINES_SQL = `
  SELECT i.id AS item, i.spot->'poly' AS poly, CASE WHEN ${CROP_SHOWN_SQL} THEN i.crop_path END AS crop_path,
         b.id AS book_id, b.title, b.authors, b.front_url, b.cover_url, b.back_url,
         (SELECT p.path FROM sightings x JOIN photos p ON p.id = x.photo_id
           WHERE x.book_id = b.id AND x.status = 'approved' ORDER BY x.created_at DESC LIMIT 1) AS front_photo,
         (SELECT p.path FROM sightings x JOIN photos p ON p.id = x.back_photo_id
           WHERE x.book_id = b.id AND x.status = 'approved' ORDER BY x.created_at DESC LIMIT 1) AS back_photo,
         book_lacks_front(b.id) AS lacks_front, book_lacks_back(b.id) AS lacks_back
    FROM scan_items i JOIN scans s ON s.id = i.scan_id JOIN sightings g ON g.id = i.sighting_id JOIN books b ON b.id = g.book_id
   WHERE ${SHOWN} AND i.frame_path = $2`;

// Shelf order: rows top to bottom (spines whose heights overlap by 30% share a row), then left
// to right in each row. A row of books lying flat (a pile) goes top to bottom.
export function shelfOrder(spines) {
  const rows = [];
  for (const sp of [...spines].sort((a, b) => center(a.poly)[1] - center(b.poly)[1])) {
    const e = extent(sp.poly);
    const row = rows.find((r) => overlap(e.y1, e.y2, r.y1, r.y2) >= 0.3);
    if (row) { row.items.push(sp); row.y1 = Math.min(row.y1, e.y1); row.y2 = Math.max(row.y2, e.y2); } else rows.push({ y1: e.y1, y2: e.y2, items: [sp] });
  }
  rows.sort((a, b) => a.y1 - b.y1);
  let n = 0;
  return rows.flatMap((r, ri) => r.items.sort((a, b) => center(a.poly)[0] - center(b.poly)[0] || center(a.poly)[1] - center(b.poly)[1])
    .map((sp) => ({ ...sp, row: ri, n: n++ })));
}

const up = (p) => (p ? `/uploads/${p}` : null);

// The library's best shelf photo (most approved books on it), for its card under the map when it
// has no photo of its own: { id, photo } or null.
export async function bestShelfPhoto(locId) {
  const f = (await many(FRAMES_SQL, [locId, 0]))[0];
  return f ? { id: f.id, photo: up(f.frame_path) } : null;
}

// opts.frame: a photo (its id from `frames`); opts.book: start at this book, on a photo it is in.
export async function shelfOf(locId, { frame = null, book = null } = {}) {
  const frames = await many(FRAMES_SQL, [locId, Number(book) || 0]);
  if (!frames.length) return { photo: null, frames: [], spines: [] };
  const chosen = frames.find((f) => f.id === Number(frame)) ?? (book && frames.find((f) => f.has_book)) ?? frames[0];
  const rows = await many(SPINES_SQL, [locId, chosen.frame_path]);
  const spines = shelfOrder(rows.map((r) => ({
    item: r.item, poly: r.poly, book_id: Number(r.book_id), title: r.title, authors: r.authors ?? [],
    crop: up(r.crop_path),
    front: up(r.front_photo) ?? r.front_url ?? r.cover_url ?? null,
    back: up(r.back_photo) ?? r.back_url ?? null,
    lacks_front: r.lacks_front, lacks_back: r.lacks_back,
  })));
  const start = book ? Math.max(0, spines.findIndex((s) => s.book_id === Number(book))) : 0;
  return {
    id: chosen.id, photo: up(chosen.frame_path), at: chosen.at, start,
    frames: frames.map((f) => ({ id: f.id, photo: up(f.frame_path), n: f.n, at: f.at })),
    spines,
  };
}

// A reader's own home shelves (/books/shelf): only their own photos taken at home (no library),
// only books they approved into "my books". Private: the route asks for the reader's login.
const HOME_SHOWN = `s.user_id = $1 AND s.location_id IS NULL AND s.source IN ('photo', 'video')
     AND i.frame_path IS NOT NULL AND i.decision = 'approved' AND m.user_id = $1
     AND jsonb_typeof(i.spot->'poly') = 'array' AND NOT COALESCE((i.spot->>'hidden')::boolean, false)`;

const HOME_FRAMES_SQL = `
  SELECT i.frame_path, min(i.id)::int AS id, count(DISTINCT m.book_id)::int AS n, max(s.created_at) AS at,
         bool_or(m.book_id = $2) AS has_book
    FROM scan_items i JOIN scans s ON s.id = i.scan_id JOIN my_books m ON m.id = i.my_book_id
   WHERE ${HOME_SHOWN}
   GROUP BY i.frame_path
   ORDER BY at DESC
   LIMIT 200`;

const HOME_SPINES_SQL = `
  SELECT i.id AS item, i.spot->'poly' AS poly, CASE WHEN ${CROP_SHOWN_SQL} THEN i.crop_path END AS crop_path,
         m.id AS my_book_id, b.id AS book_id, b.title, b.authors, b.front_url, b.cover_url, b.back_url,
         fp.path AS front_photo, bp.path AS back_photo
    FROM scan_items i JOIN scans s ON s.id = i.scan_id JOIN my_books m ON m.id = i.my_book_id JOIN books b ON b.id = m.book_id
    LEFT JOIN photos fp ON fp.id = m.photo_id LEFT JOIN photos bp ON bp.id = m.back_photo_id
   WHERE ${HOME_SHOWN} AND i.frame_path = $2`;

export async function homeShelfOf(userId, { frame = null, book = null } = {}) {
  const frames = await many(HOME_FRAMES_SQL, [userId, Number(book) || 0]);
  const list = frames.map((f) => ({ id: f.id, photo: up(f.frame_path), n: f.n, at: f.at }));
  if (!frames.length) return { photo: null, frames: [], spines: [] };
  const chosen = frames.find((f) => f.id === Number(frame)) ?? (book && frames.find((f) => f.has_book)) ?? null;
  if (!chosen) return { photo: null, frames: list, spines: [] }; // no photo picked yet: the reader chooses one
  const rows = await many(HOME_SPINES_SQL, [userId, chosen.frame_path]);
  const spines = shelfOrder(rows.map((r) => ({
    item: r.item, poly: r.poly, book_id: Number(r.book_id), my_book_id: Number(r.my_book_id), title: r.title, authors: r.authors ?? [],
    crop: up(r.crop_path),
    front: up(r.front_photo) ?? r.front_url ?? r.cover_url ?? null,
    back: up(r.back_photo) ?? r.back_url ?? null,
    lacks_front: !r.front_photo && !r.front_url && !r.cover_url, lacks_back: !r.back_photo && !r.back_url,
  })));
  const start = book ? Math.max(0, spines.findIndex((s) => s.book_id === Number(book))) : 0;
  return { id: chosen.id, photo: up(chosen.frame_path), at: chosen.at, start, frames: list, spines };
}
