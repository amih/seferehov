// The map's search box (server/src/search.js): the parts that need no database. The route itself,
// with books, libraries, places, Hebrew and Latin and the privacy rules, is tested against a real
// database in test/e2e.test.js ("search: ...").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBbox, inBox, boxCircle, pinsOf } from '../src/search.js';

test('bbox: four numbers, west < east and south < north, clamped to the world', () => {
  assert.deepEqual(parseBbox('34.7,32.0,34.9,32.2'), { w: 34.7, s: 32.0, e: 34.9, n: 32.2 });
  assert.deepEqual(parseBbox('-200,-95,200,95'), { w: -180, s: -90, e: 180, n: 90 });
  assert.equal(parseBbox('34.9,32.0,34.7,32.2'), null);
  assert.equal(parseBbox('1,2,3'), null);
  assert.equal(parseBbox('a,b,c,d'), null);
  assert.equal(parseBbox(undefined), null);
});

test('inBox: no box lets everything through', () => {
  const box = parseBbox('34.7,32.0,34.9,32.2');
  assert.equal(inBox({ lat: 32.1, lon: 34.8 }, box), true);
  assert.equal(inBox({ lat: 31.9, lon: 34.8 }, box), false);
  assert.equal(inBox({ lat: 31.9, lon: 34.8 }, null), true);
});

test('boxCircle: the middle of the box and a radius that reaches its corners', () => {
  const { pos, km } = boxCircle(parseBbox('34.76,32.06,34.80,32.10'));
  assert.ok(Math.abs(pos.lat - 32.08) < 1e-9 && Math.abs(pos.lon - 34.78) < 1e-9);
  assert.equal(km, 3); // 2.2 km half-height, 1.9 km half-width → 2.9 km, rounded up
  assert.equal(boxCircle(parseBbox('34.78,32.08,34.781,32.081')).km, 1); // at least 1 km
});

test('pins: libraries with the books on the shelf now, the one with most first; taken ones are not pins', () => {
  const at = (code, present = true) => ({ code, name: code, lat: 32, lon: 34, present });
  const pins = pinsOf([
    { places: [at('A'), at('B'), at('C', false)] },
    { places: [at('B')] },
    { places: [{ ...at('D'), lat: null }] }, // no place on the map: no pin
  ]);
  assert.deepEqual(pins.map((p) => [p.code, p.n]), [['B', 2], ['A', 1]]);
});
