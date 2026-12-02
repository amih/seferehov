// A reader's cover photo, checked by the vision model after it is cut out (covers.js; Ami, 2 Dec
// 2026: "use a model to figure out what photo is a good quality front cover, back cover and what
// photos to discard"):
//   - which side it shows: a back cover saved as the front moves to the back of its report
//     (sightings, my_books; two photos saved the wrong way round change places);
//   - only the spine or an inside page: no longer shown (photos.discard_why), kept for the record;
//   - for a front cover, whether the title and author printed on it are the book's: "no" is
//     stored (photos.side_this_book) for a person to look at, never acted on.
// Trial before use, on the 71 reader cover photos of 2 Dec 2026 (docs/FEATURES.md):
//   - front → back (the model says back, and a barcode on it or the model read it): right 2 of 2;
//   - back → front: wrong 2 of 2 (a back cover of only text; a back that prints the series name),
//     so a photo saved as the back is never moved;
//   - "not a book": wrong 1 of 1 (a front cover that is a photo of vegetables), so only recorded;
//   - the model's own "is it this book?" said yes to another book's cover, so it copies the title
//     and the code compares; on back covers it copies blurb headlines, so fronts only. Its
//     "readable" said no for a sharp cover: recorded only, never stops the text being read.
// A back cover's barcode: an ISBN the book did not have is added (and the book's details looked
// up again), unless another book already has it. The back's text is read afterwards by the cover
// text queue (ocr.js), as before.
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { config } from './config.js';
import { one, q, tx } from './db.js';
import { coverSide, readIsbnBarcodes, overlap } from './vision.js';
import { step, withTrace } from './trace.js';

// What happened to the photo: 'kept', 'moved' (to the other side), 'discarded', or null (not
// a reader's cover photo, or checked already).
// original: the photo as sent (full size), for the barcode; the saved copy is cut out and smaller.
export async function checkCoverPhoto(photoId, { log = console, original = null } = {}) {
  const p = await one('SELECT * FROM photos WHERE id = $1', [photoId]);
  if (!p || !['cover', 'back'].includes(p.kind) || p.side_checked_at) return null;
  const link = await one(
    `SELECT book_id FROM sightings WHERE photo_id = $1 OR back_photo_id = $1
      UNION ALL SELECT book_id FROM my_books WHERE photo_id = $1 OR back_photo_id = $1 LIMIT 1`, [photoId]);
  if (!link) return null; // covers from a shelf-photo session belong to the scan (scans.js)
  const book = await one('SELECT id, title, authors, isbn13 FROM books WHERE id = $1', [link.book_id]);
  const buf = await readFile(join(config.uploadDir, p.path));
  return withTrace(`photo-side-${photoId}`, { photo: photoId, book: book.id, flow: 'cover side' }, async () => {
    const r = await coverSide(buf);
    r.thisBook = r.side === 'front' ? sameBook(book, r) : 'unsure';
    // side_checked_at only once the photo is where it belongs (below): "checked" means done.
    await q(`UPDATE photos SET side_check = $2, side_this_book = $3, side_readable = $4, side_why = $5 WHERE id = $1`,
      [photoId, r.side, r.thisBook, r.readable, [r.title, r.author].filter(Boolean).join(' / ') || null]);
    const codes = await readIsbnBarcodes(original ?? buf).catch(() => []);
    await step('barcodes', { codes });
    const why = codes.length ? null : discardWhy(r); // a barcode: a back cover, whatever the model said
    if (why) {
      await discard(photoId, why);
      await done(photoId);
      await step('cover-side-verdict', { verdict: 'discarded', why });
      return 'discarded';
    }
    let kind = p.kind;
    if (kind === 'cover' && r.side === 'back' && (codes.length || r.readable === true)) kind = 'back';
    const outcome = kind !== p.kind ? 'moved' : 'kept';
    if (outcome === 'moved') await moveSide(photoId, kind);
    if (kind === 'back' && codes.length) await isbnFromBarcode(photoId, codes, book, log);
    if (r.thisBook === 'no') await step('cover-side-note', { note: 'the title printed on it is another book\'s: kept and shown, for a person to look at (a photo of another book, or the book matched to the wrong record)' });
    await done(photoId);
    if (r.side === 'not_a_book') await step('cover-side-note', { note: 'the model says it is not a book: kept (in the trial it said so of a real cover)' });
    await step('cover-side-verdict', { verdict: outcome, kind });
    return outcome;
  });
}

