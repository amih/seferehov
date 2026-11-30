import { test } from 'node:test';
import assert from 'node:assert/strict';
import { impossibleTravel, km, scoreSignals, roundCoords, watched, isNewReader, isDisposable, BLOCK_AT, SIGNALS } from '../src/suspect.js';

const at = (iso) => new Date(iso).toISOString();
const telAviv = { lat: 32.0853, lon: 34.7818 }, raanana = { lat: 32.1848, lon: 34.8713 }, paris = { lat: 48.8566, lon: 2.3522 };

test('distance: Tel Aviv to Ra’anana is about 14 km', () => {
  assert.ok(Math.abs(km(telAviv, raanana) - 14) < 1);
});

test('travel: driving between two towns in half an hour is fine', () => {
  assert.equal(impossibleTravel({ ...telAviv, at: at('2026-11-30T10:00:00Z') }, { ...raanana, at: at('2026-11-30T10:30:00Z') }), null);
});

test('travel: Tel Aviv then Paris ten minutes later is impossible', () => {
  const r = impossibleTravel({ ...telAviv, at: at('2026-11-30T10:00:00Z') }, { ...paris, at: at('2026-11-30T10:10:00Z') });
  assert.ok(r && r.kmh > 15000, JSON.stringify(r));
});

test('travel: 14 km in 4 minutes (210 km/h) is impossible; GPS jitter of 300 m in 5 s is not travel', () => {
  assert.ok(impossibleTravel({ ...telAviv, at: at('2026-11-30T10:00:00Z') }, { ...raanana, at: at('2026-11-30T10:04:00Z') }));
  assert.equal(impossibleTravel({ lat: 32.0853, lon: 34.7818, at: at('2026-11-30T10:00:00Z') }, { lat: 32.0880, lon: 34.7818, at: at('2026-11-30T10:00:05Z') }), null);
});

test('travel: 1 km or more within a minute is impossible, even below 150 km/h', () => {
  const b = { lat: telAviv.lat + 0.0095, lon: telAviv.lon }; // ~1.05 km north
  const r = impossibleTravel({ ...telAviv, at: at('2026-11-30T10:00:00Z') }, { ...b, at: at('2026-11-30T10:00:59Z') });
  assert.ok(r, 'about 64 km/h but 1 km within a minute');
  assert.equal(impossibleTravel({ ...telAviv, at: at('2026-11-30T10:00:00Z') }, { ...b, at: at('2026-11-30T10:02:00Z') }), null);
});

test('travel: the order of the two does not matter (uploads arrive late)', () => {
  const a = { ...telAviv, at: at('2026-11-30T10:10:00Z') }, b = { ...paris, at: at('2026-11-30T10:00:00Z') };
  assert.ok(impossibleTravel(a, b));
});

test('score: signals add up to their caps; one impossible travel blocks', () => {
  const t = '2026-11-30T10:00:00Z';
  assert.equal(scoreSignals([]).score, 0);
  const travel = scoreSignals([{ signal: 'travel', points: 60, created_at: t }]);
  assert.equal(travel.score, 60);
  assert.ok(travel.score >= BLOCK_AT);
  const three = scoreSignals([1, 2, 3].map(() => ({ signal: 'travel', points: 60, created_at: t })));
  assert.equal(three.score, SIGNALS.travel.max);
  assert.equal(three.reasons[0].n, 3);
  const weak = scoreSignals([{ signal: 'round_coords', points: 10, created_at: t }, { signal: 'far_from_ip', points: 15, created_at: t }]);
  assert.equal(weak.score, 25);
  assert.ok(weak.score < BLOCK_AT, 'two weak signals do not block');
  const mix = scoreSignals([{ signal: 'disposable_email', points: 30, created_at: t }, { signal: 'signup_burst', points: 20, created_at: t }, { signal: 'round_coords', points: 10, created_at: t }]);
  assert.equal(mix.score, 60);
  assert.deepEqual(mix.reasons.map((r) => r.signal), ['disposable_email', 'signup_burst', 'round_coords']);
  assert.equal(scoreSignals([{ signal: 'unknown', points: 99, created_at: t }]).score, 0);
});

test('round coordinates: typed ones are, GPS ones are not', () => {
  assert.equal(roundCoords({ lat: 32.1, lon: 34.9 }), true);
  assert.equal(roundCoords({ lat: 32.162, lon: 34.907 }), true);
  assert.equal(roundCoords({ lat: 32.1625996, lon: 34.9073926 }), false);
  assert.equal(roundCoords({ lat: 32.15714, lon: 34.92013 }), false);
});

test('who is watched: never Ami (user 1), admins, trusted or cleared readers; new readers for 7 days', () => {
  const now = Date.parse('2026-11-30T10:00:00Z');
  assert.equal(watched({ id: 1, trust_level: 0 }), false);
  assert.equal(watched({ id: 5, trust_level: 3 }), false);
  assert.equal(watched({ id: 5, trust_level: 1 }), false);
  assert.equal(watched({ id: 5, trust_level: 0, cleared_at: '2026-11-30' }), false);
  assert.equal(watched({ id: 5, trust_level: 0 }), true);
  assert.equal(isNewReader({ id: 5, trust_level: 0, created_at: '2026-11-28T00:00:00Z' }, now), true);
  assert.equal(isNewReader({ id: 5, trust_level: 0, created_at: '2026-11-20T00:00:00Z' }, now), false);
});

test('throwaway e-mail domains', () => {
  assert.equal(isDisposable('x@mailinator.com'), true);
  assert.equal(isDisposable('x@yopmail.fr'), true);
  assert.equal(isDisposable('x@gmail.com'), false);
});
