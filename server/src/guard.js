// Limits against spam, scrapers and fake accounts (Ami, 30 Nov 2026). Numbers measured from
// the real readers (docs/FEATURES.md, "Limits"): a real reader never comes near them.
//
// - Writes: per reader per hour and per day, by kind (LIMITS); tighter in a new reader's first
//   NEW_DAYS days (suspect.js); and per IP for all writes together. Over a limit: 429 (the
//   phone's outbox keeps the upload and tries again later).
// - Library pages (GET /api/locations/:code): per IP, and a global guard: when anonymous page
//   reads overall pass GLOBAL_ANON_PER_MIN (a scraper behind thousands of IPs, 30 Nov: up to 150
//   a minute; real readers: at most 4), each browser fingerprint (User-Agent + Accept-Language,
//   and the /24 network) gets FP_PER_MIN a minute. Signed-in readers are never slowed.
// - Blocks (table blocks): an IP or a reader with no writes until it expires or an admin lifts
//   it. An IP that keeps hitting the write limits is blocked for an hour, and the line
//   "seferehov-abuse ban ip=..." in the journal lets fail2ban close it at the firewall too
//   (deploy/fail2ban/). Never Ami (user 1), admins, or the IPs admins use.
import { many, one, q } from './db.js';
import { audit } from './moderation.js';
import { isPrivateIp } from './geoip.js';
import { OWNER_ID, isNewReader, watched, addSignal } from './suspect.js';

const HOUR = 3600_000, DAY = 24 * HOUR, MIN = 60_000;

// [per hour, per day] for every reader; `fresh`: in a new reader's first days.
export const LIMITS = {
  scan: { user: [60, 300], fresh: [20, 60] }, // shelf photos, covers (Ami's busiest: 11 an hour, 15 a day)
  shot: { user: [900, 3000], fresh: [200, 400] }, // one-camera photos (Ami's busiest: 37 an hour)
  library: { user: [10, 30], fresh: [2, 2] }, // new libraries (Ami: 2 in a day); fresh: 2 per 24 hours (database count)
  edit: { user: [60, 300], fresh: [20, 60] }, // library changes and checks, book fixes, notes, profile
  report: { user: [600, 3000], fresh: [300, 1000] }, // book reports, queue decisions, my books (Ami: 120 an hour)
  review: { user: [30, 100], fresh: [10, 30] }, // book reviews
  vote: { user: [600, 3000], fresh: [200, 600] }, // help checks, fix votes, duplicates
  message: { user: [10, 30], fresh: [3, 10] }, // offers' messages, invites
  other: { user: [600, 5000], fresh: [300, 2000] },
};
export const NEW_PHOTOS_PER_LIBRARY_DAY = 40; // a new reader's shelf photos at one library in a day (Ami's busiest: 37)
export const IP_WRITES = [120, 2000]; // all writes from one IP: per minute, per hour
export const LOGIN_LINKS = { ip: 20, email: 5 }; // sign-in e-mails per hour
export const READ_IP = [60, 1000]; // library pages from one IP: per minute, per hour (real readers: at most 4 a minute)
export const GLOBAL_ANON_PER_MIN = 8; // anonymous library pages a minute, all IPs together, before the guard starts
export const FP_PER_MIN = 5; // ... then per fingerprint a minute
export const GUARD_MINUTES = 10; // the guard stays on this long after the last minute over
export const STRIKES_TO_BLOCK = 5; // 429s within 10 minutes from one IP → blocked for IP_BLOCK_MS
export const IP_BLOCK_MS = HOUR;
// Headless browsers and scripts (Lightpanda: the 30 Nov scraper): always limited per fingerprint.
export const AUTOMATION_UA = /lightpanda|headlesschrome|phantomjs|puppeteer|playwright|python-requests|python-urllib|aiohttp|go-http-client|scrapy|curl\/|wget\/|httpclient|okhttp|node-fetch|axios\//i;

