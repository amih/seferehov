// The public page /models and /api/models (src/models.js) against a real database: the backfill from trace files
// (scripts/model-calls-backfill.js) counts each step once however often it runs, the live numbers add up, and no
// text read from a shelf, trace id or reader detail reaches the page.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { freshDb, NO_DB } from './helpers/db.js';

const dist = mkdtempSync(join(tmpdir(), 'seferehov-dist-'));
writeFileSync(join(dist, 'index.html'), '<!DOCTYPE html><html lang="he" dir="rtl"><head><title>ספרחוב</title>' +
  '<meta name="description" content=""><meta property="og:title" content=""><meta property="og:description" content="">' +
  '<meta property="og:image" content=""></head><body><main id="view"></main></body></html>');
writeFileSync(join(dist, 'version.json'), JSON.stringify({ version: '2026.12.07.100000-abc1234', build: 1 }));
const db = await freshDb({ WEB_DIST: dist });
const skip = !db && NO_DB;
const SECRET = 'Very Secret Home Shelf Title';
const TRACE_ID = 'scan-0f0e0d0c-trace';
let app, q, one, backfill, callsOf;

before(async () => {
  if (!db) return;
  ({ q, one } = await import('../src/db.js'));
  ({ backfill, callsOf } = await import('../scripts/model-calls-backfill.js'));
  const h = await import('./helpers/app.js');
  app = await h.testApp((await import('../src/seo.js')).default, (await import('../src/models.js')).default);
  const now = Date.now();
  const dir = join(process.env.TRACE_DIR);
  mkdirSync(join(dir, TRACE_ID), { recursive: true });
  writeFileSync(join(dir, TRACE_ID, 'trace.json'), JSON.stringify({ id: TRACE_ID, meta: { user: 'secret@example.com' }, steps: [
    { i: 1, kind: 'spine-cutter', at: now - 5000, W: 1000, H: 800, model: 'yolo-077T', note: 'the spine cutter (yolo-077T) found 3 spines in 120 ms' },
    { i: 2, kind: 'model', at: now - 4000, model: 'qwen3-vl:8b-instruct', prompt: 'read', answer: SECRET, ms: 5000 },
    { i: 3, kind: 'model', at: now - 3000, model: 'qwen3-vl:8b-instruct', prompt: 'read', answer: SECRET, ms: 7000 },
    { i: 4, kind: 'ocr', at: now - 2000, engine: 'paddle-hebrew', text: SECRET, ms: 300 },
    { i: 5, kind: 'crop-read', at: now - 1000, title: SECRET },
    { i: 6, kind: 'model', at: now - 400 * 86400_000, model: 'qwen3-vl:8b-instruct', ms: 9000 }, // older than a year
  ] }));
  mkdirSync(join(dir, 'broken'), { recursive: true });
  writeFileSync(join(dir, 'broken', 'trace.json'), '{not json');
  await q(`INSERT INTO lookup_calls(source, outcome, ms) VALUES ('nli', 'hit', 600), ('nli', 'miss', 800), ('local_ol', 'hit', 40)`);
  await q(`INSERT INTO fast_reads(title, cat_title, qwen_title, settled, shadow, used, fast_s) VALUES
    ($1, $1, $1, true, true, 'qwen', 0.8), ('Other', 'Other', 'Different Book', true, true, 'qwen', 0.7), ('X', NULL, NULL, false, false, 'qwen', 0.9)`, [SECRET]);
});
after(() => db?.drop());

test('callsOf keeps model steps within the window only', { skip }, () => {
  const rows = callsOf({ id: 't', steps: [{ i: 1, kind: 'ocr', engine: 'surya', at: 10, ms: 5 }, { i: 2, kind: 'ocr', engine: 'surya', at: 1, ms: 5 }, { i: 3, kind: 'merge', at: 10 }] }, 5);
  assert.deepEqual(rows, [{ model: 'surya', kind: 'ocr', ms: 5, trace_id: 't', step_i: 1, at: 10 }]);
});

test('the backfill counts each step once, however often it runs', { skip }, async () => {
  const quiet = () => {};
  const first = await backfill({ log: quiet });
  assert.equal(first.found, 4);
  assert.equal(first.added, 4);
  const again = await backfill({ log: quiet });
  assert.equal(again.added, 0);
  assert.equal((await one('SELECT count(*)::int n FROM model_calls')).n, 4);
  assert.equal((await one(`SELECT ms FROM model_calls WHERE model = 'stairscutter'`)).ms, 120);
});

test('/api/models: live totals and medians, pinned commit, nothing read from a shelf', { skip }, async () => {
  const res = await app.inject({ url: '/api/models' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.commit, 'abc1234');
  const by = Object.fromEntries(body.models.map((m) => [m.id, m]));
  assert.equal(by['qwen3-vl-8b'].live.calls, 2);
  assert.equal(by['qwen3-vl-8b'].live.p50, 6);
  assert.equal(by['scoutreader-2'].live.calls, 3);
  assert.deepEqual(by['scoutreader-2'].live.quality2, { kind: 'shadow', n: 1, of: 2 });
  assert.deepEqual(by.catalogues.live.sources.find((s) => s.source === 'nli'), { source: 'nli', calls: 2, hits: 1, p50: 0.7, p90: 0.78 });
  for (const bad of [SECRET, TRACE_ID, 'secret@example.com']) assert.ok(!res.body.includes(bad), bad);
});

test('/models is a page in both languages, with source links pinned and no shelf text', { skip }, async () => {
  for (const [url, h1] of [['/models', 'מתחת למכסה המנוע'], ['/models?lang=en', 'Under the hood']]) {
    const res = await app.inject({ url });
    assert.equal(res.statusCode, 200);
    assert.ok(res.body.includes(h1), url);
    assert.ok(res.body.includes('https://github.com/amih/seferehov/blob/abc1234/spines/spine_server.py'), url);
    assert.ok(res.body.includes('StairsCutter'), url);
    for (const bad of [SECRET, TRACE_ID, 'secret@example.com']) assert.ok(!res.body.includes(bad), `${url}: ${bad}`);
  }
  const frag = await app.inject({ url: '/api/pages?path=/models&lang=en' });
  assert.equal(frag.statusCode, 200);
  assert.ok(frag.json().html.includes('Under the hood'));
});
