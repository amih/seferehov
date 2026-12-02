// Cuts old spine cut-outs again with today's spine cutter (SFR-SP-02, Ami 1 Dec 2026). Before
// the cutter (v0.15, 18 Nov 2026) the vision model found the spines, and many cut-outs hold a
// neighbour's edge, a slice of shelf, or only part of the spine.
// Which ones: cut before the cutter (spot.by empty), or more than a quarter blank, or short and
// wide (shown nowhere), or declined as 'cutout', or tagged trim / angle / cut_off in
// /admin/spine-check. Never outlines drawn by the admin, never one cut again already, never a
// duplicate merged into another item (the same photo sent twice: Ami, 2 Dec 2026, items 253 and 334).
// How: the shelf photo as kept (scan-keep/<scan>/<frame>.jpg, upright) goes to the cutter
// (vision.js cutSpines, the same call a scan makes); each old outline takes the new rectangle
// that overlaps it most (each rectangle to one book, best overlaps first; IoU >= 0.5 and at least
// 0.75 of the old length, as spots-from-yolo.js). The new cut-out is turned level the way the
// old one reads: PaddleOCR finding the book's title one way up and not the other, else the
// turn that looks most like the old cut-out (by a clear margin; else the old one stays). Kept only when it is not mostly blank or short.
// The old outline, cut-out and shape stay in spot.prev. The new cut-out is sharpened later by
// enhance.js like any other.
//   node --env-file=../.env scripts/recut-spines.js [--out DIR] [--limit N] [--since DATE] [--before DATE]
//     without --apply (default): nothing written; DIR/index.html shows old and new side by side
//   ... --apply: written. Waits while a scan is queued or being read.
//   ... --revert ID,ID: those items back to their cut-out from before.
// Without the title read on the new cut-out, its colours must match the old one's (else it may be
// the next book: the old outline was off); 2 of the first 109 were (items 317, 373, 2 Dec 2026).
import { mkdir, readFile, writeFile, copyFile, access } from 'node:fs/promises';
import { join, extname } from 'node:path';
import sharp from 'sharp';
import { config } from '../src/config.js';
import { many, one, q, pool } from '../src/db.js';
import { BAD_BLANK, WIDE_CROP } from '../src/confidence.js';
import { cutSpines, fullCutout, turnedCutout, suryaRead, overlap } from '../src/vision.js';
import { KEEP_DIR, cropShape, saveCrop } from '../src/scans.js';
import { iou, length } from '../src/poly.js';

const arg = (k, d = null) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const APPLY = process.argv.includes('--apply');
const OUT = arg('--out', 'recut-gallery');
const LIMIT = Number(arg('--limit')) || 100_000;
const SINCE = arg('--since', '2000-01-01'), BEFORE = arg('--before', '2100-01-01');
const MIN_IOU = 0.5, MIN_LENGTH = 0.75, OCR_SURE = 0.35, OCR_MARGIN = 0.2, LIKE_MARGIN = 0.1, SAME_COLOURS = 0.4;
const BAD_ANSWERS = ['trim', 'angle', 'cut_off'];

// --revert 317,373: back to the cut-out from before (spot.prev); a later run may cut them again.
if (arg('--revert')) {
  const ids = arg('--revert').split(',').map(Number);
  const r = await q(`UPDATE scan_items SET crop_path = spot->'prev'->>'crop', crop_shape = spot->'prev'->'crop_shape',
                       spot = (spot->'prev') - 'crop' - 'crop_shape' - 'turned'
                     WHERE id = ANY($1) AND spot ? 'recut' AND spot->'prev' ? 'crop'`, [ids]);
  console.log(`put back: ${r.rowCount} of ${ids.length}`);
  await pool.end();
  process.exit(0);
}

const frameOf = (path) => path?.match(/scan-[0-9a-f]{8}-(\d+)/)?.[1] ?? null;

// Every book with an outline on a shelf photo (the neighbours too, so a rectangle that is
// theirs is not taken), and whether it is to be cut again.
const items = await many(`
  SELECT i.id, i.scan_id, i.frame_path, i.crop_path, i.crop_shape, i.spot, i.decision, i.decline_why,
         coalesce(b.title, i.title) AS title, a.answer,
         i.crop_path IS NOT NULL AND coalesce(i.spot->>'by', '') <> 'admin' AND NOT i.spot ? 'recut'
           AND (i.decision IS NULL OR i.decision NOT IN ('declined', 'merged') OR i.decline_why = 'cutout')
           AND (i.spot->>'by' IS NULL OR (i.crop_shape->>'blank')::real >= $1 OR (i.crop_shape->>'ratio')::real < $2
                OR i.decline_why = 'cutout' OR a.answer = ANY($3)) AS wanted
    FROM scan_items i JOIN scans s ON s.id = i.scan_id
    LEFT JOIN books b ON b.id = i.book_id LEFT JOIN spine_check_answers a ON a.item_id = i.id
   WHERE s.source = 'photo' AND i.spot ? 'poly' AND i.frame_path IS NOT NULL
     AND s.created_at >= $4 AND s.created_at < $5
   ORDER BY s.created_at, i.id`, [BAD_BLANK, WIDE_CROP, BAD_ANSWERS, SINCE, BEFORE]);
