// The whole app, end to end: a fresh database with every migration, the real server, and a
// headless browser that opens every screen as a visitor, a reader and an admin, in Hebrew
// and English. A screen fails when the page throws, logs an error, gets a server error
// (5xx) from the API, or is still on "Loading…" after a few seconds (the to-do tabs bug of
// 11 Nov 2026). Every GET endpoint of the API is also called (any 5xx fails).
//
//   npm run test:e2e    (needs Docker for the database, or TEST_DATABASE_URL; and Chromium:
//                        npx playwright install chromium)
// Nothing outside is asked (NO_OUTSIDE=1: no catalogues, no vision model, no mail).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import pg from 'pg';
import sharp from 'sharp';
import { chromium } from 'playwright';

const ROOT = resolve(import.meta.dirname, '..');
const SETTLE_MS = Number(process.env.E2E_SETTLE_MS ?? 6000);
const freePort = () => new Promise((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let dbUrl, container, server, serverLog = '', base, browser, tmp;
const S = {}; // seeded ids and session tokens

async function startDb() {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const port = await freePort();
  container = `seferehov-e2e-${process.pid}`;
  execFileSync('docker', ['run', '-d', '--rm', '--name', container, '-e', 'POSTGRES_DB=seferehov', '-e', 'POSTGRES_USER=seferehov',
    '-e', 'POSTGRES_PASSWORD=seferehov', '-p', `127.0.0.1:${port}:5432`, 'postgis/postgis:16-3.4-alpine'], { stdio: 'ignore' });
  const url = `postgres://seferehov:seferehov@127.0.0.1:${port}/seferehov`;
  for (let i = 0; i < 90; i++) {
    const c = new pg.Client(url);
    try { await c.connect(); await c.query('SELECT postgis_version()'); await c.end(); await sleep(1000); return url; } catch { await c.end().catch(() => {}); await sleep(1000); }
  }
  throw new Error('test database did not start');
}

async function seed() {
  const c = new pg.Client(dbUrl);
  await c.connect();
  const one = async (sql, args) => (await c.query(sql, args)).rows[0];
  const session = async (userId) => {
    const token = randomBytes(24).toString('hex');
    await c.query(`INSERT INTO sessions(token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
      [createHash('sha256').update(token).digest(), userId]);
    return token;
  };
  S.admin = (await one(`INSERT INTO users(email, screen_name, trust_level) VALUES ('admin@example.com', 'Admin', 3) RETURNING id`)).id;
  S.reader = (await one(`INSERT INTO users(email, screen_name, trust_level) VALUES ('reader@example.com', 'Reader', 0) RETURNING id`)).id;
  S.adminToken = await session(S.admin);
  S.readerToken = await session(S.reader);
  S.code = 'TEST01';
  S.location = (await one(`INSERT INTO locations(code, name, geom, status, created_by)
    VALUES ($1, 'Test library', ST_SetSRID(ST_MakePoint(34.78, 32.08), 4326), 'approved', $2) RETURNING id`, [S.code, S.reader])).id;
  await c.query(`INSERT INTO locations(code, name, geom, status, source) VALUES ('OSM001', 'Open-data library', ST_SetSRID(ST_MakePoint(34.7801, 32.0801), 4326), 'approved', 'osm')`);
  // Unnamed open-data libraries, for the automatic names (LIBRARY_AUTONAME=1; nothing outside, so no name is found).
  for (const [code, lon] of [['AUTO01', 34.80], ['AUTO02', 34.801], ['AUTO03', 34.802]]) {
    await c.query(`INSERT INTO locations(code, geom, status, source) VALUES ($1, ST_SetSRID(ST_MakePoint($2, 32.10), 4326), 'approved', 'osm')`, [code, lon]);
  }
  S.book = (await one(`INSERT INTO books(title, authors, source, isbn13) VALUES ('אני הורג', ARRAY['ג''ורג''ו פאלטי'], 'test', '9789650000001') RETURNING id`)).id;
  S.book2 = (await one(`INSERT INTO books(title, authors, source) VALUES ('Deep Work', ARRAY['Cal Newport'], 'test') RETURNING id`)).id;
  S.sighting = (await one(`INSERT INTO sightings(book_id, location_id, user_id, kind, status) VALUES ($1, $2, $3, 'seen', 'approved') RETURNING id`, [S.book, S.location, S.reader])).id;
  await c.query(`INSERT INTO sightings(book_id, location_id, user_id, kind, status) VALUES ($1, $2, $3, 'seen', 'pending')`, [S.book2, S.location, S.reader]);
  S.myBook = (await one(`INSERT INTO my_books(user_id, book_id) VALUES ($1, $2) RETURNING id`, [S.reader, S.book2])).id;
  // A town, a public home book, and books catalogued at a friend's home sent with an invite link.
  await c.query(`INSERT INTO places(id, name, name_he, slug, country, geom) VALUES (293397, 'Tel Aviv', 'תל אביב', 'tel-aviv', 'IL', ST_SetSRID(ST_MakePoint(34.78, 32.08), 4326))`);
  await c.query('UPDATE users SET home_place_id = 293397 WHERE id = $1', [S.reader]);
  S.book3 = (await one(`INSERT INTO books(title, authors, source) VALUES ('Home shelf book', ARRAY['Some Author'], 'test') RETURNING id`)).id;
  await c.query(`INSERT INTO my_books(user_id, book_id, public, public_at) VALUES ($1, $2, true, now())`, [S.reader, S.book3]);
  const friendBook = (await one(`INSERT INTO my_books(user_id, book_id, owner, friend_name) VALUES ($1, $2, 'friend', 'Dana') RETURNING id`, [S.reader, S.book])).id;
  S.invite = 'e2eHandover01';
  const inv = (await one(`INSERT INTO invites(code, user_id, handover, friend_name, expires_at) VALUES ($1, $2, true, 'Dana', now() + interval '60 days') RETURNING id`, [S.invite, S.reader])).id;
  await c.query('INSERT INTO invite_books(invite_id, my_book_id) VALUES ($1, $2)', [inv, friendBook]);
  // The shelf photo taken at Dana's home, with that book on it (approved), and a cover photo.
  S.friendScan = (await one(`INSERT INTO scans(user_id, status, source, owner, friend_name, media) VALUES ($1, 'confirmed', 'photo', 'friend', 'Dana', '[]') RETURNING id`, [S.reader])).id;
  await c.query(`INSERT INTO scan_items(scan_id, title, via, book_id, decision, my_book_id, frame_path) VALUES ($1, 'אני הורג', 'vision', $2, 'approved', $3, 't/friend.jpg')`, [S.friendScan, S.book, friendBook]);
  S.friendCover = (await one(`INSERT INTO photos(user_id, kind, path, thumb_path) VALUES ($1, 'cover', 't/fc.jpg', 't/fc.jpg') RETURNING id`, [S.reader])).id;
  await c.query('UPDATE my_books SET photo_id = $2 WHERE id = $1', [friendBook, S.friendCover]);
  // A read scan with one book waiting for the reader's approval. (No scan in line: the real
  // scan worker would try to read its photo.)
  S.scan = (await one(`INSERT INTO scans(user_id, location_id, status, source, media, started_at, finished_at)
    VALUES ($1, $2, 'done', 'photo', '[{"path":"0.img","type":"image"}]', now() - interval '5 minutes', now()) RETURNING id`, [S.reader, S.location])).id;
  await c.query(`INSERT INTO scan_items(scan_id, title, author, via, book_id, confidence, quality) VALUES ($1, 'Deep Work', 'Cal Newport', 'vision', $2, 85, 'medium')`, [S.scan, S.book2]);
  // A book the reader left unchecked for 5 days: other volunteers can check it (help check).
  S.helpScan = (await one(`INSERT INTO scans(user_id, location_id, status, source, media, started_at, finished_at, created_at)
    VALUES ($1, $2, 'done', 'photo', '[]', now() - interval '5 days', now() - interval '5 days', now() - interval '5 days') RETURNING id`, [S.reader, S.location])).id;
  S.helpItem = (await one(`INSERT INTO scan_items(scan_id, title, author, via, book_id, confidence, quality, crop_path, created_at)
    VALUES ($1, 'Deep Work', 'Cal Newport', 'vision', $2, 60, 'medium', 't/help-crop.jpg', now() - interval '5 days') RETURNING id`, [S.helpScan, S.book2])).id;
  // Two approved spines on a shelf photo, with no outline (for /admin/outlines).
  mkdirSync(join(tmp, 'uploads/t'), { recursive: true });
  await sharp({ create: { width: 600, height: 800, channels: 3, background: '#8a6d4b' } }).jpeg().toFile(join(tmp, 'uploads/t/scan-e2e-1_x.jpg'));
  S.outline = [];
  for (const title of ['Spine one', 'Spine two', 'Spine three']) {
    S.outline.push((await one(`INSERT INTO scan_items(scan_id, title, via, decision, frame_path) VALUES ($1, $2, 'vision', 'approved', 't/scan-e2e-1_x.jpg') RETURNING id`, [S.scan, title])).id);
  }
  // A shelf photo of the library with two approved books outlined (/l/:code/shelf), and the
  // book waiting in the queue outlined on it too (the queue's pulled-out-of-the-shelf picture).
  await sharp({ create: { width: 800, height: 600, channels: 3, background: '#6b4f33' } }).jpeg().toFile(join(tmp, 'uploads/t/shelf-e2e.jpg'));
  for (const [book, x] of [[S.book, 0.2], [S.book2, 0.5]]) {
    const g = await one(`INSERT INTO sightings(book_id, location_id, user_id, kind, status) VALUES ($1, $2, $3, 'seen', 'approved') RETURNING id`, [book, S.location, S.reader]);
    await c.query(`INSERT INTO scan_items(scan_id, title, via, book_id, decision, sighting_id, frame_path, spot) VALUES ($1, 'Shelf book', 'vision', $2, 'approved', $3, 't/shelf-e2e.jpg', $4)`,
      [S.scan, book, g.id, { poly: [[x, 0.1], [x + 0.1, 0.1], [x + 0.1, 0.8], [x, 0.8]] }]);
  }
  await c.query(`UPDATE scan_items SET frame_path = 't/shelf-e2e.jpg', spot = $2 WHERE scan_id = $1 AND title = 'Deep Work'`,
    [S.scan, { poly: [[0.7, 0.1], [0.78, 0.1], [0.78, 0.8], [0.7, 0.8]] }]);
  // The lab's suggestion for the second one.
  writeFileSync(join(tmp, 'suggestions.json'), JSON.stringify({ finder: 'test finder', items: { [S.outline[1]]: [{ poly: [[0.5, 0.1], [0.6, 0.1], [0.6, 0.6], [0.5, 0.6]], score: 0.9 }] } }));
  await c.end();
}

async function startServer() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const dead = 'http://127.0.0.1:9'; // nothing listens: the vision model and OCR are "down"
  const env = {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', BASE_URL: base, DATABASE_URL: dbUrl,
    WEB_DIST: join(ROOT, 'web/dist'), OUTLINE_SUGGESTIONS: join(tmp, 'suggestions.json'), UPLOAD_DIR: join(tmp, 'uploads'), TRACE_DIR: join(tmp, 'trace'),
    OLLAMA_URL: dead, OCR_URL: dead, SPINE_OCR_URL: dead, SEARCH_URL: '', SMTP_HOST: '', NOTIFY_ADMIN_MINUTES: '0', TRACE: '0',
    GOOGLE_CLIENT_ID: '', MATOMO_URL: '', NO_OUTSIDE: '1', LIBRARY_AUTONAME: '1', SERVE_WEB: '1', ADMIN_EMAILS: 'admin@example.com', NODE_ENV: 'test',
  };
  execFileSync('node', ['src/migrate.js'], { cwd: join(ROOT, 'server'), env, stdio: 'ignore' });
  await seed();
  server = spawn('node', ['src/index.js'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });
  for (let i = 0; i < 60; i++) {
    if (server.exitCode != null) throw new Error(`server exited:\n${serverLog.slice(-3000)}`);
    try { if ((await fetch(`${base}/api/health`)).ok) return; } catch { /* not yet */ }
    await sleep(500);
  }
  throw new Error(`server did not start:\n${serverLog.slice(-3000)}`);
}

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'seferehov-e2e-'));
  readdirSync(join(ROOT, 'web/dist')); // the build must exist (npm run build)
  dbUrl = await startDb();
  await startServer();
  // E2E_CHANNEL=chrome: the Chrome already installed (GitHub's runners have one).
  browser = await chromium.launch(process.env.E2E_CHANNEL ? { channel: process.env.E2E_CHANNEL } : {});
}, { timeout: 180_000 });

after(async () => {
  await browser?.close();
  // SIGTERM: the server exits cleanly (and writes its coverage when NODE_V8_COVERAGE is set).
  if (server && server.exitCode == null) await new Promise((r) => { server.once('exit', r); server.kill(); });
  if (container) { try { execFileSync('docker', ['stop', container], { stdio: 'ignore' }); } catch { /* gone */ } }
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

// Server log lines at error level (pino level 50+), e.g. a route that threw.
const serverErrors = () => serverLog.split('\n').filter((l) => /"level":(50|60)/.test(l));

// --- The API: every GET route, as a visitor, a reader and an admin. -----------------------

function apiPaths() {
  const src = readdirSync(join(ROOT, 'server/src')).filter((f) => f.endsWith('.js'))
    .map((f) => readFileSync(join(ROOT, 'server/src', f), 'utf8')).join('\n');
  const paths = [...new Set([...src.matchAll(/app\.get\(\s*'([^']+)'/g)].map((m) => m[1]))];
  const value = { code: S.code, id: '1', file: 'x.jpg', name: 'books.xml' };
  return paths.filter((p) => !p.startsWith('/api/auth/google')).map((p) => p.replace(/:(\w+)/g, (_, k) =>
    (k === 'id' && p.includes('/books/') ? String(S.book) : k === 'id' && p.includes('/my-books/') ? String(S.myBook)
      : k === 'id' && /queue|scans/.test(p) ? S.scan : value[k] ?? '1')));
}
const EXTRA = () => [
  `/api/locations?bbox=34.7,32.0,34.9,32.2&zoom=14&px=800`, `/api/books/search?q=deep`, `/api/books/search?q=אני`,
  `/api/books/lookup?isbn=9789650000001`, `/api/places/search?q=tel`, `/api/libraries/need-help?lat=32.08&lon=34.78`,
  `/api/locations/${S.code}/books/${S.book}`, `/b/${S.book}`, `/l/${S.code}`, `/places`, '/c/il', '/sitemap.xml',
  `/api/invites/${S.invite}`, `/b/${S.book3}`, `/r/${S.reader}`, '/sitemaps/books-1.xml', '/sitemaps/pages.xml', '/sitemaps/shelves-1.xml',
  `/api/search?q=${encodeURIComponent('אני')}&lat=32.08&lon=34.78`, '/api/search?q=deep&bbox=34.7,32.0,34.9,32.2', '/api/search?bbox=34.7,32.0,34.9,32.2',
];

for (const who of ['visitor', 'reader', 'admin']) {
  test(`API: no server errors (${who})`, async () => {
    const cookie = who === 'visitor' ? '' : `seferehov_session=${who === 'admin' ? S.adminToken : S.readerToken}`;
    const failed = [];
    for (const p of [...apiPaths(), ...EXTRA()]) {
      const res = await fetch(base + p, { headers: { cookie }, redirect: 'manual' });
      if (res.status >= 500) failed.push(`${res.status} ${p}: ${(await res.text()).slice(0, 200)}`);
    }
    assert.deepEqual(failed, []);
  });
}

// --- The screens: every route of the app, in a real browser. -------------------------------

const SCREENS = () => [
  '/', '/about', '/comic', '/search', '/top', '/login', '/places', '/c/il', `/b/${S.book}`,
  `/l/${S.code}`, `/l/${S.code}/b/${S.book}`, `/l/${S.code}/check`, `/l/${S.code}/shelf`,
  { path: '/queue', signedIn: true }, { path: `/scan/${S.scan}`, signedIn: true },
  { path: '/books', signedIn: true }, { path: `/books/${S.myBook}`, signedIn: true }, { path: '/books/add', signedIn: true, camera: true }, { path: '/books/shelf', signedIn: true },
  { path: '/offers', signedIn: true }, { path: '/me', signedIn: true }, { path: '/settings', signedIn: true },
  { path: '/invite', signedIn: true }, `/invite/${S.invite}`, { path: `/invite/${S.invite}`, admin: true }, `/b/${S.book3}`, `/r/${S.reader}`,
  { path: '/add', signedIn: true }, { path: `/l/${S.code}/edit`, signedIn: true }, { path: `/l/${S.code}/add`, signedIn: true, camera: true },
  { path: '/fixes', signedIn: true }, { path: '/help', signedIn: true }, { path: `/l/${S.code}/help`, signedIn: true }, { path: '/review', admin: true }, { path: '/duplicates', admin: true },
  { path: '/duplicate-libraries', admin: true }, { path: '/admin', admin: true }, { path: '/admin#queue', admin: true },
  { path: '/admin#texts', admin: true }, { path: '/admin#readers', admin: true }, { path: '/admin#camera', admin: true },
  { path: '/admin#stats', admin: true }, { path: '/admin#reviews', admin: true }, { path: '/admin/trace', admin: true }, { path: '/admin/outlines', admin: true },
].map((s) => (typeof s === 'string' ? { path: s } : s));

const LOADING = ['טוען…', 'Loading…'];
// Requests to other sites (map tiles, fonts) may fail in a test run; only our own count.
const ours = (url) => url.startsWith(base);

async function openScreen(context, screen) {
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const url = m.location()?.url ?? '';
    if (/Failed to load resource/.test(m.text()) && !ours(url)) return;
    if (/Failed to load resource/.test(m.text()) && /status of 4\d\d/.test(m.text())) return; // 401/404 are answers
    problems.push(`console: ${m.text()} ${url}`);
  });
  page.on('response', (r) => { if (ours(r.url()) && r.status() >= 500) problems.push(`${r.status()} ${r.url().slice(base.length)}`); });
  await page.goto(base + screen.path, { waitUntil: 'load' });
  // Wait for the screen to finish drawing: no "Loading…" left in the view.
  let stuck = true;
  for (let t = 0; t < SETTLE_MS; t += 250) {
    const text = await page.locator('#view').innerText().catch(() => '');
    if (text.trim() && !LOADING.some((l) => text.includes(l))) { stuck = false; break; }
    await sleep(250);
  }
  if (stuck) problems.push(`still loading after ${SETTLE_MS / 1000} s: "${(await page.locator('#view').innerText().catch(() => '')).slice(0, 120)}"`);
  // The menu opens and lists its items (on the map: ☰ in the search box).
  if (!screen.camera) {
    const menu = page.locator('#menu-btn:visible, .ms-menu').first();
    if (await menu.count()) { await menu.click().catch(() => {}); await sleep(300); }
  }
  await page.close();
  return problems;
}

for (const lang of ['he', 'en']) {
  for (const who of ['visitor', 'reader', 'admin']) {
    test(`screens open without errors (${who}, ${lang})`, { timeout: 300_000 }, async () => {
      const context = await browser.newContext({
        locale: lang === 'he' ? 'he-IL' : 'en-US', serviceWorkers: 'block', permissions: [],
        viewport: { width: 400, height: 800 }, geolocation: undefined,
      });
      if (who !== 'visitor') {
        await context.addCookies([{ name: 'seferehov_session', value: who === 'admin' ? S.adminToken : S.readerToken, url: base }]);
      }
      await context.addInitScript((l) => { try { localStorage.setItem('seferehov:lang', l); } catch { /* */ } }, lang);
      const failed = [];
      for (const screen of SCREENS()) {
        if (screen.signedIn && who === 'visitor') continue;
        if (screen.admin && who !== 'admin') continue;
        const problems = await openScreen(context, screen);
        if (problems.length) failed.push(`${screen.path}\n    ${problems.join('\n    ')}`);
      }
      await context.close();
      assert.deepEqual(failed, [], `\n${failed.join('\n')}`);
    });
  }
}

// The admin draws a spine's outline on its photo, past the photo's edge, and saves it; takes
// the lab's suggestion for the next with Enter; marks the third not visible.
test('admin draws a spine outline', { timeout: 120_000 }, async () => {
  const context = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
  await context.addCookies([{ name: 'seferehov_session', value: S.adminToken, url: base }]);
  const page = await context.newPage();
  await page.goto(`${base}/admin/outlines`);
  await page.getByText('Spine one').click();
  await page.waitForURL(`**/admin/outlines/${S.outline[0]}`);
  const box = await page.locator('.ol-canvas img').boundingBox();
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.1);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 1.08, box.y + box.height * 0.5, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.press(']');
  await page.locator('#save').click();
  await page.waitForURL(`**/admin/outlines/${S.outline[1]}`);
  await page.locator('.ol-sugnote').waitFor();
  await page.keyboard.press('Enter');
  await page.waitForURL(`**/admin/outlines/${S.outline[2]}`);
  await page.locator('#hide').click();
  await page.waitForURL('**/admin/outlines');
  const c = new pg.Client(dbUrl);
  await c.connect();
  const rows = (await c.query('SELECT id, spot FROM scan_items WHERE id = ANY($1) ORDER BY id', [S.outline])).rows;
  await c.end();
  await context.close();
  const xs = rows[0].spot.poly.map((p) => p[0]);
  assert.ok(Math.min(...xs) > 0.85 && Math.max(...xs) > 1.04, JSON.stringify(rows[0].spot));
  assert.equal(rows[0].spot.by, 'admin');
  assert.deepEqual(rows[1].spot.poly, [[0.5, 0.1], [0.6, 0.1], [0.6, 0.6], [0.5, 0.6]]);
  assert.equal(rows[2].spot.hidden, true);
});

test('the server logged no errors', () => {
  assert.deepEqual(serverErrors().map((l) => l.slice(0, 400)), []);
});

test('public home book: on its page and in the sitemap, with the town and no address', async () => {
  const page = await (await fetch(`${base}/b/${S.book3}`)).text();
  assert.match(page, /Reader/);
  assert.match(page, /תל אביב/);
  const books = await (await fetch(`${base}/sitemaps/books-1.xml`)).text();
  assert.ok(books.includes(`/b/${S.book3}`), 'public home book in the sitemap');
  const reader = await (await fetch(`${base}/r/${S.reader}`)).text();
  assert.match(reader, /Home shelf book/);
});

test('handover: the friend sees the books, takes them, and the inviter gets the points', async () => {
  const c = new pg.Client(dbUrl);
  await c.connect();
  try {
    const friend = (await c.query(`INSERT INTO users(email, screen_name) VALUES ('dana@example.com', 'Dana') RETURNING id`)).rows[0].id;
    const token = randomBytes(24).toString('hex');
    await c.query(`INSERT INTO sessions(token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
      [createHash('sha256').update(token).digest(), friend]);
    const cookie = `seferehov_session=${token}`;
    const seen = await (await fetch(`${base}/api/invites/${S.invite}`)).json();
    assert.equal(seen.handover, true);
    assert.equal(seen.from, 'Reader');
    assert.equal(seen.books.length, 1);
    const own = await fetch(`${base}/api/invites/${S.invite}/accept`, { method: 'POST', headers: { cookie: `seferehov_session=${S.readerToken}` } });
    assert.equal(own.status, 400, 'the inviter cannot take their own handover');
    const res = await fetch(`${base}/api/invites/${S.invite}/accept`, { method: 'POST', headers: { cookie } });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { moved: 1, photos: 1 });
    const scan = (await c.query('SELECT user_id::int, owner, friend_name FROM scans WHERE id = $1', [S.friendScan])).rows[0];
    assert.deepEqual(scan, { user_id: Number(friend), owner: 'mine', friend_name: null }, 'the shelf photo moved to the friend');
    const link = (await c.query('SELECT m.user_id::int FROM scan_items i JOIN my_books m ON m.id = i.my_book_id WHERE i.scan_id = $1', [S.friendScan])).rows;
    assert.deepEqual(link, [{ user_id: Number(friend) }], 'the book keeps its spot on the photo');
    assert.equal((await c.query('SELECT user_id::int FROM photos WHERE id = $1', [S.friendCover])).rows[0].user_id, Number(friend), 'the cover photo moved');
    const mine = (await c.query(`SELECT owner, friend_name, public FROM my_books WHERE user_id = $1 AND book_id = $2`, [friend, S.book])).rows;
    assert.deepEqual(mine, [{ owner: 'mine', friend_name: null, public: false }]);
    const left = (await c.query(`SELECT 1 FROM my_books WHERE user_id = $1 AND owner = 'friend'`, [S.reader])).rowCount;
    assert.equal(left, 0, 'the inviter no longer has the friend\'s books');
    const pts = (await c.query(`SELECT points FROM karma_events WHERE user_id = $1 AND reason = 'invite'`, [S.reader])).rows;
    assert.equal(pts.length, 1);
    const again = await fetch(`${base}/api/invites/${S.invite}/accept`, { method: 'POST', headers: { cookie } });
    assert.equal(again.status, 409, 'a handover is taken once');
  } finally { await c.end(); }
});

test('one camera from the map: the guess is asked, answered "at home", then "a new library"', async () => {
  const c = new pg.Client(dbUrl);
  await c.connect();
  const cookie = `seferehov_session=${S.readerToken}`;
  const post = (p, json) => fetch(base + p, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(json) });
  try {
    // A session from the map, sorted and read: the server guessed the test library, unsure.
    const sid = randomUUID();
    const guess = { kind: 'library', location: { id: S.location, code: S.code, name: 'Test library', m: 60 }, confidence: 60,
      why: [{ k: 'near_lib', v: 60, side: 'out' }, { k: 'wifi', side: 'home' }], candidates: [{ id: S.location, code: S.code, name: 'Test library', m: 60 }] };
    await c.query(`INSERT INTO capture_sessions(id, user_id, guessed, hints, guess, location_id, distance_m, status)
      VALUES ($1, $2, true, '{"lat":32.0805,"lon":34.7805,"acc":30,"net":"wifi"}', $3, $4, 60, 'done')`, [sid, S.reader, guess, S.location]);
    const scan = (await c.query(`INSERT INTO scans(user_id, location_id, status, source, media, capture_id, situation, finished_at)
      VALUES ($1, $2, 'done', 'photo', '[]', $3, 'ask', now()) RETURNING id`, [S.reader, S.location, sid])).rows[0].id;
    const item = (await c.query(`INSERT INTO scan_items(scan_id, title, via, confidence, quality) VALUES ($1, 'Map camera book', 'vision', 99, 'high') RETURNING id`, [scan])).rows[0].id;

    const q = await (await fetch(`${base}/api/queue`, { headers: { cookie } })).json();
    const sit = q.situations.find((x) => x.session === sid);
    assert.ok(sit && sit.ask && sit.n === 1, 'the queue has the question');
    assert.equal(q.items.find((x) => String(x.id) === String(item))?.situation, 'ask', JSON.stringify(q.items.map((x) => [x.id, x.situation])));
    assert.equal((await post(`/api/queue/${item}`, { decision: 'approved' })).status, 409, 'no approval before the answer');
    // The queue screen shows the question, in both languages, without errors.
    for (const lang of ['he', 'en']) {
      const context = await browser.newContext({ locale: lang === 'he' ? 'he-IL' : 'en-US', serviceWorkers: 'block', viewport: { width: 400, height: 800 } });
      await context.addCookies([{ name: 'seferehov_session', value: S.readerToken, url: base }]);
      await context.addInitScript((l) => { try { localStorage.setItem('seferehov:lang', l); } catch { /* */ } }, lang);
      assert.deepEqual(await openScreen(context, { path: '/queue' }), []);
      const page = await context.newPage();
      await page.goto(`${base}/queue`);
      const card = page.locator('.sit.ask');
      await card.waitFor({ timeout: 10_000 });
      assert.match(await card.innerText(), lang === 'he' ? /איפה צולם הספר הזה/ : /Where was this book photographed\?/);
      assert.equal(await card.locator('[data-sit="library"]').count(), 0, 'the guessed library is not offered twice');
      assert.equal(await card.locator('[data-sit="right"]').count(), 1);
      await context.close();
    }

    const home = await post(`/api/captures/${sid}/situation`, { kind: 'home' });
    assert.equal(home.status, 200);
    const s1 = (await c.query('SELECT location_id, owner, situation FROM scans WHERE id = $1', [scan])).rows[0];
    assert.deepEqual(s1, { location_id: null, owner: 'mine', situation: null });
    const h1 = (await c.query('SELECT hints FROM capture_sessions WHERE id = $1', [sid])).rows[0].hints;
    assert.equal(h1.lat, undefined, 'no coordinates of a home are kept');
    const q2 = await (await fetch(`${base}/api/queue`, { headers: { cookie } })).json();
    assert.ok(!q2.situations.some((x) => x.session === sid), 'answered: no more question');

    // Another session, outdoors with no known library: the answer creates the library.
    const sid2 = randomUUID();
    await c.query(`INSERT INTO capture_sessions(id, user_id, guessed, hints, guess, status)
      VALUES ($1, $2, true, '{"lat":32.09,"lon":34.79,"acc":5}', '{"kind":"new_library","confidence":70,"why":[],"candidates":[]}', 'done')`, [sid2, S.reader]);
    const scan2 = (await c.query(`INSERT INTO scans(user_id, status, source, media, capture_id, situation, finished_at)
      VALUES ($1, 'done', 'photo', '[]', $2, 'ask', now()) RETURNING id`, [S.reader, sid2])).rows[0].id;
    await c.query(`INSERT INTO scan_items(scan_id, title, via) VALUES ($1, 'Box book', 'vision')`, [scan2]);
    const right = await post(`/api/captures/${sid2}/situation`, { kind: 'right' });
    assert.equal(right.status, 422, 'a new library is never taken without the reader saying so');
    const made = await post(`/api/captures/${sid2}/situation`, { kind: 'new_library', name: 'Corner box' });
    assert.equal(made.status, 200);
    const { code } = await made.json();
    const loc = (await c.query(`SELECT l.name, l.status FROM scans s JOIN locations l ON l.id = s.location_id WHERE s.id = $1`, [scan2])).rows[0];
    assert.equal(loc.name, 'Corner box');
    const near = await (await fetch(`${base}/api/locations/near?lat=32.09&lon=34.79`)).json();
    assert.equal(near.libraries[0].code, code, 'the new library is found near the photos');
  } finally { await c.end(); }
});

