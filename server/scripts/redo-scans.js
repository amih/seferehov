// Reads a reader's shelf scans again from the kept originals with today's pipeline, saving
// nothing (dry), and compares with what the reader decided on the first reading:
// how many of the books they approved are found again, how many readings they declined come
// back, and how many new readings there are. For measuring the pipeline's progress.
// --add: the new readings (no old item is the same book) are added to the scan, to the
// reader's queue, on new frame pictures; nothing old changes.
//   node --env-file=../.env scripts/redo-scans.js <user-id> <out.json> [--home] [--add] [scan-id...]
import { copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { many, q, pool } from '../src/db.js';
import { processScan, MEDIA_DIR } from '../src/scans.js';
import { withTrace } from '../src/trace.js';
import { titleSimilarity } from '../src/vision.js';

const KEEP = resolve(join(MEDIA_DIR, '..', 'scan-keep'));
const args = process.argv.slice(2);
const [userId, out] = args;
const home = args.includes('--home');
const add = args.includes('--add');
const only = args.slice(2).filter((a) => !a.startsWith('--'));
const scans = await many(`SELECT * FROM scans WHERE user_id = $1 AND source IN ('photo', 'video') AND status IN ('done', 'confirmed')
  ${home ? 'AND location_id IS NULL' : ''} ${only.length ? 'AND id = ANY($2)' : ''} ORDER BY created_at`, only.length ? [userId, only] : [userId]);
const SAME = 0.8;
const report = [];
for (const s of scans) {
  // The first reading, and what the reader made of it (the book after their edits).
  const old = await many(`SELECT i.id, i.title, i.author, i.decision, i.outcome, coalesce(m.book_id, g.book_id, i.book_id) AS book_id, b.title AS final
      FROM scan_items i LEFT JOIN my_books m ON m.id = i.my_book_id LEFT JOIN sightings g ON g.id = i.sighting_id
      LEFT JOIN books b ON b.id = coalesce(m.book_id, g.book_id, i.book_id) WHERE i.scan_id = $1`, [s.id]);
  const keep = join(KEEP, s.id);
  const files = await readdir(keep).catch(() => []);
  const id = crypto.randomUUID();
  await mkdir(join(MEDIA_DIR, id), { recursive: true });
  const media = [];
  for (const [i, m] of s.media.entries()) {
    if (m.type !== 'image') continue;
    const f = files.includes(`orig-${i}.jpg`) ? `orig-${i}.jpg` : files.includes(`${i}.jpg`) ? `${i}.jpg` : null;
    if (!f) continue;
    await copyFile(join(keep, f), join(MEDIA_DIR, id, `${i}.img`));
    media.push({ path: `${i}.img`, type: 'image' });
  }
  if (!media.length) { console.log(`${s.id}: no kept photos`); continue; }
  const t0 = Date.now();
  let rows = [];
  const brief = (r) => ({ title: r.title, author: r.item.author ?? r.book?.authors?.[0] ?? null, book_id: r.book?.id ?? null, quality: r.quality, confidence: r.item.confidence ?? null });
  // An old item and a new reading are the same book: same catalogue book, or alike titles.
  const same = (o, n) => (o.book_id && n.book_id && o.book_id === n.book_id)
    || [o.final, o.title].some((t) => t && n.title && titleSimilarity(t, n.title) >= SAME);
  const fresh0 = (rs) => rs.filter((r) => !old.some((o) => same(o, brief(r))));
  let added = 0;
  try {
    rows = (await withTrace(`redo-${s.id.slice(0, 8)}-${id.slice(0, 4)}`, { flow: 'redo', of: s.id },
      () => (add
        ? processScan({ ...s, media }, { redo: { dir: join(MEDIA_DIR, id), keep: async (rs) => { rows = rs.slice(); const f = fresh0(rs); added = f.length; return f; } } }).then(() => rows)
        : processScan({ ...s, id, media }, { dry: true })))) ?? [];
  } catch (e) { console.log(`${s.id}: error ${e.message}`); }
  await rm(join(MEDIA_DIR, id), { recursive: true, force: true });
  if (add) await q(`UPDATE scans SET progress = $2, status = CASE WHEN $3 AND status = 'confirmed' THEN 'done' ELSE status END WHERE id = $1`, [s.id, s.progress, added > 0]);
  const now = rows.map(brief);
  const used = new Set();
  const pair = (o) => { const k = now.findIndex((n, j) => !used.has(j) && same(o, n)); if (k >= 0) used.add(k); return k; };
  const approved = old.filter((o) => o.decision === 'approved');
  const declined = old.filter((o) => o.decision === 'declined');
  const open = old.filter((o) => !['approved', 'declined'].includes(o.decision));
  const found = approved.filter((o) => pair(o) >= 0).length;
  const declinedBack = declined.filter((o) => pair(o) >= 0).length;
  const openBack = open.filter((o) => pair(o) >= 0).length;
  const fresh = now.filter((_, j) => !used.has(j));
  const r = { scan: s.id, at: s.created_at, photos: media.length, seconds: Math.round((Date.now() - t0) / 1000),
    old: { items: old.length, approved: approved.length, declined: declined.length, open: open.length },
    now: { added, items: now.length, matched: now.filter((n) => n.book_id).length, approved_found: found, declined_back: declinedBack, open_back: openBack, new: fresh.length },
    missed: approved.filter((o) => !now.some((n) => same(o, n))).map((o) => o.final ?? o.title),
    fresh: fresh.map((n) => `${n.title}${n.author ? ` / ${n.author}` : ''}${n.book_id ? ' [catalogue]' : ''}`) };
  report.push(r);
  console.log(JSON.stringify({ scan: r.scan.slice(0, 8), photos: r.photos, s: r.seconds, old: r.old, now: r.now }));
  await writeFile(out, JSON.stringify(report, null, 1));
}
await pool.end();
process.exit(0);
