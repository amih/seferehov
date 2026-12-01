// The same book entered twice (a catalogue record and one typed by a reader, two
// spellings, title and author in each other's fields): shown in pairs to trusted
// readers, who keep the better record, fix swapped fields, or mark the pair different.
// The same for libraries: two at the same spot, at least one added by a reader (pairs
// of OpenStreetMap libraries are left to OpenStreetMap).
import { one, many, q, tx } from './db.js';
import { requireUser } from './auth.js';
import { forgetSharedCounts } from './approvals.js';

// same = same title and author; swapped = title and author in each other's fields;
// similar = close spelling of both.
export const PAIRS_SQL = `
  WITH bk AS (
    SELECT id, search_norm(title) AS t, search_norm(COALESCE(authors[1], '')) AS a, isbn13 FROM books)
  SELECT x.id AS a, y.id AS b,
         CASE WHEN x.t = y.t THEN 'same' WHEN x.t = y.a AND x.a = y.t THEN 'swapped' ELSE 'similar' END AS why
    FROM bk x JOIN bk y ON x.id < y.id
   WHERE NOT EXISTS (SELECT 1 FROM book_not_dupes n WHERE n.a = x.id AND n.b = y.id)
     AND ((x.t = y.t AND (x.a = y.a OR x.a = '' OR y.a = ''))
       OR (x.a <> '' AND x.t = y.a AND x.a = y.t)
       OR (similarity(x.t, y.t) > 0.6 AND (x.a = y.a OR similarity(x.a, y.a) > 0.5)))
   ORDER BY x.id DESC LIMIT 30`;

const BOOK_SQL = `
  SELECT b.id, b.title, b.authors, b.isbn13, b.danacode, b.year, b.publisher, b.source,
         COALESCE(b.front_url, b.cover_url) AS cover_url, b.description IS NOT NULL AS has_blurb,
         (SELECT count(*)::int FROM sightings s WHERE s.book_id = b.id) AS sightings,
         (SELECT count(*)::int FROM my_books m WHERE m.book_id = b.id) AS mine
    FROM books b WHERE b.id = ANY($1)`;

// Moves everything of `drop` onto `keep`, fills what keep lacks, and deletes drop.
const PICS = 3;
// Spine cut-outs (scan items) and cover photos of the books, from library reports and home books.
const PICS_SQL = `
  SELECT book_id, kind, path FROM (
    SELECT s.book_id, 'spine' AS kind, i.crop_path AS path, i.created_at AS at, false AS home
      FROM scan_items i JOIN sightings s ON s.id = i.sighting_id WHERE s.book_id = ANY($1) AND i.crop_path IS NOT NULL
    UNION ALL SELECT m.book_id, 'spine', i.crop_path, i.created_at, true
      FROM scan_items i JOIN my_books m ON m.id = i.my_book_id WHERE m.book_id = ANY($1) AND i.crop_path IS NOT NULL
    UNION ALL SELECT s.book_id, 'cover', p.path, s.created_at, false
      FROM sightings s JOIN photos p ON p.id = s.photo_id WHERE s.book_id = ANY($1)
    UNION ALL SELECT m.book_id, 'cover', p.path, m.created_at, true
      FROM my_books m JOIN photos p ON p.id = m.photo_id WHERE m.book_id = ANY($1)
  ) x WHERE $2 OR NOT home ORDER BY at DESC`;

export async function mergeBooks(keepId, dropId) {
  await tx(async (db) => {
    const [keep, drop] = await Promise.all([keepId, dropId].map(async (id) => (await db.query('SELECT * FROM books WHERE id = $1 FOR UPDATE', [id])).rows[0]));
    if (!keep || !drop) throw Object.assign(new Error('not_found'), { statusCode: 404 });
    for (const t of ['sightings', 'scan_items', 'lookups', 'my_books']) await db.query(`UPDATE ${t} SET book_id = $1 WHERE book_id = $2`, [keepId, dropId]);
    await db.query('DELETE FROM book_watches w WHERE book_id = $2 AND EXISTS (SELECT 1 FROM book_watches k WHERE k.user_id = w.user_id AND k.book_id = $1)', [keepId, dropId]);
    await db.query('UPDATE book_watches SET book_id = $1 WHERE book_id = $2', [keepId, dropId]);
    await db.query('UPDATE books SET isbn13 = NULL, danacode = NULL WHERE id = $1', [dropId]);
    await db.query(
      `UPDATE books SET isbn13 = COALESCE(isbn13, $2), danacode = COALESCE(danacode, $3), cover_url = COALESCE(cover_url, $4),
              front_url = COALESCE(front_url, $5), back_url = COALESCE(back_url, $6), description = COALESCE(description, $7),
              publisher = COALESCE(publisher, $8), year = COALESCE(year, $9),
              authors = CASE WHEN cardinality(authors) = 0 THEN $10 ELSE authors END
        WHERE id = $1`,
      [keepId, drop.isbn13, drop.danacode, drop.cover_url, drop.front_url, drop.back_url, drop.description, drop.publisher, drop.year, drop.authors],
    );
    await db.query('DELETE FROM books WHERE id = $1', [dropId]);
  });
}