const done = (photoId) => q('UPDATE photos SET side_checked_at = now() WHERE id = $1', [photoId]);

// Is the photo of this book? From the title and author the model copied off it: 'yes' when
// most of the title (or the author) matches, 'no' when neither is close, 'unsure' otherwise or
// when nothing was read. Either way round, so a short printed title inside the catalogue's long
// one counts.
export function sameBook(book, { title, author }) {
  if (!title && !author) return 'unsure';
  const both = (a, b) => (a && b ? Math.max(overlap(a, b), overlap(b, a)) : 0);
  const t = both(book.title, title);
  const a = Math.max(0, ...(book.authors ?? []).map((x) => both(x, author)));
  if (t >= 0.5 || a >= 0.6) return 'yes';
  if (t < 0.2 && a < 0.2) return 'no';
  return 'unsure';
}

// Why a photo is no longer shown, or null to keep it. "Not a book" and "unsure" never discard.
export function discardWhy({ side }) {
  if (side === 'inside') return 'an inside page';
  if (side === 'spine') return 'only the spine';
  return null;
}

async function discard(photoId, why) {
  await tx(async (db) => {
    await db.query(`UPDATE photos SET discard_why = $2, ocr_status = 'rejected', ocr_at = COALESCE(ocr_at, now()) WHERE id = $1`, [photoId, why]);
    for (const t of ['sightings', 'my_books']) {
      await db.query(`UPDATE ${t} SET photo_id = NULL WHERE photo_id = $1`, [photoId]);
      await db.query(`UPDATE ${t} SET back_photo_id = NULL WHERE back_photo_id = $1`, [photoId]);
    }
  });
}

// Moves the photo to the side it shows. When that place holds another photo of the same report,
// the two change places (both were saved the wrong way round), unless the other one was already
// checked and shows that same side: then there are two backs, and this one only leaves the front
// (kept, not shown). Without that, the second check swapped them back (2 Dec 2026: a reader's two
// back covers of one book).
async function moveSide(photoId, kind) {
  const [to, from] = kind === 'cover' ? ['photo_id', 'back_photo_id'] : ['back_photo_id', 'photo_id'];
  const side = kind === 'cover' ? 'front' : 'back';
  await tx(async (db) => {
    await db.query('UPDATE photos SET kind = $2 WHERE id = $1', [photoId, kind]);
    for (const t of ['sightings', 'my_books']) {
      const rows = (await db.query(`SELECT x.id, x.${to} AS other, o.side_check FROM ${t} x LEFT JOIN photos o ON o.id = x.${to} WHERE x.${from} = $1`, [photoId])).rows;
      for (const r of rows) {
        if (r.other && r.side_check === side) {
          await db.query(`UPDATE ${t} SET ${from} = NULL WHERE id = $1`, [r.id]);
          await db.query(`UPDATE photos SET discard_why = $2, ocr_status = COALESCE(ocr_status, 'rejected'), ocr_at = COALESCE(ocr_at, now()) WHERE id = $1`, [photoId, `a second ${side} cover`]);
          continue;
        }
        await db.query(`UPDATE ${t} SET ${to} = $2, ${from} = $3 WHERE id = $1`, [r.id, photoId, r.other]);
        if (r.other) await db.query('UPDATE photos SET kind = $2 WHERE id = $1', [r.other, kind === 'cover' ? 'back' : 'cover']);
      }
    }
  });
}

async function isbnFromBarcode(photoId, codes, book, log) {
  await q('UPDATE photos SET barcode = $2 WHERE id = $1', [photoId, codes[0]]);
  if (book.isbn13 || codes.length > 1) return; // two different codes: not sure which is the book's
  const taken = await one('SELECT id FROM books WHERE isbn13 = $1', [codes[0]]);
  if (taken) { await step('isbn', { note: 'another book has this ISBN (maybe the same book twice: /admin duplicates)', isbn: codes[0], other: taken.id }); return; }
  await q('UPDATE books SET isbn13 = $2, details_at = NULL WHERE id = $1 AND isbn13 IS NULL', [book.id, codes[0]]);
  await step('isbn', { note: 'ISBN from the back cover\'s barcode; the book\'s details are looked up again', isbn: codes[0] });
  log.info?.({ book: book.id, isbn: codes[0] }, 'isbn from back cover');
}
