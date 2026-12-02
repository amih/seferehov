// Reader cover photos checked by the vision model (src/coverside.js), through the real path: a
// photo sent from a book's page is saved, cut out in the background (covers.js), then checked.
// The model is a stand-in that answers the side question as each test sets it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { freshDb, NO_DB } from './helpers/db.js';
import { fakeModel } from './helpers/fake-model.js';

const model = await fakeModel();
const db = await freshDb({ OLLAMA_URL: model.url });
const skip = !db && NO_DB;
const IP = '203.0.113.9';
let app, h, one, reader, jpeg, discardWhy, sameBook;
let side = {}; // the stand-in's answer to the side question

before(async () => {
  if (!db) return;
  h = await import('./helpers/app.js');
  ({ one } = await import('../src/db.js'));
  ({ discardWhy, sameBook } = await import('../src/coverside.js'));
  app = await h.testApp((await import('../src/locations.js')).default);
  reader = await h.reader({ trust: 1, name: 'Photographer' });
  jpeg = await sharp({ create: { width: 64, height: 96, channels: 3, background: '#36a' } }).jpeg().toBuffer();
  // The corners question gets no answer (the photo is kept as taken); the side question, `side`.
  model.answer = (body) => (body?.prompt?.startsWith('This photo shows one side of a book') ? JSON.stringify(side) : '');
});
after(async () => { await app?.close(); await db?.drop(); await model.close(); });

