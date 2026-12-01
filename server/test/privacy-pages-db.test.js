// What the public sees of a reader's own books (src/mybooks.js) and on the search-engine pages
// (src/seo.js: book, reader, shelf photo, library, town and country pages, their JSON-LD, and
// the sitemaps), against a real database. A book the reader keeps private, a friend's book,
// the reader's e-mail and street never reach a public page; a book shown in public shows the
// screen name and the town only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { freshDb, NO_DB } from './helpers/db.js';

// The app shell the pages are put into (the real one comes from the web build).
const dist = mkdtempSync(join(tmpdir(), 'seferehov-dist-'));
writeFileSync(join(dist, 'index.html'), '<!DOCTYPE html><html lang="he" dir="rtl"><head><title>ספרחוב</title>' +
  '<meta name="description" content=""><meta property="og:title" content=""><meta property="og:description" content="">' +
  '<meta property="og:image" content=""></head><body><main id="view"></main></body></html>');
const db = await freshDb({ WEB_DIST: dist });
const skip = !db && NO_DB;
const SECRET_EMAIL = 'alice.secret@example.com';
let app, h, one, q, alice, bob, S = {};

before(async () => {
  if (!db) return;
  h = await import('./helpers/app.js');
  ({ one, q } = await import('../src/db.js'));
  app = await h.testApp((await import('../src/mybooks.js')).default, (await import('../src/seo.js')).default,
    (await import('../src/reviews.js')).default, (await import('../src/locations.js')).default);
  await h.reader({ trust: 3, name: 'Admin' }); // user 1 (never the reader under test)
  await q(`INSERT INTO places(id, name, name_he, slug, country, geom, population) VALUES (293397, 'Tel Aviv', 'תל אביב', 'tel-aviv', 'IL', ST_SetSRID(ST_MakePoint(34.78, 32.08), 4326), 400000),
    (294000, 'Ramat Gan', 'רמת גן', 'ramat-gan', 'IL', ST_SetSRID(ST_MakePoint(34.82, 32.07), 4326), 150000)`);
  alice = await h.reader({ trust: 1, name: 'Alice', email: SECRET_EMAIL, home: 293397 });
  bob = await h.reader({ trust: 1, name: 'Bob' }); // no town yet
  S.pub = await h.book('Public Shelf Story', ['Writer One']);
  S.priv = await h.book('Very Private Diary Title', ['Writer Two']);
  S.friend = await h.book('Friends Only Novel', ['Writer Three']);
  S.lib = await h.book('Library Copy Book', ['Writer Four']);
  S.myPub = (await one(`INSERT INTO my_books(user_id, book_id, public, public_at) VALUES ($1, $2, true, now()) RETURNING id`, [alice.id, S.pub.id])).id;
  S.myPriv = (await one(`INSERT INTO my_books(user_id, book_id) VALUES ($1, $2) RETURNING id`, [alice.id, S.priv.id])).id;
  S.myFriend = (await one(`INSERT INTO my_books(user_id, book_id, owner, friend_name, public, public_at) VALUES ($1, $2, 'friend', 'Dana Secretname', true, now()) RETURNING id`, [alice.id, S.friend.id])).id;
  // A shelf photo at home, made public: one public book and one private book on it.
  S.homeScan = (await one(`INSERT INTO scans(user_id, status, source, owner, media, public, public_at) VALUES ($1, 'confirmed', 'photo', 'mine', '[]', true, now()) RETURNING id`, [alice.id])).id;
  S.homeShelf = (await one(`INSERT INTO scan_items(scan_id, title, via, book_id, decision, my_book_id, frame_path, spot) VALUES ($1, 'Public Shelf Story', 'vision', $2, 'approved', $3, 'h/home.jpg', '{"poly": [[0.1,0.1],[0.2,0.1],[0.2,0.9],[0.1,0.9]]}') RETURNING id`, [S.homeScan, S.pub.id, S.myPub])).id;
  await q(`INSERT INTO scan_items(scan_id, title, via, book_id, decision, my_book_id, frame_path) VALUES ($1, 'Very Private Diary Title', 'vision', $2, 'approved', $3, 'h/home.jpg')`, [S.homeScan, S.priv.id, S.myPriv]);
  // A home photo never made public.
  const closed = (await one(`INSERT INTO scans(user_id, status, source, owner, media) VALUES ($1, 'confirmed', 'photo', 'mine', '[]') RETURNING id`, [alice.id])).id;
  S.closedShelf = (await one(`INSERT INTO scan_items(scan_id, title, via, book_id, decision, my_book_id, frame_path) VALUES ($1, 'Very Private Diary Title', 'vision', $2, 'approved', $3, 'h/closed.jpg') RETURNING id`, [closed, S.priv.id, S.myPriv])).id;
  // A street library in Tel Aviv with a book on its shelf photo, reported by Alice.
  S.loc = await h.library({ name: 'Rothschild box', lat: 32.065, lon: 34.776 });
  await q('UPDATE locations SET place_id = 293397 WHERE id = $1', [S.loc.id]);
  const sighting = (await one(`INSERT INTO sightings(book_id, location_id, user_id, kind, status) VALUES ($1, $2, $3, 'seen', 'approved') RETURNING id`, [S.lib.id, S.loc.id, alice.id])).id;
  const scan = (await one(`INSERT INTO scans(user_id, location_id, status, source, media) VALUES ($1, $2, 'confirmed', 'photo', '[]') RETURNING id`, [alice.id, S.loc.id])).id;
  S.libShelf = (await one(`INSERT INTO scan_items(scan_id, title, via, book_id, decision, sighting_id, frame_path) VALUES ($1, 'Library Copy Book', 'vision', $2, 'approved', $3, 'l/shelf.jpg') RETURNING id`, [scan, S.lib.id, sighting])).id;
  // A library waiting for review: on no public page.
  S.pending = await h.library({ name: 'Secret pending box', status: 'pending', by: bob.id, lat: 32.07, lon: 34.79 });
  await q('UPDATE locations SET place_id = 293397 WHERE id = $1', [S.pending.id]);
  // Reviews: Alice's written one (public), Bob's hidden one.
  await q(`INSERT INTO book_reviews(user_id, book_id, rating, answers) VALUES ($1, $2, 5, '{"summary": "Wonderful", "liked": "Everything"}')`, [alice.id, S.pub.id]);
  await q(`INSERT INTO book_reviews(user_id, book_id, rating, answers, hidden) VALUES ($1, $2, 1, '{"summary": "Hidden rant"}', true)`, [bob.id, S.pub.id]);
});
after(async () => { await app?.close(); await db?.drop(); rmSync(dist, { recursive: true, force: true }); });

