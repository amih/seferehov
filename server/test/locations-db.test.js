// Libraries (src/locations.js) and changes to them (src/edits.js) against a real database:
// who sees a library waiting for review, duplicates, a new reader's daily quota, the privacy
// check on public names (patterns and the model, a stand-in here), book reports and their
// points, "I was here", moves too far, and the map. Requests come from a public IP: from
// 127.0.0.1 the guard treats everyone as the admins' own network (no quotas).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { freshDb, NO_DB } from './helpers/db.js';
import { fakeModel } from './helpers/fake-model.js';

const model = await fakeModel();
const db = await freshDb({ OLLAMA_URL: model.url });
const skip = !db && NO_DB;
const IP = '203.0.113.7';
let app, h, one, many, admin, trusted, fresh, reviewer, jpeg;

before(async () => {
  if (!db) return;
  h = await import('./helpers/app.js');
  ({ one, many } = await import('../src/db.js'));
  app = await h.testApp((await import('../src/locations.js')).default, (await import('../src/edits.js')).default);
  admin = await h.reader({ trust: 3, name: 'Admin' });
  trusted = await h.reader({ trust: 1, name: 'Trusted' });
  reviewer = await h.reader({ trust: 2, name: 'Reviewer' });
  fresh = await h.reader({ trust: 0, name: 'Fresh', createdDaysAgo: 1 });
  jpeg = await sharp({ create: { width: 64, height: 96, channels: 3, background: '#a33' } }).jpeg().toBuffer();
});
after(async () => { await app?.close(); await db?.drop(); await model.close(); });

