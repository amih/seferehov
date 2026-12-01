// Trust levels (server/src/trust.js): what an admin may set, and automatic trust for new readers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trustChangeError, autoTrustCheck, AUTO_TRUST } from '../src/trust.js';

test('trust control: new, trusted and reviewer can be set', () => {
  for (const level of [0, 1, 2]) assert.equal(trustChangeError({ id: 5, trust_level: 0 }, level), null);
  assert.equal(trustChangeError({ id: 5, trust_level: 2 }, 0), null);
});

test('trust control: never admin, never user 1, never an admin, only whole levels', () => {
  assert.equal(trustChangeError({ id: 5, trust_level: 0 }, 3), 'bad_level');
  assert.equal(trustChangeError({ id: 1, trust_level: 3 }, 1), 'never_owner');
  assert.equal(trustChangeError({ id: 1, trust_level: 0 }, 1), 'never_owner');
  assert.equal(trustChangeError({ id: 7, trust_level: 3 }, 1), 'admin_from_email');
  for (const bad of [NaN, -1, 1.5, '1', undefined]) assert.equal(trustChangeError({ id: 5, trust_level: 0 }, bad), 'bad_level');
  assert.equal(trustChangeError(null, 1), 'not_found');
});

const now = Date.parse('2026-12-01T12:00:00Z');
const reader = { id: 8, trust_level: 0, created_at: '2026-11-20T10:00:00Z', suspicion: 0, approved: 20, rejected: 0, removed: false, blocked: false };

test('auto trust: 20 approved, 7 days, clean: trusted', () => {
  assert.deepEqual(autoTrustCheck(reader, now), { ok: true, why: [] });
  assert.equal(AUTO_TRUST.approved, 20);
  assert.equal(AUTO_TRUST.days, 7);
});

test('auto trust: too few approved, or too new', () => {
  assert.equal(autoTrustCheck({ ...reader, approved: 19 }, now).ok, false);
  assert.match(autoTrustCheck({ ...reader, approved: 5 }, now).why[0], /5 of 20/);
  assert.equal(autoTrustCheck({ ...reader, created_at: '2026-11-25T12:00:01Z' }, now).ok, false);
  assert.equal(autoTrustCheck({ ...reader, created_at: '2026-11-24T12:00:00Z' }, now).ok, true);
});

test('auto trust: blocked (even once), suspected, content removed: never', () => {
  assert.equal(autoTrustCheck({ ...reader, blocked: true }, now).ok, false);
  assert.equal(autoTrustCheck({ ...reader, suspicion: 11 }, now).ok, false);
  assert.equal(autoTrustCheck({ ...reader, suspicion: 10 }, now).ok, true);
  assert.equal(autoTrustCheck({ ...reader, removed: true }, now).ok, false);
});

test('auto trust: one rejection in 20 approved is allowed, two are not', () => {
  assert.equal(autoTrustCheck({ ...reader, rejected: 1 }, now).ok, true);
  assert.equal(autoTrustCheck({ ...reader, rejected: 2 }, now).ok, false);
  assert.equal(autoTrustCheck({ ...reader, approved: 40, rejected: 2 }, now).ok, true);
});

test('auto trust: only new readers; never user 1; never a demotion', () => {
  assert.equal(autoTrustCheck({ ...reader, trust_level: 1 }, now).ok, false);
  assert.equal(autoTrustCheck({ ...reader, trust_level: 2 }, now).ok, false);
  assert.equal(autoTrustCheck({ ...reader, id: 1 }, now).ok, false);
  assert.equal(autoTrustCheck(null, now).ok, false);
});

import { parseLatLon } from '../src/util.js';
test('no position is not 0,0 (an empty field from the phone became 0,0, 5,100 km away; 1 Dec 2026)', () => {
  assert.equal(parseLatLon('', ''), null);
  assert.equal(parseLatLon(0, 0), null);
  assert.equal(parseLatLon(undefined, undefined), null);
  assert.deepEqual(parseLatLon('32.06', '34.85'), { lat: 32.06, lon: 34.85 });
  assert.deepEqual(parseLatLon(0, 34.85), { lat: 0, lon: 34.85 });
});
