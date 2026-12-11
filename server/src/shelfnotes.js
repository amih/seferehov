// Notes on a shelf photo (table shelf_notes, migration 068): from the shelf page a reader can say
// what the reading got wrong: many books not found (with a pin on each one missed), books read
// wrongly, a blurred or cut photo, or about one book: not this book, two books in one outline, not a
// book, the outline in the wrong place. The admins see them at /admin#notes, can read the photo again
// with today's pipeline (a trace, nothing saved) and close the note with an answer the reader sees.
// Who can write: any signed-in reader on a street library's photo; on a home shelf only its owner.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { one, many } from './db.js';
import { requireUser } from './auth.js';
import { config } from './config.js';
import { KEEP_DIR, traceUpload } from './scans.js';

export const SHELF_KINDS = ['missed', 'wrong', 'blurry', 'other'];
export const BOOK_KINDS = ['not_this', 'two', 'not_book', 'outline'];
const MAX_PINS = 80;
const MAX_TEXT = 1000;
const ADMIN = { preHandler: requireUser(3) };
const up = (p) => (p ? `/uploads/${p}` : null);

// The photo a note is about (`frame`: the id of any spine on it, as the shelf page gives it), if the
// reader may write about it: a library's photo (not someone's own shelf brought along), or their own home photo.
async function photoFor(itemId, userId) {
  const f = await one(`SELECT i.frame_path, i.scan_id, s.location_id, s.user_id, s.owner
      FROM scan_items i JOIN scans s ON s.id = i.scan_id WHERE i.id = $1 AND i.frame_path IS NOT NULL`, [itemId]);
  if (!f) return null;
  if (f.location_id == null) return Number(f.user_id) === Number(userId) ? f : null;
  return f.owner == null ? f : null;
}

// What the reader sent, checked: { kinds, text, pins } or { error }.
export function cleanNote(body, forBook) {
  const allowed = forBook ? BOOK_KINDS : SHELF_KINDS;
  const kinds = [...new Set((Array.isArray(body?.kinds) ? body.kinds : []).filter((k) => allowed.includes(k)))];
  const text = String(body?.text ?? '').trim().slice(0, MAX_TEXT) || null;
  const raw = forBook ? [] : (Array.isArray(body?.pins) ? body.pins : []);
  if (raw.length > MAX_PINS) return { error: 'too_many_pins' };
  const pins = [];
  for (const p of raw) {
    const [x, y] = Array.isArray(p) ? p.map(Number) : [NaN, NaN];
    if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return { error: 'bad_pin' };
    pins.push([Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000]);
  }
  if (!kinds.length && !text && !pins.length) return { error: 'empty' };
  return { kinds, text, pins };
}