// Libraries within this many metres of each other.
const SAME_SPOT_M = 20;
// Starts from the few libraries readers added (indexed distance search from each), not
// every pair of the 48,000: 1.8 s → a few ms (10 Nov 2026).
export const LOCATION_PAIRS_SQL = `
  SELECT DISTINCT LEAST(x.id, y.id) AS a, GREATEST(x.id, y.id) AS b, round(ST_Distance(x.geom, y.geom))::int AS metres
    FROM locations x JOIN locations y ON y.id <> x.id AND ST_DWithin(x.geom, y.geom, ${SAME_SPOT_M})
   WHERE x.created_by IS NOT NULL
     AND x.status IN ('approved', 'pending') AND y.status IN ('approved', 'pending')
     AND NOT EXISTS (SELECT 1 FROM location_not_dupes n WHERE n.a = LEAST(x.id, y.id) AND n.b = GREATEST(x.id, y.id))
   ORDER BY metres, a DESC LIMIT 30`;

const LOCATION_SQL = `
  SELECT l.id, l.code, l.name, l.description, l.source, l.status, l.created_at,
         ST_Y(l.geom::geometry) AS lat, ST_X(l.geom::geometry) AS lon,
         COALESCE(u.screen_name, CASE WHEN u.id IS NOT NULL THEN 'Reader #' || u.id END) AS added_by,
         (SELECT path FROM photos p WHERE p.id = l.photo_id) AS photo,
         (SELECT count(DISTINCT book_id)::int FROM sightings s WHERE s.location_id = l.id) AS books,
         (SELECT count(*)::int FROM scans s WHERE s.location_id = l.id) AS scans,
         (SELECT max(created_at) FROM sightings s WHERE s.location_id = l.id) AS last_report
    FROM locations l LEFT JOIN users u ON u.id = l.created_by WHERE l.id = ANY($1)`;

// Everything of `drop` moves to `keep`; drop is marked removed and points to keep.
export async function mergeLocations(keepId, dropId) {
  await tx(async (db) => {
    const { rows } = await db.query('SELECT * FROM locations WHERE id = ANY($1) FOR UPDATE', [[keepId, dropId]]);
    const keep = rows.find((r) => r.id == keepId), drop = rows.find((r) => r.id == dropId);
    if (!keep || !drop) throw Object.assign(new Error('not_found'), { statusCode: 404 });
    for (const t of ['sightings', 'scans', 'location_edits', 'location_checks', 'book_watches', 'my_books']) {
      await db.query(`UPDATE ${t} SET location_id = $1 WHERE location_id = $2`, [keepId, dropId]);
    }
    await db.query(
      `UPDATE locations SET name = COALESCE(NULLIF(name, ''), $2), description = COALESCE(NULLIF(description, ''), $3),
              photo_id = COALESCE(photo_id, $4), last_checked_at = GREATEST(last_checked_at, $5),
              status = CASE WHEN status = 'pending' AND $6 = 'approved' THEN 'approved' ELSE status END
        WHERE id = $1`,
      [keepId, drop.name, drop.description, drop.photo_id, drop.last_checked_at, drop.status]);
    await db.query(`UPDATE locations SET status = 'removed', merged_into = $1 WHERE id = $2`, [keepId, dropId]);
    await db.query('UPDATE locations SET merged_into = $1 WHERE merged_into = $2', [keepId, dropId]);
  });
}

// A library a reader added and scanned books at, with an OpenStreetMap library this close:
// almost always the same one entered twice (28 m apart, Nov 2026). The OpenStreetMap entry
// is merged into the reader's, unless it has anything of its own (books, scans, checks,
// edits) or a reader marked the two as different; those wait on the duplicates page.
const OSM_TWIN_M = 40;
export async function absorbOsmTwin(locationId) {
  const twin = await one(
    `SELECT y.id, round(ST_Distance(x.geom, y.geom))::int AS metres
       FROM locations x JOIN locations y ON y.source = 'osm' AND y.id <> x.id AND ST_DWithin(x.geom, y.geom, ${OSM_TWIN_M})
      WHERE x.id = $1 AND x.source = 'user' AND x.status IN ('approved', 'pending') AND y.status IN ('approved', 'pending')
        AND EXISTS (SELECT 1 FROM scans s WHERE s.location_id = x.id)
        AND NOT EXISTS (SELECT 1 FROM location_not_dupes n WHERE n.a = LEAST(x.id, y.id) AND n.b = GREATEST(x.id, y.id))
        AND NOT EXISTS (SELECT 1 FROM sightings s WHERE s.location_id = y.id)
        AND NOT EXISTS (SELECT 1 FROM scans s WHERE s.location_id = y.id)
        AND NOT EXISTS (SELECT 1 FROM location_checks c WHERE c.location_id = y.id)
        AND NOT EXISTS (SELECT 1 FROM location_edits e WHERE e.location_id = y.id)
      ORDER BY metres LIMIT 1`, [locationId]);
  if (!twin) return null;
  await mergeLocations(locationId, twin.id);
  return twin;
}

