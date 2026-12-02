// Abuse handling against a real database: the guard on every request (src/guard.js: blocks,
// write limits, strikes that block an IP, the read guard for library pages), suspicion
// signals and the automatic block (src/suspect.js), the admin's tools (src/abuse.js: block,
// remove and block, bring back, clear and trust, trust levels) and the inviter's points
// (src/moderation.js). No e-mail leaves: without SMTP every e-mail is only logged (mail_log).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NO_DB } from './helpers/db.js';

const db = await freshDb();
const skip = !db && NO_DB;
let app, h, G, S, M, one, many, q, owner, admin2, book;

before(async () => {
  if (!db) return;
  h = await import('./helpers/app.js');
  ({ one, many, q } = await import('../src/db.js'));
  G = await import('../src/guard.js');
  S = await import('../src/suspect.js');
  M = await import('../src/moderation.js');
  app = await h.testApp((await import('../src/abuse.js')).default, (await import('../src/reviews.js')).default,
    (await import('../src/locations.js')).default);
  owner = await h.reader({ trust: 3, name: 'Owner', email: 'admin@example.com' }); // user 1
  admin2 = await h.reader({ trust: 3, name: 'Second admin' });
  book = await h.book('Guarded Book', ['Author']);
});
after(async () => { await app?.close(); await db?.drop(); });

const req = (who, method, url, payload, extra = {}) => app.inject({ method, url, payload, cookies: who?.cookies, remoteAddress: extra.ip ?? who?.ip ?? '198.51.100.200', headers: extra.headers });
const review = (who, extra) => req(who, 'PUT', `/api/books/${book.id}/review`, { rating: 3 }, extra);
const admin = (method, url, payload) => req(owner, method, url, payload, { ip: '10.0.0.1' });

test('blocks: a blocked reader cannot write; the owner and admins are never blocked; an admin lifts it', { skip }, async () => {
  const r = await h.reader({ trust: 1 });
  assert.equal((await review(r)).statusCode, 200);
  assert.equal(await G.blockUser(owner.id, { reason: 'test' }), null, 'never user 1');
  assert.equal(await G.blockUser(admin2.id, { reason: 'test' }), null, 'never an admin');
  assert.equal(await G.blockIp('10.1.2.3', { reason: 'test' }), null, 'never a private (admin) network');
  const b = await G.blockUser(r.id, { reason: 'test', by: owner.id });
  assert.ok(b);
  assert.equal(await G.isUserBlocked(r.id), true);
  const refused = await review(r);
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.json().error, 'blocked');
  assert.equal((await req(r, 'GET', `/api/books/${book.id}/reviews`)).statusCode, 200, 'reading is still allowed');
  // The admin's list, then lift.
  const list = (await admin('GET', '/api/admin/blocks')).json();
  const row = list.blocks.find((x) => x.id === b.id);
  assert.equal(row.active, true);
  assert.ok(list.limits.LIMITS.library);
  assert.equal((await req(r, 'GET', '/api/admin/blocks')).statusCode, 403);
  assert.equal((await admin('POST', `/api/admin/blocks/${b.id}/lift`)).json().ok, true);
  assert.equal((await admin('POST', `/api/admin/blocks/${b.id}/lift`)).statusCode, 404, 'already lifted');
  assert.equal((await review(r)).statusCode, 200);
  assert.ok(await one(`SELECT 1 FROM audit_log WHERE action = 'lift_block' AND ref_id = $1`, [r.id]));
});

