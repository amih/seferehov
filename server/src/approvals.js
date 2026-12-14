// The reader's approval queue: books read from their photos and videos, and barcodes
// they scanned, wait here one by one until approved, declined or set aside for later.
import { join } from 'node:path';
import sharp from 'sharp';
import { config } from './config.js';
import { one, many, q, tx } from './db.js';
import { requireUser } from './auth.js';
import { lookupIsbn, findOrCreateBook, withCode } from './books.js';
import { missingParts } from './details.js';
import { locationByCode, visibleTo, distanceTo, splitAuthors, PRESENT_BOOKS_SQL, withPictures } from './locations.js';
import { initialStatus, awardSighting, award } from './moderation.js';
import { POINTS } from './config.js';
import { parseLatLon } from './util.js';
import { readForm } from './multipart.js';
import { normTitle, titleSimilarity, authorsAgree } from './vision.js';
import { knownWords } from './hebfix.js';
import { fixesToVote } from './fixes.js';
import { queueWaits, keepForReview } from './scans.js';
import { CROP_SHOWN_SQL } from './confidence.js';
import { helpCount } from './help.js';
import { autoTrustSoon } from './trust.js';

const UNDO_DAYS = 14;

const ITEM_SQL = `
  SELECT i.id, i.title, i.author, i.isbn13, i.via, i.matched, i.quality, i.frame_path, i.crop_path, i.back_path, i.decision, i.sources, i.spot,
         NOT ${CROP_SHOWN_SQL} AS crop_hidden,
         s.id AS scan_id, s.kind, s.source, s.owner, s.friend_name, l.code, l.name AS location_name, s.capture_id AS session, s.situation,
         b.id AS book_id, b.title AS book_title, b.authors AS book_authors, b.cover_url, b.year,
         -- The front cover to show when the spine is pulled out of the shelf photo (shelfplay.js):
         -- a reader's photo of it at a library, else the catalogue's.
         COALESCE('/uploads/' || (SELECT p.path FROM sightings x JOIN photos p ON p.id = x.photo_id
                                   WHERE x.book_id = b.id AND x.status = 'approved' ORDER BY x.created_at DESC LIMIT 1),
                  b.front_url, b.cover_url) AS front,
         COALESCE(i.confidence, CASE i.quality WHEN 'high' THEN 85 WHEN 'medium' THEN 40 ELSE 20 END) AS confidence,
         COALESCE(i.confidence_why, CASE i.quality WHEN 'high' THEN 'catalogue' WHEN 'medium' THEN 'read' ELSE 'low' END) AS confidence_why
    FROM scan_items i JOIN scans s ON s.id = i.scan_id LEFT JOIN locations l ON l.id = s.location_id
    LEFT JOIN books b ON b.id = i.book_id`;

// Turn a spine's cut-out 180°, into a new file (a new name, so no cached picture is shown).
// A name the sharpener already made keeps its "_e…" ending, so it is not sharpened again.
async function flipCrop(item) {
  const from = item.crop_path;
  const m = from.match(/^(.*?)(_e[a-z0-9]+)?(\.[a-z]+)$/i);
  const to = `${m[1]}_r${Date.now().toString(36)}${m[2] ?? ''}${m[3]}`;
  const img = sharp(join(config.uploadDir, from)).rotate(180);
  await (m[3].toLowerCase() === '.webp' ? img.webp({ quality: 90 }) : img.jpeg({ quality: 90 })).toFile(join(config.uploadDir, to));
  await q('UPDATE scan_items SET crop_path = $2, crop_unflipped = COALESCE(crop_unflipped, $3) WHERE id = $1', [item.id, to, from]);
  return to;
}

// poly: where on the shelf photo the spine stood (fractions of the photo), for the queue's
// "pulled out of the shelf" picture (web/src/shelfplay.js); none when an admin hid the outline.
const polyOf = (spot) => (Array.isArray(spot?.poly) && !spot.hidden ? spot.poly : null);
const publicItem = ({ frame_path, crop_path, back_path, spot, ...i }) => ({
  ...i, frame: frame_path && `/uploads/${frame_path}`, crop: crop_path && `/uploads/${crop_path}`, back: back_path && `/uploads/${back_path}`,
  poly: polyOf(spot),
});

// The other spines outlined on the same photos (the reader's own scans), by photo.
async function shelfMates(items) {
  const frames = [...new Set(items.filter((i) => i.frame_path && polyOf(i.spot)).map((i) => i.frame_path))];
  if (!frames.length) return new Map();
  const rows = await many(
    `SELECT id, frame_path, spot FROM scan_items
      WHERE scan_id = ANY($1::uuid[]) AND frame_path = ANY($2::text[]) AND spot IS NOT NULL
        AND coalesce(decision, '') NOT IN ('declined', 'merged', 'skipped')`,
    [[...new Set(items.map((i) => i.scan_id))], frames]);
  const by = new Map();
  for (const r of rows) if (polyOf(r.spot)) by.set(r.frame_path, [...(by.get(r.frame_path) ?? []), { item: r.id, poly: r.spot.poly }]);
  return by;
}
const withMates = (mates) => (i) => ({ ...publicItem(i), shelf: i.frame_path && polyOf(i.spot) ? (mates.get(i.frame_path) ?? []) : null });