// Each reader from their own public IP (an admin's IP is never limited, nor anyone using it).
const req = (who, method, url, payload) => app.inject({ method, url, cookies: who?.cookies, payload, remoteAddress: who?.ip ?? IP });
// A multipart body (fields and files), as the phone's offline queue sends it.
function form(fields, files = {}) {
  const boundary = '----sfrtest' + Math.random().toString(16).slice(2);
  const parts = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  for (const [k, buf] of Object.entries(files)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"; filename="${k}.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`), buf, Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
const multi = (who, url, fields, files) => app.inject({ method: 'POST', url, cookies: who?.cookies, remoteAddress: who?.ip ?? IP, ...form(fields, files) });

test('new library: position required; a new reader\'s waits for review, an admin\'s is approved with points', { skip }, async () => {
  assert.equal((await req(null, 'POST', '/api/locations', { lat: 32.1, lon: 34.8 })).statusCode, 401);
  assert.equal((await req(trusted, 'POST', '/api/locations', { name: 'x' })).json().error, 'location_required');
  const r = await req(trusted, 'POST', '/api/locations', { lat: 32.1, lon: 34.8, name: 'Corner box' });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().location.status, 'pending', 'REVIEW_ALL_LOCATIONS: reviewed unless an admin made it');
  // A double tap: the first one back, not a duplicate.
  const again = await req(trusted, 'POST', '/api/locations', { lat: 32.10001, lon: 34.80001, name: 'Corner box' });
  assert.equal(again.json().location.code, r.json().location.code);
  // Another reader within 25 m: "a library is already here", unless forced.
  const dup = await req(reviewer, 'POST', '/api/locations', { lat: 32.10005, lon: 34.80005 });
  assert.equal(dup.statusCode, 409);
  assert.equal(dup.json().error, 'nearby_exists');
  assert.equal((await req(reviewer, 'POST', '/api/locations', { lat: 32.10005, lon: 34.80005, force: '1' })).statusCode, 200);

  const a = await req(admin, 'POST', '/api/locations', { lat: 32.2, lon: 34.9, name: 'Admin box', restricted: '1' });
  assert.equal(a.json().location.status, 'approved');
  const row = await one('SELECT id, restricted FROM locations WHERE code = $1', [a.json().location.code]);
  assert.equal(row.restricted, true);
  const k = await one(`SELECT points FROM karma_events WHERE user_id = $1 AND reason = 'new_location' AND ref_id = $2`, [admin.id, row.id]);
  assert.ok(k.points > 0);
});

test('new library: a phone number in the name is refused, then kept for review when the reader insists', { skip }, async () => {
  const body = { lat: 32.3, lon: 34.7, name: 'Call 052-555-1234 for the key' };
  const r = await req(trusted, 'POST', '/api/locations', body);
  assert.equal(r.statusCode, 422);
  assert.equal(r.json().error, 'private_info');
  assert.ok(r.json().snippets.includes('052-555-1234'));
  const ok = await req(trusted, 'POST', '/api/locations', { ...body, confirm_private: '1' });
  const row = await one('SELECT status, privacy_flag FROM locations WHERE code = $1', [ok.json().location.code]);
  assert.equal(row.status, 'pending');
  assert.ok(row.privacy_flag.snippets.includes('052-555-1234'));
});

test('new library: what the model flags (words, no digits) is refused too', { skip }, async () => {
  model.answer = { private: true, reason: 'gate code in words', snippets: ['two four six eight', 'not in the text'] };
  const r = await req(admin, 'POST', '/api/locations', { lat: 32.4, lon: 34.6, description: 'the gate code is two four six eight' });
  model.answer = { private: false };
  assert.equal(r.statusCode, 422);
  assert.deepEqual(r.json().snippets, ['two four six eight'], 'only snippets that are really in the text');
  assert.ok(model.calls.some((c) => c.path === '/api/generate' && c.body.prompt.includes('two four six eight')));
});

test('new library: a new reader may add 2 a day (then 429, and a suspicion signal)', { skip }, async () => {
  for (const lat of [31.12345, 31.12645]) {
    assert.equal((await req(fresh, 'POST', '/api/locations', { lat, lon: 35.01234 })).statusCode, 200);
  }
  // The third within the hour: the guard's counter refuses it (and notes the strike).
  let r = await req(fresh, 'POST', '/api/locations', { lat: 31.12945, lon: 35.01234 });
  assert.equal(r.statusCode, 429);
  assert.equal(r.json().error, 'new_reader_limit');
  assert.match(r.json().what, /library/);
  assert.ok(await one(`SELECT 1 FROM suspect_signals WHERE user_id = $1 AND signal = 'rate_limited'`, [fresh.id]));
  // Two made earlier today (after a restart, the counters are empty): the database count refuses the third.
  const other = await h.reader({ trust: 0, name: 'Fresh2', createdDaysAgo: 2 });
  await h.library({ by: other.id, status: 'pending', lat: 31.5, lon: 35.5 });
  await h.library({ by: other.id, status: 'pending', lat: 31.6, lon: 35.5 });
  r = await req(other, 'POST', '/api/locations', { lat: 31.71234, lon: 35.51234 });
  assert.equal(r.statusCode, 429);
  assert.deepEqual(r.json(), { error: 'new_reader_limit', what: 'libraries_per_day' });
  assert.ok(await one(`SELECT 1 FROM suspect_signals WHERE user_id = $1 AND signal = 'library_burst'`, [other.id]));
  // A trusted reader has no such limit.
  await h.library({ by: trusted.id, status: 'pending', lat: 31.8, lon: 35.5 });
  await h.library({ by: trusted.id, status: 'pending', lat: 31.9, lon: 35.5 });
  assert.equal((await req(trusted, 'POST', '/api/locations', { lat: 31.95, lon: 35.5 })).statusCode, 200);
});

test('library page: a library waiting for review is seen only by its maker and reviewers', { skip }, async () => {
  const mine = await h.library({ by: trusted.id, status: 'pending', lat: 30.5, lon: 34.9 });
  assert.equal((await req(null, 'GET', `/api/locations/${mine.code}`)).statusCode, 404);
  assert.equal((await req(fresh, 'GET', `/api/locations/${mine.code}`)).statusCode, 404);
  assert.equal((await req(trusted, 'GET', `/api/locations/${mine.code.toLowerCase()}`)).statusCode, 200, 'codes are not case-sensitive');
  assert.equal((await req(reviewer, 'GET', `/api/locations/${mine.code}`)).statusCode, 200);
  // A library merged into another one: its page says where.
  const into = await h.library({ lat: 30.6, lon: 34.9 });
  const merged = await h.library({ lat: 30.6001, lon: 34.9 });
  await one('UPDATE locations SET merged_into = $2 WHERE id = $1', [merged.id, into.id]);
  const r = await req(null, 'GET', `/api/locations/${merged.code}`);
  assert.equal(r.statusCode, 404);
  assert.deepEqual(r.json(), { error: 'merged', code: into.code });
});

test('book reports: trusted on the spot → approved with points; far away → review; three books → shelf bonus', { skip }, async () => {
  const loc = await h.library({ lat: 32.5, lon: 34.5 });
  const here = { lat: 32.5001, lon: 34.5001 };
  const b = await h.book('Shelf one', ['A']);
  let r = await req(trusted, 'POST', `/api/locations/${loc.code}/sightings`, { book_id: b.id, kind: 'seen', ...here });
  assert.equal(r.json().sighting.status, 'approved');
  assert.equal(r.json().sighting.points, 10, 'the points it earned, for the thank-you (SFR-GW-05)');
  r = await req(trusted, 'POST', `/api/locations/${loc.code}/sightings`, { title: 'Shelf two', author: 'B, C', ...here });
  assert.equal(r.json().sighting.status, 'approved');
  assert.deepEqual(r.json().book.authors, ['B', 'C']);
  r = await req(trusted, 'POST', `/api/locations/${loc.code}/sightings`, { title: 'Shelf three', kind: 'nonsense', ...here });
  assert.equal(r.json().sighting.status, 'approved');
  assert.equal(r.json().sighting.points, 10 + 150, 'the third book: the shelf bonus too');
  const s = await one('SELECT kind FROM sightings WHERE id = $1', [r.json().sighting.id]);
  assert.equal(s.kind, 'seen', 'an unknown kind is "seen"');
  const shelf = await many(`SELECT points FROM karma_events WHERE user_id = $1 AND reason = 'shelf' AND ref_id = $2`, [trusted.id, loc.id]);
  assert.equal(shelf.length, 1);
  // The same report again within a day: no points again.
  const before = (await one('SELECT count(*)::int AS n FROM karma_events WHERE user_id = $1', [trusted.id])).n;
  await req(trusted, 'POST', `/api/locations/${loc.code}/sightings`, { book_id: b.id, kind: 'seen', ...here });
  assert.equal((await one('SELECT count(*)::int AS n FROM karma_events WHERE user_id = $1', [trusted.id])).n, before);
  // Without a position, or from 1 km away: waits for review.
  r = await req(trusted, 'POST', `/api/locations/${loc.code}/sightings`, { book_id: b.id, kind: 'taken' });
  assert.equal(r.json().sighting.status, 'pending');
  assert.equal(r.json().sighting.points, 0, 'waiting for review: nothing yet');
  r = await req(trusted, 'POST', `/api/locations/${loc.code}/sightings`, { book_id: b.id, kind: 'taken', lat: 32.51, lon: 34.5 });
  assert.equal(r.json().sighting.status, 'pending');
  // No book: 404.
  assert.equal((await req(trusted, 'POST', `/api/locations/${loc.code}/sightings`, { book_id: 999999 })).statusCode, 404);
  assert.equal((await req(trusted, 'POST', `/api/locations/${loc.code}/sightings`, {})).json().error, 'book_not_found');

  // The library page lists the books on the shelf and who reported them (screen name, never e-mail).
  const page = (await req(null, 'GET', `/api/locations/${loc.code}`)).json();
  assert.deepEqual(page.books.map((x) => x.title).sort(), ['Shelf one', 'Shelf three', 'Shelf two']);
  assert.ok(page.activity.every((a) => a.who === 'Trusted' && !JSON.stringify(a).includes('@')));
  assert.equal(page.my_pending, 0);
  const mine = (await req(trusted, 'GET', `/api/locations/${loc.code}`)).json();
  assert.equal(mine.my_pending, 2);

  // One book there: its pictures, and whether it is still on the shelf.
  const one1 = (await req(null, 'GET', `/api/locations/${loc.code}/books/${b.id}`)).json();
  assert.equal(one1.book.title, 'Shelf one');
  assert.equal(one1.here.present, true);
  assert.equal((await req(null, 'GET', `/api/locations/${loc.code}/books/999999`)).statusCode, 404);
});

test('a cover photographed at the shelf: needs a picture; reported as seen with it', { skip }, async () => {
  const loc = await h.library({ lat: 32.6, lon: 34.4 });
  const b = await h.book('Needs a cover', ['D']);
  assert.equal((await multi(trusted, `/api/locations/${loc.code}/books/${b.id}/photos`, { lat: 32.6, lon: 34.4 })).json().error, 'no_media');
  const r = await multi(trusted, `/api/locations/${loc.code}/books/${b.id}/photos`, { lat: '32.6', lon: '34.4' }, { photo: jpeg, back: jpeg });
  assert.equal(r.statusCode, 200, r.body);
  const s = await one('SELECT status, photo_id, back_photo_id FROM sightings WHERE id = $1', [r.json().sighting.id]);
  assert.equal(s.status, 'approved');
  assert.equal(r.json().sighting.points, 10 + 30 + 40, 'the book seen, its first front and its first back');
  assert.ok(s.photo_id && s.back_photo_id);
  const page = (await req(null, 'GET', `/api/locations/${loc.code}/books/${b.id}`)).json();
  assert.deepEqual(page.photos.map((p) => p.kind).sort(), ['back', 'cover']);
  assert.equal((await multi(trusted, `/api/locations/${loc.code}/books/999999/photos`, {}, { photo: jpeg })).statusCode, 404);
});

test('library page pictures (SFR-LP-01/02): front and back flags apart; reader photo, catalogue cover, spine', { skip }, async () => {
  const loc = await h.library({ lat: 32.65, lon: 34.35 });
  const here = { lat: 32.65, lon: 34.35 };
  const catalogue = await h.book('Catalogue cover only', ['E']);
  await one(`UPDATE books SET cover_url = 'https://covers.example/1.jpg' WHERE id = $1 RETURNING id`, [catalogue.id]);
  const spineOnly = await h.book('Spine only', ['F']);
  const badCut = await h.book('Bad cut-out', ['G']);
  const photographed = await h.book('Reader photo', ['H']);
  for (const b of [catalogue, spineOnly, badCut]) await req(trusted, 'POST', `/api/locations/${loc.code}/sightings`, { book_id: b.id, kind: 'seen', ...here });
  // Spines read off a shelf photo: one good cut-out, one more than a quarter blank (not shown).
  const scan = await one(`INSERT INTO scans(user_id, location_id, status, source, media) VALUES ($1, $2, 'confirmed', 'photo', '[]') RETURNING id`, [trusted.id, loc.id]);
  for (const [b, path, shape] of [[spineOnly, 't/spine1.webp', null], [badCut, 't/spine2.webp', { ratio: 8, blank: 0.5 }]]) {
    const s = await one(`SELECT id FROM sightings WHERE book_id = $1 AND location_id = $2`, [b.id, loc.id]);
    await one(`INSERT INTO scan_items(scan_id, title, via, book_id, decision, sighting_id, crop_path, crop_shape)
               VALUES ($1, $2, 'vision', $3, 'approved', $4, $5, $6) RETURNING id`, [scan.id, b.title, b.id, s.id, path, shape]);
  }
  await multi(trusted, `/api/locations/${loc.code}/books/${photographed.id}/photos`, { lat: '32.65', lon: '34.35' }, { photo: jpeg });

  const page = (await req(null, 'GET', `/api/locations/${loc.code}`)).json();
  const by = Object.fromEntries(page.books.map((b) => [b.title, b]));
  assert.equal(by['Catalogue cover only'].img, 'https://covers.example/1.jpg');
  assert.equal(by['Catalogue cover only'].lacks_front, false, 'a catalogue cover is a front cover: no "missing covers"');
  assert.equal(by['Catalogue cover only'].lacks_back, true, 'catalogues have no back cover');
  assert.equal(by['Spine only'].img, null);
  assert.equal(by['Spine only'].spine, '/uploads/t/spine1.webp');
  assert.equal(by['Spine only'].lacks_front, true);
  assert.equal(by['Bad cut-out'].spine, null, 'a poor cut-out is not shown');
  assert.match(by['Reader photo'].img, /^\/uploads\//, "the reader's own front photo");
  assert.equal(by['Reader photo'].lacks_front, false);
  assert.ok(page.books.every((b) => !('needs_covers' in b) && !('photo_thumb' in b) && !('spine_path' in b)));
  assert.deepEqual(page.cover_points, { front: 30, back: 40 });
});

test('"I was here": only on the spot; points once a day', { skip }, async () => {
  const loc = await h.library({ lat: 32.7, lon: 34.3 });
  assert.equal((await req(trusted, 'POST', `/api/locations/${loc.code}/check`, { state: 'ok' })).json().error, 'too_far');
  assert.equal((await req(trusted, 'POST', `/api/locations/${loc.code}/check`, { lat: 32.71, lon: 34.3 })).statusCode, 422);
  const pts = [];
  for (let i = 0; i < 2; i++) {
    const r = await req(trusted, 'POST', `/api/locations/${loc.code}/check`, { lat: 32.7, lon: 34.3, state: 'messy' });
    assert.equal(r.statusCode, 200);
    pts.push(r.json().points);
  }
  assert.deepEqual(pts, [50, 0], 'points once a day, and the answer says so');
  const checks = await many('SELECT state FROM location_checks WHERE location_id = $1', [loc.id]);
  assert.deepEqual(checks.map((c) => c.state), ['messy', 'messy']);
  const given = await many(`SELECT 1 FROM karma_events WHERE user_id = $1 AND reason = 'check' AND ref_id = $2`, [trusted.id, loc.id]);
  assert.equal(given.length, 1);
  assert.equal((await req(null, 'GET', `/api/locations/${loc.code}`)).json().location.last_check.state, 'messy');
});

test('the map: a bounding box is required; others\' libraries waiting for review are not on it; zoomed out: bubbles', { skip }, async () => {
  assert.equal((await req(null, 'GET', '/api/locations?bbox=1,2,3')).statusCode, 400);
  const pend = await h.library({ by: fresh.id, status: 'pending', lat: 29.5, lon: 34.95 });
  const appr = await h.library({ lat: 29.51, lon: 34.95 });
  const box = 'bbox=34.9,29.4,35.0,29.6&zoom=15';
  const anon = (await req(null, 'GET', `/api/locations?${box}`)).json().locations.map((l) => l.code);
  assert.ok(anon.includes(appr.code) && !anon.includes(pend.code));
  const own = (await req(fresh, 'GET', `/api/locations?${box}`)).json().locations.map((l) => l.code);
  assert.ok(own.includes(pend.code), 'the maker sees their own');
  const far = (await req(null, 'GET', '/api/locations?bbox=34.9,29.4,35.0,29.6&zoom=5&px=800')).json();
  assert.ok(Array.isArray(far.clusters) && far.clusters.reduce((a, c) => a + c.n, 0) >= 1);
});

test('stats, leaderboard, help wanted, nearest libraries', { skip }, async () => {
  const stats = (await req(null, 'GET', '/api/stats')).json();
  assert.ok(stats.locations >= 1 && stats.books >= 1);
  const lb = (await req(null, 'GET', '/api/leaderboard?days=7')).json();
  assert.equal(lb.days, 7);
  assert.ok(lb.leaders.length >= 1);
  assert.ok(lb.leaders.every((l) => !('email' in l) && !('avatar_path' in l)));
  const need = (await req(null, 'GET', '/api/libraries/need-help?lat=32&lon=34.8')).json();
  assert.ok(Array.isArray(need.libraries) && need.points.front > 0);
  assert.equal((await req(null, 'GET', '/api/locations/near')).statusCode, 400);
  const near = (await req(null, 'GET', '/api/locations/near?lat=32.5&lon=34.5')).json();
  assert.ok(Array.isArray(near.libraries));
});

// ---- changes to a library (edits.js)

test('edits: a new reader\'s change waits; an admin\'s is applied at once', { skip }, async () => {
  const loc = await h.library({ lat: 33.0, lon: 35.0, name: 'Old name' });
  assert.equal((await req(trusted, 'POST', `/api/locations/${loc.code}/edits`, { name: 'Old name' })).json().error, 'no_changes');
  let r = await req(trusted, 'POST', `/api/locations/${loc.code}/edits`, { name: 'New name', note: 'it was renamed' });
  assert.equal(r.json().edit.status, 'pending');
  assert.equal((await one('SELECT name FROM locations WHERE id = $1', [loc.id])).name, 'Old name');
  const mine = (await req(trusted, 'GET', `/api/locations/${loc.code}/edits`)).json().mine;
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0].changes, { name: 'New name' });

  await one('UPDATE locations SET name_auto = true WHERE id = $1', [loc.id]);
  r = await req(admin, 'POST', `/api/locations/${loc.code}/edits`, { name: 'Admin name', description: 'By the door', restricted: '1', lat: 33.0002, lon: 35.0 });
  assert.equal(r.json().edit.status, 'approved');
  const row = await one('SELECT name, name_auto, description, restricted, ST_Y(geom::geometry) AS lat FROM locations WHERE id = $1', [loc.id]);
  assert.deepEqual({ ...row, lat: Math.round(row.lat * 1e4) / 1e4 }, { name: 'Admin name', name_auto: false, description: 'By the door', restricted: true, lat: 33.0002 });
  assert.ok(await one(`SELECT 1 FROM audit_log WHERE action = 'location_edit' AND ref_id = $1`, [loc.id]));
});

test('edits: a move over 2 km is refused; a door code is refused, then kept for review when insisted', { skip }, async () => {
  const loc = await h.library({ lat: 33.1, lon: 35.1, name: 'Box' });
  const far = await req(admin, 'POST', `/api/locations/${loc.code}/edits`, { lat: 33.2, lon: 35.1 });
  assert.equal(far.statusCode, 422);
  assert.equal(far.json().error, 'too_far');
  assert.ok(far.json().distance > 2000);
  const body = { description: 'Door code 4821#' };
  const r = await req(admin, 'POST', `/api/locations/${loc.code}/edits`, body);
  assert.equal(r.json().error, 'private_info');
  const ok = await req(admin, 'POST', `/api/locations/${loc.code}/edits`, { ...body, confirm_private: '1' });
  assert.equal(ok.json().edit.status, 'pending', 'even an admin\'s flagged change waits for review');
  const e = await one('SELECT privacy_flag FROM location_edits WHERE id = $1', [ok.json().edit.id]);
  assert.ok(e.privacy_flag.snippets.length > 0);
  assert.equal((await one('SELECT description FROM locations WHERE id = $1', [loc.id])).description, null);
});

test('edits: "it\'s gone" by an admin removes the library; nobody can change a removed or hidden one', { skip }, async () => {
  const loc = await h.library({ lat: 33.3, lon: 35.3 });
  assert.equal((await req(admin, 'POST', `/api/locations/${loc.code}/edits`, { removed: '1' })).json().edit.status, 'approved');
  assert.equal((await one('SELECT status FROM locations WHERE id = $1', [loc.id])).status, 'removed');
  assert.equal((await req(admin, 'POST', `/api/locations/${loc.code}/edits`, { name: 'x' })).statusCode, 404);
  const hidden = await h.library({ by: admin.id, status: 'pending', lat: 33.4, lon: 35.4 });
  assert.equal((await req(trusted, 'POST', `/api/locations/${hidden.code}/edits`, { name: 'x' })).statusCode, 404);
  assert.equal((await req(trusted, 'GET', `/api/locations/${hidden.code}/edits`)).statusCode, 404);
});
