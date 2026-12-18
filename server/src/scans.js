import { createWriteStream } from 'node:fs';
import { appendFile, cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import sharp from 'sharp';
import { config } from './config.js';
import { one, many, q, tx } from './db.js';
import { requireUser } from './auth.js';
import { lookupIsbn, lookupTitle, findOrCreateBook } from './books.js';
import { readBooks, sharpness, BLURRY, readCover, readCoverText, readIsbnBarcodes, normTitle, titleSimilarity, coverAgrees, authorsAgree } from './vision.js';
import { pickFrames } from './frames.js';
import { prepareFast } from './fastread.js';
import { webCheck, purgeSearchCache, blurbSearch } from './websearch.js';
import { localCheck, swapIfReversed, closeToRead } from './refindex.js';
import { titleByAuthor } from './coverfix.js';
import { enqueueWeb } from './webqueue.js';
import { cropCover } from './covers.js';
import { locationByCode, visibleTo, distanceTo, splitAuthors } from './locations.js';
import { autoNameSoon } from './autoname.js';
import { initialStatus, awardSighting } from './moderation.js';
import { parseLatLon, normalizeIsbn, normalizeDanacode, memo } from './util.js';
import { mergeDuplicates, skipMisreads, autoConfirmKnown, autoApproveSure, closeIfDone } from './approvals.js';
import { absorbOsmTwin } from './duplicates.js';
import { ownerOf } from './mybooks.js';
import { sendMail } from './mail.js';
import { noteEmptyScan, notePosition } from './suspect.js';
import { actionTime, photoQuotaOk, newReaderLimit } from './guard.js';
import { TRACE_DIR, here, purgeTraces, scope, step, traceFile, withTrace } from './trace.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { confidenceOf, BAD_BLANK } from './confidence.js';
import { withoutAuthor } from './authortitle.js';

// Raw uploads (may carry GPS in EXIF) live outside the public uploads folder and
// are deleted once read. Only re-encoded thumbnails go to uploads/.
// Words of praise and sales figures printed on covers, read as titles by the vision model.
export const BLURB = /\b(international|national|world(wide)?|global|times|#\s?1)\s+best[\s-]?sell(er|ing)|\b(copies sold|million copies|new york times best|now a major (motion picture|film)|winner of the)\b|רב[\s-]?מכר (עולמי|בינלאומי)|עותקים נמכרו/i;
export const MEDIA_DIR = resolve(process.env.SCAN_DIR || join(config.uploadDir, '..', 'scan-media'));
// Re-encoded copies (no EXIF/GPS) of what was read and of the photos and video as sent
// (orig-N), kept a while so a better reader can go over them again (scripts/rescan.js).
export const KEEP_DIR = join(MEDIA_DIR, '..', 'scan-keep');
const KEEP_DAYS = 365;
// Scans with a declined or corrected reading: their copies and trace, kept for good, to
// see where reading goes wrong.
const REVIEW_DIR = join(MEDIA_DIR, '..', 'scan-review');
const MAX_PHOTOS = 8;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const MAX_PHOTO_BYTES = 15 * 1024 * 1024;

export default async function scanRoutes(app) {
  // Shelf photos (up to 8) or one short video. Processed in the background. At a library,
  // or with no library at home: the books found then become the reader's own (My books).
  const shelf = { preHandler: requireUser(), bodyLimit: MAX_VIDEO_BYTES + 1024 * 1024, config: { rateLimit: { max: 30, timeWindow: '1 hour' } } };
  app.post('/api/locations/:code/scans', shelf, async (req, reply) => {
    const loc = await locationByCode(req.params.code);
    if (!visibleTo(loc, req.user) || loc.status === 'removed') return reply.code(404).send({ error: 'not_found' });
    return receiveShelf(req, reply, loc);
  });
  app.post('/api/my-books/scans', shelf, (req, reply) => receiveShelf(req, reply, null));

  // The front and back covers of one book no catalogue knew (or with no barcode): read in
  // the background, then the book waits in the queue. Without a library code the book
  // is one of the reader's own (My books).
  app.post('/api/covers', {
    preHandler: requireUser(),
    config: { rateLimit: { max: 120, timeWindow: '1 hour' } },
  }, async (req, reply) => {
    if (!req.isMultipart()) return reply.code(400).send({ error: 'multipart_required' });
    const id = crypto.randomUUID();
    const dir = join(MEDIA_DIR, id);
    await mkdir(dir, { recursive: true });
    const media = [];
    const fields = {};
    try {
      for await (const part of req.parts({ limits: { files: 6, fileSize: MAX_PHOTO_BYTES } })) {
        if (part.type !== 'file') { fields[part.fieldname] = part.value; continue; }
        // The two covers, and the frames taken just after each (read too, see readCover).
        const name = { photo: '0.img', back: '1.img', photo2: 'x-front-2.img', photo3: 'x-front-3.img', back2: 'x-back-2.img', back3: 'x-back-3.img' }[part.fieldname];
        if (!name) { part.file.resume(); continue; }
        await pipeline(part.file, createWriteStream(join(dir, name)));
        if (part.file.truncated) throw Object.assign(new Error('too_large'), { statusCode: 413 });
        media.push({ path: name, type: name.startsWith('x-') ? 'extra' : 'image' });
      }
    } catch (err) {
      await rm(dir, { recursive: true, force: true });
      const status = err.statusCode === 413 || err.code === 'FST_REQ_FILE_TOO_LARGE' ? 413 : 400;
      return reply.code(status).send({ error: status === 413 ? 'too_large' : 'bad_upload' });
    }
    let loc = null;
    if (fields.code) {
      loc = await locationByCode(String(fields.code));
      if (!visibleTo(loc, req.user) || loc.status === 'removed') loc = undefined;
    }
    if (!media.some((m) => m.path === '0.img') || loc === undefined) {
      await rm(dir, { recursive: true, force: true });
      return reply.code(loc === undefined ? 404 : 400).send({ error: loc === undefined ? 'not_found' : 'no_media' });
    }
    // Covers of a book whose spine was read at this library but found in no catalogue (by
    // this reader, or by another on an earlier visit): they take the spine's place.
    let replaces = null;
    if (fields.replaces && loc) {
      const r = await one(
        `UPDATE scan_items i SET decision = 'merged', decided_at = now() FROM scans s
          WHERE i.id = $1 AND s.id = i.scan_id AND s.location_id = $2 AND i.book_id IS NULL
            AND (i.decision IS NULL OR i.decision = 'later')
          RETURNING i.id, i.scan_id`,
        [Number(fields.replaces) || 0, loc.id]);
      if (r) { replaces = r.id; await closeIfDone(r.scan_id); }
    }
    if (loc && !(await photoQuotaOk(req.user, loc.id, media.filter((m) => m.type === 'image').length))) {
      await rm(dir, { recursive: true, force: true });
      return newReaderLimit(reply, 'photos_per_library');
    }
    const distance = loc ? await distanceTo(loc.id, parseLatLon(fields.lat, fields.lon)) : null;
    await notePosition(req.user, parseLatLon(fields.lat, fields.lon), 'covers', { ref: id, at: actionTime(req), log: req.log }).catch((err) => req.log.warn({ err }, 'position'));
    const bookCode = normalizeIsbn(fields.isbn) ?? normalizeDanacode(fields.isbn);
    await q(
      `INSERT INTO scans(id, location_id, user_id, kind, media, distance_m, lang, source, book_code, owner, friend_name, replaces_item)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'cover', $8, $9, $10, $11)`,
      [id, loc?.id ?? null, req.user.id, fields.kind === 'added' ? 'added' : 'seen', JSON.stringify(media.sort((a, b) => a.path.localeCompare(b.path))),
        distance, fields.lang === 'en' ? 'en' : 'he', bookCode, ...(loc ? [null, null] : Object.values(ownerOf(fields))), replaces],
    );
    wake();
    autoNameSoon(loc, { lang: fields.lang, log: req.log }); // a library with no name yet gets one (LIBRARY_AUTONAME=1)
    return { scan: { id, status: 'queued' } };
  });

  // Finished scans the user has not confirmed yet (for the in-app banner).
  app.get('/api/scans/ready', { preHandler: requireUser() }, async (req) => ({
    scans: await many(
      `SELECT s.id, l.code FROM scans s JOIN locations l ON l.id = s.location_id
        WHERE s.user_id = $1 AND s.status = 'done' AND s.source <> 'cover' AND s.situation IS NULL AND s.finished_at > now() - interval '3 days'
        ORDER BY s.finished_at DESC LIMIT 5`,
      [req.user.id],
    ),
  }));

  app.get('/api/scans/:id', { preHandler: requireUser() }, async (req, reply) => {
    const scan = await ownScan(req);
    if (!scan) return reply.code(404).send({ error: 'not_found' });
    const items = await many(
      `SELECT i.id, i.title, i.author, i.isbn13, i.via, i.matched, i.frame_path, i.quality, i.crop_path,
              b.id AS book_id, b.title AS book_title, b.authors AS book_authors, b.cover_url, b.year
         FROM scan_items i LEFT JOIN books b ON b.id = i.book_id
        WHERE i.scan_id = $1 ORDER BY i.id`,
      [scan.id],
    );
    for (const i of items) {
      i.frame = i.frame_path && `/uploads/${i.frame_path}`;
      i.crop = i.crop_path && `/uploads/${i.crop_path}`;
      delete i.frame_path; delete i.crop_path;
    }
    // They have seen the result: no "ready" email needed.
    if (['done', 'failed'].includes(scan.status) && !scan.notified_at && scan.user_id === req.user.id) {
      await q('UPDATE scans SET notified_at = now() WHERE id = $1', [scan.id]);
    }
    const { ahead = 0, mins = null } = scan.status === 'queued' ? (await queueWaits()).get(scan.id) ?? {} : {};
    return {
      scan: { id: scan.id, code: scan.code, kind: scan.kind, status: scan.status, progress: scan.progress, error: scan.error, ahead, mins, created_at: scan.created_at },
      items,
    };
  });

  // "Not now": drop the results without adding anything.
  app.post('/api/scans/:id/dismiss', { preHandler: requireUser() }, async (req, reply) => {
    const scan = await ownScan(req);
    if (!scan) return reply.code(404).send({ error: 'not_found' });
    await q(`UPDATE scans SET status = 'dismissed' WHERE id = $1 AND status IN ('done','failed')`, [scan.id]);
    return { ok: true };
  });

  // The user ticks the books that really are there; they become sightings.
  app.post('/api/scans/:id/confirm', { preHandler: requireUser() }, async (req, reply) => {
    const scan = await ownScan(req);
    if (!scan) return reply.code(404).send({ error: 'not_found' });
    if (scan.status !== 'done') return reply.code(409).send({ error: 'not_ready' });
    if (scan.situation) return reply.code(409).send({ error: 'situation_first', session: scan.capture_id });
    const picks = Array.isArray(req.body?.items) ? req.body.items.slice(0, 100) : [];
    const kind = req.body?.kind === 'added' ? 'added' : scan.kind;
    const rows = await many('SELECT * FROM scan_items WHERE scan_id = $1', [scan.id]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const loc = await one('SELECT id, status FROM locations WHERE id = $1', [scan.location_id]);
    const status = loc.status === 'approved' ? initialStatus(req.user, { distance_m: scan.distance_m, place_how: scan.place_how }) : 'pending';

    // For the statistics: was each reading/match right? (unticked = dropped)
    const outcome = new Map(rows.map((r) => [r.id, 'dropped']));
    let n = 0;
    for (const p of picks) {
      const item = byId.get(Number(p.id));
      if (!item) continue;
      const title = String(p.title ?? item.title).trim().slice(0, 300);
      const author = String(p.author ?? item.author ?? '').trim().slice(0, 200);
      const edited = title !== item.title || author !== (item.author ?? '');
      outcome.set(item.id, edited ? 'edited' : 'kept');
      const book = item.book_id && !edited
        ? await one('SELECT * FROM books WHERE id = $1', [item.book_id])
        : title && await findOrCreateBook({ title, authors: splitAuthors(author), source: 'llm' });
      if (!book) continue;
      await tx(async (db) => {
        const s = (await db.query(
          `INSERT INTO sightings(book_id, location_id, user_id, kind, status, distance_m)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [book.id, scan.location_id, req.user.id, kind, status, scan.distance_m],
        )).rows[0];
        if (status === 'approved') {
          await awardSighting(db, { userId: req.user.id, locationId: scan.location_id, bookId: book.id, kind, sightingId: s.id });
        }
      });
      n++;
    }
    if (n && status === 'approved') await q('UPDATE locations SET last_checked_at = now() WHERE id = $1', [scan.location_id]);
    await q(`UPDATE scans SET status = 'confirmed' WHERE id = $1`, [scan.id]);
    await q(`UPDATE scan_items i SET outcome = o.v FROM unnest($1::bigint[], $2::text[]) AS o(id, v) WHERE i.id = o.id`,
      [[...outcome.keys()], [...outcome.values()]]);
    return { added: n, status };
  });
}

async function receiveShelf(req, reply, loc) {
  if (!req.isMultipart()) return reply.code(400).send({ error: 'multipart_required' });
  const id = crypto.randomUUID();
  const dir = join(MEDIA_DIR, id);
  await mkdir(dir, { recursive: true });
  const media = [];
  const fields = {};
  try {
    for await (const part of req.parts({ limits: { files: MAX_PHOTOS + 1, fileSize: MAX_VIDEO_BYTES } })) {
      if (part.type !== 'file') { fields[part.fieldname] = part.value; continue; }
      const ext = (part.filename ?? '').split('.').pop().toLowerCase();
      const isVideo = part.mimetype?.startsWith('video/') || ['mp4', 'mov', 'webm', 'm4v', '3gp'].includes(ext);
      const isImage = part.mimetype?.startsWith('image/') || ['jpg', 'jpeg', 'png', 'heic', 'webp'].includes(ext);
      if (!isVideo && !isImage) { part.file.resume(); continue; }
      if (isVideo && media.some((m) => m.type === 'video')) { part.file.resume(); continue; }
      const name = `${media.length}.${isVideo ? 'video' : 'img'}`;
      await pipeline(part.file, createWriteStream(join(dir, name)));
      if (part.file.truncated || (!isVideo && part.file.bytesRead > MAX_PHOTO_BYTES)) throw Object.assign(new Error('too_large'), { statusCode: 413 });
      media.push({ path: name, type: isVideo ? 'video' : 'image' });
    }
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    const status = err.statusCode === 413 || err.code === 'FST_REQ_FILE_TOO_LARGE' ? 413 : 400;
    return reply.code(status).send({ error: status === 413 ? 'too_large' : 'bad_upload' });
  }
  if (!media.length) {
    await rm(dir, { recursive: true, force: true });
    return reply.code(400).send({ error: 'no_media' });
  }
  // A new reader's photos at one library in a day (guard.js).
  if (loc && !(await photoQuotaOk(req.user, loc.id, media.length))) {
    await rm(dir, { recursive: true, force: true });
    return newReaderLimit(reply, 'photos_per_library');
  }
  const distance = loc ? await distanceTo(loc.id, parseLatLon(fields.lat, fields.lon)) : null;
  await notePosition(req.user, parseLatLon(fields.lat, fields.lon), 'scan', { ref: id, at: actionTime(req), log: req.log }).catch((err) => req.log.warn({ err }, 'position'));
  const kind = fields.kind === 'added' ? 'added' : 'seen';
  const lang = fields.lang === 'en' ? 'en' : 'he';
  await q(
    `INSERT INTO scans(id, location_id, user_id, kind, media, distance_m, lang, source, owner, friend_name) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [id, loc?.id ?? null, req.user.id, kind, JSON.stringify(media), distance, lang, media.some((m) => m.type === 'video') ? 'video' : 'photo',
      ...(loc ? [null, null] : Object.values(ownerOf(fields)))],
  );
  wake();
  autoNameSoon(loc, { lang, log: req.log }); // a library with no name yet gets one (LIBRARY_AUTONAME=1)
  const { ahead = 0, mins = null } = (await queueWaits()).get(id) ?? {};
  return { scan: { id, status: 'queued', images: media.filter((m) => m.type === 'image').length, video: media.some((m) => m.type === 'video'), ahead, mins } };
}

async function ownScan(req) {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return null;
  const scan = await one(
    `SELECT s.*, l.code FROM scans s JOIN locations l ON l.id = s.location_id WHERE s.id = $1`,
    [req.params.id],
  );
  if (!scan || (scan.user_id !== req.user.id && req.user.trust_level < 2)) return null;
  return scan;
}

// ---------------------------------------------------------------------------
// Worker: one scan at a time (the GPU is the bottleneck).

let busy = false;
let log = console;

export function startScanWorker(logger) {
  log = logger;
  q(`UPDATE scans SET status = 'queued' WHERE status = 'processing'`).then(wake).catch((err) => log.error({ err }, 'scan reset'));
  setInterval(() => { wake(); emailFinished().catch((err) => log.error({ err }, 'scan email')); }, 60_000).unref();
  setInterval(() => {
    purgeKept().catch((err) => log.error({ err }, 'scan keep purge'));
    purgeReview().catch((err) => log.error({ err }, 'scan review purge'));
    purgeTraces().catch((err) => log.error({ err }, 'trace purge'));
    purgeSearchCache().catch((err) => log.error({ err }, 'search cache purge'));
  }, 6 * 3600_000).unref();
}

// "n" books wait for the reader; "auto" were approved for them (confidence high enough, AUTO_APPROVE_AT):
// the app works for the reader, and says so (Ami, 24 Nov 2026).
// Three groups, as the queue shows them (web/src/views/queue.js confidenceLine): high (75+) were
// approved for the reader (AUTO_APPROVE_AT); medium (45-74) and low (under 45) wait, but going
// through them is volunteering, never a duty: the app works for the reader (Ami, 24 Nov 2026).
const books = { he: (n) => (n === 1 ? 'ספר אחד' : `${n} ספרים`), en: (n) => (n === 1 ? '1 book' : `${n} books`) };
const READY_TEXT = {
  he: {
    done: {
      subject: ({ auto, mid, low }) => (!auto ? 'הספרים מהתמונות שלכם מוכנים לאישור'
        : `✨ אישרנו בשבילכם ${books.he(auto)} מהתמונות שלכם${mid + low ? ` · עוד ${mid + low} לבדיקה, אם תרצו` : ''}`),
      body: ({ auto, mid, low, tidy }, url) => `קראנו את התמונות ששלחתם ומצאנו ${books.he(auto + mid + low)}:\n\n`
        + (auto ? `🟢 ${books.he(auto)} בביטחון גבוה: אישרנו בשבילכם, אין צורך לעשות דבר.\n` : '')
        + (mid ? `🟡 ${books.he(mid)} בביטחון בינוני: רובם נכונים. אין חובה לעבור עליהם; אם תרצו להתנדב ולעזור לשפר את ספרחוב, מבט מהיר עליהם יעזור מאוד, ונודה לכם מאוד.\n` : '')
        + (low ? `🔴 ${books.he(low)} בביטחון נמוך: רובם קריאות שגויות. אפשר לדלג עליהם, בעיקר אם הרשימה ארוכה.\n` : '')
        + (tidy ? `🧹 עוד ${tidy} זיהויים היו כפולים (אותו ספר בכמה תמונות) או קריאות גרועות, ולא הטרדנו אתכם בהם.\n` : '')
        + (mid + low ? `\nאם תרצו לעבור עליהם:\n${url}` : `\nאפשר לראות אותם כאן:\n${url}`)
        + '\n\nספרחוב',
    },
    failed: { subject: () => 'לא הצלחנו לקרוא את התמונות', body: (_, url) => `לא הצלחנו לקרוא את התמונות ששלחתם. אפשר לנסות שוב, מקרוב יותר ובאור טוב:\n\n${url}\n\nספרחוב` },
  },
  en: {
    done: {
      subject: ({ auto, mid, low }) => (!auto ? 'Your shelf photos are ready to check'
        : `✨ We approved ${books.en(auto)} from your photos for you${mid + low ? ` · ${mid + low} more to check, if you like` : ''}`),
      body: ({ auto, mid, low, tidy }, url) => `We read the photos you sent and found ${books.en(auto + mid + low)}:\n\n`
        + (auto ? `🟢 ${books.en(auto)}, high confidence: approved for you, nothing to do.\n` : '')
        + (mid ? `🟡 ${books.en(mid)}, medium confidence: most are right. You don't have to go through them; if you'd like to volunteer and help improve Seferehov, a quick look helps a lot, and we'd really appreciate it.\n` : '')
        + (low ? `🔴 ${books.en(low)}, low confidence: most are misreads. You can skip them, especially if the list is long.\n` : '')
        + (tidy ? `🧹 ${tidy} more reads were duplicates (the same book in several photos) or poor reads, so we did not bother you with them.\n` : '')
        + (mid + low ? `\nIf you'd like to go through them:\n${url}` : `\nYou can see them here:\n${url}`)
        + '\n\nSeferehov',
    },
    failed: { subject: () => 'We could not read your photos', body: (_, url) => `We could not read the photos you sent. You can try again, closer and with good light:\n\n${url}\n\nSeferehov` },
  },
};

// The user may have closed the app while the photos were read: email them when a
// result has waited 2 minutes without being opened and confirmed.
async function emailFinished() {
  const rows = await many(
    `UPDATE scans s SET notified_at = now()
       FROM users u
      WHERE s.user_id = u.id AND s.notified_at IS NULL AND s.source <> 'cover'
        AND s.status IN ('done','confirmed','failed') AND s.finished_at < now() - interval '2 minutes'
        AND s.finished_at > now() - interval '1 day'
      RETURNING s.id, s.status, s.lang, u.email, (SELECT code FROM locations WHERE id = s.location_id AND s.situation IS NULL) AS code,
                (SELECT count(*)::int FROM scan_items i WHERE i.scan_id = s.id AND (i.decision IS NULL OR i.decision = 'later')) AS n,
                (SELECT count(*)::int FROM scan_items i WHERE i.scan_id = s.id AND (i.decision IS NULL OR i.decision = 'later') AND i.confidence < 45) AS low,
                (SELECT count(*)::int FROM scan_items i WHERE i.scan_id = s.id AND i.auto AND i.decision = 'approved') AS auto,
                (SELECT count(*)::int FROM scan_items i WHERE i.scan_id = s.id AND i.decision IN ('merged', 'skipped')) AS tidy`,
  );
  for (const r of rows) {
    const found = r.status !== 'failed' && r.n + r.auto > 0;
    const T = READY_TEXT[r.lang === 'en' ? 'en' : 'he'][found ? 'done' : 'failed'];
    // From home (My books): the books wait in the queue. All approved already: My books / the library.
    const url = !r.code ? `${config.baseUrl}${!found ? '/books/add' : r.n ? '/queue' : '/books'}`
      : !found ? `${config.baseUrl}/l/${r.code}/add` : `${config.baseUrl}/l/${r.code}${r.n ? '/check' : ''}`;
    const g = { auto: r.auto, mid: r.n - r.low, low: r.low, tidy: r.tidy };
    await sendMail({ to: r.email, subject: T.subject(g), text: T.body(g, url), kind: 'scan_ready' }, log);
  }
}

export function wake() {
  if (busy) return;
  busy = true;
  drain().catch((err) => log.error({ err }, 'scan worker')).finally(() => { busy = false; });
}

// The order scans are read in: book covers first (a minute each, and the reader is often
// still holding the book), then shelf photos and videos. Within each, readers take turns:
// everyone's first scan before anyone's second, so one big home library does not hold
// everyone else up for hours. The scan being read now counts as its reader's turn. Between
// readers on the same turn, the one served longest ago goes first (25 Nov 2026: a reader's
// first scan waited behind three of another reader's, because a finished scan no longer counted).
const QUEUE_SQL = `
  SELECT q.id, q.user_id, q.source, q.media, q.created_at FROM (
    SELECT id, user_id, source, media, created_at, status,
           row_number() OVER (PARTITION BY user_id, source = 'cover' ORDER BY status <> 'processing', created_at) AS turn
      FROM scans WHERE status IN ('queued', 'processing')) q
   LEFT JOIN LATERAL (SELECT max(p.started_at) AS served FROM scans p
                       WHERE p.user_id = q.user_id AND p.started_at > now() - interval '1 day') l ON true
   WHERE q.status = 'queued'
   ORDER BY q.source <> 'cover', q.turn, l.served NULLS FIRST, q.created_at`;

const claim = (coversOnly) => one(
  `UPDATE scans SET status = 'processing', started_at = now()
    WHERE id = (SELECT id FROM (${QUEUE_SQL}) q WHERE NOT $1 OR source = 'cover' LIMIT 1) AND status = 'queued'
    RETURNING *`, [coversOnly]);

async function drain() {
  for (let scan; (scan = await claim(false));) await runScan(scan);
}

// Between the photos of a long shelf scan: covers sent meanwhile are read right away.
async function letCoversIn() {
  for (let scan; (scan = await claim(true));) await runScan(scan);
}

async function runScan(scan) {
  try {
    await withTrace(scan.id, { scan: scan.id, source: scan.source, kind: scan.kind, user_id: scan.user_id, location_id: scan.location_id, created_at: scan.created_at },
      () => processScan(scan));
    await q(`UPDATE scans SET status = 'done', finished_at = now() WHERE id = $1`, [scan.id]);
    // Where the photos were taken is still a guess (the one camera on the map): nothing is
    // confirmed or approved on its own until the reader accepts or corrects it (capture.js).
    const settled = !(await one('SELECT situation FROM scans WHERE id = $1', [scan.id]))?.situation;
    if (settled) await autoConfirmKnown(scan).catch((err) => log.warn({ err, scan: scan.id }, 'auto confirm'));
    await mergeDuplicates(scan.user_id).catch((err) => log.warn({ err, scan: scan.id }, 'merge duplicates'));
    await skipMisreads(scan.user_id).catch((err) => log.warn({ err, scan: scan.id }, 'skip misreads'));
    if (settled) await autoApproveSure(scan).catch((err) => log.warn({ err, scan: scan.id }, 'auto approve'));
    if (settled && scan.location_id) {
      const twin = await absorbOsmTwin(scan.location_id).catch((err) => log.warn({ err, scan: scan.id }, 'osm twin'));
      if (twin) log.info({ scan: scan.id, location: scan.location_id, osm: twin.id, metres: twin.metres }, 'OpenStreetMap twin merged into the library');
    }
  } catch (err) {
    log.error({ err, scan: scan.id }, 'scan failed');
    await q(`UPDATE scans SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [scan.id, String(err.message).slice(0, 300)]);
  } finally {
    await keepOriginals(scan).catch((err) => log.warn({ err, scan: scan.id }, 'keep originals failed'));
    await rm(join(MEDIA_DIR, scan.id), { recursive: true, force: true });
    if (scan.user_id) await noteEmptyScan(scan.user_id).catch((err) => log.warn({ err, scan: scan.id }, 'empty-scan signal'));
  }
}

// How long reading takes, from the last 30 days (minutes per cover, per shelf photo, per
// video), with measured defaults until there is enough history.
const DEFAULT_MINUTES = { cover: 1, photo: 5, video: 45 };
let minutes = { at: 0, per: DEFAULT_MINUTES };
async function minutesPer() {
  if (Date.now() - minutes.at < 600_000) return minutes.per;
  const rows = await many(
    `SELECT source, count(*)::int AS n,
            avg(extract(epoch FROM finished_at - started_at) / 60 / CASE WHEN source = 'photo' THEN greatest(1, jsonb_array_length(media)) ELSE 1 END) AS m
       FROM scans WHERE source IN ('cover', 'photo', 'video') AND status <> 'failed'
        AND started_at IS NOT NULL AND finished_at > now() - interval '30 days' GROUP BY source`);
  const per = { ...DEFAULT_MINUTES };
  for (const r of rows) if (r.n >= 5) per[r.source] = Math.max(0.5, Number(r.m));
  minutes = { at: Date.now(), per };
  return per;
}

// For every scan waiting or being read: how many are read before it, and about how many
// minutes until it is done. The same for everyone: worked out at most every 5 s.
export const queueWaits = () => memo('queue-waits', 5000, computeWaits);
async function computeWaits() {
  const per = await minutesPer();
  const cost = (s) => (s.source === 'photo' ? per.photo * Math.max(1, s.media?.length ?? 1) : per[s.source] ?? per.photo);
  const running = await many(`SELECT id, source, media, started_at FROM scans WHERE status = 'processing'`);
  const left = (s) => Math.max(1, cost(s) - (Date.now() - new Date(s.started_at)) / 60_000);
  const waits = new Map();
  let covers = 0; // a cover waits for the photo being read now, then the covers before it
  let all = 0;
  for (const s of running) {
    const m = left(s);
    waits.set(s.id, { ahead: 0, mins: Math.ceil(m) });
    all += m;
    covers += s.source === 'cover' ? m : Math.min(m, per.photo);
  }
  let n = running.length;
  const queued = await many(QUEUE_SQL);
  let coversAhead = 0;
  for (const s of queued) {
    if (s.source === 'cover') {
      covers += cost(s);
      waits.set(s.id, { ahead: running.length + coversAhead++, mins: Math.ceil(covers) });
      all += cost(s);
    } else {
      all += cost(s);
      waits.set(s.id, { ahead: n, mins: Math.ceil(all) });
    }
    n++;
  }
  return waits;
}

async function keepCopy(buffer, scanId, i) {
  await mkdir(join(KEEP_DIR, scanId), { recursive: true });
  await sharp(buffer).rotate().jpeg({ quality: 92 }).toFile(join(KEEP_DIR, scanId, `${i}.jpg`));
}

// As sent, without metadata (GPS) or sound: photos re-encoded at full size, the video copied.
async function keepOriginals(scan) {
  const out = join(KEEP_DIR, scan.id);
  await mkdir(out, { recursive: true });
  for (const [i, m] of scan.media.entries()) {
    const file = join(MEDIA_DIR, scan.id, m.path);
    if (m.type === 'video') {
      await promisify(execFile)('ffmpeg', ['-v', 'error', '-y', '-i', file, '-map', '0:v:0', '-map_metadata', '-1', '-c', 'copy',
        '-movflags', '+faststart', join(out, `orig-${i}.mp4`)], { timeout: 120_000 });
    } else {
      await sharp(await readFile(file)).rotate().jpeg({ quality: 92 }).toFile(join(out, `orig-${i}.jpg`));
    }
  }
}

// A declined or corrected queue item: the scan's kept copies and trace go to REVIEW_DIR
// (once per scan), and the item's reading and the reader's decision to its items.jsonl.
export async function keepForReview(item, decision, fix = {}) {
  const dir = join(REVIEW_DIR, item.scan_id);
  await mkdir(dir, { recursive: true });
  for (const [from, to] of [[join(KEEP_DIR, item.scan_id), 'photos'], [join(TRACE_DIR, item.scan_id), 'trace']]) {
    await cp(from, join(dir, to), { recursive: true, force: false }).catch(() => {});
  }
  const book = item.book_id ? await one('SELECT title, authors, isbn13 FROM books WHERE id = $1', [item.book_id]) : null;
  await appendFile(join(dir, 'items.jsonl'), `${JSON.stringify({
    item: item.id, decision, at: new Date().toISOString(), read: { title: item.title, author: item.author, isbn13: item.isbn13, danacode: item.danacode },
    matched: book, via: item.via, quality: item.quality, fixed: decision === 'edited' ? fix : undefined,
    pics: { frame: item.frame_path, back: item.back_path, crop: item.crop_path },
  })}\n`);
}

// Photos kept for checking reading quality (keepForReview) are deleted after REVIEW_DAYS (privacy,
// Ami 3 Dec 2026; they were kept with no end date).
export const REVIEW_DAYS = 90;
export async function purgeReview(dir = REVIEW_DIR, days = REVIEW_DAYS) {
  const cutoff = Date.now() - days * 86_400_000;
  let n = 0;
  for (const name of await readdir(dir).catch(() => [])) {
    const s = await stat(join(dir, name)).catch(() => null);
    if (s && s.mtimeMs < cutoff) { await rm(join(dir, name), { recursive: true, force: true }); n++; }
  }
  return n;
}

async function purgeKept() {
  const old = await many(`SELECT id FROM scans WHERE created_at < now() - make_interval(days => $1) AND created_at > now() - make_interval(days => $1 + 7)`, [KEEP_DAYS]);
  for (const { id } of old) await rm(join(KEEP_DIR, id), { recursive: true, force: true });
}

// Test uploads (traceUpload) have no scans row.
const setProgress = (id, progress) => (id.startsWith('test-') ? null : q('UPDATE scans SET progress = $2 WHERE id = $1', [id, progress]));

async function saveFrameThumb(buffer, scanId, i) {
  const month = new Date().toISOString().slice(0, 7);
  const rel = `${month}/scan-${scanId.slice(0, 8)}-${i}.webp`;
  await mkdir(join(config.uploadDir, month), { recursive: true });
  await sharp(buffer).rotate().resize(1280, 1280, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 72 })
    .toFile(join(config.uploadDir, rel)); // re-encoding drops EXIF/GPS
  return rel;
}

// How a spine's cut-out looks: the share of blank fill (the straightening leaves white
// wedges where the cut ran off the spine) and length / height.
export async function cropShape(jpeg) {
  const { data, info } = await sharp(jpeg).resize(400, 400, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let blank = 0;
  for (let i = 0; i < data.length; i += 3) if (data[i] >= 250 && data[i + 1] >= 250 && data[i + 2] >= 250) blank++;
  const long = Math.max(info.width, info.height), short = Math.min(info.width, info.height);
  return { blank: Math.round((100 * blank) / (data.length / 3)) / 100, ratio: Math.round((10 * long) / short) / 10 };
}
// 6 Nov 2026: every shelf crop over 25% blank was declined; no approved one was over 20%.
// Short, wide cuts holding several books are kept for reading but not shown (confidence.js).
export const badCrop = (shape) => (shape && shape.blank >= BAD_BLANK ? 1 : 0);

// The cut-out spine, so the user can compare it with what we read. Up to 2400×600 (SFR-SP-01,
// 2 Dec 2026; 1200×300 before): the cutter's cut-outs are at the photo's full size, and the
// small titles and authors read on a phone held sideways or zoomed in.
export const CROP_SIZE = [2400, 600];
async function saveCropThumb(jpeg, scanId, n) {
  const month = new Date().toISOString().slice(0, 7);
  return saveCrop(jpeg, `${month}/scan-${scanId.slice(0, 8)}-c${n}.webp`);
}
// rel: a new name every time (/uploads/ is cached for 30 days).
export async function saveCrop(jpeg, rel) {
  await mkdir(join(config.uploadDir, dirname(rel)), { recursive: true });
  await sharp(jpeg).resize(CROP_SIZE[0], CROP_SIZE[1], { fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toFile(join(config.uploadDir, rel));
  return rel;
}

// One book's covers: read, looked up (the scanned code first, then the barcode or ISBN
// read from the covers, then the title), and one queue item with both pictures.
async function processCover(scan, { dry = false } = {}) {
  const dir = join(MEDIA_DIR, scan.id);
  await setProgress(scan.id, { step: 'reading', done: 0, total: 1 });
  // A book of which only the back cover was photographed (free-style capture): the back
  // is read in the front's place (its barcode, and the title its blurb often names).
  const covers = scan.media.filter((m) => m.type !== 'extra');
  const backOnly = !covers.some((m) => m.path === '0.img');
  let [front, back = null] = await Promise.all(covers.map((m) => readFile(join(dir, m.path))));
  if (backOnly) back = front;
  const extraOf = (side) => Promise.all(scan.media.filter((m) => m.path.startsWith(`x-${side}-`)).map((m) => readFile(join(dir, m.path))));
  const extras = { front: await extraOf('front'), back: await extraOf('back') };
  await step('input', { note: 'front and back cover photos as sent', code_scanned: scan.book_code ?? null, extra_frames: extras.front.length + extras.back.length }, { front, back });
  // Cut out and straightened first: tidier pictures, and a clearer read.
  front = await scope('front', () => cropCover(front)).catch(() => null) ?? front;
  if (back) back = await scope('back', () => cropCover(back)).catch(() => null) ?? back;
  const frame = dry ? null : await saveFrameThumb(front, scan.id, 0);
  const backPath = backOnly ? frame : back && !dry ? await saveFrameThumb(back, scan.id, 1) : null;
  if (!dry) for (const [i, b] of [front, back].entries()) if (b) await keepCopy(b, scan.id, i).catch((err) => log.warn({ err, scan: scan.id }, 'keep copy failed'));
  if (!dry) for (const [i, b] of [...extras.front, ...extras.back].entries()) await keepCopy(b, scan.id, `extra-${i}`).catch(() => {});
  const read = await readCover(front, back, extras);
  let book = null, lookupId = null, isbn = null, danacode = null;
  // A catalogue record found by title, or by a printed Danacode (which may be misread),
  // counts only if its title agrees with the text on the covers: all of the main title,
  // and half a subtitle when OCR read the covers in full. Barcodes and ISBNs have check
  // digits and are trusted.
  const printed = [read.title, read.author, ...read.alternatives.flatMap((a) => [a.title, a.author]), read.text].filter(Boolean).join('\n');
  const hebrewAlt = (alt) => String(alt ?? '').split(' ').filter((w) => /[\u0590-\u05FF]/.test(w)).join(' ');
  const names = [read.author, ...read.alternatives.map((a) => a.author)];
  const readings = [read.title, ...read.alternatives.map((a) => a.title)];
  const verify = (c) => (coverAgrees(c.title, printed, { full: !!read.text, readings }) || (!!c.alt && coverAgrees(hebrewAlt(c.alt), printed)))
    && authorsAgree(c.authors, names);
  let doubtful = null;
  for (const code of [scan.book_code, ...(read.codes ?? [])].filter(Boolean)) {
    const r = await lookupIsbn(code, dry ? 'trace' : 'scan').catch(() => ({}));
    const trusted = !read.unchecked?.includes(code) || code === scan.book_code || !read.title || !r.book || verify(r.book);
    if (!trusted) { doubtful ??= r; continue; }
    isbn ??= r.isbn ?? null;
    danacode ??= r.danacode ?? null;
    lookupId = r.lookupId ?? lookupId;
    if ((book = r.book ?? null)) break;
  }
  if (!book && !isbn && !danacode && doubtful) ({ isbn = null, danacode = null } = doubtful);
  for (const q of [read, ...read.alternatives]) {
    if (book || !q.title) continue;
    const r = await lookupTitle(q.title, q.author, dry ? 'trace' : 'scan', verify).catch(() => ({}));
    // Checked again as saved: a record may have been merged into a book already here.
    book = r.book && verify(r.book) ? r.book : null;
    lookupId = r.lookupId ?? lookupId;
  }
  // Still nothing: what corrects spines corrects covers too (8 Nov 2026: of the 40 covers so
  // far 16 needed editing and 6 were declined; these steps fixed 6 of the 13 they could check).
  // A record found this way need not agree with the misread cover text, only with its author.
  const ev = [{ stage: 'read', source: 'vision+ocr', outcome: 'as_read', after: read.title ?? null, detail: { author: read.author ?? null, codes: read.codes ?? [], quality: read.quality } }];
  if (book) ev.push({ stage: 'verify', source: 'catalogue', outcome: 'match', before: read.title ?? null, after: book.title, detail: { book_id: book.id } });
  let readTitle = read.title, readAuthor = read.author, fixedBy = null;
  const heldSteps = []; let blurbHeld = null; // searches the engines could not take now: queued
  const authorOnly = (c) => authorsAgree(c.authors, [readAuthor, ...names]);
  // byAuthor: found through the author, so the record must name an author, and the same one.
  const lookFor = async (t, a, how, byAuthor = false) => {
    const verify = byAuthor ? (c) => c.authors?.length > 0 && authorOnly(c) : authorOnly;
    const r = await lookupTitle(t, a, dry ? 'trace' : 'scan', verify).catch(() => ({}));
    ev.push({ stage: 'verify', source: how, outcome: r.book ? 'match' : 'no_match', before: [t, a].filter(Boolean).join(' | '), after: r.book?.title ?? null, detail: { book_id: r.book?.id ?? null } });
    if (r.book) { book = r.book; lookupId = r.lookupId ?? lookupId; }
  };
  if (!book && readTitle && !backOnly) {
    const sw = await swapIfReversed(readTitle, readAuthor).catch(() => null);
    if (sw) {
      ev.push({ stage: 'correct', source: 'swap', outcome: 'corrected', before: `${readTitle} | ${readAuthor}`, after: `${sw.title} | ${sw.author}`, detail: { name: sw.name } });
      [readTitle, readAuthor] = [sw.title, sw.author];
      await lookFor(readTitle, readAuthor, 'swap');
    }
  }
  if (!book && readTitle && !backOnly) {
    const L = await localCheck(readTitle, readAuthor).catch(() => ({ match: null, outcome: 'error' }));
    ev.push({ stage: 'correct', source: L.match?.source ? `index:${L.match.source}` : 'index', outcome: L.outcome, before: [readTitle, readAuthor].filter(Boolean).join(' | '),
      after: L.match ? [L.match.title, L.match.author].filter(Boolean).join(' | ') : null });
    if (L.match) {
      [readTitle, readAuthor, fixedBy] = [L.match.title, L.match.author ?? readAuthor, 'index'];
      await lookFor(readTitle, readAuthor, 'index');
    }
  }
  if (!book && readTitle && !backOnly && fixedBy !== 'index') {
    const w = await webCheck(readTitle, readAuthor).catch((err) => ({ fixed: null, outcome: `error: ${err.message}`, tries: [] }));
    ev.push({ stage: 'correct', source: 'web', outcome: w.outcome, before: [readTitle, readAuthor].filter(Boolean).join(' | '),
      after: w.fixed ? [w.fixed.title, w.fixed.author].filter(Boolean).join(' | ') : null, detail: { tries: w.tries } });
    if (w.outcome === 'held') heldSteps.push('web');
    if (w.fixed) {
      [readTitle, readAuthor, fixedBy] = [w.fixed.title, w.fixed.author ?? readAuthor, 'web'];
      await lookFor(readTitle, readAuthor, 'web');
    }
  }
  // The author read well, the title badly ("דוקסן" for "הקמע" by קאזו קיבואישי): the author's
  // books (local index, the National Library; the web if neither has one that fits) are held
  // against the cover's text, and the one whose title is printed there is taken.
  const frontPrinted = [read.title, read.author, ...read.alternatives.flatMap((a) => [a.title, a.author]), read.frontText].filter(Boolean).join('\n');
  const sentence = (read.title ?? '').split(/\s+/).length >= 7; // a back cover's blurb read as the title
  if (!book && !fixedBy && readAuthor && !backOnly && !sentence) {
    const A = await titleByAuthor(readAuthor, frontPrinted).catch((err) => ({ pick: null, verdict: `error: ${err.message}` }));
    if (A.held) heldSteps.push('author');
    ev.push({ stage: 'correct', source: A.pick ? `author:${A.pick.source}` : 'author', outcome: A.pick ? 'corrected' : A.held ? 'held' : 'unknown', before: [readTitle, readAuthor].filter(Boolean).join(' | '),
      after: A.pick ? [A.pick.title, A.pick.author].join(' | ') : null, detail: { name: A.name ?? null, candidates: A.count ?? 0, verdict: A.verdict } });
    if (A.pick) {
      [readTitle, readAuthor, fixedBy] = [A.pick.title, A.pick.author, 'author'];
      await lookFor(readTitle, readAuthor, 'author', true);
    }
  }
  // The back cover's blurb searched word for word (the only way for a back without its front).
  if (!book && !fixedBy && (back || sentence)) {
    const blurb = (back && !backOnly ? read.backText : null) ?? (backOnly || sentence ? read.frontText ?? read.text : null)
      ?? (back ? await scope('back-ocr', () => readCoverText(back)).then((x) => x.text).catch(() => null) : null);
    const B = await blurbSearch(blurb).catch((err) => ({ found: null, outcome: `error: ${err.message}`, tries: [] }));
    if (B.outcome === 'held') { heldSteps.push('blurb'); blurbHeld = blurb; }
    ev.push({ stage: 'correct', source: 'blurb', outcome: B.outcome, before: readTitle ?? null, after: B.found ? [B.found.title, B.found.author].filter(Boolean).join(' | ') : null, detail: { tries: B.tries } });
    if (B.found) {
      [readTitle, readAuthor, fixedBy] = [B.found.title, B.found.author ?? readAuthor, 'blurb'];
      const r = await lookupTitle(readTitle, readAuthor, dry ? 'trace' : 'scan').catch(() => ({}));
      ev.push({ stage: 'verify', source: 'blurb', outcome: r.book ? 'match' : 'no_match', before: readTitle, after: r.book?.title ?? null, detail: { book_id: r.book?.id ?? null } });
      if (r.book) { book = r.book; lookupId = r.lookupId ?? lookupId; }
    }
  }
  // Nothing readable: the item still waits, with its pictures, for the reader to type the title.
  const title = readTitle || book?.title || (isbn ? `ISBN ${isbn}` : danacode ? `דאנאקוד ${danacode}` : '');
  const [confidence, confidenceWhy] = book ? (fixedBy ? [75, 'corrected_catalogue'] : [85, 'catalogue'])
    : fixedBy === 'index' ? [65, 'index'] : fixedBy ? [55, fixedBy] : read.quality === 'low' || backOnly ? [15, 'low'] : [40, 'ocr'];
  await step('match', { note: 'catalogue lookup: the scanned code, then codes read from the covers (a printed Danacode only if its title matches), then the title',
    codes_tried: [scan.book_code, ...(read.codes ?? [])].filter(Boolean), doubtful: doubtful?.book?.title ?? null, book: book && { id: book.id, title: book.title, authors: book.authors, isbn13: book.isbn13 }, queue_title: title });
  if (dry) return;
  const item = await one(
    `INSERT INTO scan_items(scan_id, title, author, isbn13, danacode, book_id, via, matched, frame_path, back_path, quality, lookup_id, sources, confidence, confidence_why)
     VALUES ($1, $2, $3, $4, $5, $6, 'vision', $7, $8, $9, $10, $11, '{cover}', $12, $13) RETURNING id`,
    [scan.id, title, readAuthor ?? book?.authors?.[0] ?? null, book?.isbn13 ?? isbn, danacode, book?.id ?? null, !!book, frame, backPath,
      book ? 'high' : read.quality === 'low' || backOnly ? 'low' : 'medium', lookupId, confidence, confidenceWhy],
  );
  for (const e of ev) {
    await q(`INSERT INTO scan_item_evidence(item_id, stage, source, outcome, before, after, detail) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [item.id, e.stage, e.source, e.outcome, e.before ?? null, e.after ?? null, JSON.stringify(e.detail ?? {})]).catch(() => {});
  }
  await coverForSpine(scan, item.id, { title, author: readAuthor ?? book?.authors?.[0] ?? null, book })
    .catch((err) => log.warn({ err, scan: scan.id }, 'cover for spine'));
  if (!book && heldSteps.length) {
    await enqueueWeb(item.id, 'cover', heldSteps, { title: read.title, author: read.author, text: frontPrinted.slice(0, 4000), blurb: blurbHeld?.slice(0, 4000) ?? null })
      .catch((err) => log.warn({ err }, 'web queue'));
  }
}

// Covers photographed at a library with the main camera may be of a spine read there before
// that no catalogue knew. The reader doesn't say which: the covers' title (and author) is
// matched against the library's open spines, and the spine is folded into the covers' item,
// so its finder gets points when the covers are approved (approvals.js awardSpine).
const SPINE_FOR_COVER = 0.75;
async function coverForSpine(scan, itemId, { title, author, book }) {
  if (!scan.location_id || scan.replaces_item) return;
  const spines = await many(
    `SELECT i.id, i.scan_id, i.title, i.author FROM scan_items i JOIN scans s ON s.id = i.scan_id
      WHERE s.location_id = $1 AND s.source IN ('photo', 'video') AND i.book_id IS NULL
        AND (i.decision IS NULL OR i.decision IN ('later', 'skipped')) AND i.created_at > now() - interval '60 days'`,
    [scan.location_id]);
  const names = [title, book?.title].filter(Boolean);
  let best = null;
  for (const sp of spines) {
    const like = Math.max(...names.map((n) => titleSimilarity(sp.title ?? '', n)));
    if (author && sp.author && !authorsAgree([author], [sp.author])) continue;
    if (like >= SPINE_FOR_COVER && (!best || like > best.like)) best = { ...sp, like };
  }
  await step('cover-for-spine', { note: `the library's open spines no catalogue knew (${spines.length}); the one whose title is ${SPINE_FOR_COVER * 100}%+ like the covers', author not someone else's, is folded in`,
    spine: best && { id: best.id, title: best.title, author: best.author, like: Math.round(best.like * 100) / 100 } });
  if (!best) return;
  await q('UPDATE scans SET replaces_item = $2 WHERE id = $1', [scan.id, best.id]);
  scan.replaces_item = best.id;
  await q(`UPDATE scan_items SET decision = 'merged', merged_into = $2, decided_at = now() WHERE id = $1`, [best.id, itemId]);
  await closeIfDone(best.scan_id);
}

// The video as sent, for the trace view: re-encoded small, without its metadata (GPS).
async function keepVideo(file) {
  const out = traceFile('video.mp4');
  if (!out) return;
  await promisify(execFile)('ffmpeg', ['-v', 'error', '-y', '-i', file, '-map_metadata', '-1', '-an', '-vf', "scale=-2:'min(720,ih)'",
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-threads', '4', '-movflags', '+faststart', out], { timeout: 300_000 })
    .then(() => step('input', { video: 'video.mp4' }))
    .catch((err) => step('error', { error: `video copy: ${err.message}` }));
}

// How sure the server is of each book: src/confidence.js.
export { confidenceOf };

// dry: an admin's test upload (/admin/trace): read and looked up the same way, with
// nothing saved but the trace.
// redo (scripts/redo-scans.js --add): an old scan read again from its kept photos in redo.dir;
// only the readings redo.keep(rows) returns are added, on new frame pictures (tagged 'r', the
// old ones and the kept copies stay as they are).
export async function processScan(scan, { dry = false, redo = null } = {}) {
  if (scan.source === 'cover') return processCover(scan, { dry });
  const ctx = dry ? 'trace' : 'scan';
  const dir = redo?.dir ?? join(MEDIA_DIR, scan.id);
  const tag = redo ? 'r' : '';
  await setProgress(scan.id, { step: 'frames' });
  const images = [];
  for (const m of scan.media) {
    const file = join(dir, m.path);
    if (m.type === 'video') {
      await keepVideo(file);
      for (const f of await pickFrames(file)) images.push({ buffer: f.buffer, fromVideo: true, t: f.t });
    } else {
      images.push({ buffer: await readFile(file), fromVideo: false });
    }
  }
  if (!images.length) throw new Error('no usable frames');
  // A blurred photo (taken while the phone moved) reads nothing and only adds misreadings;
  // skipped when the scan has a sharp one to read instead.
  for (const im of images) im.sharp = await sharpness(im.buffer).catch(() => null);
  const anySharp = images.some((im) => im.sharp >= BLURRY);

  // Dedupe across photos/frames. The same spine is read a little differently in each
  // frame, so readings merge when one holds the other ("SELF AND IDENTITY" ≈ "Handbook
  // of Self and Identity") or they are alike (titleSimilarity ≥ SAME_SPINE), but never
  // two readings from one frame: those are two spines. `frames` counts how many frames
  // showed it; `reads` keeps every reading, the most frequent becomes the title.
  const SAME_SPINE = 0.8;
  const found = [];
  const add = (key, item, i) => {
    // Where the spine is: its outline on this frame (see spotOf).
    const spot = item.spot?.poly && item.frame !== undefined ? { frame: item.frame, poly: item.spot.poly, by: item.spot.by, conf: item.spot.conf } : null;
    const contains = (a, b) => a === b || (Math.min(a.length, b.length) >= 6 && (a.includes(b) || b.includes(a)));
    const score = (f) => {
      if (f.keys.has(key)) return 2;
      if (key.startsWith('isbn:') || f.key.startsWith('isbn:') || f.frames.has(i)) return 0;
      return Math.max(...[...f.keys].map((k) => (contains(k, key) ? 1.5 : titleSimilarity(k, key))));
    };
    const [hit, best] = found.map((f) => [f, score(f)]).sort((a, b) => b[1] - a[1])[0] ?? [];
    if (hit && best >= SAME_SPINE) {
      hit.frames.add(i);
      hit.keys.add(key);
      if (item.title) hit.reads.set(item.title, (hit.reads.get(item.title) ?? 0) + 1 + (item.verified ? 0.5 : 0));
      hit.author ||= item.author;
      hit.isbn ||= item.isbn;
      if (hit.quality === 'low' && item.quality && item.quality !== 'low') hit.quality = item.quality;
      if (item.fastId) hit.fastIds.add(item.fastId);
      if (item.crop) hit.crops.push({ crop: item.crop, verified: item.verified, at: item.at, spot });
      if (!hit.crop && item.crop) Object.assign(hit, { crop: item.crop, verified: item.verified, at: item.at });
      hit.spot ??= spot;
      hit.at ??= item.at;
      return;
    }
    found.push({ ...item, spot, key, keys: new Set([key]), frames: new Set([i]), fastIds: new Set(item.fastId ? [item.fastId] : []), crops: item.crop ? [{ crop: item.crop, verified: item.verified, at: item.at, spot }] : [],
      reads: new Map(item.title ? [[item.title, 1 + (item.verified ? 0.5 : 0)]] : []) });
  };
  // The fast spine reader (fastread.js): all photos' cut-outs in one GPU lease, before the big model reads.
  if (config.fastReader) {
    await setProgress(scan.id, { step: 'reading', done: 0, total: images.length });
    const readable = images.map((im, i) => ({ buffer: im.buffer, frame: i, skip: anySharp && im.sharp != null && im.sharp < BLURRY })).filter((x) => !x.skip);
    await prepareFast(readable, { scanId: dry ? null : scan.id }).catch((err) => log.warn({ err, scan: scan.id }, 'fast reader failed'));
  }
  let prevBuf = null; // the last photo read: its sure spines are not read again in the next one (lab 089)
  for (const [i, { buffer: buf, fromVideo, t, sharp: sharpScore }] of images.entries()) {
    if (!dry && !redo && i) await letCoversIn();
    await setProgress(scan.id, { step: 'reading', done: i, total: images.length });
    const frame = dry ? null : await saveFrameThumb(buf, scan.id, `${tag}${i}`);
    if (!dry && !redo) await keepCopy(buf, scan.id, i).catch((err) => log.warn({ err, scan: scan.id }, 'keep copy failed'));
    await scope(fromVideo ? `frame ${i + 1}` : `photo ${i + 1}`, async () => {
      await step('image', { from_video: fromVideo, t: t ?? null, sharpness: sharpScore, blurry_below: BLURRY }, { image: buf });
      if (anySharp && sharpScore != null && sharpScore < BLURRY) {
        await step('blurry', { note: `too blurred to read (sharpness ${sharpScore}, under ${BLURRY}); the scan's sharper photos are read`, sharpness: sharpScore });
        return;
      }
      const codes = await readIsbnBarcodes(buf);
      await step('barcodes', { codes });
      for (const isbn of codes) add(`isbn:${isbn}`, { isbn, via: 'barcode', frame, fromVideo, at: here() }, i);
      let books = [];
      try { books = await readBooks(buf, { prev: prevBuf }); prevBuf = buf; } catch (err) { log.warn({ err, scan: scan.id }, 'vision failed on frame'); await step('error', { error: String(err.message) }); }
      for (const b of books) add(normTitle(b.title), { ...b, via: 'vision', frame, fromVideo }, i);
    });
  }
  // The reading seen most often (OCR-confirmed ones count a little more), then the longer.
  for (const f of found) {
    const ranked = [...f.reads].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).map(([title]) => title);
    if (ranked.length) f.title = ranked[0];
    f.variants = ranked;
  }
  // The best cut of each spine, when several photos showed it (least blank, OCR-confirmed);
  // a spine cut badly in every photo and found in no catalogue is given up below.
  for (const f of found) {
    if (!f.crops?.length) continue;
    for (const c of f.crops) c.shape = await cropShape(c.crop).catch(() => null);
    const ranked = [...f.crops].sort((a, b) => badCrop(a.shape) - badCrop(b.shape) || (b.verified === true) - (a.verified === true) || (a.shape?.blank ?? 1) - (b.shape?.blank ?? 1));
    Object.assign(f, { crop: ranked[0].crop, verified: ranked[0].verified ?? f.verified, at: ranked[0].at ?? f.at, cropShape: ranked[0].shape, spot: ranked[0].spot ?? f.spot });
  }
  await step('merge', { note: `the same spine in several frames counts once: readings merge when one contains the other or they are ${SAME_SPINE * 100}% alike (look-alike letters count less), never two from one frame`,
    found: found.map((f) => ({ title: f.title ?? null, variants: f.variants?.length > 1 ? f.variants : undefined, author: f.author ?? null, isbn: f.isbn ?? null, via: f.via, frames: [...f.frames].map((x) => x + 1), verified: f.verified, crop: !!f.crop })) });

  await setProgress(scan.id, { step: 'matching', done: 0, total: found.length });
  let done = 0;
  const seenBooks = new Set();
  const rows = [];
  // Which catalogue answered a lookup (lookups.source).
  const sourceOf = async (id) => (id ? (await one('SELECT source FROM lookups WHERE id = $1', [id]).catch(() => null))?.source ?? null : null);
  for (const item of found) {
    let book = null, lookupId = null;
    const isbn = item.isbn;
    const ev = (item.evidence = []);
    const asRead = item.title ?? null;
    // A catalogue record or an index title far from what was read is another book (lab 055).
    const far = (title, authors, read = asRead) => item.via === 'vision' && !closeToRead(read, title, authors);
    ev.push({ stage: 'read', source: item.via === 'barcode' ? 'barcode' : item.verified ? 'vision+ocr' : 'vision', outcome: 'as_read',
      after: asRead ?? isbn ?? null, detail: { author: item.author ?? null, frames: item.frames ? [...item.frames].map((x) => x + 1) : undefined, verified: item.verified ?? null, quality: item.quality ?? null, ...(item.fast ? { fast: true } : {}) } });
    // Cover blurbs read as titles ("INTERNATIONAL BEST SELLER", "OVER 10,000,000 COPIES SOLD").
    if (item.via === 'vision' && !isbn && BLURB.test(item.title ?? '')) {
      await setProgress(scan.id, { step: 'matching', done: ++done, total: found.length });
      await step('match', { read: item.title, author: item.author ?? null, verdict: 'dropped: a cover blurb, not a title' });
      continue;
    }
    if (item.via === 'vision') {
      const sw = await swapIfReversed(item.title, item.author).catch(() => null);
      if (sw) {
        ev.push({ stage: 'correct', source: 'swap', outcome: 'corrected', before: [item.title, item.author].join(' | '), after: [sw.title, sw.author].join(' | '),
          detail: { name: sw.name, name_score: sw.nameScore, author_score: sw.authorScore } });
        await step('swap', { note: 'title and author read the wrong way round: the title is a known author\'s name and the author is not', before: { title: item.title, author: item.author }, after: { title: sw.title, author: sw.author }, name: sw.name });
        item.title = sw.title; item.author = sw.author;
        if (item.variants?.length) item.variants = [sw.title];
      }
    }
    const verify = async (query, r) => ev.push({ stage: 'verify', source: (await sourceOf(r.lookupId)) ?? 'none', outcome: r.book ? 'match' : 'no_match',
      before: query, after: r.book?.title ?? null, detail: { lookup_id: r.lookupId ?? null, book_id: r.book?.id ?? null, isbn13: r.book?.isbn13 ?? null } });
    if (isbn) {
      const r = await lookupIsbn(isbn, ctx).catch(() => ({}));
      ({ book = null, lookupId = null } = r);
      await verify(isbn, r);
    }
    // Each spelling the frames gave, most frequent first, until a catalogue knows one.
    for (const title of (item.variants ?? []).slice(0, 3)) {
      if (book) break;
      const r = await lookupTitle(title, item.author, ctx).catch(() => ({}));
      await verify(title, r);
      if (r.book && far(r.book.title, r.book.authors, title)) { ev.push({ stage: 'verify', source: 'close-to-read', outcome: 'too_far', before: title, after: r.book.title }); continue; }
      book = r.book ?? null;
      lookupId = r.lookupId ?? lookupId;
      if (book && title !== item.title) {
        ev.push({ stage: 'correct', source: 'frames', outcome: 'corrected', before: item.title, after: title, detail: { variants: item.variants } });
        item.title = title;
      }
    }
    // The author read into the title as well ("מיכל שלו שבועת רחל | מיכל שלו"), or title = author: the title
    // without the author's words, or as a title alone (authortitle.js). Kept only when a catalogue knows it.
    const wa = !book && item.via === 'vision' ? withoutAuthor(item.title, item.author) : null;
    if (wa) {
      const r = await lookupTitle(wa.title, wa.author, ctx).catch(() => ({}));
      await verify(wa.title, r);
      if (r.book && far(r.book.title, r.book.authors, wa.title)) ev.push({ stage: 'verify', source: 'close-to-read', outcome: 'too_far', before: wa.title, after: r.book.title });
      else if (r.book) {
        ({ book } = r);
        lookupId = r.lookupId ?? lookupId;
        ev.push({ stage: 'correct', source: wa.why, outcome: 'corrected', before: [item.title, item.author].filter(Boolean).join(' | '), after: [wa.title, wa.author].filter(Boolean).join(' | ') });
        item.title = wa.title;
        if (wa.author === null) item.author = null;
      }
    }
    // No catalogue knows the reading: the local index of titles and names may (Hebrew
    // Wikipedia, Wikidata), then the web (a look-alike letter, the author read into the title).
    let indexed = false;
    if (!book && item.via === 'vision' && item.title) {
      const L = await localCheck(item.title, item.author).catch((err) => ({ match: null, outcome: `error: ${err.message}`, candidates: [] }));
      if (L.match && far(L.match.title, [L.match.author])) {
        ev.push({ stage: 'verify', source: 'close-to-read', outcome: 'too_far', before: asRead, after: L.match.title });
        Object.assign(L, { match: null, outcome: L.author ? 'author_corrected' : 'unknown' });
      }
      const src = L.match?.source ?? L.authorSource;
      ev.push({ stage: 'correct', source: src ? `index:${src}` : 'index', outcome: L.outcome, before: [item.title, item.author].filter(Boolean).join(' | '),
        after: L.match ? [L.match.title, L.match.author].filter(Boolean).join(' | ') : L.author ? [item.title, L.author].join(' | ') : null,
        detail: { ref: L.match?.ref ?? null, candidates: L.candidates } });
      if (L.match || L.author) {
        if (L.match) { item.title = L.match.title; indexed = true; }
        if (L.match?.author || L.author) item.author = L.match?.author ?? L.author;
        const r = await lookupTitle(item.title, item.author, ctx).catch(() => ({}));
        await verify(item.title, r);
        if (r.book && far(r.book.title, r.book.authors)) ev.push({ stage: 'verify', source: 'close-to-read', outcome: 'too_far', before: asRead, after: r.book.title });
        else { book = r.book ?? null; lookupId = r.lookupId ?? lookupId; }
      }
    }
    if (!book && !indexed && item.via === 'vision' && item.title) {
      const w = await webCheck(item.title, item.author).catch((err) => ({ fixed: null, outcome: `error: ${err.message}`, tries: [] }));
      ev.push({ stage: 'correct', source: 'web', outcome: w.outcome, before: [item.title, item.author].filter(Boolean).join(' | '),
        after: w.fixed ? [w.fixed.title, w.fixed.author].filter(Boolean).join(' | ') : null, detail: { tries: w.tries } });
      if (w.fixed) {
        item.title = w.fixed.title;
        if (w.fixed.author) item.author = w.fixed.author;
        const r = await lookupTitle(w.fixed.title, w.fixed.author, ctx).catch(() => ({}));
        await verify(w.fixed.title, r);
        book = r.book ?? null;
        lookupId = r.lookupId ?? lookupId;
      }
    }
    await setProgress(scan.id, { step: 'matching', done: ++done, total: found.length });
    const drop = (reason) => step('match', { read: item.title ?? null, author: item.author ?? null, isbn: isbn ?? null, book: book && { id: book.id, title: book.title, authors: book.authors, isbn13: book.isbn13 }, verdict: reason });
    if (book && seenBooks.has(book.id)) { await drop('dropped: same book as another item (barcode + spine)'); continue; } // the barcode and the spine of the same book
    if (book) seenBooks.add(book.id);
    // Cut badly in every photo and known to no catalogue: given up.
    if (!book && item.via === 'vision' && badCrop(item.cropShape)) { await drop(`dropped: the spine is cut badly in every photo (${Math.round(100 * item.cropShape.blank)}% blank) and no catalogue knows the reading`); continue; }
    // In a video every spine shows up in several frames; a title read only once
    // and found in no catalogue is most likely a misreading.
    if (!book && item.via === 'vision' && item.fromVideo && item.frames.size < 2) { await drop('dropped: read in only one video frame and no catalogue knows it'); continue; }
    // A reading that OCR did not confirm on a cut-out of its own spine (only the whole
    // shelf was read) is often invented: kept only when a catalogue knows the book and
    // the title is long enough not to match some other book by chance.
    if (item.via === 'vision' && item.verified === undefined && (!book || normTitle(item.title).replace(/ /g, '').length < 8)) {
      await drop('dropped: whole-image read not confirmed on a cut-out, and no catalogue match with a title of 8+ letters'); continue;
    }
    const title = item.title || book?.title || (isbn && `ISBN ${isbn}`);
    const quality = book ? 'high' : item.quality === 'low' ? 'low' : 'medium';
    [item.confidence, item.confidenceWhy] = confidenceOf(item, book);
    await drop(title ? `to the queue (${quality})` : 'dropped: no title');
    if (title) rows.push({ item, book, title, isbn, quality, lookupId });
  }
  if (dry) return rows; // for scripts (redo-scans.js): what would be queued
  if (redo) rows.splice(0, rows.length, ...(await redo.keep(rows)));
  const rank = { high: 0, medium: 1, low: 2 };
  rows.sort((a, b) => rank[a.quality] - rank[b.quality]); // surest first
  for (const [n, { item, book, title, isbn, quality, lookupId }] of rows.entries()) {
    const crop = item.crop ? await saveCropThumb(item.crop, scan.id, `${tag}${n}`) : null;
    const saved = await one(
      `INSERT INTO scan_items(scan_id, title, author, isbn13, book_id, via, matched, frame_path, quality, crop_path, lookup_id, sources, trace_at, confidence, confidence_why, spot, crop_shape)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING id`,
      // The frame shown is the one the spine's outline is on.
      [scan.id, title, item.author ?? book?.authors?.[0] ?? null, book?.isbn13 ?? isbn ?? null, book?.id ?? null, item.via, !!book, item.spot?.frame ?? item.frame, quality, crop, lookupId,
        [item.via === 'barcode' ? 'barcode' : scan.source], item.at?.length ? item.at : null, item.confidence ?? null, item.confidenceWhy ?? null,
        item.spot ? JSON.stringify({ poly: item.spot.poly, ...(item.spot.by ? { by: item.spot.by } : {}), ...(item.spot.conf != null ? { conf: item.spot.conf } : {}) }) : null, crop && item.cropShape ? JSON.stringify(item.cropShape) : null],
    );
    if (item.fastIds?.size) await q('UPDATE fast_reads SET item_id = $1 WHERE id = ANY($2::bigint[])', [saved.id, [...item.fastIds]]).catch((err) => log.warn({ err }, 'fast reads link'));
    for (const e of item.evidence ?? []) {
      await q(`INSERT INTO scan_item_evidence(item_id, stage, source, outcome, before, after, detail) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [saved.id, e.stage, e.source, e.outcome, e.before ?? null, e.after ?? null, e.detail ? JSON.stringify(e.detail) : null]).catch((err) => log.warn({ err }, 'evidence'));
    }
    // The web check could not be searched now: it waits in the web queue.
    if (!book && item.via === 'vision' && (item.evidence ?? []).some((e) => e.source === 'web' && e.outcome === 'held')) {
      await enqueueWeb(saved.id, 'spine', ['web'], { title: item.title, author: item.author ?? null }).catch((err) => log.warn({ err }, 'web queue'));
    }
  }
}

// An admin's test upload: shelf photos or a video (source 'photo'/'video'), or a book's
// front and back (source 'cover'). Read now, beside the worker, with a trace and nothing
// else saved. files: [{ name, buffer, video }]. Returns the trace id at once.
export function traceUpload(files, source) {
  const id = `test-${crypto.randomUUID()}`;
  (async () => {
    const dir = join(MEDIA_DIR, id);
    await mkdir(dir, { recursive: true });
    const media = files.map((f, i) => ({ path: `${i}.${f.video ? 'video' : 'img'}`, type: f.video ? 'video' : 'image' }));
    for (const [i, f] of files.entries()) await writeFile(join(dir, media[i].path), f.buffer);
    try {
      await withTrace(id, { flow: 'admin test', source, files: files.map((f) => f.name) }, () => processScan({ id, source, media, book_code: null }, { dry: true }));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  })().catch((err) => log.warn({ err, trace: id }, 'test trace failed'));
  return id;
}
