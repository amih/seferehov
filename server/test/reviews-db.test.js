// Book reviews (src/reviews.js) against a real database: "I read it", stars, a written review,
// the privacy and copy checks, points once, the reader's public page, and the admin's hide.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NO_DB } from './helpers/db.js';

const db = await freshDb();
const skip = !db && NO_DB;
let app, h, one, alice, nameless, admin, b1, b2;

before(async () => {
  if (!db) return;
  h = await import('./helpers/app.js');
  ({ one } = await import('../src/db.js'));
  app = await h.testApp((await import('../src/reviews.js')).default);
  alice = await h.reader({ name: 'Alice' });
  nameless = await h.reader({ name: null });
  admin = await h.reader({ trust: 3, name: 'Admin' });
  b1 = await h.book('The Long Walk', ['Some Author'], {
    description: 'A story of a boy who walks across the whole country to find his lost father and learns about himself on the way home again.',
  });
  b2 = await h.book('Another Book', ['Other Author']);
});
after(async () => { await app?.close(); await db?.drop(); });

const put = (who, id, body) => app.inject({ method: 'PUT', url: `/api/books/${id}/review`, cookies: who?.cookies, payload: body });

test('reviews: signed out → 401; no screen name → 422; no such book → 404', { skip }, async () => {
  assert.equal((await put(null, b1.id, { read: true })).statusCode, 401);
  assert.equal((await put(nameless, b1.id, { read: true })).json().error, 'screen_name_required');
  assert.equal((await put(alice, 999999, { read: true })).statusCode, 404);
});

test('reviews: "I read it", then stars, then words: one row, points once for the words', { skip }, async () => {
  let r = await put(alice, b1.id, { read: true });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.json().mine, { rating: null, answers: {}, hidden: false });
  r = await put(alice, b1.id, { rating: 4 });
  assert.equal(r.json().mine.rating, 4);
  r = await put(alice, b1.id, { answers: { summary: 'Loved it', liked: 'The ending', extra: 'dropped' } });
  assert.equal(r.json().mine.rating, 4, 'rating kept when only answers are sent');
  assert.deepEqual(r.json().mine.answers, { summary: 'Loved it', liked: 'The ending' });
  await put(alice, b1.id, { answers: { summary: 'Loved it, again' } });
  const pts = await one(`SELECT count(*)::int AS n, sum(points)::int AS p FROM karma_events WHERE user_id = $1 AND reason = 'book_review'`, [alice.id]);
  assert.equal(pts.n, 1, 'points for the first written review only');
  assert.ok(pts.p > 0);
});

test('reviews: bad ratings refused', { skip }, async () => {
  for (const rating of [0, 6, 2.5, 'x']) assert.equal((await put(alice, b2.id, { rating })).json().error, 'bad_rating', String(rating));
});

test('reviews: a phone number or a door code in the words is refused (private_info)', { skip }, async () => {
  const r = await put(alice, b2.id, { answers: { liked: 'call me at 054-123-4567' } });
  assert.equal(r.statusCode, 422);
  assert.equal(r.json().error, 'private_info');
  assert.ok(r.json().snippets.some((s) => s.includes('4567')));
});

test('reviews: words copied from the blurb are not a review', { skip }, async () => {
  const r = await put(alice, b1.id, { answers: { summary: 'A story of a boy who walks across the whole country to find his lost father and learns about himself' } });
  assert.equal(r.statusCode, 422);
  assert.equal(r.json().error, 'copied');
});

test('reviews: the book page lists readers with screen names, average of the stars; hidden ones are not shown', { skip }, async () => {
  const bob = await h.reader({ name: 'Bob' });
  await put(bob, b1.id, { rating: 2 });
  let r = (await app.inject({ url: `/api/books/${b1.id}/reviews`, cookies: alice.cookies })).json();
  assert.equal(r.readers, 2);
  assert.equal(r.average, 3);
  assert.equal(r.mine.rating, 4);
  assert.equal(r.reviews[0].screen_name, 'Alice', 'written reviews first');
  assert.ok(!('email' in r.reviews[0]) && !('avatar_path' in r.reviews[0]), 'no e-mail or file path in public reviews');
  // Signed out: no "mine".
  r = (await app.inject({ url: `/api/books/${b1.id}/reviews` })).json();
  assert.equal(r.mine, null);

  // The admin's list shows written reviews; hiding one takes it off the book page.
  assert.equal((await app.inject({ url: '/api/admin/reviews', cookies: alice.cookies })).statusCode, 403);
  const list = (await app.inject({ url: '/api/admin/reviews', cookies: admin.cookies })).json().reviews;
  const mine = list.find((x) => x.user_id === alice.id);
  assert.ok(mine);
  assert.equal((await app.inject({ method: 'POST', url: `/api/admin/reviews/${mine.id}`, cookies: admin.cookies, payload: { hidden: true } })).statusCode, 200);
  r = (await app.inject({ url: `/api/books/${b1.id}/reviews` })).json();
  assert.deepEqual(r.reviews.map((x) => x.screen_name), ['Bob']);
  // ... and off the reader's page.
  const page = (await app.inject({ url: `/api/readers/${alice.id}` })).json();
  assert.equal(page.reader.screen_name, 'Alice');
  assert.ok(!('email' in page.reader));
  assert.equal(page.reviews.length, 0);
});

test('reviews: a reader without a screen name has no public page; { read: false } deletes', { skip }, async () => {
  assert.equal((await app.inject({ url: `/api/readers/${nameless.id}` })).statusCode, 404);
  const bob = await h.reader({ name: 'Bobby' });
  await put(bob, b2.id, { rating: 5 });
  assert.equal((await put(bob, b2.id, { read: false })).json().mine, null);
  assert.equal(await one('SELECT 1 FROM book_reviews WHERE user_id = $1', [bob.id]), null);
});