// Books from home photos that are in My books already: most often the same copy, photographed
// twice. Marked in the queue (`owned`), with the copy on record to compare: its spine's
// picture, title and date. The same catalogue book; for a reading no catalogue knew, a title
// almost the same. Only copies of the same owner (mine, or that friend's) still at home.
const OWNED_TITLE = 0.88;
export async function ownedCopies(userId, items) {
  const home = items.filter((i) => !i.code && !i.location_id);
  if (!home.length) return new Map();
  const mine = (await many(
    `SELECT m.id, m.book_id, m.created_at, m.owner, m.friend_name, b.title, p.path AS photo, c.id AS item, c.crop_path
       FROM my_books m JOIN books b ON b.id = m.book_id LEFT JOIN photos p ON p.id = m.photo_id
       LEFT JOIN LATERAL (SELECT i.id, CASE WHEN ${CROP_SHOWN_SQL} THEN i.crop_path END AS crop_path
                            FROM scan_items i WHERE i.my_book_id = m.id ORDER BY i.id DESC LIMIT 1) c ON true
      WHERE m.user_id = $1 AND m.placed_at IS NULL ORDER BY m.id`, [userId])).map((m) => ({ ...m, norm: normTitle(m.title) }));
  const out = new Map();
  for (const i of home) {
    const own = mine.filter((m) => m.owner === (i.owner ?? 'mine') && (m.friend_name ?? null) === (i.friend_name ?? null));
    const read = normTitle(i.title);
    const hit = i.book_id ? own.find((m) => Number(m.book_id) === Number(i.book_id))
      : read.length >= 5 && own.find((m) => m.norm === read || (Math.abs(m.norm.length - read.length) <= 2 && titleSimilarity(m.title, i.title) >= OWNED_TITLE));
    if (hit) out.set(i.id, hit);
  }
  return out;
}
const withOwned = (owned) => (i) => {
  const m = owned.get(i.id);
  const pic = m && (m.crop_path || m.photo);
  return { ...i, owned: m ? { id: m.id, title: m.title, at: m.created_at, pic: pic ? `/uploads/${pic}` : null, spine: !!m.crop_path } : null };
};

// A cover photo from the queue becomes a photo of the book (the same file, re-encoded already).
const photoOf = async (path, userId, kind) => path && (await one(
  'INSERT INTO photos(user_id, kind, path, thumb_path, cropped_at) VALUES ($1, $2, $3, $3, now()) RETURNING id', [userId, kind, path])).id;

async function counts(userId) {
  return one(
    `SELECT (SELECT count(*)::int FROM scan_items i JOIN scans s ON s.id = i.scan_id
              WHERE s.user_id = $1 AND s.status = 'done' AND i.decision IS NULL) AS open,
            (SELECT count(*)::int FROM scan_items i JOIN scans s ON s.id = i.scan_id
              WHERE s.user_id = $1 AND s.status = 'done' AND i.decision = 'later') AS later,
            (SELECT count(*)::int FROM scan_items i JOIN scans s ON s.id = i.scan_id
              WHERE s.user_id = $1 AND i.decision = 'skipped') AS hidden,
            (SELECT count(*)::int FROM scan_items i JOIN scans s ON s.id = i.scan_id
              WHERE s.user_id = $1 AND i.auto AND i.decision = 'approved' AND s.finished_at > now() - interval '3 days') AS auto,
            (SELECT count(*)::int FROM scans WHERE user_id = $1 AND status IN ('queued', 'processing')) AS processing`,
    [userId],
  );
}

// Turns one queue item into a sighting. The app sends title/author only when the reader
// changed what was shown: unchanged catalogue matches keep their record, a correction
// makes (or finds) the book the reader typed. A scanned ISBN stays with its book.
export async function approveItem(item, scan, user, { title, author } = {}) {
  const edited = title != null || author != null;
  title = String(title ?? item.title).trim().slice(0, 300);
  author = String(author ?? item.author ?? '').trim().slice(0, 200);
  let book = item.book_id && !edited
    ? await one('SELECT * FROM books WHERE id = $1', [item.book_id])
    : title && await findOrCreateBook({
      title, authors: splitAuthors(author), source: item.via === 'barcode' ? 'user' : 'llm',
      isbn13: item.via === 'barcode' && !item.book_id ? item.isbn13 : null,
      danacode: item.via === 'barcode' && !item.book_id ? item.danacode : null,
    });
  if (!book) return null;
  // The scanned code goes with the book, so the next scan of it finds the book here.
  const code = scan.book_code || (scan.source === 'barcode' ? item.isbn13 || item.danacode : null);
  if (code) book = await withCode(book, code);
  // Covers photographed by the reader: kept as the book's front and back photos.
  const covers = item.sources?.includes('cover');
  const photoId = covers ? await photoOf(item.frame_path, user.id, 'cover') : null;
  const backPhotoId = covers ? await photoOf(item.back_path, user.id, 'back') : null;
  if (!scan.location_id) { // one of the reader's own books (My books)
    const mine = await one('INSERT INTO my_books(user_id, book_id, photo_id, back_photo_id, owner, friend_name) VALUES ($1, $2, $3, $4, COALESCE($5, \'mine\'), $6) RETURNING id',
      [user.id, book.id, photoId, backPhotoId, scan.owner, scan.friend_name]);
    return { sighting: null, myBookId: mine.id, book, edited };
  }
  // Did these covers fill a gap? The first photo of a book's front or back earns points.
  const lacked = covers ? await one('SELECT book_lacks_front($1) AS front, book_lacks_back($1) AS back', [book.id]) : null;
  const loc = await one('SELECT id, status FROM locations WHERE id = $1', [scan.location_id]);
  const status = loc.status === 'approved' ? initialStatus(user, { distance_m: scan.distance_m, place_how: scan.place_how }) : 'pending';
  const sighting = await tx(async (db) => {
    const s = (await db.query(
      `INSERT INTO sightings(book_id, location_id, user_id, kind, status, distance_m, photo_id, back_photo_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, status`,
      [book.id, scan.location_id, user.id, scan.kind, status, scan.distance_m, photoId, backPhotoId],
    )).rows[0];
    if (status === 'approved') {
      await awardSighting(db, { userId: user.id, locationId: scan.location_id, bookId: book.id, kind: scan.kind, sightingId: s.id });
      if (scan.replaces_item) await awardSpine(db, scan, user.id, s.id);
      if (lacked?.front && photoId) await award(db, { userId: user.id, points: POINTS.coverFront, reason: 'cover_front', refType: 'sighting', refId: s.id });
      if (lacked?.back && backPhotoId) await award(db, { userId: user.id, points: POINTS.coverBack, reason: 'cover_back', refType: 'sighting', refId: s.id });
      await db.query('UPDATE locations SET last_checked_at = now() WHERE id = $1', [scan.location_id]);
    }
    return s;
  });
  return { sighting, book, edited };
}