// Writes by route; routes not listed count as 'other'; EXEMPT ones are not counted.
const KIND = {
  'POST /api/locations': 'library',
  'POST /api/locations/:code/scans': 'scan', 'POST /api/my-books/scans': 'scan', 'POST /api/covers': 'scan',
  'POST /api/locations/:code/books/:id/photos': 'scan', 'POST /api/my-books/:id/photos': 'scan',
  'POST /api/captures': 'shot',
  'POST /api/locations/:code/edits': 'edit', 'POST /api/locations/:code/check': 'edit', 'POST /api/books/:id/fixes': 'edit', 'POST /api/fixes/:id/undo': 'edit',
  'POST /api/notes/:id': 'edit', 'POST /api/scans/:id/label': 'edit', 'POST /api/me': 'edit', 'POST /api/me/avatar': 'edit', 'PUT /api/me/home-place': 'edit',
  'POST /api/locations/:code/sightings': 'report', 'POST /api/locations/:code/barcode': 'report', 'POST /api/queue/:id': 'report',
  'POST /api/my-books': 'report', 'POST /api/scans/:id/confirm': 'report', 'POST /api/my-books/:id/place': 'report',
  'PUT /api/books/:id/review': 'review',
  'POST /api/help/:id': 'vote', 'POST /api/fixes/:id/vote': 'vote', 'POST /api/duplicates': 'vote', 'POST /api/duplicate-locations': 'vote', 'POST /api/books/:id/swap': 'vote',
  'POST /api/offers/:id/contact': 'message', 'POST /api/messages': 'message', 'POST /api/invites/handover': 'message',
};
const EXEMPT = new Set(['POST /api/auth/logout', 'POST /api/client-error', 'POST /api/upload-timing', 'POST /api/camera-log', 'POST /api/auth/request']);
export const kindOf = (method, url) => KIND[`${method} ${url}`] ?? 'other';

// ---- counters: fixed windows in memory (one server process)

const counters = new Map(); // key → { start, n }
export function count(key, windowMs, now = Date.now()) {
  let c = counters.get(key);
  if (!c || now - c.start >= windowMs) { c = { start: now, n: 0 }; counters.set(key, c); }
  return ++c.n;
}
const peek = (key, windowMs, now = Date.now()) => { const c = counters.get(key); return c && now - c.start < windowMs ? c.n : 0; };
setInterval(() => { const now = Date.now(); for (const [k, c] of counters) if (now - c.start > DAY) counters.delete(k); }, 10 * MIN).unref();

// The per-reader verdict for one write: null (go on) or { why, retryAfter } (pure; for tests).
export function userWriteVerdict(user, kind, now = Date.now()) {
  if (!user) return null;
  const lim = LIMITS[kind] ?? LIMITS.other;
  const [perHour, perDay] = isNewReader(user, now) ? lim.fresh : lim.user;
  const h = count(`u:${user.id}:${kind}:h`, HOUR, now), d = count(`u:${user.id}:${kind}:d`, DAY, now);
  if (h > perHour) return { why: `${kind}: over ${perHour} an hour`, retryAfter: 3600, fresh: isNewReader(user, now) };
  if (d > perDay) return { why: `${kind}: over ${perDay} a day`, retryAfter: 6 * 3600, fresh: isNewReader(user, now) };
  return null;
}

// ---- admins and their IPs: never limited

const adminIps = new Map(); // ip → last seen
export const ADMIN_IPS_ENV = (process.env.ADMIN_IPS || '').split(',').map((s) => s.trim()).filter(Boolean);
export const isAdminIp = (ip) => isPrivateIp(ip) || ADMIN_IPS_ENV.includes(ip) || adminIps.has(ip);
const isExemptUser = (u) => Boolean(u && (u.id === OWNER_ID || u.trust_level >= 3));
async function loadAdminIps() {
  for (const r of await many(`SELECT host(last_ip) AS a, host(login_ip) AS b, host(signup_ip) AS c FROM users WHERE trust_level >= 3 OR id = $1`, [OWNER_ID])) {
    for (const ip of [r.a, r.b, r.c]) if (ip) adminIps.set(ip, Date.now());
  }
}

// ---- blocks

let blocks = new Map(); // 'ip:1.2.3.4' / 'user:12' → row
let blocksAt = 0;
async function loadBlocks(force = false) {
  if (!force && Date.now() - blocksAt < 30_000) return;
  blocksAt = Date.now();
  const rows = await many(`SELECT * FROM blocks WHERE lifted_at IS NULL AND (expires_at IS NULL OR expires_at > now())`);
  blocks = new Map(rows.map((r) => [`${r.kind}:${r.value}`, r]));
}
export async function isUserBlocked(id) { await loadBlocks(); return blocks.has(`user:${id}`); }
const blockedNow = (key) => { const b = blocks.get(key); return b && (!b.expires_at || new Date(b.expires_at) > new Date()) ? b : null; };

export async function blockUser(userId, { reason, detail = null, ms = null, by = null, log } = {}) {
  if (Number(userId) === OWNER_ID) return null;
  const u = await one('SELECT trust_level FROM users WHERE id = $1', [userId]);
  if (u?.trust_level >= 3) return null;
  const row = await one(`INSERT INTO blocks(kind, value, reason, detail, expires_at, created_by) VALUES ('user', $1, $2, $3, $4, $5) RETURNING *`,
    [String(userId), reason, detail, ms ? new Date(Date.now() + ms) : null, by]);
  await audit(by, 'block_user', 'user', Number(userId), { reason, block: row.id });
  log?.warn({ user: userId, reason }, `seferehov-abuse block user=${userId} reason=${reason}`);
  await loadBlocks(true);
  return row;
}

