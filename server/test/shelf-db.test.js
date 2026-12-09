// "The shelf" (src/shelf.js, GET /api/locations/:code/shelf): the library's best shelf photo,
// its approved books in shelf order with their cover pictures; never a home shelf, a hidden
// or declined spine, or anything about the reader who took the photo.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NO_DB } from './helpers/db.js';

const db = await freshDb();
// After freshDb: src/db.js reads the test database's address when first imported.
const { shelfOrder } = await import('../src/shelf.js');
const skip = !db && NO_DB;
let app, h, one, q, reader;

before(async () => {
  if (!db) return;
  h = await import('./helpers/app.js');
  ({ one, q } = await import('../src/db.js'));
  app = await h.testApp((await import('../src/locations.js')).default);
  reader = await h.reader({ trust: 1, name: 'Shelf reader' });
});
after(async () => { await app?.close(); await db?.drop(); });

const box = (x, y, w = 0.08, hgt = 0.3) => [[x, y], [x + w, y], [x + w, y + hgt], [x, y + hgt]];

test('shelf order: rows top to bottom, left to right in a row', () => {
  const s = shelfOrder([
    { item: 1, poly: box(0.5, 0.6) }, { item: 2, poly: box(0.1, 0.62) },
    { item: 3, poly: box(0.7, 0.05) }, { item: 4, poly: box(0.2, 0.08) },
  ]);
  assert.deepEqual(s.map((x) => x.item), [4, 3, 2, 1]);
  assert.deepEqual(s.map((x) => x.row), [0, 0, 1, 1]);
});