test('write limits: a new reader past the hourly limit gets 429; five strikes block the IP', { skip }, async () => {
  const fresh = await h.reader({ trust: 0, createdDaysAgo: 1 });
  const ip = '198.51.100.77';
  const [perHour] = G.LIMITS.review.fresh;
  for (let i = 0; i < perHour; i++) assert.equal((await review(fresh, { ip })).statusCode, 200, `review ${i + 1}`);
  for (let i = 0; i < G.STRIKES_TO_BLOCK; i++) {
    const r = await review(fresh, { ip });
    assert.equal(r.statusCode, 429);
    assert.equal(r.json().error, 'new_reader_limit');
    assert.equal(r.headers['retry-after'], String(6 * 3600));
  }
  const ban = await one(`SELECT reason FROM blocks WHERE kind = 'ip' AND value = $1`, [ip]);
  assert.equal(ban.reason, 'write limits');
  assert.equal((await review(await h.reader({ trust: 1 }), { ip })).json().error, 'blocked', 'anyone from that IP');
  const sig = await one(`SELECT points FROM suspect_signals WHERE user_id = $1 AND signal = 'rate_limited'`, [fresh.id]);
  assert.ok(sig, 'the strikes are a suspicion signal');
  // Admins are never limited, nor anyone from an admin's IP.
  for (let i = 0; i < perHour + 2; i++) assert.equal((await review(admin2, { ip: '198.51.100.78' })).statusCode, 200);
  assert.equal((await review(fresh, { ip: '198.51.100.78' })).statusCode, 200, 'the admin\'s network: no limits');
});

test('the read guard: scripts asking for library pages are slowed down; signed-in readers are not', { skip }, async () => {
  const loc = await h.library({ lat: 31.5, lon: 34.6 });
  const ua = { 'user-agent': 'python-requests/2.31', 'accept-language': 'en' };
  const codes = [];
  for (let i = 0; i < G.FP_PER_MIN + 2; i++) codes.push((await req(null, 'GET', `/api/locations/${loc.code}`, undefined, { ip: `192.0.2.${i + 1}`, headers: ua })).statusCode);
  assert.deepEqual(codes.slice(0, G.FP_PER_MIN), Array(G.FP_PER_MIN).fill(200));
  assert.equal(codes.at(-1), 429);
  const r = await h.reader({ trust: 1 });
  assert.equal((await req(r, 'GET', `/api/locations/${loc.code}`, undefined, { headers: ua })).statusCode, 200);
});

test('suspicion: impossible travel blocks a new reader, hides their content, and tells the admins', { skip }, async () => {
  const sus = await h.reader({ trust: 0, name: 'Teleporter', createdDaysAgo: 2 });
  const u = await one('SELECT * FROM users WHERE id = $1', [sus.id]);
  const loc = await h.library({ by: sus.id, lat: 32.01234, lon: 34.81234 });
  await q(`INSERT INTO sightings(book_id, location_id, user_id, kind, status) VALUES ($1, $2, $3, 'seen', 'approved')`, [book.id, loc.id, sus.id]);
  await q(`INSERT INTO book_reviews(user_id, book_id, rating) VALUES ($1, $2, 5)`, [sus.id, book.id]);
  await S.notePosition(u, { lat: 32.01234, lon: 34.81234 }, 'library');
  await S.notePosition(u, { lat: 29.55777, lon: 34.95111 }, 'report'); // Eilat, seconds later
  const { score, reasons } = await S.scoreOf(sus.id);
  assert.ok(score >= S.BLOCK_AT);
  assert.equal(reasons[0].signal, 'travel');
  assert.equal(await G.isUserBlocked(sus.id), true);
  assert.equal((await one('SELECT status FROM locations WHERE id = $1', [loc.id])).status, 'pending', 'back to review, not deleted');
  assert.equal((await one('SELECT hidden FROM book_reviews WHERE user_id = $1', [sus.id])).hidden, true);
  const mail = await one(`SELECT to_addr, subject, ok FROM mail_log WHERE kind = 'suspect_blocked'`);
  assert.equal(mail.to_addr, 'admin@example.com');
  assert.match(mail.subject, /Teleporter/);
  // The admin sees why, then clears and trusts: the block goes, the content comes back.
  const sig = (await admin('GET', `/api/admin/readers/${sus.id}/signals`)).json();
  assert.ok(sig.signals.some((s) => s.signal === 'travel'));
  assert.ok(sig.score >= S.BLOCK_AT);
  const cleared = (await admin('POST', `/api/admin/readers/${sus.id}/clear`)).json();
  assert.ok(cleared.restored >= 3);
  assert.equal(await G.isUserBlocked(sus.id), false);
  assert.equal((await one('SELECT status FROM locations WHERE id = $1', [loc.id])).status, 'approved');
  assert.equal((await one('SELECT hidden FROM book_reviews WHERE user_id = $1', [sus.id])).hidden, false);
  const after = await one('SELECT trust_level, cleared_at FROM users WHERE id = $1', [sus.id]);
  assert.equal(after.trust_level, 1);
  assert.ok(after.cleared_at);
  // Cleared: no more signals.
  assert.equal(await S.addSignal(sus.id, 'travel', 'again'), null);
});

