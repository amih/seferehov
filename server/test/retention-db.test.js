// Privacy limits (Ami, 3 Dec 2026): readers' exact positions and the places photos were taken are
// forgotten after 90 days (jobs.js forgetOldPlaces); review photos are deleted after 90 days
// (scans.js purgeReview). Newer ones stay.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, utimes, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshDb, NO_DB } from './helpers/db.js';

const db = await freshDb();
const skip = !db && NO_DB;
let h, one, jobs, scans, u;

before(async () => {
  if (!db) return;
  h = await import('./helpers/app.js');
  ({ one } = await import('../src/db.js'));
  jobs = await import('../src/jobs.js');
  scans = await import('../src/scans.js');
  u = await h.reader({ name: 'Walker' });
});
after(async () => { await db?.drop(); });

test('retention: positions and photo places older than 90 days are forgotten, newer ones kept', { skip }, async () => {
  await one(`INSERT INTO user_positions(user_id, at, lat, lon, what) VALUES ($1, now() - interval '91 days', 32, 34, 'scan'), ($1, now() - interval '10 days', 32, 34, 'scan') RETURNING 1`, [u.id]);
  await one(`INSERT INTO photos(user_id, kind, path, thumb_path, exif_geom, created_at) VALUES
    ($1, 'location', 'a.webp', 'a_t.webp', 'SRID=4326;POINT(34 32)', now() - interval '91 days'),
    ($1, 'location', 'b.webp', 'b_t.webp', 'SRID=4326;POINT(34 32)', now() - interval '10 days') RETURNING 1`, [u.id]);
  const r = await jobs.forgetOldPlaces();
  assert.equal(r.positions, 1);
  assert.equal(r.photos, 1);
  assert.equal((await one(`SELECT count(*)::int AS n FROM user_positions WHERE user_id = $1`, [u.id])).n, 1);
  assert.equal((await one(`SELECT count(*)::int AS n FROM photos WHERE user_id = $1 AND exif_geom IS NOT NULL`, [u.id])).n, 1);
  assert.ok((await one(`SELECT count(*)::int AS n FROM photos WHERE user_id = $1`, [u.id])).n === 2, 'the photos themselves stay');
});

test('retention: review photos older than 90 days are deleted', { skip }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'review-'));
  await mkdir(join(dir, 'old-scan')); await mkdir(join(dir, 'new-scan'));
  const old = new Date(Date.now() - 91 * 86_400_000);
  await utimes(join(dir, 'old-scan'), old, old);
  assert.equal(await scans.purgeReview(dir), 1);
  assert.deepEqual(await readdir(dir), ['new-scan']);
  await rm(dir, { recursive: true, force: true });
});