test('help check: two volunteers say right, the book is approved for its photographer', async () => {
  const c = new pg.Client(dbUrl);
  await c.connect();
  try {
    const volunteer = async (name) => {
      const id = (await c.query(`INSERT INTO users(email, screen_name, trust_level) VALUES ($1, $2, 0) RETURNING id`, [`${name}@example.com`, name])).rows[0].id;
      const token = randomBytes(24).toString('hex');
      await c.query(`INSERT INTO sessions(token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
        [createHash('sha256').update(token).digest(), id]);
      return { id: Number(id), cookie: `seferehov_session=${token}` };
    };
    const [a, b] = [await volunteer('Helper A'), await volunteer('Helper B')];
    const item = (await c.query(`INSERT INTO scan_items(scan_id, title, author, via, book_id, confidence, quality, crop_path, created_at)
      VALUES ($1, 'Deep Work', 'Cal Newport', 'vision', $2, 70, 'medium', 't/help-crop2.jpg', now() - interval '4 days') RETURNING id`, [S.helpScan, S.book2])).rows[0].id;
    const vote = (who, right) => fetch(`${base}/api/help/${item}`, { method: 'POST', headers: { cookie: who.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ right }) });
    const libs = await (await fetch(`${base}/api/help/libraries`, { headers: { cookie: a.cookie } })).json();
    assert.ok(libs.libraries.some((l) => l.code === S.code && l.n >= 2), JSON.stringify(libs));
    const list = await (await fetch(`${base}/api/help/l/${S.code}`, { headers: { cookie: a.cookie } })).json();
    assert.ok(list.items.some((i) => String(i.id) === String(item) && i.title === 'Deep Work'));
    const own = await fetch(`${base}/api/help/l/${S.code}`, { headers: { cookie: `seferehov_session=${S.readerToken}` } });
    assert.ok(!(await own.json()).items.length, 'the photographer is not offered their own books');
    assert.equal((await fetch(`${base}/api/help/${item}`, { method: 'POST', headers: { cookie: `seferehov_session=${S.readerToken}`, 'content-type': 'application/json' }, body: '{"right":true}' })).status, 404);
    const r1 = await (await vote(a, true)).json();
    assert.equal(r1.decided, null, 'one new volunteer does not decide alone');
    assert.equal((await vote(a, true)).status, 404, 'one vote per volunteer');
    const r2 = await (await vote(b, true)).json();
    assert.equal(r2.decided, 'approved');
    const row = (await c.query(`SELECT i.decision, i.decided_by::int, i.outcome, si.user_id::int AS credited
      FROM scan_items i LEFT JOIN sightings si ON si.id = i.sighting_id WHERE i.id = $1`, [item])).rows[0];
    assert.deepEqual(row, { decision: 'approved', decided_by: b.id, outcome: 'kept', credited: Number(S.reader) });
    const pts = (await c.query(`SELECT user_id::int, reason FROM karma_events WHERE ref_type = 'scan_item' AND ref_id = $1 ORDER BY user_id, reason`, [item])).rows;
    assert.deepEqual(pts, [{ user_id: a.id, reason: 'help_check' }, { user_id: a.id, reason: 'help_decided' }, { user_id: b.id, reason: 'help_check' }, { user_id: b.id, reason: 'help_decided' }]);
    // The screen: one book at a time, Right / Not this book / Skip, in both languages.
    for (const lang of ['he', 'en']) {
      const context = await browser.newContext({ locale: lang === 'he' ? 'he-IL' : 'en-US', serviceWorkers: 'block', viewport: { width: 400, height: 800 } });
      await context.addCookies([{ name: 'seferehov_session', value: S.adminToken, url: base }]);
      await context.addInitScript((l) => { try { localStorage.setItem('seferehov:lang', l); } catch { /* */ } }, lang);
      const page = await context.newPage();
      await page.goto(`${base}/l/${S.code}/help`);
      await page.locator('.help-check h1').waitFor({ timeout: 10_000 });
      assert.match(await page.locator('.help-check h1').innerText(), lang === 'he' ? /האם זה הספר שבתמונה/ : /Is this the book in the picture\?/);
      assert.equal(await page.locator('.decide button').count(), 3);
      await context.close();
    }
  } finally { await c.end(); }
});

test('back button: one step at a time, down to the map; "back to the library" does not pile up', async () => {
  const context = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' });
  const page = await context.newPage();
  const path = () => new URL(page.url()).pathname;
  await page.goto(`${base}/l/${S.code}`); // a shared link: the map is put under it
  await page.locator(`a[href="/l/${S.code}/b/${S.book}"]`).first().click();
  await page.waitForURL(`**/l/${S.code}/b/${S.book}`);
  await page.goBack();
  assert.equal(path(), `/l/${S.code}`); // the library, not the map
  await page.goForward();
  await page.waitForURL(`**/l/${S.code}/b/${S.book}`);
  await page.locator(`a[href="/l/${S.code}"]`).first().click(); // "← Back to <library>"
  await page.waitForURL(`**/l/${S.code}`);
  await page.goBack();
  assert.equal(path(), '/'); // went back down to the library: one more back is the map
  await context.close();
});

// A first visit takes the browser's language: Hebrew only when the browser lists Hebrew
// (a friend abroad got the app in Hebrew, 29 Nov 2026); a saved choice and ?lang= still win.
test('first visit: the browser\'s language, unless the reader chose one', async () => {
  const open = async (locale, { saved, query = '' } = {}) => {
    const context = await browser.newContext({ locale, serviceWorkers: 'block' });
    if (saved) await context.addInitScript((l) => { try { localStorage.setItem('seferehov:lang', l); } catch { /* */ } }, saved);
    const page = await context.newPage();
    await page.goto(`${base}/about${query}`);
    const early = [await page.getAttribute('html', 'lang'), await page.getAttribute('html', 'dir')];
    await page.locator('#view h1, #view h2').first().waitFor();
    const r = { early, lang: await page.getAttribute('html', 'lang'), title: await page.title(),
      manifest: await page.getAttribute('link[rel="manifest"]', 'href') };
    await context.close();
    return r;
  };
  const en = await open('en-US');
  assert.deepEqual(en.early, ['en', 'ltr']);
  assert.equal(en.lang, 'en');
  assert.match(en.title, /Seferehov/);
  assert.equal(en.manifest, '/manifest-en.json');
  const he = await open('he-IL');
  assert.deepEqual(he.early, ['he', 'rtl']);
  assert.match(he.title, /ספרחוב/);
  assert.equal(he.manifest, '/manifest.webmanifest');
  assert.equal((await open('fr-FR')).lang, 'en');
  assert.equal((await open('en-US', { saved: 'he' })).lang, 'he'); // chose Hebrew before: stays
  assert.equal((await open('he-IL', { saved: 'en' })).lang, 'en');
  assert.equal((await open('he-IL', { query: '?lang=en' })).lang, 'en');
});

test('automatic library names: tried when a signed-in reader opens the page, once, never for visitors, crawlers or the others', async () => {
  const c = new pg.Client(dbUrl);
  await c.connect();
  try {
    const tried = async (code) => (await c.query('SELECT auto_name_tried_at AS t, name FROM locations WHERE code = $1', [code])).rows[0];
    const open = (code, ua = 'Mozilla/5.0 (Linux; Android 14) Mobile', signedIn = true) => fetch(`${base}/api/locations/${code}`,
      { headers: { 'User-Agent': ua, ...(signedIn ? { Cookie: `seferehov_session=${S.readerToken}` } : {}) } });
    await Promise.all([open('AUTO01'), open('AUTO01')]); // two at once
    await open('AUTO02', 'Mozilla/5.0 (compatible; Googlebot/2.1)');
    await open('AUTO02', 'Lightpanda/1.0');
    await open('AUTO03', undefined, false); // a visitor (the 30 Nov scraper was one, on thousands of IPs)
    for (let i = 0; i < 20 && !(await tried('AUTO01')).t; i++) await sleep(250);
    const first = await tried('AUTO01');
    assert.ok(first.t, 'tried on the page view');
    assert.equal(first.name, null); // nothing outside: no name, tried again only after 2 hours
    await open('AUTO01');
    await sleep(500);
    assert.equal((await tried('AUTO01')).t.getTime(), first.t.getTime());
    assert.equal((await tried('AUTO02')).t, null, 'not for a crawler');
    assert.equal((await tried('AUTO03')).t, null, 'not for a visitor, and no pass over the other unnamed libraries');
    assert.equal((await tried(S.code)).t, null, 'a named library is never named');
  } finally { await c.end(); }
});

test('limits and suspects: a scraper IP is refused; impossible travel blocks a new reader; the admin clears them', async () => {
  const c = new pg.Client(dbUrl);
  await c.connect();
  try {
    // One public IP (through the proxy header the server trusts from 127.0.0.1) opening library pages: 60 a minute, then 429.
    const page = (ip) => fetch(`${base}/api/locations/${S.code}`, { headers: { 'X-Forwarded-For': ip, 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0' } });
    let last;
    for (let i = 0; i < 61; i++) last = await page('203.0.113.7');
    assert.equal(last.status, 429);
    const other = await fetch(`${base}/api/locations/${S.code}`, { headers: { 'X-Forwarded-For': '198.18.5.9', 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Safari/604.1', 'Accept-Language': 'he-IL' } });
    assert.equal(other.status, 200, 'another visitor (another browser, another network) is not affected');

    // A new reader at Tel Aviv's library, then at a library in Paris a minute later.
    const u = Number((await c.query(`INSERT INTO users(email, screen_name, signup_method) VALUES ('suspect@example.com', 'Suspect', 'email') RETURNING id`)).rows[0].id);
    const token = randomBytes(24).toString('hex');
    await c.query(`INSERT INTO sessions(token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [createHash('sha256').update(token).digest(), u]);
    await c.query(`INSERT INTO locations(code, name, geom, status, source) VALUES ('PARIS1', 'Paris box', ST_SetSRID(ST_MakePoint(2.3522, 48.8566), 4326), 'approved', 'osm')`);
    const own = (await c.query(`INSERT INTO locations(code, name, geom, status, created_by) VALUES ('SUSP01', 'Suspect box', ST_SetSRID(ST_MakePoint(34.7, 32.0), 4326), 'approved', $1) RETURNING id`, [u])).rows[0].id;
    const check = (code, lat, lon) => fetch(`${base}/api/locations/${code}/check`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `seferehov_session=${token}`, 'X-Forwarded-For': '198.51.100.20' }, body: JSON.stringify({ lat, lon, state: 'ok' }) });
    assert.equal((await check(S.code, 32.0801234, 34.7801234)).status, 200);
    assert.equal((await check('PARIS1', 48.8566123, 2.3522123)).status, 200);
    const sig = (await c.query(`SELECT signal, points FROM suspect_signals WHERE user_id = $1`, [u])).rows;
    assert.deepEqual(sig.map((r) => r.signal), ['travel']);
    assert.equal((await c.query('SELECT suspicion FROM users WHERE id = $1', [u])).rows[0].suspicion, 60);
    const third = await check(S.code, 32.0801234, 34.7801234);
    assert.equal(third.status, 403, 'blocked after the impossible travel');
    assert.equal((await third.json()).error, 'blocked');
    assert.equal((await c.query('SELECT status FROM locations WHERE id = $1', [own])).rows[0].status, 'pending', 'their library back to review, not deleted');
    for (let i = 0; i < 20 && !(await c.query(`SELECT 1 FROM mail_log WHERE kind = 'suspect_blocked'`)).rowCount; i++) await sleep(100);
    assert.ok((await c.query(`SELECT 1 FROM mail_log WHERE kind = 'suspect_blocked' AND to_addr = 'admin@example.com'`)).rowCount, 'the admin was told (mail_log)');

    // The admin: the reader with the score, then clear and trust.
    const admin = { Cookie: `seferehov_session=${S.adminToken}` };
    const list = await (await fetch(`${base}/api/admin/readers`, { headers: admin })).json();
    const row = list.readers.find((r) => r.id === u);
    assert.equal(row.suspicion, 60);
    assert.equal(row.blocked, true);
    const blocks = await (await fetch(`${base}/api/admin/blocks`, { headers: admin })).json();
    assert.ok(blocks.blocks.some((b) => b.kind === 'user' && b.value === String(u) && b.active));
    const cleared = await fetch(`${base}/api/admin/readers/${u}/clear`, { method: 'POST', headers: { ...admin, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(cleared.status, 200);
    assert.equal((await c.query('SELECT status FROM locations WHERE id = $1', [own])).rows[0].status, 'approved', 'content back');
    assert.equal((await c.query('SELECT trust_level FROM users WHERE id = $1', [u])).rows[0].trust_level, 1);
    assert.equal((await check(S.code, 32.0801234, 34.7801234)).status, 200, 'can write again');
    const mails = await (await fetch(`${base}/api/admin/mail-log`, { headers: admin })).json();
    assert.ok(mails.mails.some((m) => m.kind === 'suspect_blocked'));
  } finally { await c.end(); }
});

test('trust: the admin sets a reader\'s level (never admin, never user 1); a new reader is trusted automatically', async () => {
  const c = new pg.Client(dbUrl);
  await c.connect();
  try {
    const admin = { Cookie: `seferehov_session=${S.adminToken}`, 'Content-Type': 'application/json' };
    const u = Number((await c.query(`INSERT INTO users(email, screen_name, signup_method, created_at) VALUES ('trust@example.com', 'Trusty', 'email', now() - interval '8 days') RETURNING id`)).rows[0].id);
    const set = (id, level, headers = admin) => fetch(`${base}/api/admin/readers/${id}/trust`, { method: 'POST', headers, body: JSON.stringify({ level }) });
    assert.equal((await set(u, 2)).status, 200);
    assert.equal((await c.query('SELECT trust_level FROM users WHERE id = $1', [u])).rows[0].trust_level, 2);
    const a = (await c.query(`SELECT user_id, detail FROM audit_log WHERE action = 'set_trust' AND ref_id = $1 ORDER BY id DESC LIMIT 1`, [u])).rows[0];
    assert.deepEqual([Number(a.user_id), a.detail], [Number(S.admin), { from: 0, to: 2 }]);
    assert.equal((await set(u, 3)).status, 400, 'admin only from ADMIN_EMAILS');
    assert.equal((await set(S.admin, 1)).status, 400, 'never user 1');
    assert.equal((await set(u, 1, { Cookie: `seferehov_session=${S.readerToken}`, 'Content-Type': 'application/json' })).status, 403, 'admins only');
    assert.equal((await set(u, 0)).status, 200);
    const list = await (await fetch(`${base}/api/admin/readers`, { headers: admin })).json();
    assert.equal(list.readers.find((r) => r.id === u).trust_change.action, 'set_trust');

    // 19 home books approved by the reader and one book report waiting: the admin approves it, the 20th.
    for (let i = 0; i < 19; i++) await c.query('INSERT INTO my_books(user_id, book_id) VALUES ($1, $2)', [u, S.book3]);
    const pending = (await c.query(`INSERT INTO sightings(book_id, location_id, user_id, kind, status) VALUES ($1, $2, $3, 'seen', 'pending') RETURNING id`, [S.book, S.location, u])).rows[0].id;
    const left = await (await fetch(`${base}/api/admin/readers/${u}/auto-trust`, { headers: admin })).json();
    assert.equal(left.ok, false);
    assert.match(left.why.join(), /19 of 20/);
    assert.equal((await fetch(`${base}/api/review/sighting/${pending}`, { method: 'POST', headers: admin, body: '{"decision":"approved"}' })).status, 200);
    for (let i = 0; i < 50 && (await c.query('SELECT trust_level FROM users WHERE id = $1', [u])).rows[0].trust_level === 0; i++) await sleep(100);
    assert.equal((await c.query('SELECT trust_level FROM users WHERE id = $1', [u])).rows[0].trust_level, 1, 'trusted automatically');
    assert.ok((await c.query(`SELECT 1 FROM audit_log WHERE action = 'auto_trust' AND ref_id = $1`, [u])).rowCount);
    for (let i = 0; i < 20 && !(await c.query(`SELECT 1 FROM mail_log WHERE kind = 'auto_trust' AND user_id = $1`, [u])).rowCount; i++) await sleep(100);
    assert.equal((await c.query(`SELECT count(*)::int AS n FROM mail_log WHERE kind = 'auto_trust' AND user_id = $1`, [u])).rows[0].n, 1, 'one e-mail to the admin');
  } finally { await c.end(); }
});

test('review queue: a book report read from a shelf photo shows its spine, the shelf photo with the outline, and when it was taken', async () => {
  const c = new pg.Client(dbUrl);
  await c.connect();
  try {
    const sid = randomUUID();
    await c.query(`INSERT INTO capture_sessions(id, user_id, location_id, status) VALUES ($1, $2, $3, 'done')`, [sid, S.reader, S.location]);
    const scan = (await c.query(`INSERT INTO scans(user_id, location_id, status, source, media, capture_id, place_how, finished_at)
      VALUES ($1, $2, 'done', 'photo', '[]', $3, 'unknown', now()) RETURNING id`, [S.reader, S.location, sid])).rows[0].id;
    await c.query(`INSERT INTO capture_shots(session_id, seq, meta, path, scan_id, taken_at, created_at) VALUES ($1, 0, '{"how":"file"}', '0.img', $2, now() - interval '3 hours', now() - interval '1 hour')`, [sid, scan]);
    const s = (await c.query(`INSERT INTO sightings(book_id, location_id, user_id, kind, status) VALUES ($1, $2, $3, 'seen', 'pending') RETURNING id`, [S.book2, S.location, S.reader])).rows[0].id;
    await c.query(`INSERT INTO scan_items(scan_id, title, author, via, book_id, decision, sighting_id, crop_path, frame_path, spot, auto)
      VALUES ($1, 'Deep Work', 'Cal Newport', 'vision', $2, 'approved', $3, 't/ev-crop.jpg', 't/scan-e2e-1_x.jpg', '{"poly":[[0.1,0.1],[0.2,0.1],[0.2,0.9],[0.1,0.9]]}', true)`, [scan, S.book2, s]);
    const admin = { Cookie: `seferehov_session=${S.adminToken}` };
    const r = await (await fetch(`${base}/api/review`, { headers: admin })).json();
    const e = r.sightings.find((x) => x.id === Number(s))?.evidence;
    assert.ok(e, 'evidence for the admin');
    assert.equal(e.crop, '/uploads/t/ev-crop.jpg');
    assert.equal(e.shelf, '/uploads/t/scan-e2e-1_x.jpg');
    assert.deepEqual(e.poly, [[0.1, 0.1], [0.2, 0.1], [0.2, 0.9], [0.1, 0.9]]);
    assert.equal(e.place_how, 'unknown');
    assert.ok(Math.abs(e.delay_s - 7200) < 5, `taken 2 h before upload: ${e.delay_s}`);
    // The screen shows it, in both languages, without errors.
    for (const lang of ['he', 'en']) {
      const context = await browser.newContext({ locale: lang === 'he' ? 'he-IL' : 'en-US', serviceWorkers: 'block', viewport: { width: 400, height: 800 } });
      await context.addCookies([{ name: 'seferehov_session', value: S.adminToken, url: base }]);
      await context.addInitScript((l) => { try { localStorage.setItem('seferehov:lang', l); } catch { /* */ } }, lang);
      const page = await context.newPage();
      await page.goto(`${base}/review`);
      const li = page.locator(`li[data-type="sighting"][data-id="${s}"]`);
      await li.waitFor({ timeout: 10_000 });
      assert.equal(await li.locator('.spine-wide img').count(), 1);
      assert.match(await li.innerText(), lang === 'he' ? /צולם 2 שעות לפני ההעלאה/ : /photo taken 2 h before upload/);
      await li.locator('[data-shelf]').click();
      // The shelf photo with the spine pulled out of it (shelfplay.js), its outline on the photo.
      assert.equal(await li.locator('.ev-play .sp-out').count(), 1);
      await context.close();
    }
  } finally { await c.end(); }
});

test('gallery photos: when and where they were taken is kept per photo at a library, never the place for home books', async () => {
  const c = new pg.Client(dbUrl);
  await c.connect();
  try {
    const jpeg = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#777' } }).jpeg().toBuffer();
    const send = async (fields) => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
      form.append('photo', new Blob([jpeg], { type: 'image/jpeg' }), 'photo.jpg');
      return fetch(`${base}/api/captures`, { method: 'POST', headers: { cookie: `seferehov_session=${S.readerToken}` }, body: form });
    };
    const exif = { taken_at: '2026-11-30T07:13:00.000Z', photo_lat: 32.0801, photo_lon: 34.7801, meta: '{"how":"file"}', seq: 0, at: '' };
    const atLib = randomUUID(), home = randomUUID();
    assert.equal((await send({ session: atLib, code: S.code, kind: 'seen', lang: 'en', lat: 48.85, lon: 2.35, ...exif })).status, 200);
    assert.equal((await send({ session: home, owner: 'mine', lang: 'en', ...exif })).status, 200);
    const shot = async (sid) => (await c.query('SELECT taken_at, photo_lat, photo_lon FROM capture_shots WHERE session_id = $1', [sid])).rows[0];
    const a = await shot(atLib), h = await shot(home);
    assert.equal(a.taken_at.toISOString(), '2026-11-30T07:13:00.000Z');
    assert.deepEqual([a.photo_lat, a.photo_lon], [32.0801, 34.7801]);
    assert.equal(h.taken_at.toISOString(), '2026-11-30T07:13:00.000Z');
    assert.deepEqual([h.photo_lat, h.photo_lon], [null, null], 'no coordinates of a home');
    await c.query('DELETE FROM capture_sessions WHERE id = ANY($1::uuid[])', [[atLib, home]]); // not sorted in this test
  } finally { await c.end(); }
});


// --- The map home (stage 1 of docs/UX_REDESIGN_PLAN.md): one search box, the sheet, one tap. ----

test('search: books, libraries and towns, in Hebrew and Latin letters; nothing private or unapproved', async () => {
  const c = new pg.Client(dbUrl);
  await c.connect();
  try {
    const one = async (sql, args) => (await c.query(sql, args)).rows[0];
    const lib = async (code, name, status, lon, lat, extra = '') => (await one(
      `INSERT INTO locations(code, name, geom, status, created_by${extra ? ', merged_into' : ''}) VALUES ($1, $2, ST_SetSRID(ST_MakePoint($3, $4), 4326), $5, $6${extra ? `, ${extra}` : ''}) RETURNING id`,
      [code, name, lon, lat, status, S.reader])).id;
    const palms = await lib('PALM01', 'ספריית הדקלים', 'approved', 34.79, 32.07);
    const secret = await lib('SECR01', 'Secret pending box', 'pending', 34.781, 32.081);
    await lib('GONE01', 'Removed corner box', 'removed', 34.782, 32.082);
    await lib('MERG01', 'Merged twin box', 'approved', 34.783, 32.083, String(palms));
    const sagan = (await one(`INSERT INTO books(title, authors, source) VALUES ('Pale Blue Dot', ARRAY['Carl Sagan'], 'test') RETURNING id`)).id;
    await c.query(`INSERT INTO sightings(book_id, location_id, user_id, kind, status) VALUES ($1, $2, $3, 'seen', 'approved')`, [sagan, palms, S.reader]);
    const hidden = (await one(`INSERT INTO books(title, authors, source) VALUES ('Zebra secrets', ARRAY['Nobody Known'], 'test') RETURNING id`)).id;
    await c.query(`INSERT INTO sightings(book_id, location_id, user_id, kind, status) VALUES ($1, $2, $3, 'seen', 'approved')`, [hidden, secret, S.reader]);
    const waiting = (await one(`INSERT INTO books(title, authors, source) VALUES ('Quokka waiting', ARRAY['Nobody Known'], 'test') RETURNING id`)).id;
    await c.query(`INSERT INTO sightings(book_id, location_id, user_id, kind, status) VALUES ($1, $2, $3, 'seen', 'pending')`, [waiting, palms, S.reader]);

    const search = async (params, cookie = '') => {
      const res = await fetch(`${base}/api/search?${new URLSearchParams(params)}`, { headers: { cookie } });
      assert.equal(res.status, 200);
      return res.json();
    };
    // A Hebrew title: the book, the library that has it with its place on the map, a pin.
    const he = await search({ q: 'אני הורג', lat: 32.08, lon: 34.78 });
    const book = he.books.find((b) => b.id === Number(S.book));
    assert.ok(book, JSON.stringify(he.books));
    const at = book.places.find((p) => p.code === S.code);
    assert.ok(at && Math.abs(at.lat - 32.08) < 1e-6 && Math.abs(at.lon - 34.78) < 1e-6 && at.distance_m < 50, JSON.stringify(book.places));
    assert.ok(he.pins.some((p) => p.code === S.code && p.n >= 1));
    assert.ok('img' in book && 'spine' in book, 'a picture for the result row (SFR-LP-03)');
    // Latin letters, an author, any case.
    const en = await search({ q: 'SAGAN', lang: 'en' });
    assert.deepEqual(en.books.map((b) => b.title), ['Pale Blue Dot']);
    assert.deepEqual(en.pins.map((p) => p.code), ['PALM01']);
    // Libraries by name (Hebrew and Latin) and by code; towns.
    assert.equal((await search({ q: 'הדקלים' })).libraries[0]?.code, 'PALM01');
    assert.ok((await search({ q: 'Open-data' })).libraries.some((l) => l.code === 'OSM001'));
    assert.equal((await search({ q: S.code.toLowerCase() })).libraries[0]?.code, S.code);
    assert.equal((await search({ q: 'tel', lang: 'en' })).places[0]?.name, 'Tel Aviv');
    assert.equal((await search({ q: 'תל אב' })).places[0]?.name, 'תל אביב');
    // Nothing: empty lists; one letter: nothing asked.
    assert.deepEqual(await search({ q: 'qqxxzzww' }), { books: [], libraries: [], places: [], pins: [] });
    assert.deepEqual(await search({ q: 'א' }), { books: [], libraries: [], places: [], pins: [] });
    // Never: a library waiting for review (not even for the reader who added it), a removed or
    // merged one, a book only there, a report waiting for review, a book on a home shelf.
    for (const cookie of ['', `seferehov_session=${S.readerToken}`]) {
      for (const q of ['Secret pending', 'Removed corner', 'Merged twin']) assert.deepEqual((await search({ q }, cookie)).libraries, [], q);
      for (const q of ['Zebra secrets', 'Quokka waiting', 'Home shelf book']) assert.deepEqual((await search({ q }, cookie)).books, [], q);
    }
    const all = JSON.stringify(await search({ q: 'box' }));
    assert.ok(!/SECR01|GONE01|MERG01/.test(all), all);
    // "Search this area": the books on the shelves in the box; none in a box far away.
    const area = await search({ bbox: '34.77,32.07,34.80,32.09' });
    assert.ok(area.books.some((b) => b.id === Number(S.book)) && area.books.some((b) => b.title === 'Pale Blue Dot'));
    assert.ok(!area.books.some((b) => b.title === 'Zebra secrets'));
    assert.deepEqual((await search({ bbox: '2.3,48.8,2.4,48.9' })).books, []);
    assert.deepEqual((await search({ q: 'sagan', bbox: '2.3,48.8,2.4,48.9' })).books, []);
  } finally { await c.end(); }
});

const phone = async ({ signedIn = false } = {}) => {
  const context = await browser.newContext({ locale: 'he-IL', serviceWorkers: 'block', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  if (signedIn) await context.addCookies([{ name: 'seferehov_session', value: S.readerToken, url: base }]);
  await context.addInitScript(() => { try { localStorage.setItem('seferehov:lang', 'he'); localStorage.setItem('seferehov:comicSeen', '1'); } catch { /* */ } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { context, page, errors };
};
const sheetHeight = (page) => page.locator('.sheet').getAttribute('data-h');

test('map search: typing a title suggests it; Enter lists the results in the sheet and lights up the libraries; a result opens its library; Back goes down step by step', { timeout: 60_000 }, async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${base}/?at=32.08,34.78,13`);
  const box = page.locator('.ms-input');
  assert.equal(await box.getAttribute('placeholder'), 'חיפוש ספר, סופר, ספרייה או עיר');
  await box.pressSequentially('אני הור', { delay: 30 });
  await page.locator('.ms-sugg [role=option]').first().waitFor({ timeout: 10_000 });
  assert.match(await page.locator('.ms-sugg').innerText(), /אני הורג/);
  await box.press('Enter');
  await page.locator('.sheet .ms-row').first().waitFor({ timeout: 10_000 });
  assert.equal(await sheetHeight(page), 'half');
  assert.match(await page.locator('.sheet').innerText(), /אני הורג[\s\S]*Test library/);
  assert.ok(await page.locator('#map .pin.hit').count() >= 1, 'the library with the book is lit up');
  assert.match(page.url(), /\/\?q=/);
  await page.locator('.sheet .ms-row[data-book]').first().click();
  await page.locator('.sheet .ls').waitFor({ timeout: 10_000 });
  assert.match(await page.locator('.sheet .ls h2').innerText(), /Test library/);
  assert.match(await page.locator('.sheet .ls-found').innerText(), /אני הורג/);
  await page.goBack(); // the library → the results
  await page.locator('.sheet .ms-row').first().waitFor();
  await page.goBack(); // the results → the map
  await page.waitForFunction("document.querySelector('.sheet')?.dataset.h === 'peek'");
  assert.ok(new URL(page.url()).pathname === '/' && !new URL(page.url()).searchParams.has('q'), page.url());
  assert.equal(await page.locator('#map .pin.hit').count(), 0, 'the search is cleared');
  assert.equal(await box.inputValue(), '');
  // The old search page's links open the map with the search filled in.
  await page.goto(`${base}/search?q=${encodeURIComponent('אני הורג')}&km=5&at=32.08,34.78`);
  await page.locator('.sheet .ms-row').first().waitFor({ timeout: 10_000 });
  assert.equal(await box.inputValue(), 'אני הורג');
  assert.deepEqual(errors, []);
  await context.close();
});

test('one tap on a library pin opens it in the sheet; swiping up shows the whole library at /l/<code>; Back lowers, then closes', { timeout: 60_000 }, async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${base}/?at=32.08,34.78,19`);
  const pinEl = page.locator('.leaflet-marker-icon[title="Test library"]');
  await pinEl.waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('.leaflet-popup').count(), 0);
  await pinEl.click();
  await page.locator('.sheet .ls').waitFor({ timeout: 10_000 });
  assert.equal(await sheetHeight(page), 'half');
  assert.equal(await page.locator('.leaflet-popup').count(), 0, 'no popup: one tap');
  const text = await page.locator('.sheet .ls').innerText();
  assert.match(text, /Test library/);
  assert.match(text, /צילום מדף/);
  assert.match(text, /ניווט/);
  await page.locator('.ls-more-btn').click();
  assert.match(await page.locator('.ls-more').innerText(), /עריכת|הספרייה איננה/);
  // Up: drag the top of the sheet to the top of the screen.
  const top = await page.locator('.sheet-top').boundingBox();
  await page.mouse.move(top.x + top.width / 2, top.y + 10);
  await page.mouse.down();
  await page.mouse.move(top.x + top.width / 2, 60, { steps: 8 });
  await page.mouse.up();
  await page.waitForURL(`**/l/${S.code}`);
  await page.locator('.sheet .page h1').waitFor({ timeout: 10_000 });
  assert.equal(await sheetHeight(page), 'full');
  await page.goBack();
  await page.waitForFunction("document.querySelector('.sheet')?.dataset.h === 'half'");
  assert.equal(new URL(page.url()).pathname, '/');
  await page.goBack();
  await page.waitForFunction("document.querySelector('.sheet')?.dataset.h === 'peek'");
  // The keyboard: the handle raises the sheet, Escape lowers it.
  await page.locator('.sheet-handle').focus();
  await page.keyboard.press('ArrowUp');
  assert.equal(await sheetHeight(page), 'half');
  await page.keyboard.press('Escape');
  await page.waitForFunction("document.querySelector('.sheet')?.dataset.h === 'peek'");
  assert.deepEqual(errors, []);
  await context.close();
});

test('a long press on the map opens "add a library" at that point', { timeout: 60_000 }, async () => {
  const { context, page, errors } = await phone({ signedIn: true });
  await page.goto(`${base}/?at=31.5,35.1,16`); // nothing near
  await page.locator('.sheet').waitFor();
  await page.waitForTimeout(500);
  await page.mouse.move(195, 330);
  await page.mouse.down();
  await page.waitForTimeout(900);
  await page.mouse.up();
  await page.waitForURL(/\/add\?at=31\.\d+,35\.\d+$/, { timeout: 10_000 });
  const [lat, lon] = new URL(page.url()).searchParams.get('at').split(',').map(Number);
  assert.ok(Math.abs(lat - 31.5) < 0.01 && Math.abs(lon - 35.1) < 0.01, page.url());
  await page.locator('#gps').waitFor({ state: 'attached' });
  assert.match(await page.locator('#gps').textContent(), /המקום שבחרתם במפה/);
  await page.goBack();
  await page.locator('.ms-input').waitFor();
  assert.equal(new URL(page.url()).pathname, '/');
  assert.deepEqual(errors, []);
  await context.close();
});

test('the menu is short: profile, tasks, top and help, offers, about, settings (and admin)', async () => {
  const { context, page } = await phone({ signedIn: true });
  await page.goto(`${base}/`);
  await page.locator('.ms-menu').click();
  const items = await page.locator('.menu li:not([hidden]) a').allInnerTexts();
  assert.ok(items.length <= 6, items.join(' | '));
  assert.ok(!items.some((x) => /חיפוש ספר|^\s*מפה/.test(x)), items.join(' | '));
  await context.close();
});

// A finger swipe through CDP (Playwright's touchscreen only taps).
const swipeAt = async (page, x, y, dx) => {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, px) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: px, y }] });
  await touch('touchStart', x);
  for (let i = 1; i <= 8; i++) await touch('touchMove', x + (dx * i) / 8);
  await touch('touchEnd');
  await cdp.detach();
};