export async function blockIp(ip, { reason, detail = null, ms = IP_BLOCK_MS, by = null, log } = {}) {
  if (isAdminIp(ip)) return null;
  const row = await one(`INSERT INTO blocks(kind, value, reason, detail, expires_at, created_by) VALUES ('ip', $1, $2, $3, $4, $5) RETURNING *`,
    [ip, reason, detail, ms ? new Date(Date.now() + ms) : null, by]);
  // fail2ban (deploy/fail2ban/seferehov.conf) bans the IP at the firewall on this line.
  (log ?? console).warn?.({ ip, reason }, `seferehov-abuse ban ip=${ip} reason=${reason}`);
  await loadBlocks(true);
  return row;
}

export async function liftBlocks(kind, value, by) {
  const r = await q(`UPDATE blocks SET lifted_at = now(), lifted_by = $3 WHERE kind = $1 AND value = $2 AND lifted_at IS NULL`, [kind, String(value), by]);
  await audit(by, 'lift_block', kind, kind === 'user' ? Number(value) : null, { value, n: r.rowCount });
  await loadBlocks(true);
  return r.rowCount;
}
export async function liftBlock(id, by) {
  const b = await one(`UPDATE blocks SET lifted_at = now(), lifted_by = $2 WHERE id = $1 AND lifted_at IS NULL RETURNING *`, [id, by]);
  if (b) await audit(by, 'lift_block', b.kind, b.kind === 'user' ? Number(b.value) : null, { value: b.value, block: b.id });
  await loadBlocks(true);
  return b;
}
export const listBlocks = () => many(`SELECT b.*, u.screen_name, u.email, (b.lifted_at IS NULL AND (b.expires_at IS NULL OR b.expires_at > now())) AS active
  FROM blocks b LEFT JOIN users u ON b.kind = 'user' AND u.id::text = b.value ORDER BY b.created_at DESC LIMIT 200`);

// ---- strikes: an IP that keeps hitting the limits

async function strike(req, why) {
  const n = count(`strike:${req.ip}`, 10 * MIN);
  req.log.warn({ ip: req.ip, user: req.user?.id ?? null, why, strikes: n }, `seferehov-abuse limit ip=${req.ip} ${why}`);
  if (req.user && watched(req.user)) await addSignal(req.user, 'rate_limited', String(Math.floor(Date.now() / (10 * MIN))), { why }, { log: req.log }).catch(() => {});
  if (n === STRIKES_TO_BLOCK && !req.user?.trust_level) await blockIp(req.ip, { reason: 'write limits', detail: { why }, log: req.log }).catch(() => {});
}

const tooMany = (reply, retryAfter, error = 'rate_limited') => reply.code(429).header('Retry-After', String(retryAfter)).send({ error });
export const newReaderLimit = (reply, what) => reply.code(429).header('Retry-After', String(6 * 3600)).send({ error: 'new_reader_limit', what });

// ---- the global guard for anonymous library pages

let guardUntil = 0;
const guardLog = { at: 0, refused: 0 };
export function readVerdict({ ip, ua = '', lang = '', signedIn = false }, now = Date.now()) {
  const perMin = count(`r:${ip}:m`, MIN, now), perHour = count(`r:${ip}:h`, HOUR, now);
  if (perMin > READ_IP[0] || perHour > READ_IP[1]) return { why: 'ip', retryAfter: perMin > READ_IP[0] ? 60 : 3600 };
  if (signedIn) return null;
  if (count('r:anon', MIN, now) > GLOBAL_ANON_PER_MIN) guardUntil = now + GUARD_MINUTES * MIN;
  const automated = AUTOMATION_UA.test(ua);
  if (now >= guardUntil && !automated) return null;
  const net = /^(\d+\.\d+\.\d+)\.\d+$/.exec(ip)?.[1] ?? ip;
  const fp = count(`r:fp:${ua}|${lang}`, MIN, now), nw = count(`r:net:${net}`, MIN, now);
  if (fp > FP_PER_MIN || nw > FP_PER_MIN) return { why: automated ? 'automation' : 'guard', retryAfter: 60 };
  return null;
}
export const readGuardState = () => ({ on: Date.now() < guardUntil, until: guardUntil ? new Date(guardUntil).toISOString() : null, anonThisMinute: peek('r:anon', MIN) });
export function _resetGuard() { counters.clear(); guardUntil = 0; adminIps.clear(); blocks = new Map(); blocksAt = Date.now(); }

