// The app on your laptop in a few minutes, without a graphics card or any of the models
// (SFR-GH-04, #78). npm run demo
//
// What it does:
//   1. a Postgres + PostGIS container of its own (seferehov-demo-db, port 5471; kept between
//      runs, `npm run demo -- --fresh` starts it again empty);
//   2. every migration, then sample data once: 6 street libraries in Tel Aviv, about 30 books with
//      spine pictures drawn here (no real photos), a reader, and a read shelf photo waiting in the
//      reader's queue;
//   3. the built web app (npm run build, if missing) and the API on http://localhost:3870, with
//      nothing outside asked (NO_OUTSIDE=1: no vision model, no OCR, no catalogues, no mail).
// It prints a sign-in link for demo@example.com (an admin here). Browsing, search, library and
// book pages, the queue, approving books and the admin pages all work. Reading a new photo needs
// the models (docs/FEATURES.md, "Production"): a photo sent in the demo waits in line.
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import pg from 'pg';
import sharp from 'sharp';

const ROOT = resolve(import.meta.dirname, '..');
const DATA = join(ROOT, 'demo', 'data');
const PORT = Number(process.env.DEMO_PORT ?? 3870);
const DB_PORT = Number(process.env.DEMO_DB_PORT ?? 5471);
const CONTAINER = 'seferehov-demo-db';
const BASE = `http://localhost:${PORT}`;
const DB = `postgres://seferehov:seferehov@127.0.0.1:${DB_PORT}/seferehov`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (s) => console.log(`\x1b[36m[demo]\x1b[0m ${s}`);

const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function startDb() {
  if (process.argv.includes('--fresh')) {
    try { docker('rm', '-f', CONTAINER); } catch { /* none */ }
    rmSync(DATA, { recursive: true, force: true });
  }
  let state = '';
  try { state = docker('inspect', '-f', '{{.State.Running}}', CONTAINER); } catch { /* none yet */ }
  if (state === 'true') return;
  if (state === 'false') { docker('start', CONTAINER); return; }
  say('starting the database (first time: downloads postgis/postgis, about 150 MB)');
  docker('run', '-d', '--name', CONTAINER, '-e', 'POSTGRES_DB=seferehov', '-e', 'POSTGRES_USER=seferehov',
    '-e', 'POSTGRES_PASSWORD=seferehov', '-p', `127.0.0.1:${DB_PORT}:5432`, 'postgis/postgis:16-3.4-alpine');
}
async function waitDb() {
  for (let i = 0; i < 90; i++) {
    const c = new pg.Client(DB);
    try { await c.connect(); await c.query('SELECT postgis_version()'); await c.end(); return; } catch { await c.end().catch(() => {}); await sleep(1000); }
  }
  throw new Error('the database did not start (is Docker running?)');
}