// Covers for a spine found in no catalogue: the reader who found the spine gets points
// whoever took the covers, and a reader who took them for someone else's spine gets more.
async function awardSpine(db, scan, userId, sightingId) {
  const finder = (await db.query(
    'SELECT s.user_id FROM scan_items i JOIN scans s ON s.id = i.scan_id WHERE i.id = $1', [scan.replaces_item])).rows[0]?.user_id;
  if (!finder) return;
  await award(db, { userId: finder, points: POINTS.spine, reason: 'spine', refType: 'sighting', refId: sightingId });
  if (finder !== userId) await award(db, { userId, points: POINTS.spineCovers, reason: 'spine_covers', refType: 'sighting', refId: sightingId });
}

// Spines read at a library that no catalogue knew and nobody has photographed the
// covers of yet: shown on the library page, for whoever comes by next.
export const OPEN_SPINES_SQL = `
  SELECT i.id, i.title, i.author, i.crop_path, i.frame_path, i.created_at, s.user_id
    FROM scan_items i JOIN scans s ON s.id = i.scan_id
   WHERE s.location_id = $1 AND s.source IN ('photo', 'video') AND s.status IN ('done', 'confirmed')
     AND i.book_id IS NULL AND i.quality <> 'low' AND (i.decision IS NULL OR i.decision = 'later')
     AND i.crop_path IS NOT NULL AND ${CROP_SHOWN_SQL} AND i.created_at > now() - interval '60 days'
   ORDER BY i.created_at DESC LIMIT 12`;

// A scan is finished once none of its books waits for a decision.
export async function closeIfDone(scanId) {
  await q(
    `UPDATE scans SET status = 'confirmed' WHERE id = $1 AND status = 'done'
       AND NOT EXISTS (SELECT 1 FROM scan_items WHERE scan_id = $1 AND (decision IS NULL OR decision = 'later'))`,
    [scanId],
  );
}

// Books the server is sure enough of (confidence at least AUTO_APPROVE_AT, src/confidence.js:
// 92 "sure", 90 catalogue + OCR, 95 barcode) are approved without the reader. They show in "Recent decisions", where an auto
// approval can be undone like any other. Returns how many were approved.
export async function autoApproveSure(scan) {
  if (!config.autoApproveAt || !['photo', 'video'].includes(scan.source)) return 0;
  const items = await many(
    `SELECT i.* FROM scan_items i WHERE i.scan_id = $1 AND i.decision IS NULL AND i.confidence >= $2 AND i.book_id IS NOT NULL`, [scan.id, config.autoApproveAt]);
  if (!items.length) return 0;
  const user = await one('SELECT * FROM users WHERE id = $1', [scan.user_id]);
  for (const item of items) {
    const r = await approveItem(item, scan, user);
    await q(`UPDATE scan_items SET decision = 'approved', decided_at = now(), outcome = 'kept', auto = true, sighting_id = $2, my_book_id = $3 WHERE id = $1`,
      [item.id, r?.sighting?.id ?? null, r?.myBookId ?? null]);
  }
  await closeIfDone(scan.id);
  return items.length;
}

// A spine no catalogue matched, compared with the books already on that library's shelf
// (a few dozen: a near title there is strong evidence). The best title must be close, its
// author must not disagree with the one read, and no other book on the shelf may come near.
// Returns the book or null. Thresholds tried on past decisions: server/scripts/shelf-match.js.
export const SHELF_MATCH = { title: 0.85, titleNoAuthor: 0.92, margin: 0.15 };
export function shelfMatch(item, present) {
  if (!item.title || !present.length) return null;
  // The author's name is sometimes read into the title ("Author + Title"): try it without.
  const names = new Set(normTitle(item.author ?? '').split(' ').filter((w) => w.length >= 2));
  const bare = normTitle(item.title).split(' ').filter((w) => !names.has(w)).join(' ');
  const titles = bare && bare !== normTitle(item.title) ? [item.title, bare] : [item.title];
  const scored = present.map((b) => ({ b, s: Math.max(...titles.map((t) => titleSimilarity(t, b.title))) })).sort((x, y) => y.s - x.s);
  const [best, next] = scored;
  if (next && best.s - next.s < SHELF_MATCH.margin) return null;
  const read = item.author ? [item.author] : [];
  const both = read.length && best.b.authors?.length;
  if (both && !authorsAgree(best.b.authors, read)) return null;
  return best.s >= (both ? SHELF_MATCH.title : SHELF_MATCH.titleNoAuthor) ? best.b : null;
}

