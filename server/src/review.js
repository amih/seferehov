import { POINTS } from './config.js';
import { many, tx } from './db.js';
import { requireUser } from './auth.js';
import { forgetSharedCounts } from './approvals.js';
import { award, pointsForSighting, audit } from './moderation.js';
import { autoTrustSoon } from './trust.js';
import { applyEdit } from './edits.js';
import { scanPhotos } from './photoplace.js';

export default async function reviewRoutes(app) {
  // Every decision here changes the to-do counts: clear the shared copy (approvals.js).
  app.addHook('onResponse', async (req) => { if (req.method === 'POST') forgetSharedCounts(); });
  const reviewer = { preHandler: requireUser(2) };

  app.get('/api/review', reviewer, async (req) => {
    const locations = await many(
      `SELECT l.id, l.code, l.name, l.description, l.restricted, l.created_at, l.privacy_flag,
              ST_Y(l.geom::geometry) AS lat, ST_X(l.geom::geometry) AS lon,
              p.thumb_path, COALESCE(u.screen_name, 'Reader #' || u.id) AS by_name
         FROM locations l LEFT JOIN photos p ON p.id = l.photo_id LEFT JOIN users u ON u.id = l.created_by
        WHERE l.status = 'pending' ORDER BY l.created_at LIMIT 100`,
    );
    // A book report from a scan: its evidence is on the scan's item (scan_items.sighting_id), not on
    // the sighting: the spine's cut-out, the shelf photo it came from with the spine's outline, and
    // the cover photos. sightings.photo_id is set only for covers the reader photographed, so until
    // 1 Dec 2026 a report read from a shelf photo showed no picture at all.
    const sightings = await many(
      `SELECT s.id, s.kind, s.distance_m, s.created_at, s.user_id, b.title, b.authors, b.isbn13, b.cover_url,
              l.code, l.name AS location_name, l.status AS location_status,
              p.thumb_path, p.path AS cover_path, bp.path AS back_path, COALESCE(u.screen_name, 'Reader #' || u.id) AS by_name,
              i.id AS item_id, i.title AS read_title, i.author AS read_author, i.crop_path, i.frame_path, i.back_path AS item_back_path,
              i.spot->'poly' AS poly, i.sources, i.auto, i.confidence, x.id AS scan_id, x.source AS scan_source, x.place_how
         FROM sightings s JOIN books b ON b.id = s.book_id JOIN locations l ON l.id = s.location_id
         LEFT JOIN photos p ON p.id = s.photo_id LEFT JOIN photos bp ON bp.id = s.back_photo_id LEFT JOIN users u ON u.id = s.user_id
         LEFT JOIN LATERAL (SELECT * FROM scan_items si WHERE si.sighting_id = s.id ORDER BY si.id DESC LIMIT 1) i ON true
         LEFT JOIN scans x ON x.id = i.scan_id
        WHERE s.status = 'pending' AND l.status = 'approved' ORDER BY s.created_at LIMIT 200`,
    );
    // The pictures and where and when the photos were taken: only for admins and the reader who sent them.
    const photos = await scanPhotos(sightings.map((r) => r.scan_id));
    const up = (path) => path && `/uploads/${path}`;
    for (const r of sightings) {
      const sees = req.user.trust_level >= 3 || r.user_id === req.user.id;
      const covers = r.sources?.includes('cover');
      const ph = photos.get(r.scan_id);
      r.evidence = sees && (r.item_id || r.cover_path) ? {
        crop: up(r.crop_path),
        shelf: !covers ? up(r.frame_path) : null, // a cover scan's frame is the cover itself
        poly: !covers && Array.isArray(r.poly) ? r.poly : null,
        cover: up(r.cover_path) ?? (covers ? up(r.frame_path) : null),
        back: up(r.back_path) ?? (covers ? up(r.item_back_path) : null),
        read: r.read_title ? [r.read_title, r.read_author].filter(Boolean).join(' · ') : null,
        auto: !!r.auto, confidence: r.confidence, place_how: r.place_how,
        taken_at: ph?.taken_at ?? null, uploaded_at: ph?.uploaded_at ?? null, delay_s: ph?.delay_s ?? null,
        picked: ph?.picked ?? null, with_gps: ph?.with_gps ?? 0, shots: ph?.shots ?? 0,
      } : null;
      for (const k of ['user_id', 'cover_path', 'back_path', 'item_id', 'read_title', 'read_author', 'crop_path', 'frame_path', 'item_back_path', 'poly', 'sources', 'auto', 'confidence', 'scan_id', 'scan_source', 'place_how']) delete r[k];
    }
    const edits = await many(
      `SELECT e.id, e.changes, e.note, e.created_at, e.privacy_flag, l.code, l.name, l.description, l.restricted,
              ST_Y(l.geom::geometry) AS lat, ST_X(l.geom::geometry) AS lon,
              op.thumb_path AS old_thumb, np.thumb_path AS new_thumb,
              COALESCE(u.screen_name, 'Reader #' || u.id) AS by_name
         FROM location_edits e JOIN locations l ON l.id = e.location_id
         LEFT JOIN photos op ON op.id = l.photo_id
         LEFT JOIN photos np ON np.id = (e.changes->>'photo_id')::uuid
         LEFT JOIN users u ON u.id = e.user_id
        WHERE e.status = 'pending' ORDER BY e.created_at LIMIT 100`,
    );
    for (const r of [...locations, ...sightings]) {
      r.thumb = r.thumb_path ? `/uploads/${r.thumb_path}` : null;
      delete r.thumb_path;
    }
    for (const r of edits) {
      r.old_thumb = r.old_thumb && `/uploads/${r.old_thumb}`;
      r.new_thumb = r.new_thumb && `/uploads/${r.new_thumb}`;
    }
    return { locations, edits, sightings };
  });

  app.post('/api/review/:type/:id', reviewer, async (req, reply) => {
    const { type } = req.params;
    const id = Number(req.params.id);
    const decision = req.body?.decision;
    if (!['location', 'sighting', 'edit'].includes(type) || !['approved', 'rejected'].includes(decision)) {
      return reply.code(400).send({ error: 'bad_request' });
    }
    if (type === 'edit') {
      const done = await tx(async (db) => {
        const row = (await db.query(
          `UPDATE location_edits SET status = $1, reviewed_by = $2, reviewed_at = now()
            WHERE id = $3 AND status = 'pending' RETURNING location_id, user_id, changes`,
          [decision, req.user.id, id],
        )).rows[0];
        if (!row) return false;
        if (decision === 'approved') {
          await applyEdit(db, row.location_id, row.changes);
          await award(db, { userId: row.user_id, points: POINTS.edit, reason: 'location_edit', refType: 'edit', refId: id, by: req.user.id });
        }
        await award(db, { userId: req.user.id, points: POINTS.review, reason: 'review', refType: 'edit', refId: id });
        return true;
      });
      if (!done) return reply.code(409).send({ error: 'already_reviewed' });
      await audit(req.user.id, `review_${decision}`, 'edit', id);
      return { ok: true };
    }
    const table = type === 'location' ? 'locations' : 'sightings';
    const owner = type === 'location' ? 'created_by' : 'user_id';
    const done = await tx(async (db) => {
      const row = (await db.query(
        `UPDATE ${table} SET status = $1 WHERE id = $2 AND status = 'pending' RETURNING ${owner} AS owner, ${type === 'sighting' ? 'kind' : "'location' AS kind"}`,
        [decision, id],
      )).rows[0];
      if (!row) return false;
      if (decision === 'approved') {
        const points = type === 'location' ? POINTS.location : pointsForSighting(row.kind);
        await award(db, { userId: row.owner, points, reason: type === 'location' ? 'new_location' : `sighting_${row.kind}`, refType: type, refId: id, by: req.user.id });
      }
      await award(db, { userId: req.user.id, points: POINTS.review, reason: 'review', refType: type, refId: id });
      return row;
    });
    if (!done) return reply.code(409).send({ error: 'already_reviewed' });
    await audit(req.user.id, `review_${decision}`, type, id);
    if (decision === 'approved') autoTrustSoon(done.owner, req.log);
    return { ok: true };
  });
}
