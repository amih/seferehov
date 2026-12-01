// When and where a picked photo was taken (web/src/exif.js), read on the phone before it is re-encoded.
// Fixtures made with exiftool: little- and big-endian EXIF, with and without GPS, and none at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseExif, takenIso, photoFields } from '../../web/src/exif.js';

const buf = (name) => { const b = readFileSync(new URL(`fixtures/${name}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };

test('exif: GPS and time with its offset (little-endian, as most Android phones write it)', () => {
  const e = parseExif(buf('gps.jpg'));
  assert.equal(e.takenAt, '2026-12-01T07:45:10+02:00');
  assert.equal(e.lat, 32.0853);
  assert.equal(e.lon, 34.7818);
  assert.equal(takenIso(e.takenAt), '2026-12-01T05:45:10.000Z');
});

test('exif: west longitude is negative (big-endian)', () => {
  const e = parseExif(buf('gps-west-bigendian.jpg'));
  assert.equal(e.takenAt, '2025-06-15T12:00:00');
  assert.equal(e.lat, 40.7128);
  assert.equal(e.lon, -74.006);
});

test('exif: a time but no GPS', () => {
  const e = parseExif(buf('time-only.jpg'));
  assert.equal(e.takenAt, '2026-11-30T18:02:00');
  assert.equal(e.lat, null);
  assert.equal(e.lon, null);
});

test('exif: none at all, or not a JPEG, or cut short: nothing, no error', () => {
  assert.deepEqual(parseExif(buf('no-exif.jpg')), { takenAt: null, lat: null, lon: null });
  assert.deepEqual(parseExif(new TextEncoder().encode('\x89PNG\r\n').buffer), { takenAt: null, lat: null, lon: null });
  assert.deepEqual(parseExif(new ArrayBuffer(0)), { takenAt: null, lat: null, lon: null });
  const g = buf('gps.jpg');
  for (const n of [3, 12, 40, 100, 200]) assert.doesNotThrow(() => parseExif(g.slice(0, n)));
  assert.equal(takenIso(null), '');
  assert.equal(takenIso('garbage'), '');
});

test('exif: photoFields gives the upload fields from a File/Blob', async () => {
  const f = await photoFields(new Blob([buf('gps.jpg')]));
  assert.deepEqual(f, { taken_at: '2026-12-01T05:45:10.000Z', photo_lat: 32.0853, photo_lon: 34.7818 });
  assert.deepEqual(await photoFields(new Blob([buf('no-exif.jpg')])), { taken_at: '', photo_lat: '', photo_lon: '' });
});
