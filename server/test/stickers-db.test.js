// Stickers on street libraries (src/stickers.js) against a real database: a new sticker is
// placed at the nearest library by the first reader who scans it there, with points only for
// a library's first sticker; later scans name the library and count; far away is refused.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NO_DB } from './helpers/db.js';

const db = await freshDb();
const skip = !db && NO_DB;
let app, h, S, one, q, owner, reader, other, loc, book;

before(async () => {
  if (!db) return;
  h = await import('./helpers/app.js');
  ({ one, q } = await import('../src/db.js'));
  S = await import('../src/stickers.js');
  app = await h.testApp(S.default);
  owner = await h.reader({ trust: 3, name: 'Owner' });
  reader = await h.reader({ trust: 1, name: 'Sticker reader' });
  other = await h.reader({ trust: 1, name: 'Second sticker' });
  loc = await h.library({ lat: 32.1, lon: 34.8 });
  book = await h.book('The Hobbit', ['J. R. R. Tolkien']);
  await q(`INSERT INTO sightings(book_id, location_id, user_id, kind, status) VALUES ($1, $2, $3, 'seen', 'approved')`, [book.id, loc.id, owner.id]);
  await q(`INSERT INTO stickers(code, batch) VALUES ('K7Q2M', 't'), ('A3X9P', 't'), ('B4C5D', 't')`);
});
after(async () => { await app?.close(); await db?.drop(); });

const post = (who, url, payload) => app.inject({ method: 'POST', url, payload, cookies: who?.cookies, remoteAddress: who?.ip });
const get = (url, ua = 'Mozilla/5.0 (iPhone)') => app.inject({ url, headers: { 'user-agent': ua } });
const karma = async (u) => (await one(`SELECT COALESCE(sum(points), 0)::int AS n FROM karma_events WHERE user_id = $1 AND reason = 'sticker'`, [u.id])).n;

test('codes: five letters/digits without 0, O, 1, I', { skip }, () => {
  for (let i = 0; i < 200; i++) assert.match(S.newStickerCode(), S.STICKER_RE);
  assert.doesNotMatch('K0Q2M', S.STICKER_RE);
});

test('a new sticker: not placed; unknown codes are 404; scans are counted, bots not', { skip }, async () => {
  const r = await get('/api/stickers/k7q2m');
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.json(), { code: 'K7Q2M', placed: false });
  await get('/api/stickers/K7Q2M', 'Googlebot/2.1');
  assert.equal((await one(`SELECT scans FROM stickers WHERE code = 'K7Q2M'`)).scans, 1);
  assert.equal((await get('/api/stickers/ZZZZZ')).statusCode, 404);
  assert.equal((await get('/api/stickers/K0Q2M')).statusCode, 404);
});

test('placing: signed in, near a library; points once per library', { skip }, async () => {
  assert.equal((await post(null, '/api/stickers/K7Q2M/place', { lat: 32.1, lon: 34.8 })).statusCode, 401);
  const far = await post(reader, '/api/stickers/K7Q2M/place', { lat: 32.11, lon: 34.8 }); // ~1.1 km
  assert.equal(far.statusCode, 422);
  assert.equal(far.json().error, 'no_library_near');
  const ok = await post(reader, '/api/stickers/K7Q2M/place', { lat: 32.1003, lon: 34.8 }); // ~33 m
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().location.code, loc.code);
  assert.equal(ok.json().points, 50);
  assert.equal(await karma(reader), 50);
  const again = await post(other, '/api/stickers/K7Q2M/place', { lat: 32.1, lon: 34.8 });
  assert.equal(again.statusCode, 409);
  // A second sticker on the same library: placed, no points.
  const second = await post(other, '/api/stickers/A3X9P/place', { lat: 32.1, lon: 34.8 });
  assert.equal(second.statusCode, 200);
  assert.equal(second.json().points, 0);
  assert.equal(await karma(other), 0);
});

test('a placed sticker names its library and shows its books; no reader is named', { skip }, async () => {
  const d = (await get('/api/stickers/K7Q2M')).json();
  assert.equal(d.placed, true);
  assert.equal(d.location.code, loc.code);
  assert.equal(d.books_n, 1);
  assert.ok(!JSON.stringify(d).includes('Sticker reader'));
  assert.equal(d.placed_by, undefined);
});

test('/K (#114): a visit is counted (not crawlers); near names the library within 100 m and links the visit', { skip }, async () => {
  const v = await app.inject({ method: 'POST', url: '/api/stickers/visit', payload: { first: true }, headers: { 'user-agent': 'Mozilla/5.0 (iPhone)' } });
  const id = v.json().id;
  assert.ok(id > 0);
  const bot = await app.inject({ method: 'POST', url: '/api/stickers/visit', payload: { first: true }, headers: { 'user-agent': 'Googlebot/2.1' } });
  assert.equal(bot.json().id, null);
  const far = (await get('/api/stickers/near?lat=32.11&lon=34.8')).json();
  assert.equal(far.location, null);
  const d = (await get(`/api/stickers/near?lat=32.1003&lon=34.8&visit=${id}`)).json();
  assert.equal(d.location.code, loc.code);
  assert.equal(d.books_n, 1);
  assert.ok(!JSON.stringify(d).includes('Owner'));
  const row = await one('SELECT first_visit, location_id FROM sticker_visits WHERE id = $1', [id]);
  assert.equal(row.first_visit, true);
  assert.equal(row.location_id, loc.id);
  assert.equal((await get('/api/stickers/near?lat=x&lon=1')).statusCode, 422);
});
