// The reader's approval queue (src/approvals.js) against a real database: books already on
// the shelf confirmed without the reader (autoConfirmKnown, with near readings matched by
// shelfMatch), sure books approved (autoApproveSure), what a visit's photos said (shelfCheck),
// misreads set aside, duplicates merged, and the queue's routes: approve, decline, undo,
// a scanned barcode, the counts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NO_DB } from './helpers/db.js';

const db = await freshDb({ AUTO_APPROVE_AT: '80', HELP_AFTER_DAYS: '3' });
const skip = !db && NO_DB;
let app, h, A, one, many, q, owner, reader, other, reviewer, loc, hobbit, dune, emma;

before(async () => {
  if (!db) return;
  h = await import('./helpers/app.js');
  ({ one, many, q } = await import('../src/db.js'));
  A = await import('../src/approvals.js');
  app = await h.testApp(A.default);
  owner = await h.reader({ trust: 3, name: 'Owner' }); // user 1
  reader = await h.reader({ trust: 1, name: 'Shelf reader' });
  other = await h.reader({ trust: 1, name: 'Other' });
  reviewer = await h.reader({ trust: 2, name: 'Reviewer' });
  loc = await h.library({ lat: 32.1, lon: 34.8 });
  hobbit = await h.book('The Hobbit', ['J. R. R. Tolkien']);
  dune = await h.book('Dune', ['Frank Herbert']);
  emma = await h.book('Emma', ['Jane Austen']);
  // On the shelf already (reported a week ago by someone else).
  for (const b of [hobbit, dune]) {
    await q(`INSERT INTO sightings(book_id, location_id, user_id, kind, status, created_at) VALUES ($1, $2, $3, 'seen', 'approved', now() - interval '7 days')`, [b.id, loc.id, other.id]);
  }
});
after(async () => { await app?.close(); await db?.drop(); });

const scan = async (fields = {}) => one(
  `INSERT INTO scans(user_id, location_id, kind, status, source, media, started_at, finished_at, distance_m)
   VALUES ($1, $2, $3, $4, $5, $6, now(), now(), $7) RETURNING *`,
  [fields.user ?? reader.id, 'location' in fields ? fields.location : loc.id, fields.kind ?? 'seen', fields.status ?? 'done', fields.source ?? 'photo',
    JSON.stringify(fields.media ?? [{ type: 'image', path: '0.img' }]), 'distance' in fields ? fields.distance : 20]);