const get = (url, who) => app.inject({ url, cookies: who?.cookies, remoteAddress: who?.ip ?? '203.0.113.99' });
const page = async (path) => { const r = await get(path); return { status: r.statusCode, html: r.body }; };
const jsonld = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
const NEVER = [SECRET_EMAIL, 'Very Private Diary Title', 'Dana Secretname', 'Secret pending box', 'Hidden rant', 'h/closed.jpg'];
const clean = (html, where) => { for (const s of NEVER) assert.ok(!html.includes(s), `${where} shows "${s}"`); };

test('my books: the list in three groups; nobody else\'s book can be seen, changed or deleted', { skip }, async () => {
  const r = (await get('/api/my-books', alice)).json();
  assert.deepEqual(r.home.map((x) => x.title).sort(), ['Public Shelf Story', 'Very Private Diary Title']);
  assert.deepEqual(r.friends.map((x) => x.friend_name), ['Dana Secretname']);
  assert.equal(r.placed.length, 0);
  assert.equal((await get('/api/my-books')).statusCode, 401);
  assert.deepEqual((await get('/api/my-books', bob)).json(), { home: [], friends: [], placed: [] });
  for (const [method, url, payload] of [['GET', `/api/my-books/${S.myPriv}`], ['PUT', `/api/my-books/${S.myPriv}/public`, { public: true }],
    ['POST', `/api/my-books/${S.myPriv}/place`, { code: S.loc.code }]]) {
    const x = await app.inject({ method, url, payload, cookies: bob.cookies, remoteAddress: bob.ip });
    assert.equal(x.statusCode, 404, `${method} ${url} by another reader`);
  }
  await app.inject({ method: 'DELETE', url: `/api/my-books/${S.myPriv}`, cookies: bob.cookies, remoteAddress: bob.ip });
  assert.ok(await one('SELECT 1 FROM my_books WHERE id = $1', [S.myPriv]), 'another reader cannot delete it');
  const mine = (await get(`/api/my-books/${S.myPriv}`, alice)).json();
  assert.equal(mine.book.title, 'Very Private Diary Title');
  assert.equal(mine.item.owner, 'mine');
});