function form(fields, files) {
  const boundary = '----sfrside' + Math.random().toString(16).slice(2);
  const parts = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  for (const [k, buf] of Object.entries(files)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"; filename="${k}.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`), buf, Buffer.from('\r\n'));
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
async function send(loc, book, files) {
  const r = await app.inject({ method: 'POST', url: `/api/locations/${loc.code}/books/${book.id}/photos`, cookies: reader.cookies, remoteAddress: IP,
    ...form({ lat: String(loc.lat), lon: String(loc.lon) }, files) });
  assert.equal(r.statusCode, 200, r.body);
  return one('SELECT * FROM sightings WHERE id = $1', [r.json().sighting.id]);
}
async function checked(photoId) {
  for (let i = 0; i < 100; i++) {
    const p = await one('SELECT * FROM photos WHERE id = $1', [photoId]);
    if (p.side_checked_at) return p;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`photo ${photoId} was never checked`);
}

test('which photos are dropped: only the spine or an inside page; never "not a book", "another book" or "unsure"', () => {
  if (!discardWhy) return;
  assert.equal(discardWhy({ side: 'front', thisBook: 'yes' }), null);
  assert.equal(discardWhy({ side: 'back', thisBook: 'unsure' }), null);
  assert.equal(discardWhy({ side: 'unsure', thisBook: 'unsure' }), null);
  assert.equal(discardWhy({ side: 'front', thisBook: 'no' }), null, 'kept: in the trial it was the book record that was wrong');
  assert.equal(discardWhy({ side: 'not_a_book', thisBook: 'unsure' }), null, 'the trial\'s vegetables cover');
  assert.equal(discardWhy({ side: 'inside', thisBook: 'yes' }), 'an inside page');
  assert.equal(discardWhy({ side: 'spine', thisBook: 'yes' }), 'only the spine');
});

test('is it this book? from the title and author copied off the photo', () => {
  if (!sameBook) return;
  const book = { title: 'ישמעאל : הרפתקה של המוח והרוח', authors: ['דניאל קווין'] };
  assert.equal(sameBook(book, { title: 'ישמעאל', author: '' }), 'yes', 'the short printed title inside the catalogue\'s long one');
  assert.equal(sameBook(book, { title: '', author: 'דניאל קווין' }), 'yes');
  assert.equal(sameBook(book, { title: 'זה לא שאני לא אוהבת', author: 'אורית הראל' }), 'no', 'the trial\'s photo of another book');
  assert.equal(sameBook(book, { title: '', author: '' }), 'unsure', 'nothing read: never "no"');
});

test('a front cover saved as the front: kept, and its prompt names the book', { skip }, async () => {
  const loc = await h.library({ lat: 31.9, lon: 34.9 });
  const book = await h.book('Front as front', ['Ann Author']);
  side = { side: 'front', title: 'Front as front', author: 'Ann Author', readable: 'yes' };
  const s = await send({ ...loc, lat: 31.9, lon: 34.9 }, book, { photo: jpeg });
  const p = await checked(s.photo_id);
  assert.equal(p.kind, 'cover');
  assert.equal(p.side_check, 'front');
  assert.equal(p.discard_why, null);
  assert.equal((await one('SELECT photo_id FROM sightings WHERE id = $1', [s.id])).photo_id, p.id);
  assert.equal(p.side_this_book, 'yes');
  assert.equal(p.side_why, 'Front as front / Ann Author', 'what the model read off it');
});

test('front and back saved the wrong way round: they change places', { skip }, async () => {
  const loc = await h.library({ lat: 31.8, lon: 34.8 });
  const book = await h.book('Swapped covers', ['B']);
  side = { side: 'back', title: '', author: '', readable: 'yes' }; // the first photo, saved as the front
  const s = await send({ ...loc, lat: 31.8, lon: 34.8 }, book, { photo: jpeg });
  const [first] = [s.photo_id];
  await checked(first);
  let now = await one('SELECT photo_id, back_photo_id FROM sightings WHERE id = $1', [s.id]);
  assert.deepEqual([now.photo_id, now.back_photo_id], [null, first], 'moved to the back');
  assert.equal((await one('SELECT kind FROM photos WHERE id = $1', [first])).kind, 'back');
  // A report with both, both the wrong way: the first check swaps the two.
  side = { side: 'back', title: '', author: '', readable: 'yes' };
  const s2 = await send({ ...loc, lat: 31.8, lon: 34.8 }, book, { photo: jpeg, back: jpeg });
  const [f2, b2] = [s2.photo_id, s2.back_photo_id];
  await checked(f2);
  now = await one('SELECT photo_id, back_photo_id FROM sightings WHERE id = $1', [s2.id]);
  assert.deepEqual([now.photo_id, now.back_photo_id], [b2, f2]);
  assert.equal((await one('SELECT kind FROM photos WHERE id = $1', [b2])).kind, 'cover');
});

test('two back covers on one report: the second check does not swap them back', { skip }, async () => {
  const loc = await h.library({ lat: 31.6, lon: 34.6 });
  const book = await h.book('Two backs', ['D']);
  // Hold the side check until both photos are saved, as the backfill script finds them.
  side = { side: 'back', title: '', author: '', readable: 'yes' };
  const s = await send({ ...loc, lat: 31.6, lon: 34.6 }, book, { photo: jpeg, back: jpeg });
  const [front, back] = [s.photo_id, s.back_photo_id];
  await checked(front);
  await checked(back);
  const now = await one('SELECT photo_id, back_photo_id FROM sightings WHERE id = $1', [s.id]);
  assert.equal(now.photo_id, null, 'no back cover shown as the front');
  assert.ok([front, back].includes(now.back_photo_id));
  const off = await one('SELECT kind, discard_why FROM photos WHERE id = $1', [now.back_photo_id === front ? back : front]);
  assert.deepEqual(off, { kind: 'back', discard_why: 'a second back cover' });
});

test('"another book": kept, shown, never moved; a back the model calls the front without reading it: stays the back; a spine: dropped', { skip }, async () => {
  const loc = await h.library({ lat: 31.7, lon: 34.7 });
  const book = await h.book('The right book', ['C']);
  side = { side: 'front', title: 'A totally different story', author: 'Zed Zimmer', readable: 'yes' };
  const s = await send({ ...loc, lat: 31.7, lon: 34.7 }, book, { photo: jpeg });
  const p = await checked(s.photo_id);
  assert.equal(p.discard_why, null);
  assert.equal(p.side_this_book, 'no', 'stored for the review of wrong matches');
  assert.equal(p.kind, 'cover');
  assert.equal((await one('SELECT photo_id FROM sightings WHERE id = $1', [s.id])).photo_id, p.id);

  // The trial's mistake: a back cover (all text) called "front", and not read: no move.
  side = { side: 'front', title: 'The right book', author: '', readable: 'no' };
  const s2 = await send({ ...loc, lat: 31.7, lon: 34.7 }, book, { back: jpeg });
  const b = await checked(s2.back_photo_id);
  assert.equal(b.kind, 'back');
  assert.equal(b.ocr_status, null, 'its text is still read');
  assert.equal((await one('SELECT back_photo_id FROM sightings WHERE id = $1', [s2.id])).back_photo_id, b.id);

  side = { side: 'spine', title: 'The right book', author: 'C', readable: 'yes' };
  const s3 = await send({ ...loc, lat: 31.7, lon: 34.7 }, book, { photo: jpeg });
  const sp = await checked(s3.photo_id);
  assert.equal(sp.discard_why, 'only the spine');
  assert.equal(sp.ocr_status, 'rejected');
  assert.equal((await one('SELECT photo_id FROM sightings WHERE id = $1', [s3.id])).photo_id, null);
  // Even read and with the book's own title (a back that prints the series name, in the trial): a back stays the back.
  side = { side: 'front', title: 'The right book', author: 'C', readable: 'yes' };
  const s4 = await send({ ...loc, lat: 31.7, lon: 34.7 }, book, { back: jpeg });
  const f4 = await checked(s4.back_photo_id);
  assert.equal(f4.kind, 'back');
  // "Not a book": kept.
  side = { side: 'not_a_book', title: '', author: '', readable: 'no' };
  const s5 = await send({ ...loc, lat: 31.7, lon: 34.7 }, book, { photo: jpeg });
  assert.equal((await checked(s5.photo_id)).discard_why, null);
  const page = (await app.inject({ method: 'GET', url: `/api/locations/${loc.code}/books/${book.id}`, remoteAddress: IP })).json();
  assert.equal(page.photos.filter((x) => x.kind === 'cover').length, 2, 'the dropped spine is not on the book page; the other two fronts are');
});
