// Reads the fixed-9 shelf photos with the app's own pipeline and scores the result (bench/score.mjs).
//   npm run bench [-- --out readings.json]
// Needs what reading needs (docs/PRODUCTION.md): the vision model in Ollama, the spine cutter, the
// OCR services, and their settings in .env. Without them the app reads nothing; to try your own
// reader instead, write its readings in the format bench/score.mjs takes and score them.
// The photos (11 MB) are downloaded once into bench/fixed-9/photos/ from the GitHub release
// "bench-fixed-9-v1", and each is checked against the SHA-256 in the key.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { score } from './score.mjs';

const DIR = new URL('./fixed-9/', import.meta.url).pathname;
const PHOTOS = join(DIR, 'photos');
const URL_TGZ = 'https://github.com/amih/seferehov/releases/download/bench-fixed-9-v1/fixed-9-v1-photos.tar.gz';
const out = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : join(DIR, 'readings.json');
const key = JSON.parse(await readFile(join(DIR, 'key-v1.json'), 'utf8'));

export async function fetchPhotos() {
  if (key.cases.every((c) => existsSync(join(PHOTOS, c.file)))) return;
  mkdirSync(PHOTOS, { recursive: true });
  console.log('downloading the 9 photos (11 MB)');
  const res = await fetch(URL_TGZ);
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  const tgz = join(DIR, 'photos.tar.gz');
  await writeFile(tgz, Buffer.from(await res.arrayBuffer()));
  execFileSync('tar', ['-xzf', tgz, '-C', PHOTOS]);
}

await fetchPhotos();
for (const c of key.cases) {
  const sha = createHash('sha256').update(await readFile(join(PHOTOS, c.file))).digest('hex');
  if (sha !== c.sha256) throw new Error(`${c.file}: not the frozen photo (SHA-256 differs)`);
}
const { readBooks } = await import('../server/src/vision.js');
const readings = {};
let ms = 0;
for (const c of key.cases) {
  const t0 = Date.now();
  const books = await readBooks(await readFile(join(PHOTOS, c.file)));
  ms += Date.now() - t0;
  // What the app would put in front of a person: confirmed readings with a cut-out.
  readings[c.file] = books.filter((b) => b.verified !== false && b.crop).map((b) => ({ title: b.title, author: b.author ?? null }));
  console.log(`${c.file}: ${readings[c.file].length} readings, ${Math.round((Date.now() - t0) / 1000)} s`);
}
await writeFile(out, JSON.stringify(readings, null, 1));
const r = score(readings);
console.log(`\nfixed-9: ${r.found} of ${r.approved} books found, ${r.wrong} wrong readings, ${Math.round(ms / 1000 / key.cases.length)} s per photo, ${r.found ? Math.round(ms / 1000 / r.found) : '-'} s per book found`);
console.log(`readings: ${out}`);
process.exit(0);
