// Where and when the photos of a capture were taken (Ami, 1 Dec 2026). Photos picked from the
// phone's gallery may have been taken hours or days before they are sent, somewhere else: the
// phone's position when sending says nothing about where they were taken (a reader's six photos of
// a book box in Israel were sent with a browser position 5,100 km away). So the phone reads
// each picked photo's EXIF before it re-encodes it (web/src/exif.js) and sends the time
// (taken_at) and GPS (photo_lat, photo_lon) with it. A scan's distance to its library is then:
//   - from the photos' own GPS when any has it ('photo'; the farthest photo counts);
//   - unknown, not far, for gallery photos without GPS ('unknown'): a trusted reader's books
//     are approved, a new reader's wait for review as before;
//   - otherwise the phone's position when sending ('device'), as before.
// The coordinates are private: never on public pages, and not kept for home or friends' books.
import { config } from './config.js';
import { one, many, q } from './db.js';

const EARLIEST = Date.parse('2000-01-01T00:00:00Z');

// The upload's fields → { taken_at: Date|null, lat, lon } (null when missing or impossible).
export function cleanPhotoMeta(fields = {}, now = Date.now()) {
  const t = Date.parse(String(fields.taken_at ?? ''));
  const taken_at = Number.isFinite(t) && t >= EARLIEST && t <= now + 864e5 ? new Date(t) : null;
  const lat = Number(fields.photo_lat), lon = Number(fields.photo_lon);
  const ok = fields.photo_lat !== '' && fields.photo_lon !== '' && fields.photo_lat != null && fields.photo_lon != null
    && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);
  return { taken_at, lat: ok ? lat : null, lon: ok ? lon : null };
}

export function metres(a, b) {
  const R = 6371e3, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// shots: [{ how, lat, lon }] of one scan; library: { lat, lon } or null; deviceM: the distance
// from the phone's position when sending (or null). → { distance_m, place_how }.
export function placeEvidence(shots, library, deviceM) {
  const gps = shots.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon));
  if (gps.length && library) return { distance_m: Math.round(Math.max(...gps.map((s) => metres(s, library)))), place_how: 'photo' };
  if (shots.length && shots.every((s) => s.how === 'file')) return { distance_m: null, place_how: 'unknown' };
  return { distance_m: deviceM ?? null, place_how: 'device' };
}

// Far from the library: reviewed even for trusted readers. Unknown (gallery photos without GPS) is not far.
export function isFar({ distance_m, place_how } = {}) {
  if (place_how === 'unknown') return false;
  return distance_m == null || distance_m > config.maxReportDistanceM;
}

const libraryPos = (id) => id ? one('SELECT ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lon FROM locations WHERE id = $1', [id]) : null;

// One scan of a capture session: its distance and how it was known, from its shots' rows
// (capture_shots, with meta.how) and the session's device distance.
export async function scanPlace(locationId, shotRows, deviceM) {
  if (!locationId) return { distance_m: deviceM ?? null, place_how: null };
  const shots = shotRows.map((r) => ({ how: r.meta?.how ?? null, lat: r.photo_lat, lon: r.photo_lon }));
  return placeEvidence(shots, await libraryPos(locationId), deviceM);
}

// After a session's place was answered (capture.js answerSituation): every scan of it at a
// library gets its distance from its own photos again. Returns the scans, updated.
export async function applyPhotoPlace(scans) {
  const out = [];
  for (const scan of scans) {
    if (!scan.location_id) { out.push(scan); continue; }
    const rows = await many('SELECT meta, photo_lat, photo_lon FROM capture_shots WHERE scan_id = $1', [scan.id]);
    if (!rows.length) { out.push(scan); continue; }
    const p = await scanPlace(scan.location_id, rows, scan.distance_m);
    out.push((await one('UPDATE scans SET distance_m = $2, place_how = $3 WHERE id = $1 RETURNING *', [scan.id, p.distance_m, p.place_how])) ?? scan);
  }
  return out;
}

// Photos of home or a friend's books: no coordinates kept.
export const forgetPhotoGps = (sessionId) => q('UPDATE capture_shots SET photo_lat = NULL, photo_lon = NULL WHERE session_id = $1 AND photo_lat IS NOT NULL', [sessionId]);

// "photo taken 2 h before upload": seconds between the photo's time and its upload, or null.
export function uploadDelay(takenAt, uploadedAt) {
  if (!takenAt || !uploadedAt) return null;
  return Math.round((new Date(uploadedAt) - new Date(takenAt)) / 1000);
}

// For the review queue and the admin: when the scan's photos were taken and sent.
// → { taken_at (earliest), uploaded_at (earliest), delay_s, shots, with_time, with_gps } or null.
export const SCAN_PHOTOS_SQL = `
  SELECT c.scan_id, min(c.taken_at) AS taken_at, max(c.taken_at) AS taken_last, min(c.created_at) AS uploaded_at,
         count(*)::int AS shots, count(c.taken_at)::int AS with_time, count(c.photo_lat)::int AS with_gps,
         bool_and(c.meta->>'how' = 'file') AS picked
    FROM capture_shots c WHERE c.scan_id = ANY($1::uuid[]) GROUP BY c.scan_id`;
export async function scanPhotos(scanIds) {
  const ids = [...new Set(scanIds.filter(Boolean))];
  if (!ids.length) return new Map();
  const rows = await many(SCAN_PHOTOS_SQL, [ids]);
  return new Map(rows.map((r) => [r.scan_id, { ...r, delay_s: uploadDelay(r.taken_at, r.uploaded_at) }]));
}