// ---- sample data ----------------------------------------------------------------------------
const LIBRARIES = [
  ['DEMO01', 'Demo: Rothschild boulevard book box', 34.7745, 32.0636],
  ['DEMO02', 'Demo: Dizengoff square shelf', 34.7741, 32.0778],
  ['DEMO03', 'Demo: Yarkon park little library', 34.8003, 32.0989],
  ['DEMO04', 'Demo: Florentin corner cabinet', 34.7685, 32.0565],
  ['DEMO05', 'Demo: Ramat Aviv lobby shelf', 34.7985, 32.1130],
  ['DEMO06', 'Demo: Jaffa port book swap', 34.7510, 32.0530],
];
const BOOKS = [
  ['שירת הזמיר', 'חיים נחמן ביאליק'], ['אהבת ציון', 'אברהם מאפו'], ['תמול שלשום', 'ש"י עגנון'], ['מסעות בנימין השלישי', 'מנדלי מוכר ספרים'],
  ['טוביה החולב', 'שלום עליכם'], ['בדד', 'יוסף חיים ברנר'], ['ספר הבדיחה והחידוד', 'אלתר דרויאנוב'], ['ילדי הארץ', 'רחל'],
  ['כתבים', 'אחד העם'], ['שירים', 'לאה גולדברג'], ['פרדס', 'דבורה בארון'], ['מעבר לגבולות', 'אורי צבי גרינברג'],
  ['Pride and Prejudice', 'Jane Austen'], ['Moby-Dick', 'Herman Melville'], ['The Odyssey', 'Homer'], ['Middlemarch', 'George Eliot'],
  ['Great Expectations', 'Charles Dickens'], ['Anna Karenina', 'Leo Tolstoy'], ['Don Quixote', 'Miguel de Cervantes'], ['Frankenstein', 'Mary Shelley'],
  ['Walden', 'Henry David Thoreau'], ['The Time Machine', 'H. G. Wells'], ['Little Women', 'Louisa May Alcott'], ['Dracula', 'Bram Stoker'],
  ['Jane Eyre', 'Charlotte Brontë'], ['The Count of Monte Cristo', 'Alexandre Dumas'], ['Treasure Island', 'Robert Louis Stevenson'],
  ['Alice in Wonderland', 'Lewis Carroll'], ['The War of the Worlds', 'H. G. Wells'], ['Crime and Punishment', 'Fyodor Dostoevsky'],
];
const COLOURS = ['#7b2d26', '#1f4e79', '#2e6b3a', '#a0522d', '#4b3b6b', '#b8860b', '#225560', '#8b3a62', '#3c3c3c', '#c0504d'];
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// A spine, level (as the app shows it): the title and the author on a coloured band.
async function spine(title, author, k, file) {
  const w = 1400, h = 180, bg = COLOURS[k % COLOURS.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <rect width="${w}" height="${h}" fill="${bg}"/><rect y="10" width="${w}" height="6" fill="#e8d9a8" opacity=".7"/>
    <rect y="${h - 16}" width="${w}" height="6" fill="#e8d9a8" opacity=".7"/>
    <text x="${w * 0.38}" y="${h / 2 + 22}" font-family="DejaVu Sans, Arial, sans-serif" font-size="58" font-weight="bold" fill="#f6f0e0" text-anchor="middle">${esc(title)}</text>
    <text x="${w * 0.83}" y="${h / 2 + 12}" font-family="DejaVu Sans, Arial, sans-serif" font-size="32" fill="#f6f0e0" text-anchor="middle">${esc(author)}</text></svg>`;
  await sharp(Buffer.from(svg)).webp({ quality: 85 }).toFile(file);
}

// A shelf photo: the spines standing side by side.
async function shelf(files, file) {
  const W = 1200, H = 1600, sw = Math.floor(W / files.length);
  const parts = await Promise.all(files.map(async (f, i) => ({
    input: await sharp(f).rotate(270).resize(sw - 6, H - 240, { fit: 'fill' }).toBuffer(), left: i * sw + 3, top: 120,
  })));
  await sharp({ create: { width: W, height: H, channels: 3, background: '#6b4f33' } }).composite(parts).jpeg({ quality: 85 }).toFile(file);
}

async function seed(c) {
  const one = async (sql, args) => (await c.query(sql, args)).rows[0];
  if ((await one(`SELECT count(*)::int AS n FROM locations WHERE code LIKE 'DEMO%'`)).n) return false;
  say('adding the sample libraries and books');
  const up = join(DATA, 'uploads', 'demo');
  mkdirSync(up, { recursive: true });
  await c.query(`INSERT INTO places(id, name, name_he, slug, country, geom) VALUES (293397, 'Tel Aviv', 'תל אביב', 'tel-aviv', 'IL', ST_SetSRID(ST_MakePoint(34.78, 32.08), 4326)) ON CONFLICT DO NOTHING`);
  const admin = (await one(`INSERT INTO users(email, screen_name, trust_level, home_place_id) VALUES ('demo@example.com', 'Demo', 3, 293397)
    ON CONFLICT (email) DO UPDATE SET trust_level = 3 RETURNING id`)).id;
  const reader = (await one(`INSERT INTO users(email, screen_name, trust_level, home_place_id) VALUES ('reader@example.com', 'Dana', 1, 293397)
    ON CONFLICT (email) DO UPDATE SET screen_name = 'Dana' RETURNING id`)).id;
  const libs = [];
  for (const [code, name, lon, lat] of LIBRARIES) {
    libs.push((await one(`INSERT INTO locations(code, name, geom, status, created_by, last_checked_at)
      VALUES ($1, $2, ST_SetSRID(ST_MakePoint($3, $4), 4326), 'approved', $5, now() - interval '3 days') RETURNING id`, [code, name, lon, lat, reader])).id);
  }
  const books = [];
  for (const [k, [title, author]] of BOOKS.entries()) {
    const id = (await one(`INSERT INTO books(title, authors, source, language) VALUES ($1, ARRAY[$2], 'demo', $3) RETURNING id`,
      [title, author, /[֐-׿]/.test(title) ? 'he' : 'en'])).id;
    await spine(title, author, k, join(up, `spine-${k}.webp`));
    books.push({ id, k, title, author });
  }
  // Each library: 6–8 books, each read off a shelf photo (an approved scan), so its spine shows.
  for (const [li, loc] of libs.entries()) {
    const scan = (await one(`INSERT INTO scans(user_id, location_id, status, source, media, started_at, finished_at, created_at)
      VALUES ($1, $2, 'confirmed', 'photo', '[]', now() - interval '3 days', now() - interval '3 days', now() - interval '3 days') RETURNING id`, [reader, loc])).id;
    const here = books.filter((b) => (b.k + li) % 5 < 2 || b.k % LIBRARIES.length === li);
    const frame = `demo/shelf-${li}.jpg`;
    await shelf(here.slice(0, 8).map((b) => join(up, `spine-${b.k}.webp`)), join(DATA, 'uploads', frame));
    for (const b of here) {
      const s = (await one(`INSERT INTO sightings(book_id, location_id, user_id, kind, status, created_at) VALUES ($1, $2, $3, 'seen', 'approved', now() - interval '3 days') RETURNING id`, [b.id, loc, reader])).id;
      await c.query(`INSERT INTO scan_items(scan_id, title, author, via, book_id, decision, sighting_id, crop_path, crop_shape, frame_path, confidence, quality)
        VALUES ($1, $2, $3, 'vision', $4, 'approved', $5, $6, '{"blank": 0, "ratio": 7.8}', $7, 90, 'high')`, [scan, b.title, b.author, b.id, s, `demo/spine-${b.k}.webp`, frame]);
    }
  }
  // A shelf photo just read, waiting in the demo admin's queue: approve or fix the books.
  const waiting = books.slice(-4);
  await shelf(waiting.map((b) => join(up, `spine-${b.k}.webp`)), join(up, 'shelf-new.jpg'));
  const scan = (await one(`INSERT INTO scans(user_id, location_id, status, source, media, started_at, finished_at)
    VALUES ($1, $2, 'done', 'photo', '[]', now() - interval '5 minutes', now()) RETURNING id`, [admin, libs[0]])).id;
  for (const b of waiting) {
    await c.query(`INSERT INTO scan_items(scan_id, title, author, via, book_id, crop_path, crop_shape, frame_path, confidence, quality)
      VALUES ($1, $2, $3, 'vision', $4, $5, '{"blank": 0, "ratio": 7.8}', 'demo/shelf-new.jpg', 70, 'medium')`, [scan, b.title, b.author, b.id, `demo/spine-${b.k}.webp`]);
  }
  return true;
}

// A sign-in link for demo@example.com (works once, for an hour).
async function signInLink(c) {
  const token = randomBytes(24).toString('base64url');
  await c.query(`INSERT INTO login_tokens(token_hash, email, expires_at) VALUES ($1, 'demo@example.com', now() + interval '1 hour')`,
    [createHash('sha256').update(token).digest()]);
  return `${BASE}/api/auth/verify?t=${token}`;
}

// ---- run ------------------------------------------------------------------------------------
startDb();
await waitDb();
if (!existsSync(join(ROOT, 'web', 'dist', 'index.html'))) { say('building the web app'); execFileSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' }); }
const env = {
  ...process.env, PORT: String(PORT), HOST: '127.0.0.1', BASE_URL: BASE, DATABASE_URL: DB, SERVE_WEB: '1', WEB_DIST: join(ROOT, 'web', 'dist'),
  UPLOAD_DIR: join(DATA, 'uploads'), TRACE_DIR: join(DATA, 'trace'), SCAN_DIR: join(DATA, 'scan-media'),
  NO_OUTSIDE: '1', OLLAMA_URL: 'http://127.0.0.1:9', OCR_URL: 'http://127.0.0.1:9', SPINE_OCR_URL: 'http://127.0.0.1:9', SPINES_URL: '',
  SEARCH_URL: '', SMTP_HOST: '', GOOGLE_CLIENT_ID: '', MATOMO_URL: '', TRACE: '0', ADMIN_EMAILS: 'demo@example.com', NOTIFY_ADMIN_MINUTES: '0',
};
say('running the migrations');
execFileSync('node', ['src/migrate.js'], { cwd: join(ROOT, 'server'), env, stdio: 'ignore' });
const c = new pg.Client(DB);
await c.connect();
await seed(c);
const link = await signInLink(c);
await c.end();

const server = spawn('node', ['src/index.js'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'ignore', 'inherit'] });
process.on('SIGINT', () => { server.kill(); process.exit(0); });
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { /* not yet */ }
  await sleep(500);
}
say(`ready: ${BASE}`);
say(`sign in as the demo admin (the link works once, for an hour): ${link}`);
say(`then: the map → a demo library in Tel Aviv, search "Dracula" or "ביאליק", and /queue for a shelf photo to approve.`);
say('Ctrl+C stops the app; the database keeps running (docker stop seferehov-demo-db).');