test('my books: public needs a screen name and a town; a friend\'s book cannot be made public', { skip }, async () => {
  const put = (who, id, on) => app.inject({ method: 'PUT', url: `/api/my-books/${id}/public`, payload: { public: on }, cookies: who.cookies, remoteAddress: who.ip });
  const bobBook = (await one(`INSERT INTO my_books(user_id, book_id) VALUES ($1, $2) RETURNING id`, [bob.id, S.lib.id])).id;
  assert.equal((await put(bob, bobBook, true)).json().error, 'town_required');
  assert.equal((await put(bob, bobBook, false)).json().public, false, 'hiding needs no town');
  assert.equal((await put(alice, S.myFriend, true)).statusCode, 404);
  const tmp = (await one(`INSERT INTO my_books(user_id, book_id) VALUES ($1, $2) RETURNING id`, [alice.id, S.lib.id])).id;
  assert.equal((await put(alice, tmp, true)).json().public, true);
  assert.ok((await one('SELECT public_at FROM my_books WHERE id = $1', [tmp])).public_at);
  await put(alice, tmp, false);
  assert.equal((await one('SELECT public FROM my_books WHERE id = $1', [tmp])).public, false);
  await app.inject({ method: 'DELETE', url: `/api/my-books/${tmp}`, cookies: alice.cookies, remoteAddress: alice.ip });
  assert.equal(await one('SELECT 1 FROM my_books WHERE id = $1', [tmp]), null);
});

test('my books: add by title (once, unless "again"), by ISBN with a title, a friend\'s book; bad ISBN refused', { skip }, async () => {
  const post = (payload) => app.inject({ method: 'POST', url: '/api/my-books', payload, cookies: bob.cookies, remoteAddress: bob.ip });
  assert.equal((await post({})).json().error, 'title_required');
  const a = (await post({ title: '  New Home Book ', author: 'X; Y' })).json();
  assert.equal(a.book.title, 'New Home Book');
  assert.deepEqual(a.book.authors, ['X', 'Y']);
  assert.ok(Array.isArray(a.missing));
  assert.equal((await post({ title: 'New Home Book', author: 'X; Y' })).json().already, true);
  assert.ok(!(await post({ title: 'New Home Book', author: 'X', again: '1' })).json().already);
  assert.equal((await post({ isbn: '12' })).statusCode, 400);
  // A valid ISBN no catalogue is asked about (nothing outside in tests): kept with the title typed.
  const i = await post({ isbn: '978-0-306-40615-7', title: 'Typed Title' });
  assert.equal(i.statusCode, 200, i.body);
  assert.equal(i.json().book.isbn13, '9780306406157');
  const f = (await post({ title: 'Borrowed One', owner: 'borrowed', friend_name: ' Gil ' })).json();
  const row = await one('SELECT owner, friend_name FROM my_books WHERE id = $1', [f.item.id]);
  assert.deepEqual(row, { owner: 'borrowed', friend_name: 'Gil' });
});

