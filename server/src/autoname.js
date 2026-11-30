// A name for a library its reader left unnamed, from what is near it on the map (LIBRARY_AUTONAME=1):
// the named places within ~150 m in OpenStreetMap (Overpass) and the street (Nominatim), then
// the vision model already on the card (text only) picks the place passers-by know best and
// writes a short name in Hebrew and English. The name is checked: only places from the list,
// no numbers, at most 60 characters, nothing private (privacy.js). Otherwise a plain
// template from the nearest place and the street, or no name. Only when a signed-in reader opens
// the library's page or someone makes a scan at it (autoNameSoon), in the background, never in the reader's
// way; a library within NEAR_M with the same name makes this one "ספרייה ב' ליד ..." (distinctNames).
// The name is marked automatic (locations.name_auto) and anyone can change it like any other name.
import { config } from './config.js';
import { one, many, q } from './db.js';
import { politeFetch } from './polite.js';
import { checkPrivate } from './privacy.js';
import { mailAdmins } from './mail.js';

export const RADIUS_M = 150;
export const MAX_LEN = 60;
// Named, with a contact page: overpass-api.de answers 406 to a request without a proper User-Agent.
export const UA = 'Seferehov/1.0 (street-library map; +https://seferehov.com/bot)';
// The main Overpass server first, then public mirrors when it is down or refuses (it often answers
// 502/504; the mirrors are slow some hours). One request per try, each host at most one every 2 s (polite.js).
export const OVERPASS = (process.env.OVERPASS_URLS ||
  'https://overpass-api.de/api/interpreter,https://maps.mail.ru/osm/tools/overpass/api/interpreter,https://overpass.private.coffee/api/interpreter').split(',');
const NOMINATIM = process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org';

// What makes a place a landmark, and the word the model is shown for it.
const KINDS = [
  ['amenity', /^(school|kindergarten|college|university|library|community_centre|place_of_worship|townhall|post_office|hospital|clinic|arts_centre|theatre|cinema|social_facility|fire_station|police|marketplace|fountain|bus_station)$/],
  ['leisure', /^(park|garden|playground|pitch|sports_centre|stadium|nature_reserve|dog_park|common)$/],
  ['place', /^(square|neighbourhood|quarter)$/],
  ['tourism', /^(museum|attraction|artwork|viewpoint|gallery)$/],
  ['historic', /./],
  ['building', /^(school|synagogue|church|mosque|public|civic|kindergarten)$/],
  ['public_transport', /^station$/],
  ['railway', /^station$/],
  ['shop', /^mall$/],
];

// Everything named nearby in one light query (ten filtered ones took 30 s on the main server);
// the landmarks are picked out here (isLandmark).
export function overpassQuery(lat, lon, r = RADIUS_M) {
  return `[out:json][timeout:20];nwr(around:${r},${lat.toFixed(6)},${lon.toFixed(6)})[name];out center tags 300;`;
}

export const isLandmark = (tags) => KINDS.some(([k, re]) => tags[k] && re.test(tags[k]));

export function kindOf(tags) {
  if (tags.amenity === 'place_of_worship' || ['synagogue', 'church', 'mosque'].includes(tags.building)) {
    return { jewish: 'synagogue', christian: 'church', muslim: 'mosque' }[tags.religion] || tags.building || 'place of worship';
  }
  for (const [k, re] of KINDS) if (tags[k] && re.test(tags[k])) return k === 'historic' ? 'historic site' : tags[k].replaceAll('_', ' ');
  return 'place';
}

const metres = (a, b) => {
  const R = 6371000, rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad), y = (b.lat - a.lat) * rad;
  return Math.round(Math.sqrt(x * x + y * y) * R);
};

// Names in Latin letters, accents included ("Route de la Forêt", "Schonisweilerstraße"): good in English.
export const LATIN = /^[\x20-\x7EÀ-ɏ’]+$/;

// Overpass elements → places, nearest first, one per name.
export function placesFrom(elements, at) {
  const out = [], seen = new Set();
  for (const e of elements ?? []) {
    const tags = e.tags ?? {}, pos = e.center ?? (e.lat != null ? { lat: e.lat, lon: e.lon } : null);
    if (!tags.name || !pos || tags.amenity === 'public_bookcase' || !isLandmark(tags)) continue;
    const he = tags['name:he'] || (/[֐-׿]/.test(tags.name) ? tags.name : null);
    const en = tags['name:en'] || (LATIN.test(tags.name) ? tags.name : null);
    const key = (he || '') + '|' + (en || '') + '|' + tags.name;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: kindOf(tags), name: tags.name, he, en, m: metres(at, pos), osm: `${e.type}/${e.id}` });
  }
  return out.sort((a, b) => a.m - b.m).slice(0, 15);
}