// Shelf photos at a library: a book the photos found that is already on that library's
// shelf needs no approval: it is marked seen now (unless this reader reported it seen in
// the last few hours). A spine no catalogue matched counts too when its reading is near a
// title already on that shelf (shelfMatch). Returns how many were confirmed.
export async function autoConfirmKnown(scan) {
  if (!scan.location_id || scan.kind !== 'seen' || !['photo', 'video'].includes(scan.source)) return 0;
  const unknown = await many(`SELECT * FROM scan_items WHERE scan_id = $1 AND decision IS NULL AND book_id IS NULL`, [scan.id]);
  if (unknown.length) {
    const present = await many(PRESENT_BOOKS_SQL, [scan.location_id]);
    for (const item of unknown) {
      const b = shelfMatch(item, present);
      if (!b) continue;
      await q('UPDATE scan_items SET book_id = $2, matched = true WHERE id = $1 AND book_id IS NULL', [item.id, b.id]);
      await q(`INSERT INTO scan_item_evidence(item_id, stage, source, outcome, before, after, detail) VALUES ($1, 'correct', 'shelf', 'matched', $2, $3, $4)`,
        [item.id, [item.title, item.author].filter(Boolean).join(' | '), [b.title, b.authors?.[0]].filter(Boolean).join(' | '),
          JSON.stringify({ book_id: b.id })]).catch(() => {});
    }
  }
  const items = await many(
    `SELECT i.* FROM scan_items i
      WHERE i.scan_id = $2 AND i.decision IS NULL AND i.book_id IN (SELECT id FROM (${PRESENT_BOOKS_SQL}) p)`,
    [scan.location_id, scan.id],
  );
  if (!items.length) return 0;
  const user = await one('SELECT * FROM users WHERE id = $1', [scan.user_id]);
  for (const item of items) {
    const recent = await one(
      `SELECT id FROM sightings WHERE user_id = $1 AND location_id = $2 AND book_id = $3 AND kind = 'seen'
          AND created_at > now() - interval '3 hours' LIMIT 1`,
      [user.id, scan.location_id, item.book_id],
    );
    const sighting = recent ? null : (await approveItem(item, scan, user))?.sighting;
    await q(`UPDATE scan_items SET decision = 'approved', decided_at = now(), outcome = 'kept', auto = true, sighting_id = $2 WHERE id = $1`,
      [item.id, sighting?.id ?? recent?.id ?? null]);
  }
  await closeIfDone(scan.id);
  return items.length;
}

// What a reader's shelf photos at one library said, over the last few hours (several
// uploads are one visit): books confirmed as still there, spines no catalogue knew
// (worth taking out for cover photos), and, once the photos are enough to judge, the
// books listed here that none of them showed.
const SESSION_HOURS = 3;
const ENOUGH_PHOTOS = 3;
const MISSING_COVERED = 0.5; // share of the listed books seen before any is called "maybe gone"
export async function shelfCheck(user, loc) {
  const scans = await many(
    `SELECT id, status, media, created_at FROM scans
      WHERE user_id = $1 AND location_id = $2 AND source IN ('photo', 'video')
        AND created_at > now() - make_interval(hours => $3) ORDER BY created_at`,
    [user.id, loc.id, SESSION_HOURS],
  );
  if (!scans.length) return { scans: 0 };
  const ids = scans.map((x) => x.id);
  const processing = scans.filter((x) => ['queued', 'processing'].includes(x.status)).length;
  const media = scans.flatMap((x) => (typeof x.media === 'string' ? JSON.parse(x.media) : x.media) ?? []);
  const photos = media.filter((m) => m.type === 'image').length;
  const enough = media.some((m) => m.type === 'video') || photos >= ENOUGH_PHOTOS;
  const items = await many(
    `SELECT i.id, i.title, i.author, i.crop_path, i.frame_path, i.book_id, i.decision, i.auto, b.title AS book_title, b.cover_url, b.front_url,
            i.crop_path IS NOT NULL AND ${CROP_SHOWN_SQL} AS crop_shown
       FROM scan_items i LEFT JOIN books b ON b.id = i.book_id
      WHERE i.scan_id = ANY($1::uuid[]) ORDER BY i.id`,
    [ids],
  );
  const pic = (p) => p && `/uploads/${p}`;
  // Pictures (SFR-LP-03): the cover, else this visit's spine cut-out of it.
  const confirmed = items.filter((i) => i.auto).map((i) => ({ id: i.book_id, title: i.book_title, cover_url: i.cover_url,
    img: i.front_url || i.cover_url || null, spine: i.crop_shown ? pic(i.crop_path) : null }));
  const fresh = items.filter((i) => !i.book_id && (i.decision == null || i.decision === 'later'))
    .map((i) => ({ id: i.id, title: i.title, author: i.author, crop: pic(i.crop_path), frame: pic(i.frame_path) }));
  let missing = [];
  if (enough && !processing) {
    const shown = new Set(items.map((i) => i.book_id).filter(Boolean));
    // Answered since the visit began (still here / gone): not asked again.
    const answered = new Set((await many(
      `SELECT DISTINCT book_id FROM sightings WHERE user_id = $1 AND location_id = $2 AND created_at >= $3`,
      [user.id, loc.id, scans[0].created_at])).map((r) => r.book_id));
    missing = (await many(PRESENT_BOOKS_SQL, [loc.id])).filter((b) => !shown.has(b.id) && !answered.has(b.id))
      .map(withPictures).map((b) => ({ id: b.id, title: b.title, authors: b.authors, cover_url: b.cover_url, img: b.img, spine: b.spine, last_seen: b.last_seen }));
  }
  // Good news first (SFR-GW-03): books found that were not listed here yet.
  const added = new Set(items.filter((i) => i.book_id && !i.auto && !['declined', 'skipped'].includes(i.decision)).map((i) => i.book_id)).size;
  // "Maybe gone" only when the photos covered most of the books listed here: with a few shelves
  // photographed, the rest were simply not photographed.
  const covered = confirmed.length / Math.max(1, confirmed.length + missing.length);
  if (covered < MISSING_COVERED) missing = [];
  return { scans: scans.length, processing, photos, enough, enoughPhotos: ENOUGH_PHOTOS, confirmed, fresh, missing, added, covered };
}

