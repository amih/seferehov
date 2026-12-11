// Notes on a shelf photo (src/shelfnotes.js): who may write about which photo, what is kept,
// the reader's own list, and the admins' list and closing a note with an answer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NO_DB } from './helpers/db.js';

const db = await freshDb();
const { cleanNote } = await import('../src/shelfnotes.js');
const skip = !db && NO_DB;
let app, h, one, reader, other, admin;

before(async () => {
  if (!db) return;
  h = await import('./helpers/app.js');
  ({ one } = await import('../src/db.js'));
  app = await h.testApp((await import('../src/shelfnotes.js')).default);
  reader = await h.reader({ trust: 1 });
  other = await h.reader({ trust: 1 });
  admin = await h.reader({ trust: 3 });
});
after(async () => { await app?.close(); await db?.drop(); });

const send = (who, body) => app.inject({ method: 'POST', url: '/api/shelf-notes', cookies: who.cookies, payload: body });

test('a note is checked: known kinds only, pins inside the photo, something to say', () => {
  assert.deepEqual(cleanNote({ kinds: ['missed', 'bogus', 'missed'], pins: [[0.1, 0.2]] }, false), { kinds: ['missed'], text: null, pins: [[0.1, 0.2]] });
  assert.equal(cleanNote({ pins: [[1.2, 0.5]] }, false).error, 'bad_pin');
  assert.equal(cleanNote({ kinds: [], text: '  ' }, false).error, 'empty');
  assert.deepEqual(cleanNote({ kinds: ['two', 'missed'], pins: [[0.5, 0.5]] }, true), { kinds: ['two'], text: null, pins: [] }, 'about one book: no pins, book kinds only');
  assert.equal(cleanNote({ pins: Array.from({ length: 81 }, () => [0.5, 0.5]) }, false).error, 'too_many_pins');
});

test('library photo: any reader; home photo: only its owner; the admins list and answer', { skip }, async () => {
  const loc = await h.library();
  const b = await h.book('Noted', ['Z']);
  const libScan = (await one(`INSERT INTO scans(user_id, location_id, status, source, media) VALUES ($1, $2, 'confirmed', 'photo', '[]') RETURNING id`, [other.id, loc.id])).id;
  const lib = await one(`INSERT INTO scan_items(scan_id, title, via, book_id, frame_path, spot) VALUES ($1, 'Noted', 'vision', $2, '2026-12/scan-aaaa-0.webp', $3) RETURNING id`,
    [libScan, b.id, { poly: [[0.1, 0.1], [0.2, 0.1], [0.2, 0.5], [0.1, 0.5]] }]);
  const homeScan = (await one(`INSERT INTO scans(user_id, status, source, owner, media) VALUES ($1, 'confirmed', 'photo', 'mine', '[]') RETURNING id`, [other.id])).id;
  const home = await one(`INSERT INTO scan_items(scan_id, title, via, frame_path) VALUES ($1, 'Home', 'vision', 't/home.webp') RETURNING id`, [homeScan]);

  assert.equal((await app.inject({ method: 'POST', url: '/api/shelf-notes', payload: { frame: lib.id, kinds: ['missed'] } })).statusCode, 401, 'signed in only');
  const r = await send(reader, { frame: lib.id, kinds: ['missed'], text: 'many spines on the left', pins: [[0.05, 0.3], [0.08, 0.31]] });
  assert.equal(r.statusCode, 200);
  assert.equal((await send(reader, { frame: home.id, kinds: ['missed'] })).statusCode, 404, "someone else's home shelf");
  assert.equal((await send(other, { frame: home.id, kinds: ['blurry'] })).statusCode, 200, 'my own home shelf');
  assert.equal((await send(reader, { frame: lib.id, item: home.id, kinds: ['two'] })).statusCode, 404, 'the book must be on that photo');
  assert.equal((await send(reader, { frame: lib.id, item: lib.id, kinds: ['two'] })).statusCode, 200);
  assert.equal((await send(reader, { frame: lib.id })).statusCode, 400);

  const mine = (await app.inject({ method: 'GET', url: '/api/shelf-notes/mine', cookies: reader.cookies })).json().notes;
  assert.equal(mine.length, 2);
  assert.ok(mine.every((n) => n.photo === '/uploads/2026-12/scan-aaaa-0.webp' && n.status === 'open'));
  assert.equal(mine.find((n) => n.item_id).title, 'Noted');

  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/shelf-notes', cookies: reader.cookies })).statusCode, 403);
  const list = (await app.inject({ method: 'GET', url: '/api/admin/shelf-notes', cookies: admin.cookies })).json();
  assert.equal(list.counts.open, 3);
  const n = list.notes.find((x) => x.text === 'many spines on the left');
  assert.deepEqual(n.pins, [[0.05, 0.3], [0.08, 0.31]]);
  assert.equal(n.library.code, loc.code);
  assert.equal(n.spines.length, 1, "the photo's outlines, to see the pins against");
  assert.equal(list.notes.find((x) => x.kinds.includes('blurry')).library, null, 'a home shelf');

  const done = await app.inject({ method: 'POST', url: `/api/admin/shelf-notes/${n.id}`, cookies: admin.cookies, payload: { action: 'done', reply: 'Read again: 6 more books' } });
  assert.equal(done.statusCode, 200);
  const after1 = (await app.inject({ method: 'GET', url: '/api/shelf-notes/mine', cookies: reader.cookies })).json().notes.find((x) => x.id === n.id);
  assert.equal(after1.status, 'done');
  assert.equal(after1.reply, 'Read again: 6 more books');
});
