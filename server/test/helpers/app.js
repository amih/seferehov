// The API as index.js builds it (cookies, uploads, rate limits, the reader and the guard on
// every /api request, the app shell for other pages), with only the given routes, for
// app.inject(). Import it after freshDb() (helpers/db.js): src/config.js reads the environment.
import { createHash, randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import { currentUser } from '../../src/auth.js';
import { guardRequest } from '../../src/guard.js';
import { one, q } from '../../src/db.js';

export async function testApp(...routes) {
  const app = Fastify({ logger: false, trustProxy: '127.0.0.1', bodyLimit: 1024 * 1024 });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 15 * 1024 * 1024, files: 8, fields: 20 } });
  await app.register(rateLimit, { global: false });
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    req.user = await currentUser(req);
    const refused = await guardRequest(req, reply);
    if (refused) return refused;
  });
  for (const r of routes) await app.register(r);
  const { renderShell } = await import('../../src/seo.js');
  app.setNotFoundHandler(async (req, reply) => {
    if (!['GET', 'HEAD'].includes(req.method) || req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not_found' });
    const { status, html } = await renderShell(req);
    return reply.code(status).type('text/html; charset=utf-8').send(html);
  });
  await app.ready();
  return app;
}

// A reader with a session: { id, cookies, ip } (pass cookies and ip as inject's `cookies` and
// `remoteAddress`: from 127.0.0.1 the guard treats everyone as the admins' own network).
let n = 0;
export async function reader({ trust = 0, name = undefined, email, createdDaysAgo = 30, home = null, cleared = false } = {}) {
  n++;
  const u = await one(
    `INSERT INTO users(email, screen_name, trust_level, created_at, home_place_id, cleared_at)
     VALUES ($1, $2, $3, now() - make_interval(days => $4), $5, CASE WHEN $6 THEN now() END) RETURNING id`,
    [email ?? `r${n}-${randomBytes(3).toString('hex')}@example.com`, name === undefined ? `Reader${n}` : name, trust, createdDaysAgo, home, cleared]);
  const token = randomBytes(24).toString('hex');
  await q(`INSERT INTO sessions(token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
    [createHash('sha256').update(token).digest(), u.id]);
  return { id: u.id, cookies: { seferehov_session: token }, ip: `203.0.113.${10 + (n % 200)}` };
}

// A library at (lat, lon), approved unless said otherwise.
let codes = 0;
export async function library({ by = null, status = 'approved', lat = 32.08, lon = 34.78, name = 'Test library', source = 'user', restricted = false } = {}) {
  codes++;
  const code = `T${String(codes).padStart(3, '0')}${randomBytes(2).toString('hex').toUpperCase()}`;
  return one(`INSERT INTO locations(code, name, geom, status, created_by, source, restricted)
    VALUES ($1, $2, ST_SetSRID(ST_MakePoint($4, $3), 4326), $5, $6, $7, $8) RETURNING *`, [code, name, lat, lon, status, by, source, restricted]);
}

export const book = (title, authors = [], extra = {}) => one(
  `INSERT INTO books(title, authors, source, isbn13, description) VALUES ($1, $2, 'test', $3, $4) RETURNING *`,
  [title, authors, extra.isbn13 ?? null, extra.description ?? null]);