// The same book is often found more than once: in two photos, in the video frames and
// by its barcode. Open items of one reader at one library that are the same book
// (same catalogue record, or the same title read) become one item, which keeps the
// catalogue match, the best reading, a picture, and every source that saw it.
const RANK = { high: 0, medium: 1, low: 2 };
const near = (a, b) => a && b && (a === b || (Math.min(a.length, b.length) >= 6 && (a.includes(b) || b.includes(a))));
// Shelf reads not worth the reader's time stay out of the queue (nothing is deleted; the
// reader can bring them back): no catalogue knows them, and the read is low quality, or
// the title and author are the same words, or no word of a Hebrew title is a word, or it
// is a misread of a book the catalogue found in the same scan. Covers are never skipped:
// the reader photographed that one book.
export async function skipMisreads(userId) {
  const open = await many(
    `SELECT i.id, i.scan_id, i.title, i.author, i.quality FROM scan_items i JOIN scans s ON s.id = i.scan_id
      WHERE s.user_id = $1 AND s.status = 'done' AND s.source IN ('photo', 'video') AND i.decision IS NULL
        AND i.book_id IS NULL AND i.via = 'vision' AND NOT i.keep_read`,
    [userId],
  );
  if (!open.length) return;
  const found = await many(
    `SELECT i.scan_id, i.title, b.title AS book_title FROM scan_items i JOIN books b ON b.id = i.book_id WHERE i.scan_id = ANY($1::uuid[])`,
    [[...new Set(open.map((i) => i.scan_id))]],
  );
  const skip = [];
  const dictionary = (await knownWords('ספר שלום', 2)) > 0; // 0 without hspell: this rule then says nothing
  for (const i of open) {
    const title = normTitle(i.title);
    const hebrew = /[\u0590-\u05FF]/.test(i.title);
    const misread = i.quality === 'low' || !title || title === normTitle(i.author)
      || found.some((f) => f.scan_id === i.scan_id && [f.title, f.book_title].some((x) => x && titleSimilarity(i.title, x) >= 0.7))
      || (dictionary && hebrew && (await knownWords(i.title, 2)) === 0);
    if (misread) skip.push(i);
  }
  if (!skip.length) return;
  await q(`UPDATE scan_items SET decision = 'skipped', decided_at = now() WHERE id = ANY($1)`, [skip.map((i) => i.id)]);
  for (const scanId of new Set(skip.map((i) => i.scan_id))) await closeIfDone(scanId);
}

// Title and author together, word by word, in any order: every word of the shorter reading
// has a close word (a misread letter or two) in the other, at least two words, 6+ letters.
// "ברק חמדני אבבק | אבק" = "ברק חמדני אבק" (one spine found twice in a photo, 5 Nov 2026).
export function sameReading(a, b) {
  const bag = (x) => [...new Set(normTitle([x.title, x.author].filter(Boolean).join(' ')).split(' ').filter((w) => w.length >= 2))];
  let [s, l] = [bag(a), bag(b)].sort((x, y) => x.length - y.length);
  if (s.length < 2 || s.join('').length < 6) return false;
  return s.every((w) => l.some((v) => v === w || (Math.min(v.length, w.length) >= 3 && titleSimilarity(v, w) >= 0.75)));
}

export async function mergeDuplicates(userId) {
  const open = await many(
    `SELECT i.*, s.location_id, b.title AS book_title FROM scan_items i JOIN scans s ON s.id = i.scan_id
       LEFT JOIN books b ON b.id = i.book_id
      WHERE s.user_id = $1 AND s.status = 'done' AND (i.decision IS NULL OR i.decision = 'later')
      ORDER BY i.id`,
    [userId],
  );
  const same = (a, b) => {
    if (a.location_id !== b.location_id) return false;
    // When both readings were matched to different catalogue books, they are different books
    // even if one title appears as a substring of the other (lab 062, SAFE_MERGE=1).
    if (config.safeMerge && a.book_id && b.book_id && a.book_id !== b.book_id) return false;
    return (a.book_id && a.book_id === b.book_id) || (a.isbn13 && a.isbn13 === b.isbn13) || (a.danacode && a.danacode === b.danacode)
      || [a.title, a.book_title].some((x) => [b.title, b.book_title].some((y) => near(normTitle(x), normTitle(y))))
      || sameReading(a, b);
  };
  const groups = [];
  for (const item of open) {
    const g = groups.find((gr) => gr.some((o) => same(o, item)));
    if (g) g.push(item); else groups.push([item]);
  }
  for (const g of groups.filter((gr) => gr.length > 1)) {
    // Keep the surest reading; fill in what it lacks from the others.
    g.sort((a, b) => (Number(!!b.book_id) - Number(!!a.book_id)) || (RANK[a.quality] - RANK[b.quality]) || (Number(!!b.crop_path) - Number(!!a.crop_path)) || (a.id - b.id));
    const [keep, ...rest] = g;
    const pick = (k) => keep[k] ?? rest.find((r) => r[k] != null)?.[k] ?? null;
    await tx(async (db) => {
      await db.query(
        `UPDATE scan_items SET author = $2, isbn13 = $3, crop_path = $4, frame_path = $5,
                sources = (SELECT array_agg(DISTINCT x) FROM unnest($6::text[]) x),
                decision = CASE WHEN $7 THEN NULL ELSE decision END, danacode = $8, back_path = $9
          WHERE id = $1`,
        [keep.id, pick('author'), pick('isbn13'), pick('crop_path'), pick('frame_path'),
          g.flatMap((x) => x.sources), g.some((x) => x.decision == null), pick('danacode'), pick('back_path')],
      );
      await db.query(`UPDATE scan_items SET decision = 'merged', merged_into = $2, decided_at = now() WHERE id = ANY($1)`, [rest.map((r) => r.id), keep.id]);
    });
    for (const scanId of new Set(rest.map((r) => r.scan_id))) await closeIfDone(scanId);
  }
}

