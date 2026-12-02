// Checks the reader cover photos saved before the side check existed (src/coverside.js): which
// side each shows, whether it is the right book, a back cover's barcode. One at a time, through
// the vision model; waits while a scan is queued or being read. Without --apply it only counts.
//   node --env-file=../.env scripts/check-cover-sides.js [--apply] [--limit N]
import { many, one, pool } from '../src/db.js';
import { checkCoverPhoto } from '../src/coverside.js';

const apply = process.argv.includes('--apply');
const limit = Number(process.argv[process.argv.indexOf('--limit') + 1]) || 10_000;
const photos = await many(`SELECT p.id FROM photos p WHERE p.kind IN ('cover', 'back') AND p.side_checked_at IS NULL AND (
    EXISTS (SELECT 1 FROM sightings s WHERE s.photo_id = p.id OR s.back_photo_id = p.id)
    OR EXISTS (SELECT 1 FROM my_books m WHERE m.photo_id = p.id OR m.back_photo_id = p.id))
  ORDER BY p.created_at LIMIT $1`, [limit]);
console.log(`${photos.length} reader cover photos not checked yet`);
if (apply) {
  const counts = {};
  for (const { id } of photos) {
    while (await one(`SELECT 1 FROM scans WHERE status IN ('queued', 'processing') LIMIT 1`)) await new Promise((r) => setTimeout(r, 30_000));
    const out = await checkCoverPhoto(id).catch((err) => { console.error(id, err.message); return 'failed'; });
    counts[out] = (counts[out] ?? 0) + 1;
    console.log(id, out);
  }
  console.log(counts);
}
await pool.end();