test('the shelf: a swipe that starts anywhere on the page (not only on the photo) brings the next book', { timeout: 60_000 }, async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${base}/l/${S.code}/shelf?book=1`);
  const cap = page.locator('.sp-cap');
  await page.locator('.sp-cap b').waitFor({ timeout: 15_000 });
  const first = await cap.innerText();
  const h1 = await page.locator('.shelf-page h1').boundingBox();
  await swipeAt(page, 300, h1.y + h1.height / 2, -200); // on the title, above the photo
  await page.waitForFunction(`document.querySelector('.sp-cap')?.innerText !== ${JSON.stringify(first)}`, null, { timeout: 10_000 });
  if (process.env.E2E_SHOTS) await page.screenshot({ path: join(process.env.E2E_SHOTS, 'shelf-swipe.png') });
  assert.deepEqual(errors, []);
  await context.close();
});

test('profile: the picture and the name; tapping the name edits it, tapping the picture opens its sheet', { timeout: 60_000 }, async () => {
  const { context, page, errors } = await phone({ signedIn: true });
  await page.goto(`${base}/me`);
  await page.locator('.me-head h1').waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('.me-name-form').isVisible(), false, 'no field until the name is tapped');
  assert.equal(await page.locator('input[type=file]').count(), 0, 'no upload button until the picture is tapped');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: join(process.env.E2E_SHOTS, 'me.png'), fullPage: true });
  await page.locator('#name-show').tap();
  const input = page.locator('.me-name-form input');
  await input.waitFor({ state: 'visible' });
  await input.fill('Reader2');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: join(process.env.E2E_SHOTS, 'me-name.png') });
  await page.locator('.me-name-form .btn.primary').tap();
  await page.waitForFunction("document.querySelector('.me-head h1')?.textContent === 'Reader2'");
  await page.locator('#pic').tap();
  await page.locator('.me-pic-sheet input[type=file]').waitFor({ state: 'attached' });
  if (process.env.E2E_SHOTS) await page.screenshot({ path: join(process.env.E2E_SHOTS, 'me-pic.png') });
  await page.goBack(); // the phone's Back closes the sheet, stays on the page
  await page.locator('.me-pic-sheet').waitFor({ state: 'detached' });
  assert.equal(new URL(page.url()).pathname, '/me');
  await page.locator('#watches-box summary').tap();
  await page.locator('#watches li').first().waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test('queue: a home book already in My books is marked, and "the same copy" closes it without adding one', { timeout: 60_000 }, async () => {
  const c = new pg.Client(dbUrl);
  await c.connect();
  const { context, page, errors } = await phone();
  try {
    // A reader of their own: the others' queues hold books left by the tests above.
    const u = (await c.query(`INSERT INTO users(email, screen_name) VALUES ('twice@example.com', 'Twice') RETURNING id`)).rows[0].id;
    const token = randomBytes(24).toString('hex');
    await c.query(`INSERT INTO sessions(token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [createHash('sha256').update(token).digest(), u]);
    await context.addCookies([{ name: 'seferehov_session', value: token, url: base }]);
    await c.query('INSERT INTO my_books(user_id, book_id) VALUES ($1, $2)', [u, S.book3]);
    const id = (await c.query(`INSERT INTO scans(user_id, status, source, owner, media, started_at, finished_at) VALUES ($1, 'done', 'photo', 'mine', '[]', now(), now()) RETURNING id`, [u])).rows[0].id;
    await c.query(`INSERT INTO scan_items(scan_id, title, author, via, book_id, confidence, quality) VALUES ($1, 'Home shelf book', 'Some Author', 'vision', $2, 75, 'high')`, [id, S.book3]);
    await page.goto(`${base}/queue`);
    await page.locator('.owned [data-same]').waitFor({ timeout: 10_000 });
    if (process.env.E2E_SHOTS) await page.screenshot({ path: join(process.env.E2E_SHOTS, 'queue-owned.png') });
    await sleep(800); // taps on a book just shown are ignored for a moment
    await page.locator('.owned [data-same]').tap();
    await page.locator('.undo-line').waitFor({ timeout: 10_000 });
    assert.match(await page.locator('.undo-line').innerText(), /אותו עותק/);
    assert.equal((await c.query('SELECT count(*)::int AS n FROM my_books WHERE user_id = $1', [u])).rows[0].n, 1, 'no second copy');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await c.end();
  }
});

