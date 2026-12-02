// Reading shelf photos and book covers (src/scans.js, src/vision.js) end to end against a real
// database, with a stand-in vision model (helpers/fake-model.js) that "sees" two spines on a
// shelf and a cover; the OCR, the spine cutter and the catalogues are down or off (as when the
// graphics card is busy). Upload → the worker reads it → the books wait in the queue → the
// reader confirms. Also: who may see a scan, uploads refused, and a model that is down.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { freshDb, NO_DB } from './helpers/db.js';
import { fakeModel } from './helpers/fake-model.js';

const model = await fakeModel();
// What the stand-in model answers, by what it is asked.
// A spine's reading goes by its colour (the blue spine is Dune, the red one Emma), so every
// run reads the same whatever order the requests arrive in.
const SHELF = { detect: '[{"bbox_2d":[100,40,260,960]},{"bbox_2d":[420,40,580,960]}]', whole: 'Dune | Frank Herbert\nEmma | Jane Austen\nEND' };
async function spineOf(b64) {
  const { channels: [r, , b] } = await sharp(Buffer.from(b64, 'base64')).stats();
  return b.mean > r.mean ? 'Dune | Frank Herbert' : r.mean > b.mean ? 'Emma | Jane Austen' : 'NONE';
}
model.answer = async (body) => {
  const p = body?.prompt ?? '';
  if (p.includes('bbox_2d')) return SHELF.detect;
  if (p.startsWith('This is one book spine')) return spineOf(body.images[0]);
  if (p.startsWith('Read the book spines and covers')) return SHELF.whole;
  if (p.startsWith('This is the front cover of one book. Read')) return 'The Hobbit | J. R. R. Tolkien';
  if (p.startsWith('This is the back cover')) return 'ISBN 9780261103344';
  if (p.includes('"private"') || p.includes('PUBLICLY')) return { private: false };
  return 'NONE';
};
const db = await freshDb({ OLLAMA_URL: model.url, AUTO_APPROVE_AT: '0' });
const skip = !db && NO_DB;
let app, h, one, many, reader, other, reviewer, loc, shelfJpeg, coverJpeg;

before(async () => {
  if (!db) return;
  h = await import('./helpers/app.js');
  ({ one, many } = await import('../src/db.js'));
  app = await h.testApp((await import('../src/scans.js')).default, (await import('../src/approvals.js')).default);
  await h.reader({ trust: 3, name: 'Owner' }); // user 1
  reader = await h.reader({ trust: 1, name: 'Scanner' });
  other = await h.reader({ trust: 1, name: 'Other' });
  reviewer = await h.reader({ trust: 2, name: 'Reviewer' });
  loc = await h.library({ lat: 32.3, lon: 34.85 });
  // A shelf: two dark spines on a light wall, sharp edges (not "blurred").
  const spine = (color) => sharp({ create: { width: 160, height: 860, channels: 3, background: color } }).png().toBuffer();
  shelfJpeg = await sharp({ create: { width: 1000, height: 900, channels: 3, background: '#eeeeee' } })
    .composite([{ input: await spine('#202060'), left: 100, top: 36 }, { input: await spine('#602020'), left: 420, top: 36 }]).jpeg().toBuffer();
  coverJpeg = await sharp({ create: { width: 600, height: 900, channels: 3, background: '#335577' } }).jpeg().toBuffer();
});
after(async () => { await app?.close(); await db?.drop(); await model.close(); });

