// New readers are watched until they are trusted (Ami, 30 Nov 2026): signals that an account
// may be fake add points (suspect_signals); at BLOCK_AT points its writes are blocked
// (guard.js), its public content goes back to review (hidden, not deleted), and the admins get
// an e-mail. Never for user 1, admins, trusted readers (trust_level >= 1) or readers an admin
// cleared. /admin shows the score with its reasons, and "clear and trust" / "remove and block".
import { config } from './config.js';
import { one, many, q, tx } from './db.js';
import { mailAdmins } from './mail.js';
import { audit } from './moderation.js';

export const OWNER_ID = 1; // Ami
export const NEW_DAYS = 7; // a reader's first days: tighter limits (guard.js)
export const BLOCK_AT = 60;
export const MAX_KMH = 150; // faster than this between two actions with a position: impossible
export const MIN_KM = 1; // ... over at least this distance (GPS jitter over a few metres is not travel)
export const FAST_S = 60; // and MIN_KM or more within FAST_S seconds: impossible on foot or by car at a library

// Points per signal, and the most one signal can add.
export const SIGNALS = {
  travel: { points: 60, max: 120, text: 'impossible travel between two actions' },
  library_burst: { points: 20, max: 40, text: 'tried to add more libraries than a new reader may in a day' },
  photo_reuse: { points: 40, max: 80, text: 'the same photo sent for different libraries' },
  far_from_ip: { points: 15, max: 30, text: "a library far from the IP's place (over 1,000 km)" },
  round_coords: { points: 10, max: 20, text: 'a position with suspiciously round or repeated coordinates' },
  signup_burst: { points: 20, max: 20, text: 'several sign-ups from the same network or browser within an hour' },
  disposable_email: { points: 30, max: 30, text: 'a throwaway e-mail address' },
  empty_scans: { points: 15, max: 15, text: 'three or more scans in which nothing could be read' },
  rate_limited: { points: 10, max: 30, text: 'hit the write limits again and again' },
};

const DISPOSABLE = /@(mailinator|guerrillamail|guerrillamailblock|sharklasers|grr|10minutemail|tempmail|temp-mail|yopmail|trashmail|getnada|nada|dispostable|maildrop|throwawaymail|fakeinbox|mintemail|mohmal|emailondeck|tempr|discard|spambog|moakt|mailnesia|tmpmail|tmail|burnermail|33mail|mailcatch|inboxkitten|1secmail|emltmp|tempinbox|minuteinbox)\./i;
export const isDisposable = (email) => DISPOSABLE.test(String(email ?? ''));

// The checks apply to this reader (the row from currentUser, or users).
// `exempt`: set by guard.js for a request from an admin IP (home network, ADMIN_IPS).
export const watched = (u) => Boolean(u && u.id !== OWNER_ID && (u.trust_level ?? 0) < 1 && !u.cleared_at && !u.exempt);
// ... and they are in their first NEW_DAYS days: tighter write limits.
export const isNewReader = (u, now = Date.now()) => watched(u) && now - new Date(u.created_at ?? 0).getTime() < NEW_DAYS * 864e5;

// ---- impossible travel

export function km(a, b) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Two positions { lat, lon, at } → null if a person could have done both, else what is wrong.
export function impossibleTravel(a, b) {
  const d = km(a, b);
  if (d < MIN_KM) return null;
  const s = Math.abs(new Date(b.at) - new Date(a.at)) / 1000;
  const kmh = s > 0 ? d / (s / 3600) : Infinity;
  if (kmh > MAX_KMH || s <= FAST_S) return { km: Math.round(d * 10) / 10, seconds: Math.round(s), kmh: Number.isFinite(kmh) ? Math.round(kmh) : null };
  return null;
}

// GPS gives 6–7 decimals; a typed or made-up position has few.
export const roundCoords = (p) => [p.lat, p.lon].every((x) => Number.isFinite(x) && Math.abs(x * 1000 - Math.round(x * 1000)) < 1e-9);

// ---- score

