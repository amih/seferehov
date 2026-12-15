// New sticker codes for printing (src/stickers.js): inserts N unused codes under a batch name
// and prints them, one per line, for print/stickers/make-pdf.sh.
//   node --env-file=../.env scripts/sticker-codes.js <n> <batch> > codes.txt
import { q, pool } from '../src/db.js';
import { newStickerCode } from '../src/stickers.js';

const n = Number(process.argv[2]);
const batch = process.argv[3];
if (!(n > 0 && n <= 5000) || !batch) {
  console.error('usage: sticker-codes.js <n 1..5000> <batch>');
  process.exit(1);
}
const codes = [];
while (codes.length < n) {
  const code = newStickerCode();
  const r = await q('INSERT INTO stickers(code, batch) VALUES ($1, $2) ON CONFLICT DO NOTHING', [code, batch]);
  if (r.rowCount) codes.push(code);
}
console.log(codes.join('\n'));
await pool.end();
