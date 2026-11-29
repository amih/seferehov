import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placesFrom, allowedNames, checkName, templateName, overpassQuery, kindOf, suggestName } from '../src/autoname.js';

const at = { lat: 31.7780, lon: 35.2200 };
const elements = [
  { type: 'way', id: 1, center: { lat: 31.7783, lon: 35.2200 }, tags: { leisure: 'park', name: 'גן מאיר', 'name:he': 'גן מאיר', 'name:en': 'Meir Park' } },
  { type: 'node', id: 2, lat: 31.7781, lon: 35.2201, tags: { amenity: 'place_of_worship', religion: 'jewish', name: 'בית כנסת אוהל משה' } },
  { type: 'node', id: 3, lat: 31.7781, lon: 35.2201, tags: { amenity: 'public_bookcase', name: 'ספרייה' } },
  { type: 'node', id: 4, lat: 31.7790, lon: 35.2210, tags: { amenity: 'school', name: 'Herzl School' } },
];
const street = { name: "המלך ג'ורג'", he: "המלך ג'ורג'", en: 'King George Street' };

test('autoname: places nearest first, no book boxes, kinds named', () => {
  const p = placesFrom(elements, at);
  assert.deepEqual(p.map((x) => x.kind), ['synagogue', 'park', 'school']);
  assert.equal(p[0].en, null); // Hebrew only in OSM
  assert.equal(p[2].he, null);
  assert.equal(kindOf({ building: 'church' }), 'church');
  assert.match(overpassQuery(at.lat, at.lon), /around:150,31\.778000,35\.220000/);
  assert.equal(placesFrom([{ type: 'node', id: 9, lat: 31.778, lon: 35.22, tags: { shop: 'bakery', name: 'Bakery' } }], at).length, 0); // shops are no landmarks
});

test('autoname: a name may use only the listed places and plain words', () => {
  const p = placesFrom(elements, at);
  const he = allowedNames(p, street, 'he'), en = allowedNames(p, street, 'en');
  assert.ok(checkName("ספרייה ליד גן מאיר, רחוב המלך ג'ורג'", 'he', he).ok);
  assert.ok(checkName('ספרייה בגן מאיר', 'he', he).ok);
  assert.ok(checkName('ספרייה ליד גן מאיר, רחוב המלך ג׳ורג׳', 'he', he).ok); // Hebrew geresh
  assert.ok(checkName('Book box by Meir Park, King George St', 'en', en).ok);
  assert.ok(checkName('Book box on King George Street', 'en', en).ok);
  assert.equal(checkName('ספרייה ליד גן הוורדים', 'he', he).ok, false); // a place not in the list
  assert.equal(checkName('Book box by Rose Garden, King George St', 'en', en).why, 'unknown words: Rose Garden');
  assert.equal(checkName("ספרייה ליד גן מאיר, המלך ג'ורג' 12", 'he', he).why, 'a number');
  assert.equal(checkName('ספרייה', 'he', he).why, 'no known place');
  assert.equal(checkName('Book box by Meir Park and a very long description of where it is exactly', 'en', en).why, 'too long');
  assert.equal(checkName('ספרייה ליד Meir Park', 'en', en).ok, false);
});

test('autoname: the template from the nearest place and the street', () => {
  const p = placesFrom(elements, at);
  assert.deepEqual(templateName(p, street), { he: "ספרייה ליד בית כנסת אוהל משה, רחוב המלך ג'ורג'", en: 'Book box on King George Street' });
  assert.deepEqual(templateName([], { he: 'שדרות רוטשילד', en: 'Rothschild Boulevard' }), { he: 'ספרייה בשדרות רוטשילד', en: 'Book box on Rothschild Boulevard' });
  assert.deepEqual(templateName([], null), { he: null, en: null });
});

test('autoname: nothing asked outside in tests gives no name', async () => {
  process.env.NO_OUTSIDE = '1';
  const r = await suggestName(at.lat, at.lon, { privacy: async () => ({ flagged: false }) });
  assert.equal(r.by, null);
  assert.equal(r.he, null);
});