test('suspicion: signals count once per key and only for watched readers', { skip }, async () => {
  const u = await h.reader({ trust: 0, createdDaysAgo: 1, email: 'someone@mailinator.com' });
  await S.noteSignup(u.id, { ip: '203.0.113.50', ua: 'Mozilla/5.0 (X11; Linux)' });
  assert.ok(await one(`SELECT 1 FROM suspect_signals WHERE user_id = $1 AND signal = 'disposable_email'`, [u.id]));
  assert.equal(await S.addSignal(u.id, 'round_coords', 'k1'), 40);
  assert.equal(await S.addSignal(u.id, 'round_coords', 'k1'), null, 'the same key again: nothing');
  assert.equal(await S.addSignal(u.id, 'no_such_signal', 'k'), null);
  assert.equal(await S.addSignal(owner.id, 'travel', 'k'), null, 'never user 1');
  const trusted = await h.reader({ trust: 1 });
  assert.equal(await S.addSignal(trusted.id, 'travel', 'k'), null, 'never a trusted reader');
  // Three scans in which nothing was read, in a week.
  for (let i = 0; i < 3; i++) await q(`INSERT INTO scans(user_id, status, source, media) VALUES ($1, 'done', 'photo', '[]')`, [u.id]);
  await S.noteEmptyScan(u.id);
  assert.ok(await one(`SELECT 1 FROM suspect_signals WHERE user_id = $1 AND signal = 'empty_scans'`, [u.id]));
  // Three sign-ups from one network within the hour.
  const ids = [];
  for (let i = 0; i < 3; i++) {
    const x = await h.reader({ trust: 0, createdDaysAgo: 0 });
    await q('UPDATE users SET signup_ip = $2, created_at = now() WHERE id = $1', [x.id, `100.64.9.${i + 1}`]);
    ids.push(x.id);
  }
  await S.noteSignup(ids[2], { ip: '100.64.9.3', ua: null });
  assert.equal((await one(`SELECT count(DISTINCT user_id)::int AS n FROM suspect_signals WHERE signal = 'signup_burst' AND user_id = ANY($1)`, [ids])).n, 3);
});

test('suspicion: a new library far from the reader\'s IP, the same coordinates twice, the same photo twice', { skip }, async () => {
  const u = await h.reader({ trust: 0, createdDaysAgo: 3 });
  const row = await one('SELECT * FROM users WHERE id = $1', [u.id]);
  const photo = await one(`INSERT INTO photos(user_id, kind, path, thumb_path, sha256) VALUES ($1, 'location', 'p/1.webp', 'p/1_t.webp', 'abc123') RETURNING id, sha256`, [u.id]);
  const first = await h.library({ by: u.id, lat: 32.55555, lon: 34.95555 });
  const other = await h.library({ by: owner.id, lat: 31.1, lon: 34.1 });
  await q('UPDATE locations SET photo_id = $2 WHERE id = $1', [other.id, photo.id]);
  const photo2 = await one(`INSERT INTO photos(user_id, kind, path, thumb_path, sha256) VALUES ($1, 'location', 'p/2.webp', 'p/2_t.webp', 'abc123') RETURNING id, sha256`, [u.id]);
  const second = await h.library({ by: u.id, lat: 32.55555, lon: 34.95555 });
  await S.noteNewLibrary(row, { id: second.id, pos: { lat: 32.55555, lon: 34.95555 }, photo: photo2, ipGeo: { lat: 52.52, lon: 13.4, cc: 'DE' } });
  const got = (await many('SELECT signal FROM suspect_signals WHERE user_id = $1', [u.id])).map((r) => r.signal).sort();
  assert.deepEqual(got, ['far_from_ip', 'photo_reuse', 'round_coords']);
  assert.ok(first);
});