const cache = new Map(); // "lat,lon" rounded to ~10 m → { at, value }
async function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 30 * 86400_000) return hit.value;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 1000) cache.delete(cache.keys().next().value);
  return value;
}
const keyOf = (kind, lat, lon) => `${kind}:${lat.toFixed(4)},${lon.toFixed(4)}`;

export function nearbyPlaces(lat, lon) {
  return cached(keyOf('op', lat, lon), async () => {
    const why = [];
    for (const url of OVERPASS) {
      try {
        const res = await politeFetch(url, {
          method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ data: overpassQuery(lat, lon) }), signal: AbortSignal.timeout(25_000),
        });
        if (!res.ok) throw new Error(`${res.status}`);
        return placesFrom((await res.json()).elements, { lat, lon });
      } catch (err) { why.push(`${new URL(url).host} ${err.message}`); }
    }
    throw new Error(why.join(', '));
  });
}

// The street the library is on: Hebrew name (or the local one) and English if OSM has it.
export function streetAt(lat, lon) {
  return cached(keyOf('nm', lat, lon), async () => {
    const u = `${NOMINATIM}/reverse?format=jsonv2&zoom=17&namedetails=1&accept-language=he&lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}`;
    const res = await politeFetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`nominatim ${res.status}`);
    return streetFrom(await res.json());
  });
}

// Nominatim's answer → { name, he, en } or null. English: Latin letters, accents included.
export function streetFrom(j) {
  if (j?.category === 'highway' && j.namedetails?.name) {
    const n = j.namedetails;
    return { name: n.name, he: n['name:he'] || (/[֐-׿]/.test(n.name) ? n.name : null), en: n['name:en'] || (LATIN.test(n.name) ? n.name : null) };
  }
  const road = j?.address?.road || j?.address?.pedestrian || null;
  return road ? { name: road, he: /[֐-׿]/.test(road) ? road : null, en: LATIN.test(road) ? road : null } : null;
}

// ---- checking a name

