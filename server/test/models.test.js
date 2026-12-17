// The model registry (src/models-registry.js) and the trace-step mapping both the live writes and the backfill use:
// every card has what the page shows, every step kind maps the same way, and posts appear only once live.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { MODELS, POSTS, modelOf, msOf, postLink, postLive } from '../src/models-registry.js';

const ROOT = resolve(import.meta.dirname, '../..');

test('every model has both languages, a known origin and a source file that exists', () => {
  const ids = new Set();
  for (const m of MODELS) {
    assert.ok(!ids.has(m.id), `duplicate ${m.id}`); ids.add(m.id);
    for (const k of ['name', 'text']) for (const l of ['he', 'en']) assert.ok(m[k]?.[l], `${m.id}.${k}.${l}`);
    for (const k of ['weights', 'arrived', 'lab']) if (m[k]) for (const l of ['he', 'en']) assert.ok(m[k][l], `${m.id}.${k}.${l}`);
    assert.ok(['trained', 'fine-tuned', 'ready-made', 'rule', 'data'].includes(m.origin), m.id);
    assert.equal(typeof m.enabled(), 'boolean', `${m.id}.enabled`);
    assert.ok(existsSync(resolve(ROOT, m.source)), `${m.id}: ${m.source}`);
    for (const p of m.posts) assert.ok(POSTS[p], `${m.id}: unknown post ${p}`);
  }
});

test('our own names only for models trained here (Ami\'s naming rule)', () => {
  for (const m of MODELS.filter((x) => x.origin === 'ready-made')) {
    assert.doesNotMatch(m.name.en, /StairsCutter|ScoutReader/, m.id);
  }
});

test('trace steps map to registry models; the cutter time comes from its note in old traces', () => {
  assert.equal(modelOf({ kind: 'model', model: 'qwen3-vl:8b-instruct', ms: 5000 }), 'qwen3-vl-8b');
  assert.equal(modelOf({ kind: 'model', model: 'qwen2.5vl:7b' }), null);
  assert.equal(modelOf({ kind: 'ocr', engine: 'paddle-hebrew' }), 'paddleocr-hebrew');
  assert.equal(modelOf({ kind: 'ocr', engine: 'surya' }), 'surya');
  assert.equal(modelOf({ kind: 'ocr', engine: 'tesseract' }), 'tesseract');
  assert.equal(modelOf({ kind: 'spine-cutter', W: 100, model: 'yolo-077T' }), 'stairscutter');
  assert.equal(modelOf({ kind: 'spine-cutter', W: 100, model: 'yolo-097c' }), 'stairscutter');
  assert.equal(modelOf({ kind: 'spine-cutter', W: 100, model: 'yolo-051' }), 'anchorcutter');
  assert.equal(modelOf({ kind: 'spine-cutter', note: 'the spine cutter did not cut this photo' }), null);
  assert.equal(modelOf({ kind: 'crop-read' }), null);
  assert.equal(msOf({ kind: 'spine-cutter', note: 'the spine cutter (yolo-077T) found 12 spines in 340 ms' }), 340);
  assert.equal(msOf({ kind: 'model', ms: 1234.4 }), 1234);
  assert.equal(msOf({ kind: 'ocr' }), null);
  for (const m of new Set(['qwen3-vl-8b', 'paddleocr-hebrew', 'surya', 'tesseract', 'stairscutter', 'script-guard'])) {
    assert.ok(MODELS.some((x) => x.id === m), `a card for ${m}`);
  }
});

test('a post shows only once live (12:00 Israel time on its day), Hebrew readers get the -he post', () => {
  const slug = 'train-small-ai-models-without-customer-data';
  assert.equal(postLive(slug, Date.parse('2026-12-08T09:59:00Z')), false);
  assert.equal(postLive(slug, Date.parse('2026-12-08T10:00:00Z')), true);
  assert.equal(postLive('no-such-post'), false);
  assert.equal(postLink(slug, 'he').url, `https://amiheines.com/blog/${slug}-he/`);
  assert.equal(postLink(slug, 'en').url, `https://amiheines.com/blog/${slug}/`);
  assert.equal(postLink('seferehov-local-ai-8gb-gpu-claude-code', 'he').lang, 'en'); // no Hebrew version
});
