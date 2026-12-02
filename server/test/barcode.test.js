// ISBN barcodes in a photo (src/vision.js readIsbnBarcodes, readBookCodes), read with the
// barcode reader's WebAssembly from node_modules: with every outside request refused (fetch
// replaced), a barcode drawn here is still read. Until 1 Dec 2026 zxing-wasm fetched its
// WebAssembly from a CDN at the first read, and without it no barcode was read at all.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import sharp from 'sharp';

const outside = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => { outside.push(String(url)); throw new Error('test: no outside requests'); };
after(() => { globalThis.fetch = realFetch; });

const { readIsbnBarcodes, readBookCodes } = await import('../src/vision.js');
const W = await import('zxing-wasm/writer');
W.setZXingModuleOverrides({ wasmBinary: readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm')) });

// An EAN-13 barcode on a white page, as a photo of a book's back would show it.
async function barcodePhoto(text, format = 'EAN13') {
  const { svg, error } = await W.writeBarcode(text, { format, scale: 3 });
  assert.equal(error, '');
  return sharp(Buffer.from(svg)).flatten({ background: '#ffffff' })
    .extend({ top: 60, bottom: 60, left: 60, right: 60, background: '#ffffff' }).jpeg({ quality: 92 }).toBuffer();
}

test('an ISBN barcode is read without asking any outside server', async () => {
  const photo = await barcodePhoto('9780306406157');
  assert.deepEqual(await readIsbnBarcodes(photo), ['9780306406157']);
  assert.deepEqual(await readBookCodes(photo), ['9780306406157']);
  assert.deepEqual(outside, []);
});

test('a barcode that is not a book\'s (EAN-13 not 978/979) is not an ISBN; a blank photo has none', async () => {
  assert.deepEqual(await readIsbnBarcodes(await barcodePhoto('4006381333931')), []);
  const blank = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#ffffff' } }).jpeg().toBuffer();
  assert.deepEqual(await readIsbnBarcodes(blank), []);
  assert.deepEqual(await readIsbnBarcodes(Buffer.from('not an image')), []);
  assert.deepEqual(outside, []);
});