function form(fields, files) {
  const bd = 'scanboundary' + Math.random().toString(16).slice(2);
  const parts = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${bd}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  for (const [k, { buf, name, type }] of Object.entries(files)) {
    parts.push(Buffer.from(`--${bd}\r\nContent-Disposition: form-data; name="${k}"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`), buf, Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${bd}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${bd}` } };
}
const upload = (who, url, fields, files) => app.inject({ method: 'POST', url, cookies: who.cookies, remoteAddress: who.ip, ...form(fields, files) });
const get = (who, url) => app.inject({ url, cookies: who.cookies, remoteAddress: who.ip });
async function finished(id, ms = 60_000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms;) {
    const s = await one('SELECT status, error FROM scans WHERE id = $1', [id]);
    if (!['queued', 'processing'].includes(s.status)) return s;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('scan not read in time');
}

test('shelf photo at a library: read in the background, both spines wait in the queue, then confirmed', { skip }, async () => {
  const r = await upload(reader, `/api/locations/${loc.code}/scans`, { lat: '32.3', lon: '34.85', lang: 'en' }, { photo: { buf: shelfJpeg, name: 'shelf.jpg', type: 'image/jpeg' } });
  assert.equal(r.statusCode, 200, r.body);
  const { id, status, images } = r.json().scan;
  assert.equal(status, 'queued');
  assert.equal(images, 1);
  const s = await finished(id);
  assert.equal(s.status, 'done', s.error);
  const items = await many('SELECT title, author, via, crop_path, frame_path, confidence FROM scan_items WHERE scan_id = $1 ORDER BY title', [id]);
  assert.deepEqual(items.map((i) => i.title), ['Dune', 'Emma']);
  assert.equal(items[0].author, 'Frank Herbert');
  assert.ok(items.every((i) => i.via === 'vision' && i.frame_path && Number.isInteger(i.confidence)));
  assert.ok(items.some((i) => i.crop_path), 'a cut-out of the spine');
  assert.ok(model.calls.some((c) => c.body?.prompt?.includes('bbox_2d')), 'the model found the spines (the cutter is down)');

  // The scan's page: only for its reader (and reviewers).
  const page = (await get(reader, `/api/scans/${id}`)).json();
  assert.equal(page.scan.status, 'done');
  assert.equal(page.items.length, 2);
  assert.ok(page.items.every((i) => !('frame_path' in i)));
  assert.equal((await get(other, `/api/scans/${id}`)).statusCode, 404);
  assert.equal((await get(reviewer, `/api/scans/${id}`)).statusCode, 200);
  assert.equal((await get(reader, '/api/scans/not-a-uuid')).statusCode, 404);
  assert.ok((await one('SELECT notified_at FROM scans WHERE id = $1', [id])).notified_at, 'seen: no "ready" e-mail');
  assert.ok((await get(reader, '/api/scans/ready')).json().scans.some((x) => x.id === id));

  // Confirm: ticked books become reports (a title fixed on the way), unticked ones are dropped.
  const ids = (await many('SELECT id, title FROM scan_items WHERE scan_id = $1 ORDER BY title', [id]));
  assert.equal((await app.inject({ method: 'POST', url: `/api/scans/${id}/confirm`, payload: { items: [] }, cookies: other.cookies, remoteAddress: other.ip })).statusCode, 404);
  const c = await app.inject({ method: 'POST', url: `/api/scans/${id}/confirm`, payload: { items: [{ id: ids[0].id }, { id: ids[1].id, title: 'Emma (Penguin)' }, { id: 999999 }] }, cookies: reader.cookies, remoteAddress: reader.ip });
  assert.equal(c.statusCode, 200, c.body);
  assert.deepEqual(c.json(), { added: 2, status: 'approved' });
  const outcomes = (await many('SELECT outcome FROM scan_items WHERE scan_id = $1 ORDER BY title', [id])).map((x) => x.outcome);
  assert.deepEqual(outcomes, ['kept', 'edited']);
  assert.equal((await app.inject({ method: 'POST', url: `/api/scans/${id}/confirm`, payload: {}, cookies: reader.cookies, remoteAddress: reader.ip })).json().error, 'not_ready');
});

test('book covers: front and back read; the ISBN printed on the back goes with the book', { skip }, async () => {
  const r = await upload(reader, '/api/covers', { code: loc.code, lat: '32.3', lon: '34.85' }, {
    photo: { buf: coverJpeg, name: 'front.jpg', type: 'image/jpeg' }, back: { buf: coverJpeg, name: 'back.jpg', type: 'image/jpeg' },
  });
  assert.equal(r.statusCode, 200, r.body);
  const s = await finished(r.json().scan.id);
  assert.equal(s.status, 'done', s.error);
  const it = await one('SELECT title, author, isbn13, sources FROM scan_items WHERE scan_id = $1', [r.json().scan.id]);
  assert.equal(it.title, 'The Hobbit');
  assert.match(it.author, /Tolkien/);
  assert.equal(it.isbn13, '9780261103344');
  assert.ok(it.sources.includes('cover'));
});

test('uploads refused: not multipart, no picture, not an image, a library the reader may not see', { skip }, async () => {
  assert.equal((await app.inject({ method: 'POST', url: `/api/locations/${loc.code}/scans`, payload: {}, cookies: reader.cookies, remoteAddress: reader.ip })).json().error, 'multipart_required');
  assert.equal((await upload(reader, `/api/locations/${loc.code}/scans`, { lat: '1' }, { f: { buf: Buffer.from('hello'), name: 'notes.txt', type: 'text/plain' } })).json().error, 'no_media');
  assert.equal((await app.inject({ method: 'POST', url: '/api/covers', payload: {}, cookies: reader.cookies, remoteAddress: reader.ip })).json().error, 'multipart_required');
  assert.equal((await upload(reader, '/api/covers', {}, { back: { buf: coverJpeg, name: 'b.jpg', type: 'image/jpeg' } })).json().error, 'no_media', 'a front cover is needed');
  const hidden = await h.library({ status: 'pending', by: other.id, lat: 32.5, lon: 34.9 });
  assert.equal((await upload(reader, `/api/locations/${hidden.code}/scans`, {}, { photo: { buf: shelfJpeg, name: 's.jpg', type: 'image/jpeg' } })).statusCode, 404);
  assert.equal((await upload(reader, '/api/covers', { code: hidden.code }, { photo: { buf: coverJpeg, name: 'f.jpg', type: 'image/jpeg' } })).statusCode, 404);
});

test('home shelf photo (no library): its books become the reader\'s own once approved', { skip }, async () => {
  const r = await upload(reader, '/api/my-books/scans', { owner: 'friend', friend_name: 'Noa' }, { photo: { buf: shelfJpeg, name: 'home.jpg', type: 'image/jpeg' } });
  assert.equal(r.statusCode, 200, r.body);
  const id = r.json().scan.id;
  assert.equal((await finished(id)).status, 'done');
  const sc = await one('SELECT owner, friend_name, location_id FROM scans WHERE id = $1', [id]);
  assert.deepEqual(sc, { owner: 'friend', friend_name: 'Noa', location_id: null });
  const it = await one(`SELECT id FROM scan_items WHERE scan_id = $1 AND title = 'Dune'`, [id]);
  const a = await app.inject({ method: 'POST', url: `/api/queue/${it.id}`, payload: { decision: 'approved' }, cookies: reader.cookies, remoteAddress: reader.ip });
  assert.equal(a.statusCode, 200, a.body);
  const m = await one(`SELECT m.owner, m.friend_name FROM scan_items i JOIN my_books m ON m.id = i.my_book_id WHERE i.id = $1`, [it.id]);
  assert.deepEqual(m, { owner: 'friend', friend_name: 'Noa' });
});

test('the model refuses every picture: nothing is read, and the reader can dismiss the scan', { skip }, async () => {
  const saved = model.answer;
  // 400, not 503: a 5xx is tried again over two minutes (the GPU was busy), too long for a test.
  model.answer = (body) => (body?.prompt?.includes('PUBLICLY') ? { private: false } : 400);
  try {
    const r = await upload(other, `/api/locations/${loc.code}/scans`, {}, { photo: { buf: shelfJpeg, name: 's.jpg', type: 'image/jpeg' } });
    const s = await finished(r.json().scan.id);
    assert.ok(['done', 'failed'].includes(s.status));
    assert.equal((await one('SELECT count(*)::int AS n FROM scan_items WHERE scan_id = $1', [r.json().scan.id])).n, 0);
    const d = await app.inject({ method: 'POST', url: `/api/scans/${r.json().scan.id}/dismiss`, cookies: other.cookies, remoteAddress: other.ip });
    assert.equal(d.statusCode, 200);
    assert.equal((await one('SELECT status FROM scans WHERE id = $1', [r.json().scan.id])).status, 'dismissed');
  } finally { model.answer = saved; }
});