test('admin: block, remove and block (rejected, dismissed, hidden), bring back; never the owner', { skip }, async () => {
  const bad = await h.reader({ trust: 1, name: 'Vandal' });
  const loc = await h.library({ by: bad.id, lat: 30.1, lon: 34.1 });
  const pend = await h.library({ by: bad.id, status: 'pending', lat: 30.2, lon: 34.1 });
  await q(`INSERT INTO sightings(book_id, location_id, user_id, kind, status) VALUES ($1, $2, $3, 'seen', 'approved')`, [book.id, loc.id, bad.id]);
  await q(`INSERT INTO location_edits(location_id, user_id, changes, status) VALUES ($1, $2, '{"name": "spam"}', 'pending')`, [loc.id, bad.id]);
  const sc = (await one(`INSERT INTO scans(user_id, location_id, status, source, media) VALUES ($1, $2, 'done', 'photo', '[]') RETURNING id`, [bad.id, loc.id])).id;
  await q(`INSERT INTO book_reviews(user_id, book_id, rating, answers) VALUES ($1, $2, 1, '{"summary": "spam spam"}')`, [bad.id, book.id]);

  assert.equal((await admin('POST', `/api/admin/readers/${owner.id}/block`)).json().error, 'never_owner');
  assert.equal((await admin('POST', `/api/admin/readers/${owner.id}/remove`)).json().error, 'never_owner');
  assert.equal((await admin('POST', `/api/admin/readers/${admin2.id}/block`)).json().error, 'cannot_block');
  assert.equal((await admin('POST', `/api/admin/readers/${admin2.id}/remove`)).json().error, 'cannot_block');
  const removed = (await admin('POST', `/api/admin/readers/${bad.id}/remove`)).json().removed;
  assert.deepEqual(removed, { locations: 2, sightings: 1, edits: 1, scans: 1, reviews: 1 });
  assert.equal((await one('SELECT status FROM locations WHERE id = $1', [loc.id])).status, 'rejected');
  assert.equal((await one('SELECT status FROM scans WHERE id = $1', [sc])).status, 'dismissed');
  assert.equal((await review(bad)).json().error, 'blocked');
  const restored = (await admin('POST', `/api/admin/readers/${bad.id}/restore`)).json().restored;
  assert.equal(restored, 6);
  assert.equal((await one('SELECT status FROM locations WHERE id = $1', [loc.id])).status, 'approved');
  assert.equal((await one('SELECT status FROM locations WHERE id = $1', [pend.id])).status, 'pending');
  assert.equal((await one('SELECT status FROM scans WHERE id = $1', [sc])).status, 'done');
  assert.equal((await admin('POST', `/api/admin/readers/${bad.id}/restore`)).json().restored, 0, 'once only');
  // Block alone: content stays.
  const b2 = await h.reader({ trust: 1 });
  assert.equal((await admin('POST', `/api/admin/readers/${b2.id}/block`)).json().ok, true);
  assert.equal((await review(b2)).statusCode, 403);
});

