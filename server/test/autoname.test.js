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

// ---- nearby libraries get distinct names (Ami, 30 Nov 2026)

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { distinctNames, markName, autoNameSoon, autoNameLocation, _resetAutoName, _idle, RETRY_HOURS } from '../src/autoname.js';

const atidim = { he: 'ספרייה ליד פארק עתידים', en: 'Book box by Atidim Park' };

test('distinct names: VECWXR and EMA9Y6 both "ספרייה ליד פארק עתידים": the second is ב\', the third ג\'', () => {
  assert.deepEqual(distinctNames(atidim, []), { ...atidim, mark: 0 });
  assert.deepEqual(distinctNames(atidim, [atidim.he, atidim.en]),
    { he: "ספרייה ב' ליד פארק עתידים", en: 'Book box B by Atidim Park', mark: 1 });
  assert.deepEqual(distinctNames(atidim, [atidim.he, "ספרייה ב' ליד פארק עתידים", null]),
    { he: "ספרייה ג' ליד פארק עתידים", en: 'Book box C by Atidim Park', mark: 2 });
  // only the English one taken (a library abroad), or a reader's own name the same: still marked
  assert.equal(distinctNames(atidim, ['book box by atidim park']).en, 'Book box B by Atidim Park');
  // the same name with vowel points or a Hebrew geresh is the same name
  assert.equal(distinctNames({ he: "ספרייה ליד גן ג'ורג'", en: null }, ['סִפְרִיָּה ליד גן ג׳ורג׳']).he, "ספרייה ב' ליד גן ג'ורג'");
  // other names nearby: plain
  assert.equal(distinctNames(atidim, ['ספרייה ליד גן מאיר', 'Book box by Meir Park']).mark, 0);
  // a name in another form: the mark at the end
  assert.equal(markName('ספריית גן מאיר', 'he', 1), "ספריית גן מאיר (ב')");
  assert.equal(markName('Meir Park books', 'en', 3), 'Meir Park books (D)');
  assert.equal(markName('ספריה ליד גן מאיר', 'he', 3), "ספריה ד' ליד גן מאיר");
  assert.equal(markName(null, 'en', 2), null);
});

// ---- when: only on a page view or a scan, once per library

const tick = () => new Promise((r) => setImmediate(r));

test('trigger: off unless LIBRARY_AUTONAME; never for a named or automatically named library', () => {
  _resetAutoName();
  const run = async () => { throw new Error('should not run'); };
  assert.equal(autoNameSoon({ id: 1 }, { enabled: false, run }), false);
  assert.equal(autoNameSoon({ id: 1, name: 'Herzl St.' }, { enabled: true, run }), false);
  assert.equal(autoNameSoon({ id: 1, name: null, name_auto: true }, { enabled: true, run }), false);
  assert.equal(autoNameSoon(null, { enabled: true, run }), false); // a scan at home: no library
});

test('trigger: two views at once name a library once, in the background, one library at a time', async () => {
  _resetAutoName();
  const calls = [];
  let open = 0, most = 0, release;
  const gate = new Promise((r) => { release = r; });
  const run = async (id) => { calls.push(id); most = Math.max(most, ++open); await gate; open--; };
  assert.equal(autoNameSoon({ id: 7, name: null }, { enabled: true, run }), true); // returns at once
  assert.equal(autoNameSoon({ id: 7, name: null }, { enabled: true, run }), false); // the same library again
  assert.equal(autoNameSoon({ id: 8 }, { enabled: true, run }), true);
  await tick();
  assert.deepEqual(calls, [7]); // 8 waits for 7
  release();
  await _idle();
  assert.deepEqual(calls, [7, 8]);
  assert.equal(most, 1);
});

test('trigger: a failed try (Overpass down) is not repeated within 24 hours, but is after', async () => {
  _resetAutoName();
  let n = 0;
  const run = async () => { n++; throw new Error('overpass 504'); };
  const t0 = Date.parse('2026-11-30T10:00:00Z');
  assert.equal(autoNameSoon({ id: 9 }, { enabled: true, run, now: t0 }), true);
  await _idle();
  assert.equal(n, 1);
  assert.equal(autoNameSoon({ id: 9 }, { enabled: true, run, now: t0 + 3600_000 }), false);
  assert.equal(autoNameSoon({ id: 9 }, { enabled: true, run, now: t0 + (RETRY_HOURS - 1) * 3600_000 }), false);
  assert.equal(autoNameSoon({ id: 9 }, { enabled: true, run, now: t0 + (RETRY_HOURS + 1) * 3600_000 }), true);
  await _idle();
  assert.equal(n, 2);
});

test('trigger: many page views in an hour (a crawler) start at most 30 tries', async () => {
  _resetAutoName();
  let n = 0;
  const run = async () => { n++; };
  const t0 = Date.parse('2026-11-30T10:00:00Z');
  for (let id = 1; id <= 100; id++) autoNameSoon({ id }, { enabled: true, run, now: t0 + id });
  await _idle();
  assert.equal(n, 30);
  _resetAutoName();
});

test('naming: claimed in the database first; claimed already (another try, or within 24 h): nothing asked', async () => {
  let asked = 0;
  const suggest = async () => { asked++; return { ...atidim, by: 'model', places: [], why: [] }; };
  const db = { one: async (sql) => { assert.match(sql, /auto_name_tried_at < now\(\)/); return null; }, many: async () => [] };
  assert.equal(await autoNameLocation(5, { db, suggest }), null);
  assert.equal(asked, 0);
});

test('naming: a library near another with the same name gets ב\' and B', async () => {
  const writes = [];
  const db = {
    one: async (sql, args) => {
      if (/SET auto_name_tried_at/.test(sql)) return { id: 5, lat: 32.11, lon: 34.84 };
      writes.push(args);
      return { name: args[1], name_auto: true };
    },
    many: async (sql, args) => {
      assert.match(sql, /ST_DWithin/);
      assert.equal(args[3], 500);
      return [{ name: atidim.he, he: atidim.he, en: atidim.en }];
    },
  };
  const r = await autoNameLocation(5, { db, suggest: async () => ({ ...atidim, by: 'model', places: [], why: [] }) });
  assert.equal(r.name, "ספרייה ב' ליד פארק עתידים");
  assert.equal(writes[0][2].en, 'Book box B by Atidim Park');
  assert.deepEqual(writes[0][2].base, atidim);
  const en = await autoNameLocation(5, { lang: 'en', db, suggest: async () => ({ ...atidim, by: 'model', places: [], why: [] }) });
  assert.equal(en.name, 'Book box B by Atidim Park');
});

test('no bulk: naming starts only from the library page and from scans', () => {
  const src = join(import.meta.dirname, '../src'), scripts = join(import.meta.dirname, '../scripts');
  const callers = (re) => [...readdirSync(src).map((f) => join(src, f)), ...readdirSync(scripts).map((f) => join(scripts, f))]
    .filter((f) => f.endsWith('.js') && !f.endsWith('autoname.js') && re.test(readFileSync(f, 'utf8'))).map((f) => f.split('/').pop()).sort();
  assert.deepEqual(callers(/autoNameLocation\(/), []);
  assert.deepEqual(callers(/autoNameSoon\(/), ['capture.js', 'locations.js', 'scans.js']);
  const loc = readFileSync(join(src, 'locations.js'), 'utf8');
  assert.match(loc, /app\.get\('\/api\/locations\/:code',[\s\S]{0,800}autoNameSoon\(loc/); // the page
});