// Rows of suspect_signals → { score, reasons: [{ signal, n, points, text, last }] }.
export function scoreSignals(rows) {
  const by = new Map();
  for (const r of rows) {
    const s = SIGNALS[r.signal];
    if (!s) continue;
    const e = by.get(r.signal) ?? { signal: r.signal, n: 0, points: 0, text: s.text, last: null, detail: null };
    e.n++;
    e.points = Math.min(s.max, e.points + (r.points ?? s.points));
    if (!e.last || new Date(r.created_at) > new Date(e.last)) { e.last = r.created_at; e.detail = r.detail ?? null; }
    by.set(r.signal, e);
  }
  const reasons = [...by.values()].sort((a, b) => b.points - a.points);
  return { score: reasons.reduce((s, r) => s + r.points, 0), reasons };
}

export async function scoreOf(userId) {
  return scoreSignals(await many('SELECT signal, points, detail, created_at FROM suspect_signals WHERE user_id = $1', [userId]));
}

const userRow = (id) => one('SELECT id, email, screen_name, trust_level, created_at, cleared_at, suspicion FROM users WHERE id = $1', [id]);

// One more signal (once per key); re-scores and blocks at BLOCK_AT. Returns the new score.
export async function addSignal(userOrId, signal, key = '', detail = null, { log } = {}) {
  const u = typeof userOrId === 'object' && userOrId?.created_at !== undefined ? userOrId : await userRow(userOrId?.id ?? userOrId);
  if (!watched(u) || !SIGNALS[signal]) return null;
  const ins = await q(`INSERT INTO suspect_signals(user_id, signal, key, points, detail) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
    [u.id, signal, String(key).slice(0, 200), SIGNALS[signal].points, detail]);
  if (!ins.rowCount) return null;
  const { score, reasons } = await scoreOf(u.id);
  await q('UPDATE users SET suspicion = $2 WHERE id = $1', [u.id, score]);
  log?.warn({ user: u.id, signal, score, detail }, `seferehov-suspect user=${u.id} signal=${signal} score=${score}`);
  if (score >= BLOCK_AT) await blockSuspect(u, score, reasons, log);
  return score;
}

// ---- blocking a suspect: writes stop, public content back to review, the admins told

async function blockSuspect(u, score, reasons, log) {
  const { blockUser, isUserBlocked } = await import('./guard.js');
  if (await isUserBlocked(u.id)) return;
  await blockUser(u.id, { reason: 'suspect', detail: { score, reasons: reasons.map((r) => r.signal) }, log });
  const hidden = await setAsideContent(u.id, { by: null, mode: 'hide' });
  const lines = [
    `Reader ${u.screen_name || `#${u.id}`} (${u.email}) was blocked automatically: suspicion score ${score} (blocked at ${BLOCK_AT}).`,
    '', 'Why:', ...reasons.map((r) => `- ${r.text}: ${r.points} points${r.n > 1 ? ` (${r.n} times)` : ''}${r.detail ? ` ${JSON.stringify(r.detail)}` : ''}`),
    '', `Their public content went back to review (nothing deleted): ${hidden.locations} libraries, ${hidden.sightings} book reports, ${hidden.reviews} reviews.`,
    `Writes are blocked until an admin decides: ${config.baseUrl}/admin?reader=${u.id}#readers`,
    '("Clear and trust" lifts the block and brings the content back; "Remove and block" rejects it.)',
  ];
  await mailAdmins({ subject: `Seferehov: reader ${u.screen_name || `#${u.id}`} blocked as a suspect (score ${score})`, text: lines.join('\n'), kind: 'suspect_blocked' }, log)
    .catch((err) => log?.warn({ err }, 'suspect mail'));
}

// A reader's public content out of sight. mode 'hide' (a suspect: back to review) or 'remove'
// (an admin's "remove and block": rejected). What changed is written to audit_log, so
// restoreContent() can put it back.
export async function setAsideContent(userId, { by = null, mode = 'hide' } = {}) {
  const to = mode === 'remove' ? 'rejected' : 'pending';
  return tx(async (db) => {
    const rows = async (sql) => (await db.query(sql, [userId, to])).rows;
    const locations = await rows(`WITH x AS (SELECT id, status FROM locations WHERE created_by = $1 AND status IN ('approved', 'pending') AND status <> $2 FOR UPDATE)
      UPDATE locations l SET status = $2 FROM x WHERE l.id = x.id RETURNING l.id, x.status AS was`);
    const sightings = await rows(`WITH x AS (SELECT id, status FROM sightings WHERE user_id = $1 AND status IN ('approved', 'pending') AND status <> $2 FOR UPDATE)
      UPDATE sightings s SET status = $2 FROM x WHERE s.id = x.id RETURNING s.id, x.status AS was`);
    const edits = mode === 'remove' ? (await db.query(`UPDATE location_edits SET status = 'rejected' WHERE user_id = $1 AND status = 'pending' RETURNING id`, [userId])).rows : [];
    const scans = mode === 'remove' ? (await db.query(`UPDATE scans SET status = 'dismissed' WHERE user_id = $1 AND status IN ('queued', 'done') RETURNING id`, [userId])).rows : [];
    const reviews = (await db.query(`UPDATE book_reviews SET hidden = true WHERE user_id = $1 AND NOT hidden RETURNING id`, [userId])).rows;
    const detail = { mode, locations, sightings, edits: edits.map((e) => e.id), scans: scans.map((s) => s.id), reviews: reviews.map((r) => r.id) };
    await db.query('INSERT INTO audit_log(user_id, action, ref_type, ref_id, detail) VALUES ($1, $2, $3, $4, $5)',
      [by, mode === 'remove' ? 'remove_user_content' : 'hide_suspect_content', 'user', userId, detail]);
    return { locations: locations.length, sightings: sightings.length, edits: edits.length, scans: scans.length, reviews: reviews.length };
  });
}

// Undo every hide/remove of this reader's content that is still as it was left.
export async function restoreContent(userId, by) {
  const done = await many(`SELECT id, detail FROM audit_log WHERE ref_type = 'user' AND ref_id = $1
    AND action IN ('hide_suspect_content', 'remove_user_content') AND NOT coalesce((detail->>'restored')::boolean, false) ORDER BY id DESC`, [userId]);
  let n = 0;
  for (const a of done) {
    const d = a.detail, to = d.mode === 'remove' ? 'rejected' : 'pending';
    await tx(async (db) => {
      for (const l of d.locations ?? []) n += (await db.query('UPDATE locations SET status = $2 WHERE id = $1 AND status = $3', [l.id, l.was, to])).rowCount;
      for (const s of d.sightings ?? []) n += (await db.query('UPDATE sightings SET status = $2 WHERE id = $1 AND status = $3', [s.id, s.was, to])).rowCount;
      if (d.edits?.length) n += (await db.query(`UPDATE location_edits SET status = 'pending' WHERE id = ANY($1) AND status = 'rejected'`, [d.edits])).rowCount;
      if (d.scans?.length) n += (await db.query(`UPDATE scans SET status = 'done' WHERE id = ANY($1::uuid[]) AND status = 'dismissed'`, [d.scans])).rowCount;
      if (d.reviews?.length) n += (await db.query('UPDATE book_reviews SET hidden = false WHERE id = ANY($1) AND hidden', [d.reviews])).rowCount;
      await db.query(`UPDATE audit_log SET detail = detail || '{"restored": true}' WHERE id = $1`, [a.id]);
    });
  }
  await audit(by, 'restore_user_content', 'user', userId, { restored: n });
  return n;
}

// "Clear and trust": the signals stay (history), the block is lifted, content comes back, and
// the reader is trusted (trust_level 1), so none of this applies to them again.
export async function clearAndTrust(userId, by) {
  const { liftBlocks } = await import('./guard.js');
  await liftBlocks('user', String(userId), by);
  const restored = await restoreContent(userId, by);
  await q('UPDATE users SET cleared_at = now(), trust_level = GREATEST(trust_level, 1) WHERE id = $1', [userId]);
  await audit(by, 'clear_and_trust', 'user', userId, { restored });
  return { restored };
}

// ---- the signals, where they happen

// When the reader does something with a position (lat/lon from the phone). `at`: when it was
// done on the phone (an upload from the outbox can arrive hours later), else now.
export async function notePosition(user, pos, what, { ref = null, at = null, log } = {}) {
  if (!watched(user) || !pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lon)) return;
  const when = at && Math.abs(at - Date.now()) < 7 * 864e5 ? new Date(at) : new Date();
  const row = await one(`INSERT INTO user_positions(user_id, at, lat, lon, what, ref) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, at, lat, lon`,
    [user.id, when, pos.lat, pos.lon, what, ref == null ? null : String(ref)]);
  // The positions just before and just after it in time (uploads arrive out of order).
  const near = await many(`(SELECT id, at, lat, lon, what FROM user_positions WHERE user_id = $1 AND id <> $2 AND at <= $3 ORDER BY at DESC LIMIT 1)
    UNION ALL (SELECT id, at, lat, lon, what FROM user_positions WHERE user_id = $1 AND id <> $2 AND at > $3 ORDER BY at LIMIT 1)`, [user.id, row.id, when]);
  for (const p of near) {
    const bad = impossibleTravel(p, row);
    if (bad) await addSignal(user, 'travel', [p.id, row.id].sort((a, b) => a - b).join('-'), { ...bad, from: p.what, to: what }, { log });
  }
  if (roundCoords(pos)) await addSignal(user, 'round_coords', `${pos.lat},${pos.lon}`, { what, lat: pos.lat, lon: pos.lon }, { log });
}

// A new library by a watched reader: far from the IP's place, the same coordinates as another
// of theirs, the same photo as another library's.
export async function noteNewLibrary(user, { id, pos, photo, ipGeo }, { log } = {}) {
  if (!watched(user)) return;
  if (ipGeo?.lat != null && pos) {
    const d = km(pos, { lat: ipGeo.lat, lon: ipGeo.lon });
    if (d > 1000) await addSignal(user, 'far_from_ip', String(id), { km: Math.round(d), ip_cc: ipGeo.cc }, { log });
  }
  if (pos) {
    const same = await one(`SELECT id FROM locations WHERE created_by = $1 AND id <> $2 AND ST_Y(geom::geometry) = $3 AND ST_X(geom::geometry) = $4 LIMIT 1`,
      [user.id, id, pos.lat, pos.lon]);
    if (same) await addSignal(user, 'round_coords', `same:${same.id}-${id}`, { repeated: [same.id, id] }, { log });
  }
  if (photo?.sha256) {
    const other = await one(`SELECT l.id FROM photos p JOIN locations l ON l.photo_id = p.id WHERE p.sha256 = $1 AND p.id <> $2 AND l.id <> $3 LIMIT 1`,
      [photo.sha256, photo.id, id]);
    if (other) await addSignal(user, 'photo_reuse', photo.sha256, { libraries: [other.id, id] }, { log });
  }
}

// At sign-up: a throwaway address; several sign-ups from one /24 network or one browser within an hour.
export async function noteSignup(userId, { ip, ua }) {
  const u = await one('SELECT id, email, trust_level, created_at, cleared_at FROM users WHERE id = $1', [userId]);
  if (!watched(u)) return;
  if (isDisposable(u.email)) await addSignal(u, 'disposable_email', '', { domain: u.email.split('@')[1] });
  const net = /^(\d+\.\d+\.\d+)\.\d+$/.exec(ip ?? '')?.[1];
  const burst = await one(`SELECT count(*)::int AS n, array_agg(id) AS ids FROM users WHERE created_at > now() - interval '1 hour'
      AND (($1::text IS NOT NULL AND host(signup_ip) LIKE $1 || '.%') OR ($2::text IS NOT NULL AND signup_ua = $2 AND $2 !~ '(iPhone|Android)'))`,
    [net ?? null, ua ?? null]);
  if (burst.n >= 3) for (const id of burst.ids) await addSignal(id, 'signup_burst', 'hour', { users: burst.ids, net: net ? `${net}.0/24` : null });
}

// A finished scan in which nothing was read: three in a week is a signal (photos of anything but books).
export async function noteEmptyScan(userId) {
  const u = await userRow(userId);
  if (!watched(u)) return;
  const { n } = await one(`SELECT count(*)::int AS n FROM scans s WHERE s.user_id = $1 AND s.status IN ('done', 'confirmed', 'failed')
      AND s.created_at > now() - interval '7 days' AND NOT EXISTS (SELECT 1 FROM scan_items i WHERE i.scan_id = s.id)`, [userId]);
  if (n >= 3) await addSignal(u, 'empty_scans', 'week', { scans: n });
}