const item = async (scanId, f) => one(
  `INSERT INTO scan_items(scan_id, title, author, via, book_id, quality, confidence, crop_path, frame_path, isbn13, sources)
   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
  [scanId, f.title, f.author ?? null, f.via ?? 'vision', f.book ?? null, f.quality ?? 'medium', f.confidence ?? null, f.crop ?? null,
    f.frame ?? null, f.isbn ?? null, f.sources ?? ['photo']]);
const post = (who, url, payload) => app.inject({ method: 'POST', url, payload, cookies: who.cookies, remoteAddress: who.ip });
const get = (who, url) => app.inject({ url, cookies: who.cookies, remoteAddress: who.ip });

test('autoConfirmKnown: books already on the shelf, and a near reading of one, are confirmed without the reader', { skip }, async () => {
  const s = await scan();
  const known = await item(s.id, { title: 'The Hobbit', author: 'Tolkien', book: hobbit.id });
  const near = await item(s.id, { title: 'Dune Frank Herbert', author: 'Frank Herbert' }); // author read into the title
  const notHere = await item(s.id, { title: 'Emma', book: emma.id });
  const unknown = await item(s.id, { title: 'Something nobody has', author: 'Nobody' });
  assert.equal(await A.autoConfirmKnown(s), 2);
  const rows = new Map((await many('SELECT id, decision, auto, book_id, sighting_id FROM scan_items WHERE scan_id = $1', [s.id])).map((r) => [r.id, r]));
  assert.equal(rows.get(known.id).decision, 'approved');
  assert.equal(rows.get(known.id).auto, true);
  assert.ok(rows.get(known.id).sighting_id);
  assert.equal(rows.get(near.id).book_id, dune.id, 'matched to the book on the shelf');
  assert.equal(rows.get(near.id).decision, 'approved');
  assert.equal(rows.get(notHere.id).decision, null, 'a book not on this shelf waits for the reader');
  assert.equal(rows.get(unknown.id).decision, null);
  const ev = await one(`SELECT source, outcome FROM scan_item_evidence WHERE item_id = $1`, [near.id]);
  assert.deepEqual(ev, { source: 'shelf', outcome: 'matched' });
  // Seen by this reader within 3 hours: no second report, the item points at the first.
  const s2 = await scan();
  const again = await item(s2.id, { title: 'The Hobbit', book: hobbit.id });
  assert.equal(await A.autoConfirmKnown(s2), 1);
  const r = await one('SELECT sighting_id FROM scan_items WHERE id = $1', [again.id]);
  assert.equal(r.sighting_id, rows.get(known.id).sighting_id);
  // Not shelf photos at a library: nothing.
  assert.equal(await A.autoConfirmKnown({ ...s, kind: 'added' }), 0);
  assert.equal(await A.autoConfirmKnown({ ...s, location_id: null }), 0);
  assert.equal(await A.autoConfirmKnown({ ...s, source: 'barcode' }), 0);
});

test('shelfCheck: confirmed books, spines no catalogue knew, and (with enough photos) the books not seen', { skip }, async () => {
  const l2 = await h.library({ lat: 32.2, lon: 34.9 });
  await q(`INSERT INTO sightings(book_id, location_id, user_id, kind, status, created_at) VALUES ($1, $2, $3, 'seen', 'approved', now() - interval '3 days'), ($4, $2, $3, 'seen', 'approved', now() - interval '3 days')`,
    [hobbit.id, l2.id, other.id, emma.id]);
  const who = await h.reader({ trust: 1 });
  assert.deepEqual(await A.shelfCheck({ id: who.id }, l2), { scans: 0 });
  const s = await scan({ user: who.id, location: l2.id, media: [{ type: 'image' }] });
  await item(s.id, { title: 'The Hobbit', book: hobbit.id });
  await item(s.id, { title: 'Unknown spine', crop: 'c/1.jpg', frame: 'f/1.jpg' });
  await A.autoConfirmKnown(s);
  let r = await A.shelfCheck({ id: who.id }, l2);
  assert.equal(r.enough, false, 'one photo is not enough to say what is missing');
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.confirmed.map((b) => b.title), ['The Hobbit']);
  assert.deepEqual(r.fresh.map((b) => [b.title, b.crop]), [['Unknown spine', '/uploads/c/1.jpg']]);
  await scan({ user: who.id, location: l2.id, media: [{ type: 'image' }, { type: 'image' }] });
  r = await A.shelfCheck({ id: who.id }, l2);
  assert.equal(r.photos, 3);
  assert.equal(r.enough, true);
  assert.deepEqual(r.missing.map((b) => b.title), ['Emma'], 'half the listed books seen: enough to say "maybe gone"');
  assert.equal(r.covered, 0.5);
  assert.ok(r.missing.every((b) => 'img' in b && 'spine' in b && !('spine_path' in b)), 'pictures for the list (SFR-LP-03)');
  assert.ok(r.confirmed.every((b) => 'img' in b && 'spine' in b));
  // Still reading a photo: not yet.
  await scan({ user: who.id, location: l2.id, status: 'processing', media: [{ type: 'video' }] });
  r = await A.shelfCheck({ id: who.id }, l2);
  assert.equal(r.processing, 1);
  assert.deepEqual(r.missing, []);
  // The route: only for a library the reader may see.
  const hidden = await h.library({ status: 'pending', by: other.id, lat: 32.3, lon: 34.9 });
  assert.equal((await get(who, `/api/locations/${hidden.code}/shelf-check`)).statusCode, 404);
  assert.equal((await get(who, `/api/locations/${l2.code}/shelf-check`)).json().scans, 3);
});

test('autoApproveSure: at AUTO_APPROVE_AT or more with a catalogue match, approved; the rest wait', { skip }, async () => {
  const s = await scan({ location: null });
  const sure = await item(s.id, { title: 'Emma', book: emma.id, confidence: 85 });
  const unsure = await item(s.id, { title: 'Dune', book: dune.id, confidence: 60 });
  await item(s.id, { title: 'No match', confidence: 95 });
  assert.equal(await A.autoApproveSure(s), 1);
  const r = await one('SELECT decision, auto, my_book_id FROM scan_items WHERE id = $1', [sure.id]);
  assert.equal(r.decision, 'approved');
  assert.ok(r.my_book_id, 'no library: one of the reader\'s own books');
  assert.equal((await one('SELECT decision FROM scan_items WHERE id = $1', [unsure.id])).decision, null);
  assert.equal(await A.autoApproveSure({ ...s, source: 'barcode' }), 0);
});

test('skipMisreads: low quality, title = author, or a misread of a book found in the same scan: set aside', { skip }, async () => {
  const who = await h.reader({ trust: 1 });
  const s = await scan({ user: who.id });
  await item(s.id, { title: 'Dune', book: dune.id });
  const low = await item(s.id, { title: 'Blurry words', quality: 'low' });
  const same = await item(s.id, { title: 'Frank Herbert', author: 'Frank Herbert' });
  const misread = await item(s.id, { title: 'Dune.', author: 'X' });
  const good = await item(s.id, { title: 'A Real Unknown Book', author: 'Someone Else' });
  await A.skipMisreads(who.id);
  const d = new Map((await many('SELECT id, decision FROM scan_items WHERE scan_id = $1', [s.id])).map((r) => [r.id, r.decision]));
  assert.equal(d.get(low.id), 'skipped');
  assert.equal(d.get(same.id), 'skipped');
  assert.equal(d.get(misread.id), 'skipped');
  assert.equal(d.get(good.id), null);
  // "Show what was left out": back in the queue, kept from now on.
  const r = await post(who, '/api/queue/skipped/show', {});
  assert.equal(r.json().shown, 3);
  await A.skipMisreads(who.id);
  assert.equal((await one(`SELECT count(*)::int AS n FROM scan_items WHERE scan_id = $1 AND decision = 'skipped'`, [s.id])).n, 0);
});

test('mergeDuplicates: one book found twice becomes one item; two catalogue books are never merged', { skip }, async () => {
  const who = await h.reader({ trust: 1 });
  const s1 = await scan({ user: who.id });
  const s2 = await scan({ user: who.id });
  const a = await item(s1.id, { title: 'The Hobbit', book: hobbit.id, quality: 'high', sources: ['photo'] });
  const b = await item(s2.id, { title: 'The Hobbit', book: hobbit.id, quality: 'low', crop: 'c/h.jpg', sources: ['video'] });
  const other1 = await h.book('Dune Messiah', ['Frank Herbert']);
  const c = await item(s1.id, { title: 'Dune', book: dune.id });
  const d = await item(s2.id, { title: 'Dune Messiah', book: other1.id });
  const e = await item(s1.id, { title: 'Unknown Twin Title', author: 'Writer' });
  const f = await item(s2.id, { title: 'Unknown Twin Title', author: 'Writer' });
  await A.mergeDuplicates(who.id);
  const r = new Map((await many('SELECT id, decision, merged_into, crop_path, sources FROM scan_items WHERE scan_id = ANY($1::uuid[])', [[s1.id, s2.id]])).map((x) => [x.id, x]));
  assert.equal(r.get(a.id).decision, null);
  assert.equal(r.get(a.id).crop_path, 'c/h.jpg', 'the picture of the other one is kept');
  assert.deepEqual(r.get(a.id).sources.sort(), ['photo', 'video']);
  assert.equal(r.get(b.id).decision, 'merged');
  assert.equal(r.get(b.id).merged_into, a.id);
  assert.equal(r.get(c.id).decision, null);
  assert.equal(r.get(d.id).decision, null, 'SAFE_MERGE: different catalogue books stay apart');
  assert.equal(r.get(e.id).decision, null);
  assert.equal(r.get(f.id).decision, 'merged');
});

test('queue: approve (as read or corrected), decline with a reason, undo; only one\'s own items', { skip }, async () => {
  const who = await h.reader({ trust: 1 });
  const s = await scan({ user: who.id });
  const i1 = await item(s.id, { title: 'Emma', author: 'Jane Austen', book: emma.id, confidence: 70 });
  const i2 = await item(s.id, { title: 'Pride and Prejudise', author: 'Austen' });
  const i3 = await item(s.id, { title: 'Junk', quality: 'low' });
  const q1 = (await get(who, '/api/queue')).json();
  assert.equal(q1.open, 3);
  assert.deepEqual(q1.items.map((x) => x.id).slice(0, 1), [i1.id], 'the surest first');
  assert.equal((await get(who, '/api/queue/count')).json().open, 3);
  assert.equal((await post(who, `/api/queue/${i1.id}`, { decision: 'maybe' })).statusCode, 400);
  assert.equal((await post(other, `/api/queue/${i1.id}`, { decision: 'approved' })).statusCode, 404, 'not another reader\'s');

  let r = await post(who, `/api/queue/${i1.id}`, { decision: 'approved' });
  assert.equal(r.json().status, 'approved', 'a trusted reader at an approved library, on the spot');
  r = await post(who, `/api/queue/${i2.id}`, { decision: 'approved', title: 'Pride and Prejudice', author: 'Jane Austen' });
  assert.equal(r.statusCode, 200);
  const fixed = await one(`SELECT i.outcome, b.title FROM scan_items i JOIN sightings s ON s.id = i.sighting_id JOIN books b ON b.id = s.book_id WHERE i.id = $1`, [i2.id]);
  assert.deepEqual(fixed, { outcome: 'edited', title: 'Pride and Prejudice' });
  r = await post(who, `/api/queue/${i3.id}`, { decision: 'declined', why: 'reading' });
  assert.equal(r.json().open, 0);
  assert.deepEqual(await one('SELECT outcome, decline_why FROM scan_items WHERE id = $1', [i3.id]), { outcome: 'dropped', decline_why: 'reading' });
  assert.equal((await one('SELECT status FROM scans WHERE id = $1', [s.id])).status, 'confirmed', 'nothing left: the scan is done');
  assert.equal((await post(who, `/api/queue/${i3.id}`, { decision: 'approved' })).statusCode, 404, 'decided already');

  const recent = (await get(who, '/api/queue/recent')).json().items;
  assert.deepEqual(recent.map((x) => x.id).sort(), [i1.id, i2.id, i3.id].sort());
  assert.ok(recent.every((x) => x.undoable));
  // Undo the approval: the report and its points go, the book waits again.
  const sid = (await one('SELECT sighting_id FROM scan_items WHERE id = $1', [i1.id])).sighting_id;
  assert.ok(await one(`SELECT 1 FROM karma_events WHERE ref_type = 'sighting' AND ref_id = $1`, [sid]));
  r = await post(who, `/api/queue/${i1.id}/undo`, {});
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().item.decision, null);
  assert.equal(await one('SELECT 1 FROM sightings WHERE id = $1', [sid]), null);
  assert.equal(await one(`SELECT 1 FROM karma_events WHERE ref_type = 'sighting' AND ref_id = $1`, [sid]), null);
  assert.equal((await one('SELECT status FROM scans WHERE id = $1', [s.id])).status, 'done');
  assert.equal((await post(other, `/api/queue/${i2.id}/undo`, {})).statusCode, 404);
});

test('queue: photos taken far from the library (or nobody knows where) wait for review', { skip }, async () => {
  const who = await h.reader({ trust: 1 });
  for (const distance of [null, 5000]) {
    const s = await scan({ user: who.id, distance });
    const it = await item(s.id, { title: 'Emma', book: emma.id });
    assert.equal((await post(who, `/api/queue/${it.id}`, { decision: 'approved' })).json().status, 'pending', String(distance));
  }
  const fresh = await h.reader({ trust: 0 });
  const s = await scan({ user: fresh.id });
  const it = await item(s.id, { title: 'Emma', book: emma.id });
  assert.equal((await post(fresh, `/api/queue/${it.id}`, { decision: 'approved' })).json().status, 'pending', 'a new reader on the spot');
});

test('queue: a home scan approved becomes My books; once left in a library it cannot be undone', { skip }, async () => {
  const who = await h.reader({ trust: 1 });
  const s = await scan({ user: who.id, location: null });
  const it = await item(s.id, { title: 'Dune', book: dune.id });
  await post(who, `/api/queue/${it.id}`, { decision: 'approved' });
  const m = (await one('SELECT my_book_id FROM scan_items WHERE id = $1', [it.id])).my_book_id;
  assert.ok(m);
  await q('UPDATE my_books SET placed_at = now() WHERE id = $1', [m]);
  assert.equal((await post(who, `/api/queue/${it.id}/undo`, {})).json().error, 'already_placed');
  assert.equal((await get(who, '/api/queue/recent')).json().items[0].undoable, false);
});

test('a scanned barcode waits in the queue; the same book scanned twice is one item', { skip }, async () => {
  const who = await h.reader({ trust: 1 });
  assert.equal((await post(who, `/api/locations/${loc.code}/barcode`, { isbn: 'nonsense' })).statusCode, 400);
  const isbn = '9780306406157';
  let r = await post(who, `/api/locations/${loc.code}/barcode`, { isbn, kind: 'added', lat: 32.1, lon: 34.8 });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().isbn, isbn);
  assert.equal(r.json().merged, false);
  assert.equal(r.json().open, 1);
  r = await post(who, `/api/locations/${loc.code}/barcode`, { isbn });
  assert.equal(r.json().merged, true);
  assert.equal(r.json().open, 1);
  const hidden = await h.library({ status: 'pending', by: other.id, lat: 32.4, lon: 34.9 });
  assert.equal((await post(who, `/api/locations/${hidden.code}/barcode`, { isbn })).statusCode, 404);
});

test('to-do counts: help and fixes for trusted readers; review lists for reviewers', { skip }, async () => {
  const t = (await get(reader, '/api/todo')).json();
  assert.ok('help' in t && 'fixes' in t);
  assert.ok(!('review' in t));
  const rv = (await get(reviewer, '/api/todo')).json();
  assert.ok(Number.isInteger(rv.review) && Number.isInteger(rv.duplicates));
  assert.ok(!('texts' in rv));
  assert.ok('texts' in (await get(owner, '/api/todo')).json());
  assert.equal((await app.inject({ url: '/api/todo' })).statusCode, 401);
});

test('queue: where on the photo each spine stood, and the other spines on that photo (an admin-hidden outline is left out)', { skip }, async () => {
  const u = await h.reader({ trust: 1, name: 'Queue shelf' });
  const s = await scan({ user: u.id });
  const poly = [[0.1, 0.1], [0.2, 0.1], [0.2, 0.5], [0.1, 0.5]];
  const mine = await item(s.id, { title: 'Pulled out', frame: 't/q1.webp' });
  const mate = await item(s.id, { title: 'Beside it', frame: 't/q1.webp' });
  const hid = await item(s.id, { title: 'Hidden outline', frame: 't/q1.webp' });
  await q(`UPDATE scan_items SET spot = $2 WHERE id = $1`, [mine.id, { poly }]);
  await q(`UPDATE scan_items SET spot = $2 WHERE id = $1`, [mate.id, { poly: poly.map(([x, y]) => [x + 0.2, y]) }]);
  await q(`UPDATE scan_items SET spot = $2 WHERE id = $1`, [hid.id, { poly, hidden: true, by: 'admin' }]);
  const items = (await get(u, '/api/queue')).json().items;
  const it = items.find((x) => x.id === mine.id);
  assert.deepEqual(it.poly, poly);
  assert.ok(!('spot' in it));
  assert.deepEqual(it.shelf.map((x) => x.item).sort(), [mate.id, mine.id].sort());
  assert.equal(items.find((x) => x.id === hid.id).poly, null);
});

test('queue: a home book already in My books is marked; "the same copy" adds nothing, is no verdict on the reading, and can be undone', { skip }, async () => {
  const me = await h.reader({ trust: 1, name: 'Twice' });
  const first = await scan({ user: me.id, location: null });
  const kept = await item(first.id, { title: 'Emma', book: emma.id, crop: 't/emma.webp' });
  assert.equal((await post(me, `/api/queue/${kept.id}`, { decision: 'approved' })).statusCode, 200);
  const unread = await h.book('A long unusual title', ['Someone']);
  await q('INSERT INTO my_books(user_id, book_id) VALUES ($1, $2)', [me.id, unread.id]);
  const s = await scan({ user: me.id, location: null });
  const again = await item(s.id, { title: 'Emma', book: emma.id });
  const near = await item(s.id, { title: 'A long unusual titel' });
  const fresh = await item(s.id, { title: 'Dune', book: dune.id });
  const atLib = await item((await scan({ user: me.id })).id, { title: 'Emma', book: emma.id });
  const friends = await scan({ user: me.id, location: null });
  await q(`UPDATE scans SET owner = 'friend', friend_name = 'Dana' WHERE id = $1`, [friends.id]);
  const danas = await item(friends.id, { title: 'Emma', book: emma.id });
  const list = new Map((await get(me, '/api/queue')).json().items.map((i) => [Number(i.id), i.owned]));
  assert.equal(list.get(Number(again.id)).pic, '/uploads/t/emma.webp');
  assert.equal(list.get(Number(near.id)).title, 'A long unusual title');
  for (const i of [fresh, atLib, danas]) assert.equal(list.get(Number(i.id)), null);

  const copies = async () => (await one('SELECT count(*)::int AS n FROM my_books WHERE user_id = $1', [me.id])).n;
  const n = await copies();
  assert.equal((await post(me, `/api/queue/${fresh.id}`, { decision: 'same' })).statusCode, 409, 'not in My books');
  assert.equal((await post(other, `/api/queue/${again.id}`, { decision: 'same' })).statusCode, 404);
  assert.equal((await post(me, `/api/queue/${again.id}`, { decision: 'same' })).statusCode, 200);
  const row = await one('SELECT decision, outcome, merged_into FROM scan_items WHERE id = $1', [again.id]);
  assert.deepEqual([row.decision, row.outcome, Number(row.merged_into)], ['merged', null, Number(kept.id)]);
  assert.equal(await copies(), n, 'no second copy');
  const back = await post(me, `/api/queue/${again.id}/undo`, {});
  assert.equal(back.statusCode, 200);
  assert.ok(back.json().item.owned, 'marked again after the undo');
  assert.equal((await one('SELECT merged_into FROM scan_items WHERE id = $1', [again.id])).merged_into, null);
});
