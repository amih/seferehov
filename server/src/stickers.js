import { randomInt } from 'node:crypto';
import { POINTS } from './config.js';
import { one, many, q, tx } from './db.js';
import { requireUser } from './auth.js';
import { award } from './moderation.js';
import { parseLatLon } from './util.js';
import { notePosition } from './suspect.js';
import { PRESENT_BOOKS_SQL, withPictures } from './locations.js';

// Stickers on street libraries. Printed now: the same QR on every sticker, seferehov.com/K (#114):
// the page finds the library near the reader. Also kept: a QR with its own short code (seferehov.com/K/<code>).
// The first reader who scans a new sticker standing at a library places it there; later scans
// open that library (the web page welcomes a first-time visitor before it).
export const STICKER_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // no 0/O, 1/I: read aloud or typed
export const STICKER_RE = /^[2-9A-HJ-NP-Z]{5}$/;
export const PLACE_RADIUS_M = 100; // the sticker is on the library; a phone's position is off by tens of metres
const BOT_UA = /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|lightpanda/i;
const SHOWN_BOOKS = 8;

export const newStickerCode = () => Array.from({ length: 5 }, () => STICKER_ALPHABET[randomInt(STICKER_ALPHABET.length)]).join('');

// The summary a sticker page shows of a library: its name, how many books, a few covers.
async function librarySummary(locId) {
  const books = (await many(PRESENT_BOOKS_SQL, [locId])).map(withPictures);
  return { books_n: books.length, books: books.filter((b) => b.img).slice(0, SHOWN_BOOKS).map((b) => ({ id: b.id, title: b.title, img: b.img })) };
}

const nearestLibrary = (pos) => one(
  `SELECT id, code, name, name_auto, ST_Distance(geom, ST_MakePoint($1, $2)::geography)::int AS d FROM locations
    WHERE status = 'approved' AND ST_DWithin(geom, ST_MakePoint($1, $2)::geography, $3)
    ORDER BY geom <-> ST_MakePoint($1, $2)::geography LIMIT 1`, [pos.lon, pos.lat, PLACE_RADIUS_M]);

const stickerByCode = (code) => one(
  `SELECT s.*, l.code AS loc_code, l.name AS loc_name, l.name_auto AS loc_name_auto, l.id AS loc_id
     FROM stickers s LEFT JOIN locations l ON l.id = s.location_id AND l.status = 'approved'
    WHERE s.code = $1`, [String(code).toUpperCase()]);

export default async function stickerRoutes(app) {
  // /K, the same QR on every sticker (#114): the page counts the visit, then asks for the library near the reader.
  app.post('/api/stickers/visit', async (req) => {
    if (BOT_UA.test(req.headers['user-agent'] ?? '')) return { id: null };
    const r = await one('INSERT INTO sticker_visits(first_visit) VALUES ($1) RETURNING id', [req.body?.first === true]);
    return { id: r.id };
  });

  app.get('/api/stickers/near', async (req, reply) => {
    const pos = parseLatLon(req.query.lat, req.query.lon);
    if (!pos) return reply.code(422).send({ error: 'no_position' });
    const loc = await nearestLibrary(pos);
    const visit = Number(req.query.visit);
    if (loc && Number.isSafeInteger(visit) && visit > 0) {
      await q(`UPDATE sticker_visits SET location_id = $2 WHERE id = $1 AND location_id IS NULL AND at > now() - interval '1 hour'`, [visit, loc.id]);
    }
    if (!loc) return { location: null };
    return { location: { code: loc.code, name: loc.name || loc.name_auto || null, distance: loc.d }, ...await librarySummary(loc.id) };
  });

  app.get('/api/stickers/:code', async (req, reply) => {
    const code = String(req.params.code).toUpperCase();
    if (!STICKER_RE.test(code)) return reply.code(404).send({ error: 'not_found' });
    const s = await stickerByCode(code);
    if (!s) return reply.code(404).send({ error: 'not_found' });
    if (!BOT_UA.test(req.headers['user-agent'] ?? '')) {
      await q('UPDATE stickers SET scans = scans + 1, last_scan_at = now() WHERE code = $1', [code]);
    }
    if (!s.loc_id) return { code, placed: false };
    return { code, placed: true, location: { code: s.loc_code, name: s.loc_name || s.loc_name_auto || null }, ...await librarySummary(s.loc_id) };
  });

  // "I stuck it here": the nearest approved library within PLACE_RADIUS_M. Points once per
  // library (the first sticker on it), not for a second sticker on the same library.
  app.post('/api/stickers/:code/place', { preHandler: requireUser() }, async (req, reply) => {
    const code = String(req.params.code).toUpperCase();
    const s = STICKER_RE.test(code) && await stickerByCode(code);
    if (!s) return reply.code(404).send({ error: 'not_found' });
    if (s.location_id) return reply.code(409).send({ error: 'already_placed', code: s.loc_code });
    const pos = parseLatLon(req.body?.lat, req.body?.lon);
    if (!pos) return reply.code(422).send({ error: 'no_position' });
    await notePosition(req.user, pos, 'sticker', { ref: code, log: req.log }).catch(() => {});
    const loc = await nearestLibrary(pos);
    if (!loc) return reply.code(422).send({ error: 'no_library_near' });
    let points = 0;
    const placed = await tx(async (db) => {
      const r = await db.query(
        `UPDATE stickers SET location_id = $2, placed_by = $3, placed_at = now() WHERE code = $1 AND location_id IS NULL`,
        [code, loc.id, req.user.id]);
      if (!r.rowCount) return false;
      const had = (await db.query('SELECT 1 FROM stickers WHERE location_id = $1 AND code <> $2 LIMIT 1', [loc.id, code])).rowCount;
      if (!had) points = await award(db, { userId: req.user.id, points: POINTS.sticker, reason: 'sticker', refType: 'location', refId: loc.id });
      return true;
    });
    if (!placed) return reply.code(409).send({ error: 'already_placed' });
    return { ok: true, points, location: { code: loc.code, name: loc.name || loc.name_auto || null, distance: loc.d } };
  });
}