// ---- the hook (index.js, after the reader is known)

export async function guardRequest(req, reply) {
  if (!req.url.startsWith('/api/')) return null;
  const route = req.routeOptions?.url;
  if (isExemptUser(req.user)) { if (req.user) adminIps.set(req.ip, Date.now()); return null; }
  if (req.user && isAdminIp(req.ip)) req.user.exempt = true; // no quotas or suspicion from the admins' own networks
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (route !== '/api/locations/:code' || isAdminIp(req.ip)) return null;
    const v = readVerdict({ ip: req.ip, ua: String(req.headers['user-agent'] ?? ''), lang: String(req.headers['accept-language'] ?? ''), signedIn: Boolean(req.user) });
    if (!v) return null;
    guardLog.refused++;
    if (Date.now() - guardLog.at > MIN) {
      req.log.warn({ refused: guardLog.refused, guard: readGuardState(), why: v.why, ua: req.headers['user-agent'] }, 'seferehov-readguard library pages refused');
      guardLog.at = Date.now(); guardLog.refused = 0;
    }
    return tooMany(reply, v.retryAfter);
  }
  const key = `${req.method} ${route}`;
  if (!route || EXEMPT.has(key) || route.startsWith('/api/admin/') || isAdminIp(req.ip)) return null;
  await loadBlocks();
  if (blockedNow(`ip:${req.ip}`) || (req.user && blockedNow(`user:${req.user.id}`))) return reply.code(403).send({ error: 'blocked' });
  const perMin = count(`w:${req.ip}:m`, MIN), perHour = count(`w:${req.ip}:h`, HOUR);
  if (perMin > IP_WRITES[0] || perHour > IP_WRITES[1]) { await strike(req, 'ip writes'); return tooMany(reply, perMin > IP_WRITES[0] ? 60 : 3600); }
  const v = userWriteVerdict(req.user, kindOf(req.method, route));
  if (v) { await strike(req, v.why); return v.fresh ? newReaderLimit(reply, v.why) : tooMany(reply, v.retryAfter); }
  return null;
}

// ---- checks inside handlers (they need the body or the database)

// A new reader: at most LIMITS.library.fresh[1] new libraries in 24 hours (counted in the database).
export async function libraryQuotaOk(user, { log } = {}) {
  if (!isNewReader(user)) return true;
  const { n } = await one(`SELECT count(*)::int AS n FROM locations WHERE created_by = $1 AND created_at > now() - interval '24 hours'`, [user.id]);
  if (n < LIMITS.library.fresh[1]) return true;
  await addSignal(user, 'library_burst', new Date().toISOString().slice(0, 10), { libraries_24h: n }, { log }).catch(() => {});
  return false;
}

// A new reader: at most NEW_PHOTOS_PER_LIBRARY_DAY shelf and cover photos at one library a day.
export async function photoQuotaOk(user, locationId, adding) {
  if (!isNewReader(user) || !locationId) return true;
  const { n } = await one(
    `SELECT (SELECT coalesce(sum(jsonb_array_length(media)), 0) FROM scans WHERE user_id = $1 AND location_id = $2 AND created_at > now() - interval '24 hours')
          + (SELECT count(*) FROM capture_shots c JOIN capture_sessions s ON s.id = c.session_id
              WHERE s.user_id = $1 AND s.location_id = $2 AND c.created_at > now() - interval '24 hours') AS n`, [user.id, locationId]);
  return Number(n) + adding <= NEW_PHOTOS_PER_LIBRARY_DAY;
}

// Sign-in links: per IP and per address an hour.
export function loginLinkOk(ip, email, now = Date.now()) {
  if (isAdminIp(ip)) return true;
  return count(`login:ip:${ip}`, HOUR, now) <= LOGIN_LINKS.ip && count(`login:email:${email}`, HOUR, now) <= LOGIN_LINKS.email;
}

// When the reader did it on the phone: the outbox's X-Upload-Timing (queue.js), else null.
export function actionTime(req) {
  try {
    const t = JSON.parse(decodeURIComponent(String(req.headers['x-upload-timing'] ?? '')));
    const at = Number(t?.created);
    return Number.isFinite(at) && at > 0 ? at : null;
  } catch { return null; }
}

export function startGuard(log) {
  const run = () => Promise.all([loadAdminIps(), loadBlocks(true)]).catch((err) => log.warn({ err }, 'guard load'));
  run();
  setInterval(run, 10 * MIN).unref();
}
