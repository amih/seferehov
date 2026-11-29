// What the automatic library names (src/autoname.js) would be, for libraries without a name, as a
// Markdown report to judge before LIBRARY_AUTONAME is turned on. Reads only: nothing is written.
//   node --env-file=../.env scripts/autoname-report.js <out.md> [count=20]
// Takes every reader-added library without a name, then OpenStreetMap ones (most in Israel).
import { writeFileSync } from 'node:fs';
import { pool, many } from '../src/db.js';
import { suggestName } from '../src/autoname.js';

const [out, count = '20'] = process.argv.slice(2);
if (!out) { console.error('usage: autoname-report.js <out.md> [count]'); process.exit(1); }
const n = Number(count);

await pool.query('SET default_transaction_read_only = on').catch(() => {});
const pick = (where, limit) => many(
  `SELECT id, code, source, ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lon FROM locations
    WHERE (name IS NULL OR name = '') AND status = 'approved' AND ${where}
    ORDER BY md5(id::text) LIMIT $1`, [limit]);
const IL = 'ST_Y(geom::geometry) BETWEEN 29.4 AND 33.4 AND ST_X(geom::geometry) BETWEEN 34.2 AND 35.9';
const users = await pick("source = 'user'", n);
const il = await pick(`source = 'osm' AND ${IL}`, Math.max(0, Math.ceil((n - users.length) * 0.7)));
const abroad = await pick(`source = 'osm' AND NOT (${IL})`, Math.max(0, n - users.length - il.length));
const libs = [...users, ...il, ...abroad];

const rows = [];
for (const l of libs) {
  const r = await suggestName(l.lat, l.lon);
  rows.push({ l, r });
  console.log(l.code, r.by ?? '-', r.he ?? '', '|', r.en ?? '', `${r.ms} ms`, r.why.join('; '));
}
await pool.end();

const esc = (s) => String(s ?? '').replaceAll('|', '\\|');
const sec = (ms) => (ms == null ? '–' : (ms / 1000).toFixed(1));
const named = rows.filter((x) => x.r.by);
const byModel = rows.filter((x) => x.r.by === 'model');
const sum = (f) => rows.reduce((a, x) => a + (f(x) ?? 0), 0);
const md = [
  '# Automatic library names: trial run',
  '',
  `Made ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC from the production database (read only, nothing written). `
    + `Radius ${150} m in OpenStreetMap (Overpass), street from Nominatim, Qwen3-VL 8B (temperature 0, text only) through the GPU queue.`,
  '',
  `- Libraries: ${rows.length} (${users.length} added by readers, ${il.length} OpenStreetMap in Israel, ${abroad.length} OpenStreetMap abroad)`,
  `- Named: ${named.length} (by the model ${byModel.length}, by the template ${named.length - byModel.length}), left without a name: ${rows.length - named.length}`,
  `- Time per library: average ${sec(sum((x) => x.r.ms) / rows.length)} s (OpenStreetMap ${sec(sum((x) => x.r.osmMs) / rows.length)} s, mostly the polite 1–2 s gaps between requests)`,
  `- GPU time (Ollama's own load + prompt + answer): total ${sec(sum((x) => x.r.gpuMs))} s, average ${sec(sum((x) => x.r.gpuMs) / Math.max(1, rows.filter((x) => x.r.gpuMs != null).length))} s per name`,
  '',
  '| # | Library | Hebrew name | English name | By | Time s | GPU s |',
  '|---|---|---|---|---|---|---|',
  ...rows.map(({ l, r }, i) => `| ${i + 1} | [${l.code}](https://seferehov.com/l/${l.code}) ${l.source === 'user' ? '(reader)' : ''} | ${esc(r.he) || '–'} | ${esc(r.en) || '–'} | ${r.by ?? 'none'} | ${sec(r.ms)} | ${sec(r.gpuMs)} |`),
  '',
  '## What each name was made from',
  '',
  ...rows.flatMap(({ l, r }, i) => [
    `### ${i + 1}. ${l.code} (${l.lat.toFixed(5)}, ${l.lon.toFixed(5)}) [map](https://www.openstreetmap.org/?mlat=${l.lat}&mlon=${l.lon}#map=18/${l.lat}/${l.lon})`,
    '',
    `- Street: ${r.street ? `${esc(r.street.he) || '–'} / ${esc(r.street.en) || '–'}` : 'none found'}`,
    `- Places within 150 m: ${r.places.length ? '' : 'none'}`,
    ...r.places.map((p, k) => `  ${k + 1}. ${p.kind}: ${esc(p.he) || '–'} / ${esc(p.en) || '–'} (${p.m} m, ${p.osm})`),
    `- Model answered: \`${r.model ? JSON.stringify(r.model) : '–'}\``,
    `- Result: ${r.by ? `**${esc(r.he) || '–'}** / **${esc(r.en) || '–'}** (${r.by})` : 'no name'}`,
    ...(r.why.length ? [`- Refused or failed: ${r.why.map(esc).join('; ')}`] : []),
    '',
  ]),
].join('\n');
writeFileSync(out, md);
console.log(`wrote ${out}`);