async function spine({ loc, scan, frame, book, poly, decision = 'approved', status = 'approved', hidden = false, crop = null, shape = null }) {
  const g = loc ? await one(`INSERT INTO sightings(book_id, location_id, user_id, kind, status) VALUES ($1, $2, $3, 'seen', $4) RETURNING id`, [book.id, loc.id, reader.id, status]) : { id: null };
  return one(`INSERT INTO scan_items(scan_id, title, via, book_id, decision, sighting_id, frame_path, spot, crop_path, crop_shape)
              VALUES ($1, $2, 'vision', $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
  [scan, book.title, book.id, decision, g.id, frame, { poly, ...(hidden ? { hidden: true } : {}) }, crop, shape]);
}

test('the best photo, its books in order, covers and what is missing; nothing private', { skip }, async () => {
  const loc = await h.library({ lat: 32.5, lon: 34.9 });
  const scan = (await one(`INSERT INTO scans(user_id, location_id, status, source, media) VALUES ($1, $2, 'confirmed', 'photo', '[]') RETURNING id`, [reader.id, loc.id])).id;
  const [a, b, c, d, e, f] = await Promise.all(['Left', 'Right', 'Hidden', 'Declined', 'Other photo', 'Waiting'].map((tt) => h.book(tt, ['X'])));
  await q(`UPDATE books SET cover_url = 'https://covers.example/a.jpg', back_url = 'https://covers.example/a-back.jpg' WHERE id = $1`, [a.id]);
  await spine({ loc, scan, frame: 't/frame1.webp', book: b, poly: box(0.6, 0.1), crop: 't/b.webp' });
  await spine({ loc, scan, frame: 't/frame1.webp', book: a, poly: box(0.1, 0.1), crop: 't/a.webp', shape: { ratio: 2, blank: 0 } });
  await spine({ loc, scan, frame: 't/frame1.webp', book: c, poly: box(0.3, 0.1), hidden: true });
  await spine({ loc, scan, frame: 't/frame1.webp', book: d, poly: box(0.4, 0.1), decision: 'declined' });
  await spine({ loc, scan, frame: 't/frame1.webp', book: f, poly: box(0.5, 0.1), status: 'pending' });
  await spine({ loc, scan, frame: 't/frame2.webp', book: e, poly: box(0.2, 0.2) });
  // A home shelf (no library) never shows.
  const home = (await one(`INSERT INTO scans(user_id, status, source, owner, media) VALUES ($1, 'confirmed', 'photo', 'mine', '[]') RETURNING id`, [reader.id])).id;
  await spine({ loc: null, scan: home, frame: 't/home.webp', book: a, poly: box(0.1, 0.1) });

  const r = await app.inject({ method: 'GET', url: `/api/locations/${loc.code}/shelf` });
  assert.equal(r.statusCode, 200);
  const s = r.json();
  assert.equal(s.photo, '/uploads/t/frame1.webp', 'the photo with the most approved books');
  assert.deepEqual(s.spines.map((x) => x.title), ['Left', 'Right'], 'shelf order; hidden, declined and pending spines left out');
  const [left, right] = s.spines;
  assert.equal(left.front, 'https://covers.example/a.jpg');
  assert.equal(left.back, 'https://covers.example/a-back.jpg');
  assert.equal(left.crop, null, 'a short, wide cut-out is not shown');
  assert.equal(right.front, null);
  assert.equal(right.lacks_front, true);
  assert.equal(right.crop, '/uploads/t/b.webp');
  assert.deepEqual(s.frames.map((x) => x.photo).sort(), ['/uploads/t/frame1.webp', '/uploads/t/frame2.webp']);
  assert.ok(!JSON.stringify(s).includes('home.webp'));
  assert.ok(!/user|reader|screen_name/i.test(JSON.stringify(s.spines)), 'nothing about who took the photo');

  // Start at a book: the photo it is on.
  const other = (await app.inject({ method: 'GET', url: `/api/locations/${loc.code}/shelf?book=${e.id}` })).json();
  assert.equal(other.photo, '/uploads/t/frame2.webp');
  assert.equal(other.spines[other.start].title, 'Other photo');
  // A chosen photo by its id.
  const byId = (await app.inject({ method: 'GET', url: `/api/locations/${loc.code}/shelf?frame=${other.id}` })).json();
  assert.equal(byId.photo, '/uploads/t/frame2.webp');

  // The map's card: no photo of the library itself, so its best shelf photo stands in.
  const card = (await app.inject({ method: 'GET', url: `/api/locations/${loc.code}` })).json();
  assert.equal(card.location.photo, null);
  assert.equal(card.location.shelf_photo.photo, '/uploads/t/frame1.webp');
  // A library with no shelf photo: an empty answer, not an error.
  const empty = await h.library({ lat: 32.51, lon: 34.91 });
  assert.deepEqual((await app.inject({ method: 'GET', url: `/api/locations/${empty.code}/shelf` })).json().spines, []);
  assert.equal((await app.inject({ method: 'GET', url: '/api/locations/ZZZZZZ/shelf' })).statusCode, 404);
});

test('my shelves at home: only my own home photos, choose a photo first, then its books', { skip }, async () => {
  const other = await h.reader({ trust: 1, name: 'Someone else' });
  const [a, b, c] = await Promise.all(['Home left', 'Home right', 'Not mine'].map((tt) => h.book(tt, ['Y'])));
  const mine = (bk, user) => one(`INSERT INTO my_books(user_id, book_id) VALUES ($1, $2) RETURNING id`, [user.id, bk.id]);
  const homeScan = async (user) => (await one(`INSERT INTO scans(user_id, status, source, owner, media) VALUES ($1, 'confirmed', 'photo', 'mine', '[]') RETURNING id`, [user.id])).id;
  const item = (scan, frame, bk, mb, poly, decision = 'approved') => q(`INSERT INTO scan_items(scan_id, title, via, book_id, decision, my_book_id, frame_path, spot)
    VALUES ($1, $2, 'vision', $3, $4, $5, $6, $7)`, [scan, bk.title, bk.id, decision, mb.id, frame, { poly }]);
  const s1 = await homeScan(reader);
  const ma = await mine(a, reader), mb2 = await mine(b, reader);
  await q(`UPDATE books SET cover_url = 'https://covers.example/h.jpg' WHERE id = $1`, [a.id]);
  await item(s1, 't/home1.webp', b, mb2, box(0.6, 0.1));
  await item(s1, 't/home1.webp', a, ma, box(0.1, 0.1));
  await item(s1, 't/home1.webp', a, ma, box(0.3, 0.1), 'declined');
  const s2 = await homeScan(other);
  await item(s2, 't/other.webp', c, await mine(c, other), box(0.1, 0.1));

  const { homeShelfOf } = await import('../src/shelf.js');
  const list = await homeShelfOf(reader.id);
  assert.equal(list.spines.length, 0, 'no photo chosen yet');
  assert.deepEqual(list.frames.map((f) => f.photo), ['/uploads/t/home1.webp'], 'only my own home photos');
  const s = await homeShelfOf(reader.id, { frame: list.frames[0].id });
  assert.deepEqual(s.spines.map((x) => x.title), ['Home left', 'Home right'], 'shelf order, declined left out');
  assert.equal(s.spines[0].front, 'https://covers.example/h.jpg');
  assert.equal(s.spines[0].my_book_id, ma.id);
  assert.equal(s.spines[1].lacks_front, true);
  assert.equal((await homeShelfOf(other.id, { frame: list.frames[0].id })).spines.length, 0, 'not someone else\'s photo');
  const byBook = await homeShelfOf(reader.id, { book: b.id });
  assert.equal(byBook.spines[byBook.start].title, 'Home right', 'starts at the book asked for');
});