const norm = (s) => String(s ?? '').normalize('NFC').replace(/[ְ-ׇ]/g, '') // no vowel points
  .replace(/[׳`´‘’]/g, "'").replace(/[״“”]/g, '"').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();
const STREET_WORDS_EN = /\s+(street|st\.?|road|rd\.?|avenue|ave\.?|boulevard|blvd\.?|lane|ln\.?|way|drive|dr\.?)$/i;
const STREET_WORDS_HE = /^(רחוב|רח'|שדרות|שד'|דרך|סמטת|סמ')\s+/;

// The proper names a name in this language may use: the places' and the street's, with and
// without the street word ("King George Street" also as "King George").
export function allowedNames(places, street, lng) {
  const out = new Set();
  for (const p of [...places, ...(street ? [street] : [])]) {
    const n = norm(p[lng]);
    if (!n) continue;
    out.add(n);
    out.add(lng === 'en' ? n.replace(STREET_WORDS_EN, '') : n.replace(STREET_WORDS_HE, ''));
  }
  return [...out].filter((n) => n.length >= 2).sort((a, b) => b.length - a.length);
}

const GENERIC = {
  he: new Set(['ספרייה', 'ספריה', 'ספריית', 'ספרית', 'ספרים', 'ארון', 'תיבת', 'ליד', 'מול', 'על', 'יד', 'פינת', 'בפינת', 'רחוב', 'ברחוב', 'רח\'', 'שדרות', 'בשדרות',
    'כיכר', 'בכיכר', 'רחוב', 'הרחוב', 'שליד', 'שמול', 'בצד', 'בכניסה', 'כניסה', 'צמוד', 'סמוך', 'בתוך', 'קרוב', 'רחוב', 'החלפת', 'רחובית', 'שכונתית', 'קטנה', 'עם', 'של', 'אצל', 'מאחורי', 'לפני', 'אחרי']),
  en: new Set(['book', 'books', 'box', 'library', 'little', 'free', 'street', 'st', 'road', 'rd', 'avenue', 'ave', 'by', 'near', 'at', 'on', 'in', 'corner', 'of', 'the',
    'and', 'opposite', 'next', 'to', 'outside', 'beside', 'behind', 'facing', 'shelf', 'exchange', 'swap', 'entrance', 'a']),
};
const HE_PREFIX = /^[בלהושמכ]{1,3}$/;
// The prompt's form (prompt()): a model that copies its <Place> / <מקום> gets no name.
const PLACEHOLDER = /[<>]|\b(Place|Street)\s*>|מקום>|רחוב>/; // ב/ל/ה/ו/ש/מ/כ before a name: "בגן מאיר"

// The name if it passes, else null with why (for the report).
export function checkName(text, lng, names) {
  let s = norm(text);
  if (!s) return { ok: false, why: 'empty' };
  if (s.length > MAX_LEN) return { ok: false, why: 'too long' };
  if (lng === 'he' && !/[֐-׿]/.test(s)) return { ok: false, why: 'not Hebrew' };
  if (lng === 'en' && /[֐-׿]/.test(s)) return { ok: false, why: 'Hebrew in English name' };
  if (PLACEHOLDER.test(s)) return { ok: false, why: 'placeholder copied from the prompt' };
  let rest = ` ${s} `, used = 0;
  for (const n of names) {
    if (rest.includes(n)) { rest = rest.split(n).join(' § '); used++; }
  }
  if (!used) return { ok: false, why: 'no known place' };
  if (/\d/.test(rest)) return { ok: false, why: 'a number' };
  const words = rest.split(/[\s,.:;"()/-]+|§/).map((w) => w.replace(/^'+|'+$/g, '')).filter(Boolean);
  const bad = words.filter((w) => !(GENERIC[lng].has(lng === 'en' ? w.toLowerCase() : w) || (lng === 'he' && HE_PREFIX.test(w))));
  if (bad.length) return { ok: false, why: `unknown words: ${bad.join(' ')}` };
  return { ok: true, name: s };
}

// ---- the fallback

const streetHe = (s) => (STREET_WORDS_HE.test(norm(s)) ? s : `רחוב ${s}`);
// A street word anywhere in the name, in the languages of the map: no " St" after it
// ("Avenue Charles de Gaulle", "Place des Pasquiers", "Schonisweilerstraße", "Drottninggatan").
const STREET_WORD = /(^|[\s'’-])(street|st\.?|road|rd\.?|avenue|ave\.?|boulevard|blvd\.?|lane|ln\.?|way|drive|dr\.?|square|plaza|promenade|place|rue|route|allée|allé|allee|gate|chemin|quai|impasse|via|viale|vicolo|calle|camino|paseo|rambla|avenida|rua|travessa|largo|piazza|piazzale|praça|praza|platz|weg|gasse|ring|damm|ufer|steig|straße|strasse|straat|laan|plein|gracht|kade|gata|gatan|gade|vej|veien|vegen|vei|katu|ulica|utca|close|crescent|court|terrace|parade|mews)(?=$|[\s,.'’-])/i;
const STREET_SUFFIX = /\p{L}(straße|strasse|str\.|weg|gasse|platz|allee|damm|ufer|steig|straat|laan|plein|gracht|gatan|gata|gade|vej|veien|vegen|vei|katu|vägen|väg)$/iu;
export const hasStreetWord = (s) => STREET_WORD.test(norm(s)) || norm(s).split(/\s+/).some((w) => STREET_SUFFIX.test(w));
export const streetEn = (s) => (hasStreetWord(s) ? s : `${s} St`);
const fit = (...tries) => tries.find((x) => x && norm(x).length <= MAX_LEN) ?? null;

export function templateName(places, street) {
  const p = places[0];
  return {
    he: fit(p?.he && street?.he && `ספרייה ליד ${p.he}, ${streetHe(street.he)}`, p?.he && `ספרייה ליד ${p.he}`, street?.he && `ספרייה ב${streetHe(street.he)}`),
    en: fit(p?.en && street?.en && `Book box by ${p.en}, ${streetEn(street.en)}`, p?.en && `Book box by ${p.en}`, street?.en && `Book box on ${streetEn(street.en)}`),
  };
}

// ---- the model

export function prompt(places, street) {
  const q = (s) => (s ? `"${s}"` : '(none)');
  const list = places.map((p, i) => `${i + 1}. ${p.kind}: Hebrew ${q(p.he)}, English ${q(p.en)}, ${p.m} m away`).join('\n') || '(none)';
  return `You name a free street library (a public book box) for a map, from what is near it in OpenStreetMap.
Places near it:
${list}
Street it is on: Hebrew ${q(street?.he)}, English ${q(street?.en)}

Pick the ONE place passers-by know best (a park, school, community centre, synagogue, square or library over a shop or an office; a closer one over a farther one). Then write a short name for the library in Hebrew and in English, in this form, with <Place> and <Street> replaced by names from the list above:
  Hebrew: "ספרייה ליד <מקום>, <רחוב>" or "ספרייה ליד <מקום>"
  English: "Book box by <Place>, <Street>" or "Book box by <Place>"
Rules:
- Copy place and street names exactly as written above, in the same language. Use no other names.
- Never write a name that is not in the list above, and never the words <Place>, <Street>, <מקום> or <רחוב> themselves.
- No house numbers, no numbers at all.
- At most ${MAX_LEN} characters each.
- If the place has no English name, the English name may use the street alone ("Book box on <Street>"); if there is nothing in English, "en" is null.
- If no place fits, use the street alone. If there is nothing at all, both are null.
Answer with only JSON: {"place": <number from the list or null>, "he": "<Hebrew name or null>", "en": "<English name or null>"}`;
}

async function askModel(text) {
  const t0 = Date.now();
  const res = await fetch(`${config.vision.url}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-GPU-Priority': 'normal', 'X-GPU-Expect': '1m' },
    body: JSON.stringify({
      model: config.vision.model, prompt: text, stream: false, think: false, format: 'json', keep_alive: '5m',
      options: { temperature: 0, num_predict: 200, num_ctx: 8192 },
    }),
    signal: AbortSignal.timeout(config.vision.timeoutMs),
  });
  if (!res.ok) throw new Error(`model ${res.status}`);
  const j = await res.json();
  const raw = String(j.response ?? '');
  const out = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
  // Ollama's own times (ns): what the card spent, apart from any wait in the GPU queue.
  return { out, raw, ms: Date.now() - t0, gpuMs: Math.round(((j.load_duration ?? 0) + (j.prompt_eval_duration ?? 0) + (j.eval_duration ?? 0)) / 1e6), loadMs: Math.round((j.load_duration ?? 0) / 1e6) };
}

