// Exports approved spine cut-outs as a dataset (Ami, 2 Dec 2026: "publish the spines from my own
// photos"; issue #81; v2 adds two readers who agreed). Only the photos of readers who agreed: ask
// each reader before adding them.
// For each approved spine: the cut-out as the app shows it (turned level, no metadata), the book it
// was approved as (title, authors, ISBN, language), what the models read on it, whether a person
// or the auto-approve rule approved it, and where it was photographed only as "street library" or
// "home" (no place, no coordinates, no date finer than the month).
// Left out: cut-outs the app itself hides (short and wide, or mostly blank), and any the admin
// tagged as cut wrongly in /admin/spine-check.
//   node --env-file=../.env scripts/export-spine-dataset.js --users 1,2,8 --out DIR [--test key.json]
//     --test: a lab key ({key: {itemId: ...}}); those spines get split "test", the rest "train".
// Writes DIR/images/<id>.webp, DIR/metadata.jsonl (Hugging Face "imagefolder" layout) and prints counts.
import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { config } from '../src/config.js';
import { many, pool } from '../src/db.js';
import { CROP_SHOWN_SQL } from '../src/confidence.js';

const arg = (k, d = null) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const USERS = String(arg('--users', '')).split(',').map(Number).filter(Boolean);
const OUT = arg('--out');
if (!USERS.length || !OUT) { console.error('usage: --users ID,ID --out DIR [--test key.json]'); process.exit(2); }
const testFile = arg('--test');
const test = new Set(testFile ? Object.keys(JSON.parse(await readFile(testFile, 'utf8')).key ?? {}) : []);
const BAD_ANSWERS = ['trim', 'angle', 'cut_off', 'pile']; // the tags /admin/spine-check gives a wrong cut

const rows = await many(`
  SELECT i.id, i.crop_path, i.title AS read_title, i.author AS read_author, i.auto, i.spot->>'by' AS cutter,
         b.title, b.authors, b.isbn13, b.language, to_char(s.created_at, 'YYYY-MM') AS month,
         (s.owner = 'mine') AS home
    FROM scan_items i
    JOIN scans s ON s.id = i.scan_id
    JOIN books b ON b.id = i.book_id
   WHERE s.user_id = ANY($1) AND i.decision = 'approved' AND i.crop_path IS NOT NULL
     AND ${CROP_SHOWN_SQL}
     AND NOT EXISTS (SELECT 1 FROM spine_check_answers a WHERE a.item_id = i.id AND a.answer = ANY($2))
   ORDER BY i.id`, [USERS, BAD_ANSWERS]);

await mkdir(join(OUT, 'images'), { recursive: true });
const lines = [];
const n = { train: 0, test: 0, home: 0, library: 0, person: 0, auto: 0, missing: 0 };
for (const r of rows) {
  const src = join(config.uploadDir, r.crop_path);
  let meta;
  try { meta = await sharp(src).metadata(); } catch { n.missing++; continue; }
  if (meta.exif || meta.xmp || meta.iptc) throw new Error(`item ${r.id}: the cut-out carries metadata`);
  const file = `images/${r.id}.webp`;
  await copyFile(src, join(OUT, file));
  const split = test.has(String(r.id)) ? 'test' : 'train';
  n[split]++; n[r.home ? 'home' : 'library']++; n[r.auto ? 'auto' : 'person']++;
  lines.push(JSON.stringify({
    file_name: file, id: r.id, split,
    title: r.title, authors: r.authors ?? [], isbn13: r.isbn13 ?? null, language: r.language ?? null,
    models_read: [r.read_title, r.read_author].filter(Boolean).join(' | ') || null,
    approved_by: r.auto ? 'auto-approve rule' : 'person',
    cutter: r.cutter ?? 'vision model', place: r.home ? 'home' : 'street library', month: r.month,
    width: meta.width, height: meta.height,
  }));
}
await writeFile(join(OUT, 'metadata.jsonl'), `${lines.join('\n')}\n`);
console.log(`${lines.length} spines written to ${OUT}`, n);
await pool.end();