export default async function shelfNoteRoutes(app) {
  app.post('/api/shelf-notes', { preHandler: requireUser(), config: { rateLimit: { max: 40, timeWindow: '1 hour' } } }, async (req, reply) => {
    const f = await photoFor(Number(req.body?.frame), req.user.id);
    if (!f) return reply.code(404).send({ error: 'not_found' });
    let item = null;
    if (req.body?.item != null) {
      item = await one('SELECT id FROM scan_items WHERE id = $1 AND frame_path = $2', [Number(req.body.item), f.frame_path]);
      if (!item) return reply.code(404).send({ error: 'not_found' });
    }
    const n = cleanNote(req.body, !!item);
    if (n.error) return reply.code(400).send({ error: n.error });
    const row = await one(`INSERT INTO shelf_notes(user_id, scan_id, frame_path, location_id, item_id, kinds, text, pins)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [req.user.id, f.scan_id, f.frame_path, f.location_id, item?.id ?? null, n.kinds, n.text, JSON.stringify(n.pins)]);
    return { ok: true, id: Number(row.id) };
  });

  // My own notes, to show on the shelf page (which photo has one, and the answer).
  app.get('/api/shelf-notes/mine', { preHandler: requireUser() }, async (req) => ({
    notes: (await many(`SELECT n.id, n.frame_path, n.item_id, n.kinds, n.text, n.pins, n.status, n.reply, n.created_at, n.done_at, b.title
        FROM shelf_notes n LEFT JOIN scan_items i ON i.id = n.item_id LEFT JOIN books b ON b.id = i.book_id
       WHERE n.user_id = $1 ORDER BY n.created_at DESC LIMIT 300`, [req.user.id]))
      .map(({ frame_path, ...r }) => ({ ...r, photo: up(frame_path) })),
  }));

  // The admins' list: open first, with the photo's outlines so the pins can be seen against them.
  app.get('/api/admin/shelf-notes', ADMIN, async (req) => {
    const status = req.query.status === 'done' ? 'done' : 'open';
    const notes = await many(`SELECT n.*, u.screen_name AS reader, l.code, l.name AS library, b.title, i.spot->'poly' AS item_poly
        FROM shelf_notes n JOIN users u ON u.id = n.user_id LEFT JOIN locations l ON l.id = n.location_id
        LEFT JOIN scan_items i ON i.id = n.item_id LEFT JOIN books b ON b.id = i.book_id
       WHERE n.status = $1 ORDER BY n.created_at ${status === 'open' ? 'ASC' : 'DESC'} LIMIT 200`, [status]);
    const paths = [...new Set(notes.map((x) => x.frame_path))];
    const spines = paths.length ? await many(`SELECT frame_path, spot->'poly' AS poly, decision FROM scan_items
        WHERE frame_path = ANY($1) AND jsonb_typeof(spot->'poly') = 'array'`, [paths]) : [];
    const counts = await one(`SELECT count(*) FILTER (WHERE status = 'open')::int AS open, count(*) FILTER (WHERE status = 'done')::int AS done FROM shelf_notes`);
    return {
      counts,
      notes: notes.map((x) => ({
        id: Number(x.id), at: x.created_at, reader: x.reader, user_id: Number(x.user_id), library: x.code ? { code: x.code, name: x.library } : null,
        photo: up(x.frame_path), scan_id: x.scan_id, kinds: x.kinds, text: x.text, pins: x.pins, status: x.status, reply: x.reply, done_at: x.done_at,
        book: x.item_id ? { item: Number(x.item_id), title: x.title, poly: x.item_poly } : null,
        spines: spines.filter((s) => s.frame_path === x.frame_path).map((s) => ({ poly: s.poly, decision: s.decision })),
      })),
    };
  });

  app.post('/api/admin/shelf-notes/:id', ADMIN, async (req, reply) => {
    const action = req.body?.action;
    if (!['done', 'reopen'].includes(action)) return reply.code(400).send({ error: 'bad_action' });
    const row = action === 'done'
      ? await one(`UPDATE shelf_notes SET status = 'done', reply = $2, done_at = now(), done_by = $3 WHERE id = $1 RETURNING id`,
        [Number(req.params.id), String(req.body?.reply ?? '').trim().slice(0, MAX_TEXT) || null, req.user.id])
      : await one(`UPDATE shelf_notes SET status = 'open', done_at = NULL, done_by = NULL WHERE id = $1 RETURNING id`, [Number(req.params.id)]);
    return row ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  // Read the photo again with today's pipeline, saving nothing: the full-size kept copy when it is still
  // kept, else the shelf thumbnail. Returns the trace id (/admin/trace/<id>).
  app.post('/api/admin/shelf-notes/:id/reread', ADMIN, async (req, reply) => {
    const n = await one('SELECT scan_id, frame_path FROM shelf_notes WHERE id = $1', [Number(req.params.id)]);
    if (!n) return reply.code(404).send({ error: 'not_found' });
    const i = n.frame_path.match(/-(\d+)\.webp$/)?.[1];
    let buffer = null;
    for (const f of i != null && n.scan_id ? [`orig-${i}.jpg`, `${i}.jpg`] : []) {
      buffer = await readFile(join(KEEP_DIR, n.scan_id, f)).catch(() => null);
      if (buffer) break;
    }
    const full = !!buffer;
    buffer ??= await readFile(join(config.uploadDir, n.frame_path)).catch(() => null);
    if (!buffer) return reply.code(410).send({ error: 'photo_gone' });
    return { trace: traceUpload([{ name: `note-${req.params.id}`, buffer }], 'photo'), full };
  });

  // Count for the admin's to-do (open notes).
  app.get('/api/admin/shelf-notes/count', ADMIN, async () => one(`SELECT count(*)::int AS open FROM shelf_notes WHERE status = 'open'`));
}