// The whole thing for one point: { he, en, by: 'model'|'template'|null, places, street, why, ms, gpuMs }.
export async function suggestName(lat, lon, { privacy = checkPrivate } = {}) {
  const t0 = Date.now();
  const r = { he: null, en: null, by: null, places: [], street: null, why: [] };
  try { r.places = await nearbyPlaces(lat, lon); } catch (err) { r.why.push(`overpass: ${err.message}`); }
  try { r.street = await streetAt(lat, lon); } catch (err) { r.why.push(`nominatim: ${err.message}`); }
  r.osmMs = Date.now() - t0;
  if (!r.places.length && !r.street) { r.ms = Date.now() - t0; return r; }
  const names = { he: allowedNames(r.places, r.street, 'he'), en: allowedNames(r.places, r.street, 'en') };
  const passes = async (c) => {
    const he = c.he && checkName(c.he, 'he', names.he), en = c.en && checkName(c.en, 'en', names.en);
    if (c.he && !he.ok) r.why.push(`he "${c.he}": ${he.why}`);
    if (c.en && !en.ok) r.why.push(`en "${c.en}": ${en.why}`);
    const out = { he: he?.ok ? he.name : null, en: en?.ok ? en.name : null };
    if (!out.he && !out.en) return null;
    const p = await privacy(out.he, out.en);
    if (p.flagged) { r.why.push(`private: ${p.reason}`); return null; }
    return out;
  };
  try {
    const m = await askModel(prompt(r.places, r.street));
    Object.assign(r, { model: m.out, modelMs: m.ms, gpuMs: m.gpuMs, loadMs: m.loadMs });
    const ok = await passes({ he: m.out?.he ?? null, en: m.out?.en ?? null });
    if (ok) Object.assign(r, ok, { by: 'model', picked: r.places[Number(m.out.place) - 1] ?? null });
  } catch (err) { r.why.push(`model: ${err.message}`); }
  if (!r.by) {
    const ok = await passes(templateName(r.places, r.street));
    if (ok) Object.assign(r, ok, { by: 'template', picked: r.places[0] ?? null });
  }
  r.ms = Date.now() - t0;
  return r;
}