// Pairs of books that may be the same: slow to find, so counted at most every 10 minutes.
// The same numbers for every trusted reader: read from the daily job's results (jobs.js)
// and kept here a minute, one query in flight at a time.
let shared = null;
// A decision that changes these (a merge, "not the same", a review) clears them at once, so
// the counts don't show a list that is already empty for up to a minute (Ami, 1 Dec 2026).
export const forgetSharedCounts = () => { shared = null; };
function sharedCounts() {
  if (shared && shared.at > Date.now() - 60_000) return shared.p;
  const p = one(
    `SELECT (SELECT count(*) FROM locations WHERE status = 'pending')
          + (SELECT count(*) FROM sightings s JOIN locations l ON l.id = s.location_id WHERE s.status = 'pending' AND l.status = 'approved')
          + (SELECT count(*) FROM location_edits WHERE status = 'pending') AS review,
            (SELECT count(*) FROM dupe_candidates d WHERE kind = 'book' AND NOT EXISTS (SELECT 1 FROM book_not_dupes n WHERE n.a = d.a AND n.b = d.b)) AS duplicates,
            (SELECT count(*) FROM dupe_candidates d WHERE kind = 'library' AND NOT EXISTS (SELECT 1 FROM location_not_dupes n WHERE n.a = d.a AND n.b = d.b)) AS libraries,
            (SELECT count(*) FROM photos WHERE ocr_status = 'review') AS texts`)
    .then((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)])));
  shared = { at: Date.now(), p };
  p.catch(() => { shared = null; });
  return p;
}

