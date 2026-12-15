import { randomInt } from 'node:crypto';
import { POINTS } from './config.js';
import { one, many, q, tx } from './db.js';
import { requireUser } from './auth.js';
import { award } from './moderation.js';
import { parseLatLon } from './util.js';
import { notePosition } from './suspect.js';
import { PRESENT_BOOKS_SQL, withPictures } from './locations.js';

// Stickers on street libraries: a QR code with its own short code (seferehov.com/K/<code>).
// The first reader who scans a new sticker standing at a library places it there; later scans
// open that library (the web page welcomes a first-time visitor before it).
export const STICKER_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // no 0/O, 1/I: read aloud or typed
export const STICKER_RE = /^[2-9A-HJ-NP-Z]{5}$/;
export const PLACE_RADIUS_M = 100; // the sticker is on the library; a phone's position is off by tens of metres
const BOT_UA = /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|lightpanda/i;
const SHOWN_BOOKS = 8;

export const newStickerCode = () => Array.from({ length: 5 }, () => STICKER_ALPHABET[randomInt(STICKER_ALPHABET.length)]).join('');

const stickerByCode = (code) => one(
  `SELECT s.*, l.code AS loc_code, l.name AS loc_name, l.name_auto AS loc_name_auto, l.id AS loc_id
     FROM stickers s LEFT JOIN locations l ON l.id = s.location_id AND l.status = 'approved'
    WHERE s.code = $1`, [String(code).toUpperCase()]);

export default async function stickerRoutes(app) {
  app.get('/api/stickers/:code', async (req, reply) => {
    const code = String(req.params.code).toUpperCase();
    if (!STICKER_RE.test(code)) return reply.code(404).send({ error: 'not_found' });
    const s = await stickerByCode(code);
    if (!s) return reply.code(404).send({ error: 'not_found' });
    if (!BOT_UA.test(req.headers['user-agent'] ?? '')) {
      await q('UPDATE stickers SET scans = scans + 1, last_scan_at = now() WHERE code = $1', [code]);
    }
    if (!s.loc_id) return { code, placed: false };
    const books = (await many(PRESENT_BOOKS_SQL, [s.loc_id])).map(withPictures);
    return {
      code,
      placed: true,
      location: { code: s.loc_code, name: s.loc_name || s.loc_name_auto || null },
      books_n: books.length,
      books: books.filter((b) => b.img).slice(0, SHOWN_BOOKS).map((b) => ({ id: b.id, title: b.title, img: b.img })),
    };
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
    const loc = await one(
      `SELECT id, code, name, name_auto, ST_Distance(geom, ST_MakePoint($1, $2)::geography)::int AS d FROM locations
        WHERE status = 'approved' AND ST_DWithin(geom, ST_MakePoint($1, $2)::geography, $3)
        ORDER BY geom <-> ST_MakePoint($1, $2)::geography LIMIT 1`, [pos.lon, pos.lat, PLACE_RADIUS_M]);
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