// ---- nearby libraries get distinct names

export const NEAR_M = 500;
const HE_MARKS = ['', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט', 'י'];
const EN_MARKS = ['', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
const same = (s) => norm(s).toLowerCase().replace(/^ספריה(?=\s)/, 'ספרייה'); // ספריה = ספרייה

// The k-th library with the same name: "ספרייה ב' ליד פארק עתידים", "Book box B by Atidim Park"
// (k = 0 is the plain name); a name in another form gets "(ב')" / "(B)" at the end.
export function markName(name, lng, k) {
  if (!name || !k) return name ?? null;
  if (lng === 'he') {
    const m = `${HE_MARKS[k]}'`;
    return /^ספרי{1,2}ה\s/.test(name) ? name.replace(/^(ספרי{1,2}ה)\s+/, `$1 ${m} `) : `${name} (${m})`;
  }
  const m = EN_MARKS[k];
  return /^book box\s/i.test(name) ? name.replace(/^(book box)\s+/i, `$1 ${m} `) : `${name} (${m})`;
}

// { he, en, mark } with the first mark under which neither name is already used by a library
// within NEAR_M (`taken`: their names, reader-given or automatic). Both languages get the same mark.
export function distinctNames({ he, en }, taken) {
  const used = new Set(taken.filter(Boolean).map(same));
  for (let k = 0; k < HE_MARKS.length; k++) {
    const out = { he: markName(he, 'he', k), en: markName(en, 'en', k) };
    if (!(out.he && used.has(same(out.he))) && !(out.en && used.has(same(out.en)))) return { ...out, mark: k };
  }
  return { he, en, mark: null }; // ten of the same within 500 m: left as is
}

// ---- when: only when a library's page is opened or a scan is made at it (never a pass over all
// the unnamed ones), in the background, one library at a time, each at most once per RETRY_HOURS,
// at most PER_HOUR tries an hour. Ami gets an email when a library's second try fails and when
// the hourly cap is reached (at most once a day).

export const RETRY_HOURS = 2;
export const PER_HOUR = Number(process.env.AUTONAME_PER_HOUR || 4); // a crawler opening many pages can't start a bulk run

// To the admins (ADMIN_EMAILS), like the long-queue alert (busy.js); written to mail_log.
async function adminMail(subject, text, log, kind = 'autoname') {
  await mailAdmins({ subject: `Seferehov: ${subject}`, text, kind }, log ?? console);
}
// The hourly cap e-mail goes out at most once a day (CAP_MAIL_HOURS); mail_log remembers it over restarts.
export const CAP_MAIL_HOURS = 24;
const capMailedRecently = async () =>
  Boolean((await q(`SELECT 1 FROM mail_log WHERE kind = 'autoname_cap' AND ok AND at > now() - make_interval(hours => $1) LIMIT 1`, [CAP_MAIL_HOURS])).rowCount);
const running = new Set(); // library ids waiting or being named
const recent = new Map(); // id → when last started here (saves a database write on every page view)
let chain = Promise.resolve();
let hour = { start: 0, n: 0 };
let capMailedAt = -Infinity;

// The libraries near one point and their names, reader-given or automatic.
const NEARBY_NAMES_SQL = `
  SELECT name, CASE WHEN name_auto THEN auto_name->>'he' END AS he, CASE WHEN name_auto THEN auto_name->>'en' END AS en
    FROM locations
   WHERE id <> $1 AND status <> 'rejected' AND merged_into IS NULL
     AND ST_DWithin(geom, ST_MakePoint($2, $3)::geography, $4)`;

// Called from the library page and from a new scan. Returns at once; true if a try was started.
// `loc` is the library row (or just { id }); a library with a name is never named again.
export function autoNameSoon(loc, { lang = 'he', log, enabled = config.libraryAutoname, run = autoNameLocation, now = Date.now(), mail = adminMail, mailedRecently = capMailedRecently } = {}) {
  if (!enabled || !loc?.id || loc.name || loc.name_auto || running.has(loc.id)) return false;
  if (now - (recent.get(loc.id) ?? -Infinity) < RETRY_HOURS * 3600_000) return false;
  if (now - hour.start >= 3600_000) hour = { start: now, n: 0 };
  if (hour.n >= PER_HOUR) {
    if (now - capMailedAt >= CAP_MAIL_HOURS * 3600_000) {
      capMailedAt = now;
      Promise.resolve().then(async () => {
        if (await mailedRecently()) return; // sent before a restart
        await mail('automatic library names reached the hourly cap',
          `${PER_HOUR} libraries were given a try at an automatic name within the hour (AUTONAME_PER_HOUR=${PER_HOUR}).\n` +
          `More libraries without a name were opened by signed-in readers or scanned; they wait for the next hour (a later view or scan).\n` +
          `First refused: library id ${loc.id}${loc.code ? ` (${config.baseUrl}/l/${loc.code})` : ''}.\n\nThis email is sent at most once a day.`, log, 'autoname_cap');
      }).catch((err) => log?.warn({ err }, 'auto-name cap email'));
    }
    return false;
  }
  hour.n++;
  recent.set(loc.id, now);
  if (recent.size > 5000) recent.delete(recent.keys().next().value);
  running.add(loc.id);
  const job = chain.then(() => run(loc.id, { lang: lang === 'en' ? 'en' : 'he', log, mail }))
    .catch((err) => log?.warn({ err, location: loc.id }, 'library auto-name'))
    .finally(() => running.delete(loc.id));
  chain = job;
  return true;
}

export function _resetAutoName() { running.clear(); recent.clear(); chain = Promise.resolve(); hour = { start: 0, n: 0 }; capMailedAt = -Infinity; }
export const _idle = () => chain;

// Name one library. Claims it first in the database (the try time), so another server process
// or an earlier try within RETRY_HOURS leaves it; writes only while it still has no name.
export async function autoNameLocation(id, { lang = 'he', log, db = { one, many }, suggest = suggestName, mail = adminMail } = {}) {
  const loc = await db.one(
    `UPDATE locations SET auto_name_tried_at = now()
      WHERE id = $1 AND (name IS NULL OR name = '') AND NOT name_auto AND status <> 'rejected' AND merged_into IS NULL
        AND (auto_name_tried_at IS NULL OR auto_name_tried_at < now() - make_interval(hours => $2))
      RETURNING id, code, coalesce((auto_name->>'tries')::int, 0) + 1 AS tries, ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lon`, [id, RETRY_HOURS]);
  if (!loc) return null;
  let r;
  try { r = await suggest(loc.lat, loc.lon); } catch (err) { r = { he: null, en: null, by: null, places: [], street: null, why: [`error: ${err.message}`] }; }
  let d = { he: r.he, en: r.en, mark: 0 };
  if (r.he || r.en) {
    const near = await db.many(NEARBY_NAMES_SQL, [id, loc.lon, loc.lat, NEAR_M]);
    d = distinctNames(r, near.flatMap((n) => [n.name, n.he, n.en]));
  }
  const name = (lang === 'en' ? d.en ?? d.he : d.he ?? d.en) ?? null;
  const record = { tries: loc.tries, he: d.he, en: d.en, base: { he: r.he, en: r.en }, mark: d.mark, by: r.by, picked: r.picked?.osm ?? null, street: r.street,
    places: r.places, why: r.why, ms: r.ms, gpu_ms: r.gpuMs ?? null, at: new Date().toISOString() };
  const row = await db.one(
    `UPDATE locations SET name = CASE WHEN coalesce(name, '') = '' THEN $2 ELSE name END,
            name_auto = (coalesce(name, '') = '' AND $2::text IS NOT NULL), auto_name = $3
      WHERE id = $1 RETURNING name, name_auto`, [id, name, record]);
  log?.info({ location: id, name: row?.name, auto: row?.name_auto, by: r.by, mark: d.mark, tries: loc.tries, ms: r.ms, why: r.why }, 'library auto-name');
  // The second try failed too: tell Ami (once; later tries every RETRY_HOURS stay quiet).
  if (!name && loc.tries === 2) {
    await mail(`no automatic name for library ${loc.code} (second try)`,
      `Library ${loc.code}: ${config.baseUrl}/l/${loc.code}\n` +
      `Two tries at an automatic name found none. What failed this time:\n` +
      `${r.why.length ? r.why.map((w) => `- ${w}`).join('\n') : (r.places?.length || r.street ? '- no name passed the checks' : '- nothing named near it on the map (no places within 150 m, no street)')}\n\n` +
      `It is tried again on a page view or scan ${RETRY_HOURS} hours or more from now.`, log, 'autoname_failed').catch((err) => log?.warn({ err }, 'auto-name email'));
  }
  return { ...r, he: d.he, en: d.en, mark: d.mark, name };
}