test('my books: left in a library → a report there, and no longer at home', { skip }, async () => {
  const jpeg = await sharp({ create: { width: 40, height: 60, channels: 3, background: '#357' } }).jpeg().toBuffer();
  const id = (await one(`INSERT INTO my_books(user_id, book_id) VALUES ($1, $2) RETURNING id`, [alice.id, S.lib.id])).id;
  const boundary = 'xyzzy';
  const body = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="photo"; filename="f.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`), jpeg, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  const ph = await app.inject({ method: 'POST', url: `/api/my-books/${id}/photos`, payload: body, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, cookies: alice.cookies, remoteAddress: alice.ip });
  assert.equal(ph.statusCode, 200, ph.body);
  assert.ok((await one('SELECT photo_id FROM my_books WHERE id = $1', [id])).photo_id);
  const place = (payload) => app.inject({ method: 'POST', url: `/api/my-books/${id}/place`, payload, cookies: alice.cookies, remoteAddress: alice.ip });
  assert.equal((await place({ code: S.pending.code })).statusCode, 404, 'not at a library waiting for review (not hers)');
  const r = await place({ code: S.loc.code, lat: 32.065, lon: 34.776 });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().code, S.loc.code);
  const s = await one('SELECT kind, status, photo_id FROM sightings WHERE id = $1', [r.json().sighting.id]);
  assert.equal(s.kind, 'added');
  assert.equal(s.status, 'approved');
  assert.ok(s.photo_id, 'the cover photo goes with the report');
  assert.equal((await place({ code: S.loc.code })).json().error, 'already_placed');
  const list = (await get('/api/my-books', alice)).json();
  assert.ok(list.placed.some((p) => p.id === id && p.code === S.loc.code));
  const libs = (await get('/api/my-books/libraries?lat=32.065&lon=34.776', alice)).json();
  assert.equal(libs.near[0].code, S.loc.code);
  assert.ok(!libs.near.some((l) => l.code === S.pending.code), 'another reader\'s library waiting for review is not offered');
  assert.ok(!libs.recent.some((l) => l.code === S.loc.code), 'not twice');
});

test('reader page: the public books and the town; never the private or friend\'s books, the e-mail or hidden reviews', { skip }, async () => {
  const { status, html } = await page(`/r/${alice.id}-alice?lang=en`);
  assert.equal(status, 200);
  assert.match(html, /Public Shelf Story/);
  assert.match(html, /Wonderful/);
  clean(html, 'reader page');
  assert.ok(jsonld(html).length >= 1);
  assert.equal((await page(`/r/${(await h.reader({ name: null })).id}`)).status, 404, 'no screen name: no page');
  const api = (await get(`/api/pages?path=/r/${alice.id}&lang=en`)).json();
  assert.match(api.html, /Public Shelf Story/);
  clean(api.html, '/api/pages reader');
});

test('book page: the reader who shows it (name and town), reviews and stars in JSON-LD; hidden reviews left out', { skip }, async () => {
  const { status, html } = await page(`/b/${S.pub.id}`);
  assert.equal(status, 200);
  assert.match(html, /Alice/);
  assert.match(html, /תל אביב/);
  clean(html, 'book page');
  const book = jsonld(html).find((x) => x['@type'] === 'Book');
  assert.equal(book.name, 'Public Shelf Story');
  assert.equal(book.aggregateRating.ratingCount, 1, 'only the visible review counts');
  assert.equal(book.review[0].author.name, 'Alice');
  assert.ok(!JSON.stringify(book).includes('@example.com'));
  // The private book: its page names no reader and no home.
  const priv = await page(`/b/${S.priv.id}?lang=en`);
  assert.ok(!priv.html.includes('Alice'), 'the private book\'s page does not name its owner');
  // A book nobody reported, owns or read: no page.
  assert.equal((await page(`/b/${(await h.book('Nowhere'))?.id}`)).status, 404);
  assert.equal((await page('/b/99999999')).status, 404);
});