export default async function approvalRoutes(app) {
  app.get('/api/queue/count', { preHandler: requireUser() }, async (req) => counts(req.user.id));

  // Everything waiting for this reader, by list (only the lists they may work on).
  app.get('/api/todo', { preHandler: requireUser() }, async (req) => {
    const c = await counts(req.user.id);
    const r = { mine: c.open + c.later, processing: c.processing };
    if (config.helpAfterDays > 0) r.help = await helpCount(req.user);
    if (req.user.trust_level >= 1) r.fixes = await fixesToVote(req.user);
    if (req.user.trust_level >= 2) {
      const g = await sharedCounts();
      Object.assign(r, { review: g.review, duplicates: g.duplicates, libraries: g.libraries });
      if (req.user.trust_level >= 3) r.texts = g.texts;
    }
    return r;
  });

  // Undecided books first, the surest first (oldest first among equals), then the ones set aside for later.
  // Reads only: misreads are set aside and duplicates merged once, when a scan finishes
  // (scans.js runScan), not on every visit or poll of this list.
  app.get('/api/queue', { preHandler: requireUser() }, async (req) => {
    const items = await many(
      `${ITEM_SQL}
        WHERE s.user_id = $1 AND s.status = 'done' AND (i.decision IS NULL OR i.decision = 'later')
        ORDER BY i.decision IS NOT NULL,
                 CASE WHEN i.decision IS NULL THEN -COALESCE(i.confidence, CASE i.quality WHEN 'high' THEN 85 WHEN 'medium' THEN 40 ELSE 20 END) END,
                 CASE WHEN i.decision IS NULL THEN i.created_at ELSE i.decided_at END, i.id
        LIMIT 200`,
      [req.user.id],
    );
    const processing = await many(
      `SELECT s.id, s.status, s.source, s.progress, l.code, l.name AS location_name
         FROM scans s LEFT JOIN locations l ON l.id = s.location_id
        WHERE s.user_id = $1 AND s.status IN ('queued', 'processing') ORDER BY s.created_at`,
      [req.user.id],
    );
    const waits = processing.length ? await queueWaits() : new Map();
    const wait = Math.max(0, ...processing.map((x) => waits.get(x.id)?.mins ?? 0)) || null;
    // Photos from the map's camera whose place is still a guess: one card per session.
    const situations = await many(
      `SELECT c.id AS session, c.guess, c.created_at, bool_or(s.situation = 'ask') AS ask, count(i.id)::int AS n
         FROM capture_sessions c JOIN scans s ON s.capture_id = c.id
         LEFT JOIN scan_items i ON i.scan_id = s.id AND (i.decision IS NULL OR i.decision = 'later')
        WHERE c.user_id = $1 AND c.guessed AND c.answered_at IS NULL AND s.situation IS NOT NULL AND s.status = 'done'
        GROUP BY c.id ORDER BY c.created_at`,
      [req.user.id],
    );
    return { items: items.map(withMates(await shelfMates(items))).map(withOwned(await ownedCopies(req.user.id, items))), processing, wait, situations: situations.filter((x) => x.n), help_days: config.helpAfterDays, ...(await counts(req.user.id)) };
  });

  app.post('/api/queue/:id', {
    preHandler: requireUser(),
    config: { rateLimit: { max: 600, timeWindow: '1 hour' } },
  }, async (req, reply) => {
    const { decision, title, author, flip, across, why } = req.body ?? {};
    if (!['approved', 'declined', 'later', 'same'].includes(decision)) return reply.code(400).send({ error: 'bad_request' });
    const item = await one(
      `SELECT i.* FROM scan_items i JOIN scans s ON s.id = i.scan_id
        WHERE i.id = $1 AND s.user_id = $2 AND s.status = 'done' AND (i.decision IS NULL OR i.decision = 'later')`,
      [Number(req.params.id), req.user.id],
    );
    if (!item) return reply.code(404).send({ error: 'not_found' });
    let scan = await one('SELECT * FROM scans WHERE id = $1', [item.scan_id]);
    // "The same copy": it is in My books already, so nothing is added; folded into that copy's
    // item like any book found twice. Not a verdict on the reading (no outcome).
    if (decision === 'same') {
      const copy = (await ownedCopies(req.user.id, [{ ...item, location_id: scan.location_id, owner: scan.owner, friend_name: scan.friend_name }])).get(item.id);
      if (!copy) return reply.code(409).send({ error: 'not_owned' });
      await q(`UPDATE scan_items SET decision = 'merged', merged_into = $2, decided_at = now() WHERE id = $1`, [item.id, copy.item]);
      await closeIfDone(item.scan_id);
      return { status: null, ...(await counts(req.user.id)) };
    }
    // From the map's camera: the reader answers where the photos were taken first; approving a
    // book of a sure guess accepts the guess.
    if (scan.situation === 'ask' && decision === 'approved') return reply.code(409).send({ error: 'situation_first', session: scan.capture_id });
    if (scan.situation === 'sure' && decision === 'approved') {
      const { answerSituation } = await import('./capture.js');
      const r = await answerSituation(req.user, scan.capture_id, { kind: 'right' });
      if (r.error) return reply.code(r.status).send({ error: r.error });
      scan = await one('SELECT * FROM scans WHERE id = $1', [item.scan_id]);
    }
    let result = null;
    if (decision === 'approved') {
      result = await approveItem(item, scan, req.user, { title, author });
      if (!result) return reply.code(422).send({ error: 'title_required' });
      // "Approve, turned": the spine was upside down. Its cut-out is turned, so the book's pages
      // show it the right way up; the scan's picture is kept (crop_unflipped) for undo.
      if (flip === true && item.crop_path) await flipCrop(item);
    }
    // For the statistics: was the reading right? (declined = dropped)
    const outcome = decision === 'approved' ? (result.edited ? 'edited' : 'kept') : decision === 'declined' ? 'dropped' : null;
    await q(
      `UPDATE scan_items SET decision = $2, decided_at = now(), outcome = $3, sighting_id = $4, my_book_id = $5, decline_why = $6,
                text_across = $7 WHERE id = $1`,
      [item.id, decision, outcome, result?.sighting?.id ?? null, result?.myBookId ?? null,
        decision === 'declined' && ['reading', 'cutout'].includes(why) ? why : null,
        decision === 'approved' && across === true && !!item.crop_path],
    );
    // The reader's answer, for scoring the sources that read and corrected it.
    if (outcome) {
      await q(`INSERT INTO scan_item_evidence(item_id, stage, source, outcome, before, after) VALUES ($1, 'reader', 'reader', $2, $3, $4)`,
        [item.id, outcome, [item.title, item.author].filter(Boolean).join(' | '),
          result?.book ? [result.book.title, result.book.authors?.[0]].filter(Boolean).join(' | ') : null]).catch((err) => req.log.warn({ err }, 'evidence'));
    }
    if (outcome === 'dropped' || outcome === 'edited') {
      keepForReview(item, outcome, { title: result?.book?.title, authors: result?.book?.authors }).catch((err) => req.log.warn({ err, item: item.id }, 'keep for review'));
    }
    await closeIfDone(item.scan_id);
    if (decision === 'approved' && req.user.trust_level === 0) autoTrustSoon(req.user.id, req.log); // 20 approved: trusted (trust.js)
    return { status: result?.sighting?.status ?? null, ...(await counts(req.user.id)) };
  });

  // Bring back what was left out of the queue, to go through it after all.
  app.post('/api/queue/skipped/show', { preHandler: requireUser() }, async (req) => {
    const back = await many(
      `UPDATE scan_items i SET decision = NULL, decided_at = NULL, keep_read = true FROM scans s
        WHERE s.id = i.scan_id AND s.user_id = $1 AND i.decision = 'skipped' RETURNING i.scan_id`,
      [req.user.id],
    );
    await q(`UPDATE scans SET status = 'done' WHERE id = ANY($1::uuid[]) AND status = 'confirmed'`, [[...new Set(back.map((x) => x.scan_id))]]);
    return { shown: back.length };
  });

  // The reader's last decisions, newest first: a wrong tap can be undone, a title fixed.
  app.get('/api/queue/recent', { preHandler: requireUser() }, async (req) => {
    const items = await many(
      `SELECT i.id, i.decision, i.decided_at, i.crop_path, i.frame_path, i.title AS read_title, i.decided_by IS NOT NULL AS helped,
              COALESCE(sb.title, mb.title, i.title) AS title, COALESCE(sb.authors, mb.authors) AS authors,
              l.code, l.name AS location_name, m.placed_at
         FROM scan_items i JOIN scans s ON s.id = i.scan_id LEFT JOIN locations l ON l.id = s.location_id
         LEFT JOIN sightings si ON si.id = i.sighting_id LEFT JOIN books sb ON sb.id = si.book_id
         LEFT JOIN my_books m ON m.id = i.my_book_id LEFT JOIN books mb ON mb.id = m.book_id
        WHERE s.user_id = $1 AND i.decision IN ('approved', 'declined') AND i.decided_at > now() - interval '${UNDO_DAYS} days'
        ORDER BY i.decided_at DESC, i.id DESC LIMIT 50`,
      [req.user.id],
    );
    return {
      items: items.map(({ crop_path, frame_path, placed_at, ...i }) => ({
        ...i, pic: (crop_path || frame_path) && `/uploads/${crop_path || frame_path}`, undoable: !placed_at,
      })),
    };
  });

  // Undo: the sighting (and its points) or the My books entry goes, and the book waits
  // in the queue again, to be approved (perhaps with a fixed title) or declined.
  app.post('/api/queue/:id/undo', { preHandler: requireUser() }, async (req, reply) => {
    const item = await one(
      `SELECT i.*, m.placed_at FROM scan_items i JOIN scans s ON s.id = i.scan_id LEFT JOIN my_books m ON m.id = i.my_book_id
        WHERE i.id = $1 AND s.user_id = $2 AND i.decision IN ('approved', 'declined', 'merged')
          AND i.decided_at > now() - interval '${UNDO_DAYS} days'`,
      [Number(req.params.id), req.user.id],
    );
    if (!item) return reply.code(404).send({ error: 'not_found' });
    if (item.placed_at) return reply.code(409).send({ error: 'already_placed' });
    await tx(async (db) => {
      if (item.sighting_id) {
        const si = (await db.query('DELETE FROM sightings WHERE id = $1 RETURNING photo_id, back_photo_id', [item.sighting_id])).rows[0];
        await db.query(`DELETE FROM karma_events WHERE ref_type = 'sighting' AND ref_id = $1`, [item.sighting_id]);
        if (si) await db.query('DELETE FROM photos WHERE id = ANY($1)', [[si.photo_id, si.back_photo_id].filter(Boolean)]);
      }
      if (item.my_book_id) {
        const m = (await db.query('DELETE FROM my_books WHERE id = $1 RETURNING photo_id, back_photo_id', [item.my_book_id])).rows[0];
        if (m) await db.query('DELETE FROM photos WHERE id = ANY($1)', [[m.photo_id, m.back_photo_id].filter(Boolean)]);
      }
      await db.query(
        `UPDATE scan_items SET decision = NULL, decided_at = NULL, outcome = NULL, sighting_id = NULL, my_book_id = NULL, merged_into = NULL, auto = false,
                help_off = help_off OR decided_by IS NOT NULL, decided_by = NULL, crop_path = COALESCE(crop_unflipped, crop_path), crop_unflipped = NULL, decline_why = NULL, text_across = false WHERE id = $1`, [item.id]);
      await db.query(`UPDATE scans SET status = 'done' WHERE id = $1 AND status = 'confirmed'`, [item.scan_id]);
    });
    const back = await one(`${ITEM_SQL} WHERE i.id = $1`, [item.id]);
    return { item: withOwned(await ownedCopies(req.user.id, [back]))(withMates(await shelfMates([back]))(back)), ...(await counts(req.user.id)) };
  });

  app.get('/api/locations/:code/shelf-check', { preHandler: requireUser() }, async (req, reply) => {
    const loc = await locationByCode(req.params.code);
    if (!visibleTo(loc, req.user)) return reply.code(404).send({ error: 'not_found' });
    return shelfCheck(req.user, loc);
  });

  // One scanned barcode: looked up now, then waits in the queue like any other book.
  app.post('/api/locations/:code/barcode', {
    preHandler: requireUser(),
    config: { rateLimit: { max: 300, timeWindow: '1 hour' } },
  }, async (req, reply) => {
    const loc = await locationByCode(req.params.code);
    if (!visibleTo(loc, req.user) || loc.status === 'removed') return reply.code(404).send({ error: 'not_found' });
    const { isbn, kind, lat, lon, lang } = (await readForm(req)).fields; // multipart when sent from the offline queue
    const r = await lookupIsbn(String(isbn ?? ''), 'scan');
    if (r.error) return reply.code(400).send({ error: r.error });
    const book = r.book ?? null;
    const distance = await distanceTo(loc.id, parseLatLon(lat, lon));
    const item = await tx(async (db) => {
      const scan = (await db.query(
        `INSERT INTO scans(location_id, user_id, kind, source, status, distance_m, lang, started_at, finished_at, notified_at)
         VALUES ($1, $2, $3, 'barcode', 'done', $4, $5, now(), now(), now()) RETURNING id`,
        [loc.id, req.user.id, kind === 'added' ? 'added' : 'seen', distance, lang === 'en' ? 'en' : 'he'],
      )).rows[0];
      return (await db.query(
        `INSERT INTO scan_items(scan_id, title, author, isbn13, danacode, book_id, via, matched, quality, lookup_id, sources)
         VALUES ($1, $2, $3, $4, $5, $6, 'barcode', $7, $8, $9, '{barcode}') RETURNING id`,
        [scan.id, book?.title ?? (r.isbn ? `ISBN ${r.isbn}` : `דאנאקוד ${r.danacode}`), book?.authors?.[0] ?? null, r.isbn, r.danacode ?? null,
          book?.id ?? null, !!book, book ? 'high' : 'low', r.lookupId ?? null],
      )).rows[0];
    });
    await mergeDuplicates(req.user.id);
    const merged = (await one('SELECT decision FROM scan_items WHERE id = $1', [item.id])).decision === 'merged';
    return { item, book, isbn: r.isbn ?? r.danacode, merged, missing: book ? await missingParts(book) : [], ...(await counts(req.user.id)) };
  });
}