const frames = Map.groupBy(items.filter((i) => frameOf(i.frame_path) != null), (i) => `${i.scan_id}/${frameOf(i.frame_path)}`);
const wantedFrames = [...frames].filter(([, list]) => list.some((i) => i.wanted));
console.log(`${items.filter((i) => i.wanted).length} cut-outs to cut again, on ${wantedFrames.length} photos`);

// Grey, small, the same size: how alike two level cut-outs look (-1..1).
async function looks(a, b) {
  const g = async (x) => (await sharp(x).greyscale().resize(192, 24, { fit: 'fill' }).raw().toBuffer());
  const [p, r] = await Promise.all([g(a), g(b)]);
  const mean = (v) => v.reduce((s, x) => s + x, 0) / v.length;
  const [mp, mr] = [mean(p), mean(r)];
  let num = 0, dp = 0, dr = 0;
  for (let k = 0; k < p.length; k++) { num += (p[k] - mp) * (r[k] - mr); dp += (p[k] - mp) ** 2; dr += (r[k] - mr) ** 2; }
  return num / Math.sqrt(dp * dr || 1);
}

// How much the colours of two cut-outs overlap (0..1, the same either way up). On the first 109
// cut again (2 Dec 2026) the two that were the next book scored 0.09 and 0.18; right ones 0.23
// and up, all that were matched without the title read 0.37 and up.
async function colours(a, b) {
  const hist = async (x) => {
    const data = await sharp(x).resize(200, 40, { fit: 'fill' }).removeAlpha().raw().toBuffer();
    const h = new Float64Array(64);
    for (let i = 0; i < data.length; i += 3) h[(data[i] >> 6) * 16 + (data[i + 1] >> 6) * 4 + (data[i + 2] >> 6)]++;
    return h.map((v) => v / (data.length / 3));
  };
  const [p, r] = await Promise.all([hist(a), hist(b)]);
  return Math.round(p.reduce((s, v, i) => s + Math.min(v, r[i]), 0) * 100) / 100;
}

// Which way up the new cut-out reads: 270 or 90 (it comes with the spine's length vertical).
async function turn(img, oldCrop, title) {
  const ways = await Promise.all([270, 90].map(async (angle) => {
    const small = await turnedCutout(img, angle);
    const ocr = config.spineOcrUrl ? await suryaRead(small, { url: config.spineOcrUrl, engine: 'paddle-hebrew' }).catch(() => null) : null;
    const lines = (ocr?.boxes ?? []).filter((b) => b.confidence >= 0.5);
    const text = title ? Math.max(0, ...lines.map((b) => overlap(title, b.text))) : 0;
    const like = oldCrop ? await looks(small, oldCrop).catch(() => 0) : 0;
    return { angle, text: Math.round(text * 100) / 100, like: Math.round(like * 100) / 100 };
  }));
  const [a, b] = [...ways].sort((x, y) => y.text - x.text);
  if (a.text >= OCR_SURE && a.text - b.text >= OCR_MARGIN) return { angle: a.angle, by: 'title read', ways };
  const [c, d] = [...ways].sort((x, y) => y.like - x.like);
  if (c.like - d.like < LIKE_MARGIN) return { angle: null, by: 'not sure which way up', ways };
  return { angle: c.angle, by: 'looks like the old cut-out', ways };
}