test('admin: trust levels (never the owner, never to admin), auto-trust numbers, the e-mail log', { skip }, async () => {
  const r = await h.reader({ trust: 0, createdDaysAgo: 10 });
  const set = (id, level) => admin('POST', `/api/admin/readers/${id}/trust`, { level });
  assert.equal((await set(owner.id, 1)).json().error, 'never_owner');
  assert.equal((await set(r.id, 3)).json().error, 'bad_level');
  assert.equal((await set(admin2.id, 1)).json().error, 'admin_from_email');
  assert.equal((await set(99999999, 1)).statusCode, 404);
  const auto = (await admin('GET', `/api/admin/readers/${r.id}/auto-trust`)).json();
  assert.equal(auto.ok, false);
  assert.ok(auto.why.some((w) => /approved/.test(w)));
  assert.deepEqual((await set(r.id, 2)).json(), { ok: true, from: 0, to: 2 });
  assert.equal((await one('SELECT trust_level FROM users WHERE id = $1', [r.id])).trust_level, 2);
  assert.deepEqual((await admin('GET', `/api/admin/readers/${r.id}/auto-trust`)).json().why, ['not a new reader']);
  const mails = (await admin('GET', '/api/admin/mail-log?kind=suspect_blocked')).json();
  assert.ok(mails.mails.every((m) => m.kind === 'suspect_blocked'));
  assert.ok(mails.kinds.some((k) => k.kind === 'suspect_blocked'));
});

test('automatic trust: 20 approved reports, a week, nothing wrong → trusted, the admins told', { skip }, async () => {
  const { autoTrust, autoTrustAll } = await import('../src/trust.js');
  const r = await h.reader({ trust: 0, name: 'Steady', createdDaysAgo: 8 });
  const loc = await h.library({ lat: 30.9, lon: 34.9 });
  for (let i = 0; i < 19; i++) await q(`INSERT INTO sightings(book_id, location_id, user_id, kind, status) VALUES ($1, $2, $3, 'seen', 'approved')`, [book.id, loc.id, r.id]);
  assert.equal(await autoTrust(r.id), false);
  await q(`INSERT INTO my_books(user_id, book_id) VALUES ($1, $2)`, [r.id, book.id]);
  assert.ok(await autoTrustAll() >= 1);
  assert.equal((await one('SELECT trust_level FROM users WHERE id = $1', [r.id])).trust_level, 1);
  assert.ok(await one(`SELECT 1 FROM mail_log WHERE kind = 'auto_trust' AND user_id = $1`, [r.id]));
});

test('invites: the inviter gets points once, at the new reader\'s first points', { skip }, async () => {
  const inviter = await h.reader({ trust: 1 });
  const invited = await h.reader({ trust: 0 });
  await q('UPDATE users SET invited_by = $2 WHERE id = $1', [invited.id, inviter.id]);
  const dbq = { query: q };
  await M.award(dbq, { userId: invited.id, points: 10, reason: 'sighting_seen', refType: 'sighting', refId: 1 });
  await M.award(dbq, { userId: invited.id, points: 10, reason: 'sighting_seen', refType: 'sighting', refId: 2 });
  const got = await many(`SELECT points FROM karma_events WHERE user_id = $1 AND reason = 'invite'`, [inviter.id]);
  assert.equal(got.length, 1);
  // The day's cap, and admins' points divided.
  const busy = await h.reader({ trust: 1 });
  await M.award(dbq, { userId: busy.id, points: 990, reason: 'x', refType: 'user', refId: 1 });
  await M.award(dbq, { userId: busy.id, points: 50, reason: 'x', refType: 'user', refId: 1 });
  assert.equal((await one('SELECT sum(points)::int AS p FROM karma_events WHERE user_id = $1', [busy.id])).p, 1000);
  await M.award(dbq, { userId: admin2.id, points: 50, reason: 'x', refType: 'user', refId: 1 });
  assert.equal((await one(`SELECT points FROM karma_events WHERE user_id = $1 AND reason = 'x'`, [admin2.id])).points, 5);
  await M.award(dbq, { userId: null, points: 5, reason: 'x' }); // nobody: nothing
});