test('sticker QR: a first-time visitor is welcomed at the library; next time it opens the library; a new sticker is placed for points', { timeout: 60_000 }, async () => {
  const c = new pg.Client(dbUrl);
  await c.connect();
  // No storage set up: this phone has never opened Seferehov.
  const context = await browser.newContext({ locale: 'he-IL', serviceWorkers: 'block', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await c.query(`INSERT INTO stickers(code, batch, location_id, placed_at) VALUES ('E2E2K', 'e2e', $1, now()), ('E2E3K', 'e2e', NULL, NULL)`, [S.location]);
    await page.goto(`${base}/K/E2E2K`);
    await page.locator('.sticker-hello h1').waitFor({ timeout: 10_000 });
    assert.match(await page.locator('.sticker-page').innerText(), /Test library/);
    assert.equal(await page.locator(`.sticker-page a[href="/l/${S.code}"]`).count(), 1);
    if (process.env.E2E_SHOTS) await page.screenshot({ path: join(process.env.E2E_SHOTS, 'sticker-welcome.png'), fullPage: true });
    // The second visit: straight to the library.
    await page.goto(`${base}/k/e2e2k`);
    await page.waitForURL(`${base}/l/${S.code}`, { timeout: 10_000 });

    // A new sticker, scanned by a signed-in reader standing at the library.
    await context.addCookies([{ name: 'seferehov_session', value: S.readerToken, url: base }]);
    await context.grantPermissions(['geolocation'], { origin: base });
    await context.setGeolocation({ latitude: 32.08, longitude: 34.78, accuracy: 10 });
    await page.goto(`${base}/K/E2E3K`);
    await page.locator('[data-place]').waitFor({ timeout: 10_000 });
    if (process.env.E2E_SHOTS) await page.screenshot({ path: join(process.env.E2E_SHOTS, 'sticker-new.png'), fullPage: true });
    await page.locator('[data-place]').tap();
    await page.waitForURL(`${base}/l/${S.code}`, { timeout: 10_000 });
    const row = (await c.query(`SELECT location_id, placed_by FROM stickers WHERE code = 'E2E3K'`)).rows[0];
    assert.equal(row.location_id, S.location);
    assert.equal(row.placed_by, S.reader);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await c.end();
  }
});

test('sticker QR /K (#114): a first-time phone is welcomed and finds the library it stands at; a returning phone goes straight to it', { timeout: 60_000 }, async () => {
  const context = await browser.newContext({ locale: 'he-IL', serviceWorkers: 'block', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await context.grantPermissions(['geolocation'], { origin: base });
  await context.setGeolocation({ latitude: 32.08, longitude: 34.78, accuracy: 10 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(`${base}/K`);
    await page.locator('[data-find]').waitFor({ timeout: 10_000 });
    if (process.env.E2E_SHOTS) await page.screenshot({ path: join(process.env.E2E_SHOTS, 'sticker-k-welcome.png'), fullPage: true });
    await page.locator('[data-find]').tap();
    await page.locator(`.sticker-page a[href="/l/${S.code}"]`).waitFor({ timeout: 10_000 });
    assert.match(await page.locator('.sticker-page').innerText(), /Test library/);
    if (process.env.E2E_SHOTS) await page.screenshot({ path: join(process.env.E2E_SHOTS, 'sticker-k-library.png'), fullPage: true });
    // Second visit on the same phone, the position already shared: straight to the library.
    await page.goto(`${base}/k`);
    await page.waitForURL(`${base}/l/${S.code}`, { timeout: 10_000 });
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});