const scanBusy = () => one(`SELECT 1 FROM scans WHERE status IN ('queued', 'processing') LIMIT 1`);
const stamp = Date.now().toString(36);
const month = new Date().toISOString().slice(0, 7);
await mkdir(join(OUT, 'img'), { recursive: true });
const rows = [];
const n = { photos: 0, no_photo: 0, cutter_down: 0, recut: 0, no_match: 0, unsure: 0, other_book: 0, worse: 0 };
let done = 0;
for (const [key, list] of wantedFrames) {
  if (done >= LIMIT) break;
  while (await scanBusy()) await new Promise((r) => setTimeout(r, 30_000));
  const file = join(KEEP_DIR, `${key}.jpg`);
  if (!(await access(file).then(() => true, () => false))) { n.no_photo += list.filter((i) => i.wanted).length; continue; }
  const cut = await cutSpines(await readFile(file));
  if (!cut || cut.down) { n.cutter_down++; console.error('the cutter did not answer:', cut?.down); break; }
  n.photos++;
  const aspect = cut.W / cut.H;
  const boxes = cut.spines.map((s, k) => ({ ...s, k }));
  const pairs = [];
  for (const it of list) for (const b of boxes) {
    const v = iou(it.spot.poly, b.poly, aspect);
    if (v >= MIN_IOU && length(b.poly, aspect) / length(it.spot.poly, aspect) >= MIN_LENGTH) pairs.push({ it, b, v });
  }
  pairs.sort((x, y) => y.v - x.v);
  const usedI = new Set(), usedB = new Set(), match = new Map();
  for (const { it, b, v } of pairs) {
    if (usedI.has(it.id) || usedB.has(b.k)) continue;
    usedI.add(it.id); usedB.add(b.k); match.set(it.id, { b, v });
  }
  for (const it of list.filter((i) => i.wanted)) {
    if (done >= LIMIT) break;
    done++;
    await copyFile(join(config.uploadDir, it.crop_path), join(OUT, 'img', `${it.id}-old${extname(it.crop_path)}`)).catch(() => {});
    const m = match.get(it.id);
    if (!m) { n.no_match++; rows.push({ it, verdict: 'no new rectangle overlaps it enough: kept' }); continue; }
    const img = Buffer.from(m.b.jpeg, 'base64');
    const oldCrop = await readFile(join(config.uploadDir, it.crop_path)).catch(() => null);
    const t = await turn(img, oldCrop, it.title);
    if (t.angle == null) { n.unsure++; rows.push({ it, verdict: `not sure which way up the new cut-out reads: kept (${JSON.stringify(t.ways)})` }); continue; }
    const crop = await fullCutout(img, t.angle);
    // Without the title read on it, the new rectangle may be the next book (the old outline was off).
    const same = oldCrop ? await colours(oldCrop, crop).catch(() => 0) : 0;
    t.colours = same;
    if (t.by !== 'title read' && same < SAME_COLOURS) { n.other_book++; rows.push({ it, verdict: `maybe the next book (colours ${same}, title not read): kept` }); continue; }
    const shape = await cropShape(crop);
    const worse = shape.blank >= BAD_BLANK || shape.ratio < WIDE_CROP;
    const name = `${it.id}-new.jpg`;
    await sharp(crop).resize(1200, 300, { fit: 'inside' }).jpeg({ quality: 82 }).toFile(join(OUT, 'img', name));
    const row = { it, iou: Math.round(m.v * 100) / 100, conf: m.b.conf, turn: t, shape, name };
    if (worse) { n.worse++; rows.push({ ...row, verdict: 'the new cut-out is mostly blank or short: kept the old one' }); continue; }
    n.recut++;
    rows.push({ ...row, verdict: APPLY ? 'cut again' : 'would be cut again' });
    if (APPLY) {
      const rel = await saveCrop(crop, `${month}/recut-${it.id}-${stamp}.webp`);
      await q(`UPDATE scan_items SET crop_path = $2, crop_shape = $3,
                spot = jsonb_build_object('poly', $4::jsonb, 'by', $5::text, 'conf', $6::numeric, 'recut', now(),
                  'prev', spot || jsonb_build_object('crop', crop_path, 'crop_shape', crop_shape, 'turned', $7::text))
              WHERE id = $1 AND NOT spot ? 'recut'`,
        [it.id, rel, JSON.stringify(shape), JSON.stringify(m.b.poly.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000])),
          cut.model ?? 'yolo-051', m.b.conf, `${t.angle} (${t.by})`]);
    }
  }
  console.log(`${key}: ${list.filter((i) => i.wanted).length} wanted, ${match.size} matched`);
}
console.log(n);

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const oldName = (it) => `${it.id}-old${extname(it.crop_path ?? '')}`;
const html = `<!DOCTYPE html><meta charset="utf-8"><title>Spines cut again</title>
<style>body{font:14px system-ui;margin:16px;background:#f4f1ea}figure{margin:0 0 22px;padding:10px;background:#fff;border-radius:8px}
img{display:block;max-width:100%;max-height:140px;background:#222;margin:4px 0}.k{color:#777}.bad{color:#a33}</style>
<h1>Spines cut again${APPLY ? '' : ' (nothing written yet)'}</h1><p>${esc(JSON.stringify(n))}</p>
${rows.map((r) => `<figure><b dir="auto">${esc(r.it.title)}</b> <span class="k">item ${r.it.id} · ${esc(r.it.decision ?? 'waiting')}${r.it.answer ? ` · tagged ${esc(r.it.answer)}` : ''}
 · old: ${r.it.spot?.by ? esc(r.it.spot.by) : 'vision model'}, blank ${r.it.crop_shape?.blank ?? '?'}, ratio ${r.it.crop_shape?.ratio ?? '?'}</span>
<div class="k">before</div><img src="img/${esc(oldName(r.it))}" alt="">
${r.name ? `<div class="k">after · IoU ${r.iou} · cutter ${r.conf} · colours ${r.turn.colours} · turned ${r.turn.angle}° (${esc(r.turn.by)}: ${esc(JSON.stringify(r.turn.ways))}) · blank ${r.shape.blank}, ratio ${r.shape.ratio}</div><img src="img/${esc(r.name)}" alt="">` : ''}
<div class="${/kept/.test(r.verdict) ? 'bad' : ''}">${esc(r.verdict)}</div></figure>`).join('\n')}`;
await writeFile(join(OUT, 'index.html'), html);
console.log(`gallery: ${join(OUT, 'index.html')}`);
await pool.end();
