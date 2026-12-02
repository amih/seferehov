// Scores readings of the fixed-9 shelf photos against the frozen answers (bench/fixed-9/key-v1.json),
// with the same rule the lab has used since 23 Nov 2026 (so the numbers compare with docs/VERSIONS.md).
//   node bench/score.mjs <predictions.json>
// predictions.json: { "<photo file>": [ { "title": "...", "author": "..." }, ... ], ... }
// (every book you read off that photo; leave out readings you would not show a person).
//
// A reading finds an approved book when its title, its author, or a part of the title split at "/"
// is at least 0.7 similar to the book's title as read or as catalogued (or to their main part, before
// ":" ";" "/" "!"), or when the reading contains that title whole (4 letters or more). Similarity
// and normalisation are the app's own (server/src/vision.js titleSimilarity, normTitle).
// Reported: books found (of 58), and wrong readings: ones that match a reading a person declined,
// and ones that match nothing on the photo.
import { readFile } from 'node:fs/promises';
import { titleSimilarity, normTitle } from '../server/src/vision.js';

const KEY = JSON.parse(await readFile(new URL('./fixed-9/key-v1.json', import.meta.url), 'utf8'));
const main = (t) => String(t ?? '').split(/\s*[:;/!]\s*/)[0];
const slashParts = (t) => String(t ?? '').split('/').map((s) => s.trim()).filter(Boolean);

export function like(r, it) {
  return [it.title, it.book, main(it.book), main(it.title)].some((t) => {
    if (!t) return false;
    const reads = [r.title, r.author, ...slashParts(r.title)].filter(Boolean);
    if (reads.some((x) => titleSimilarity(x, t) >= 0.7)) return true;
    const n = normTitle(t);
    return n.length >= 4 && normTitle(`${r.title ?? ''} ${r.author ?? ''}`).includes(n);
  });
}

// { photos: [{ file, approved, found, missed, declinedAgain, other }], approved, found, wrong }
export function score(predictions, key = KEY) {
  const photos = key.cases.map((c) => {
    const reads = predictions[c.file] ?? [];
    const approved = c.items.filter((i) => i.decision === 'approved');
    const declined = c.items.filter((i) => i.decision === 'declined');
    const found = approved.filter((it) => reads.some((r) => like(r, it)));
    return {
      file: c.file, approved: approved.length, found: found.length,
      missed: approved.filter((it) => !found.includes(it)).map((i) => i.book ?? i.title),
      declinedAgain: declined.filter((it) => reads.some((r) => like(r, it))).map((i) => i.title),
      other: reads.filter((r) => !c.items.some((it) => like(r, it))).map((r) => [r.title, r.author].filter(Boolean).join(' | ')),
    };
  });
  const sum = (k) => photos.reduce((s, p) => s + (typeof p[k] === 'number' ? p[k] : p[k].length), 0);
  return { photos, approved: sum('approved'), found: sum('found'), wrong: sum('declinedAgain') + sum('other') };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2];
  if (!file) { console.error('usage: node bench/score.mjs <predictions.json>'); process.exit(1); }
  const r = score(JSON.parse(await readFile(file, 'utf8')));
  for (const p of r.photos) console.log(`${p.file}: ${p.found} of ${p.approved}${p.declinedAgain.length + p.other.length ? `, ${p.declinedAgain.length + p.other.length} wrong` : ''}`);
  console.log(`\nfixed-9: ${r.found} of ${r.approved} books found, ${r.wrong} wrong readings`);
}