export default async function duplicateRoutes(app) {
  const trusted = { preHandler: requireUser(2) };
  // Every decision here changes the to-do counts: clear the shared copy (approvals.js).
  app.addHook('onResponse', async (req) => { if (req.method === 'POST') forgetSharedCounts(); });

  // The candidates come from the daily job (jobs.js); pairs since decided are left out.
  app.get('/api/duplicates', trusted, async (req) => {
    const pairs = await many(`SELECT a, b, why FROM dupe_candidates d WHERE kind = 'book'
      AND NOT EXISTS (SELECT 1 FROM book_not_dupes n WHERE n.a = d.a AND n.b = d.b) ORDER BY a DESC LIMIT 30`);
    const ids = [...new Set(pairs.flatMap((p) => [p.a, p.b]))];
    const books = new Map((await many(BOOK_SQL, [ids])).map((b) => [b.id, b]));
    // What each book looked like (Ami, 1 Dec 2026: the pairs were text only): up to PICS spine
    // cut-outs and cover photos per book, newest first. From home shelves only for admins.
    for (const r of await many(PICS_SQL, [ids, req.user.trust_level >= 3])) {
      const b = books.get(r.book_id);
      if (!b) continue;
      const list = (b[r.kind === 'spine' ? 'spines' : 'covers'] ??= []);
      if (list.length < PICS) list.push(`/uploads/${r.path}`);
    }
    return { pairs: pairs.map((p) => ({ why: p.why, a: books.get(p.a), b: books.get(p.b) })).filter((p) => p.a && p.b) };
  });

  // { keep, drop }: one record stays. { a, b, different: true }: not the same book.
  app.post('/api/duplicates', trusted, async (req, reply) => {
    const { keep, drop, a, b, different } = req.body ?? {};
    if (different) {
      const [x, y] = [Number(a), Number(b)].sort((m, n) => m - n);
      await q('INSERT INTO book_not_dupes(a, b, by_user) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [x, y, req.user.id]);
      await q(`DELETE FROM dupe_candidates WHERE kind = 'book' AND a = $1 AND b = $2`, [x, y]);
      return { ok: true };
    }
    if (!Number(keep) || !Number(drop) || Number(keep) === Number(drop)) return reply.code(400).send({ error: 'bad_request' });
    await mergeBooks(Number(keep), Number(drop));
    await q(`DELETE FROM dupe_candidates WHERE kind = 'book' AND $1 IN (a, b)`, [Number(drop)]);
    return { ok: true };
  });

  app.get('/api/duplicate-locations', trusted, async () => {
    const pairs = await many(`SELECT d.a, d.b, d.metres FROM dupe_candidates d JOIN locations x ON x.id = d.a JOIN locations y ON y.id = d.b
      WHERE d.kind = 'library' AND x.status IN ('approved', 'pending') AND y.status IN ('approved', 'pending')
        AND NOT EXISTS (SELECT 1 FROM location_not_dupes n WHERE n.a = d.a AND n.b = d.b) ORDER BY d.metres LIMIT 30`);
    const locs = new Map((await many(LOCATION_SQL, [[...new Set(pairs.flatMap((p) => [p.a, p.b]))]])).map((l) => [l.id, l]));
    return { pairs: pairs.map((p) => ({ metres: p.metres, a: locs.get(p.a), b: locs.get(p.b) })).filter((p) => p.a && p.b) };
  });

  // { keep, drop }: one library stays. { a, b, different: true }: two libraries.
  app.post('/api/duplicate-locations', trusted, async (req, reply) => {
    const { keep, drop, a, b, different } = req.body ?? {};
    if (different) {
      const [x, y] = [Number(a), Number(b)].sort((m, n) => m - n);
      if (!x || !y || x === y) return reply.code(400).send({ error: 'bad_request' });
      await q('INSERT INTO location_not_dupes(a, b, by_user) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [x, y, req.user.id]);
      await q(`DELETE FROM dupe_candidates WHERE kind = 'library' AND a = $1 AND b = $2`, [x, y]);
      return { ok: true };
    }
    if (!Number(keep) || !Number(drop) || Number(keep) === Number(drop)) return reply.code(400).send({ error: 'bad_request' });
    await mergeLocations(Number(keep), Number(drop));
    await q(`DELETE FROM dupe_candidates WHERE kind = 'library' AND $1 IN (a, b)`, [Number(drop)]);
    return { ok: true };
  });

  // Title and author were entered in each other's fields.
  app.post('/api/books/:id/swap', trusted, async (req, reply) => {
    const b = await one('SELECT id, title, authors FROM books WHERE id = $1', [Number(req.params.id)]);
    if (!b?.authors?.length) return reply.code(404).send({ error: 'not_found' });
    return one('UPDATE books SET title = $2, authors = $3 WHERE id = $1 RETURNING id, title, authors',
      [b.id, b.authors[0], [b.title, ...b.authors.slice(1)]]);
  });
}