test('shelf photos: a public home photo shows only the public books and the outline; a closed one has no page', { skip }, async () => {
  const home = await page(`/s/${S.homeShelf}?lang=en`);
  assert.equal(home.status, 200);
  assert.match(home.html, /Public Shelf Story/);
  assert.match(home.html, /<polygon points="0.1,0.1 0.2,0.1 0.2,0.9 0.1,0.9"\/>/);
  clean(home.html, 'home shelf page');
  const img = jsonld(home.html).find((x) => x['@type'] === 'ImageObject');
  assert.deepEqual(img.about.map((b) => b.name), ['Public Shelf Story']);
  assert.equal(img.author.name, 'Alice');
  assert.equal((await page(`/s/${S.closedShelf}`)).status, 404);
  const lib = await page(`/s/${S.libShelf}`);
  assert.equal(lib.status, 200);
  assert.match(lib.html, /Library Copy Book/);
  assert.match(lib.html, /Rothschild box/);
  clean(lib.html, 'library shelf page');
  assert.equal((await page('/s/99999999')).status, 404);
});

test('library, town and country pages: approved libraries only', { skip }, async () => {
  const l = await page(`/l/${S.loc.code}`);
  assert.equal(l.status, 200);
  assert.match(l.html, /Library Copy Book/);
  clean(l.html, 'library page');
  assert.equal((await page(`/l/${S.pending.code}`)).status, 404);
  const p = await page('/p/293397-tel-aviv?lang=en');
  assert.equal(p.status, 200);
  assert.match(p.html, /Rothschild box/);
  clean(p.html, 'town page');
  assert.ok(jsonld(p.html).some((x) => x['@type'] === 'ItemList'));
  assert.equal((await page('/p/294000-ramat-gan')).status, 404, 'a town without a library has no page');
  const c = await page('/c/il');
  assert.equal(c.status, 200);
  assert.match(c.html, /תל אביב/);
  assert.equal((await page('/c/zz')).status, 404);
  const places = await page('/places?lang=en');
  assert.equal(places.status, 200);
  for (const path of ['/', '/about', '/comic']) assert.equal((await page(path)).status, 200, path);
  assert.equal((await page('/no-such-page')).status, 200, 'any other page: the app shell');
});

test('sitemaps and robots.txt: public pages only', { skip }, async () => {
  const index = (await get('/sitemap.xml')).body;
  assert.match(index, /sitemaps\/pages\.xml/);
  const parts = [...index.matchAll(/sitemaps\/([\w-]+\.xml)/g)].map((m) => m[1]);
  let all = '';
  for (const p of parts) {
    const r = await get(`/sitemaps/${p}`);
    assert.equal(r.statusCode, 200, p);
    all += r.body;
  }
  assert.ok(all.includes(`/l/${S.loc.code}`));
  assert.ok(!all.includes(`/l/${S.pending.code}`), 'no library waiting for review');
  assert.ok(all.includes(`/s/${S.homeShelf}`) && !all.includes(`/s/${S.closedShelf}<`), 'only public shelf photos');
  assert.ok(all.includes(`/b/${S.pub.id}-`));
  assert.equal((await get('/sitemaps/nonsense.xml')).statusCode, 404);
  const robots = (await get('/robots.txt')).body;
  assert.match(robots, /Disallow: \/api\//);
  assert.match(robots, /Sitemap: http:\/\/test\.local\/sitemap\.xml/);
  assert.equal((await get('/api/pages?path=/admin')).statusCode, 404);
  assert.equal((await get(`/api/pages?path=/r/99999999`)).statusCode, 404);
});

test('a new review is on the book page at once (the cached page is dropped)', { skip }, async () => {
  const before = await page(`/b/${S.lib.id}?lang=en`);
  assert.ok(!before.html.includes('Fresh words here'));
  const r = await app.inject({ method: 'PUT', url: `/api/books/${S.lib.id}/review`, payload: { rating: 4, answers: { summary: 'Fresh words here' } }, cookies: bob.cookies, remoteAddress: bob.ip });
  assert.equal(r.statusCode, 200, r.body);
  const after = await page(`/b/${S.lib.id}?lang=en`);
  assert.match(after.html, /Fresh words here/);
});
