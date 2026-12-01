// Where a scan's photos were taken (server/src/photoplace.js) and what it means for a book report (initialStatus).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeEvidence, isFar, cleanPhotoMeta, uploadDelay, metres } from '../src/photoplace.js';
import { initialStatus } from '../src/moderation.js';

const library = { lat: 32.0853, lon: 34.7818 };
const near = { lat: 32.0862, lon: 34.7818 }; // about 100 m north
const far = { lat: 31.7683, lon: 35.2137 }; // Jerusalem, about 54 km
const trusted = { trust_level: 1 }, fresh = { trust_level: 0 };

test('photo GPS within 300 m: near, from the photo, whatever the phone said when sending', () => {
  const p = placeEvidence([{ how: 'file', ...near }], library, 5_100_306);
  assert.equal(p.place_how, 'photo');
  assert.ok(p.distance_m > 90 && p.distance_m < 110);
  assert.equal(isFar(p), false);
  assert.equal(initialStatus(trusted, p), 'approved');
  assert.equal(initialStatus(fresh, p), 'pending');
});

test('photo GPS far: far and waiting, even for a trusted reader near the library when sending', () => {
  const p = placeEvidence([{ how: 'file', ...near }, { how: 'file', ...far }], library, 10);
  assert.equal(p.place_how, 'photo');
  assert.ok(p.distance_m > 50_000);
  assert.equal(initialStatus(trusted, p), 'pending');
});

test('gallery photos without GPS: unknown, not far (trusted approved, new pending)', () => {
  const p = placeEvidence([{ how: 'file', lat: null, lon: null }, { how: 'file' }], library, 5_100_306);
  assert.deepEqual(p, { distance_m: null, place_how: 'unknown' });
  assert.equal(isFar(p), false);
  assert.equal(initialStatus(trusted, p), 'approved');
  assert.equal(initialStatus(fresh, p), 'pending');
});

test('live camera photos: the phone\'s position, as before (no position = far)', () => {
  assert.deepEqual(placeEvidence([{ how: 'auto' }], library, 40), { distance_m: 40, place_how: 'device' });
  assert.equal(initialStatus(trusted, placeEvidence([{ how: 'auto' }], library, 40)), 'approved');
  assert.equal(initialStatus(trusted, placeEvidence([{ how: 'auto' }], library, 900)), 'pending');
  assert.equal(initialStatus(trusted, placeEvidence([{ how: 'auto' }], library, null)), 'pending');
  // A mix of camera and gallery photos without GPS: the phone's position.
  assert.equal(placeEvidence([{ how: 'auto' }, { how: 'file' }], library, 40).place_how, 'device');
});

test('initialStatus: old scans (no place_how) and callers passing far still work', () => {
  assert.equal(initialStatus(trusted, { distance_m: null, place_how: null }), 'pending');
  assert.equal(initialStatus(trusted, { distance_m: 100, place_how: null }), 'approved');
  assert.equal(initialStatus(trusted, { far: true }), 'pending');
  assert.equal(initialStatus(trusted, { far: false }), 'approved');
  assert.equal(initialStatus(trusted), 'approved');
});

test('upload fields: only possible times and coordinates are kept', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  assert.deepEqual(cleanPhotoMeta({ taken_at: '2026-12-01T05:45:10.000Z', photo_lat: '32.0853', photo_lon: '34.7818' }, now),
    { taken_at: new Date('2026-12-01T05:45:10.000Z'), lat: 32.0853, lon: 34.7818 });
  assert.deepEqual(cleanPhotoMeta({ taken_at: '', photo_lat: '', photo_lon: '' }, now), { taken_at: null, lat: null, lon: null });
  assert.deepEqual(cleanPhotoMeta({}, now), { taken_at: null, lat: null, lon: null });
  assert.equal(cleanPhotoMeta({ taken_at: '1999-12-31T00:00:00Z' }, now).taken_at, null);
  assert.equal(cleanPhotoMeta({ taken_at: '2026-12-05T00:00:00Z' }, now).taken_at, null);
  assert.equal(cleanPhotoMeta({ photo_lat: '0', photo_lon: '0' }, now).lat, null);
  assert.equal(cleanPhotoMeta({ photo_lat: '91', photo_lon: '34' }, now).lat, null);
  assert.equal(cleanPhotoMeta({ photo_lat: 'x', photo_lon: '34' }, now).lat, null);
});

test('delay between taking and sending', () => {
  assert.equal(uploadDelay('2026-12-01T05:13:00Z', '2026-12-01T07:13:00Z'), 7200);
  assert.equal(uploadDelay(null, '2026-12-01T07:13:00Z'), null);
  assert.ok(Math.abs(metres(library, near) - 100) < 5);
});
