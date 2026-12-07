// Fills model_calls (the public page /models) from the trace files of the past year, for scans read before the
// table existed (7 Dec 2026). Idempotent: a step already counted (same trace, step number and time) is skipped,
// so it can run again at any time, also after the live writes began.
// Usage (server/): node --env-file=../.env scripts/model-calls-backfill.js [--days 365] [--dry]
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { q, pool } from '../src/db.js';
import { TRACE_DIR } from '../src/trace.js';
import { modelOf, msOf } from '../src/models-registry.js';

// The rows one trace gives: [{ model, kind, ms, trace_id, step_i, at }].
export function callsOf(trace, since = 0) {
  const out = [];
  for (const s of trace?.steps ?? []) {
    const model = modelOf(s);
    if (!model || !Number.isFinite(s.at) || s.at < since) continue;
    out.push({ model, kind: s.kind, ms: msOf(s), trace_id: String(trace.id), step_i: s.i, at: s.at });
  }
  return out;
}

export async function backfill({ dir = TRACE_DIR, days = 365, dry = false, log = console.log } = {}) {
  const since = Date.now() - days * 86400_000;
  let traces = 0, found = 0, added = 0;
  for (const d of (await readdir(dir).catch(() => [])).sort()) {
    let trace;
    try { trace = JSON.parse(await readFile(join(dir, d, 'trace.json'), 'utf8')); } catch { continue; }
    traces++;
    const rows = callsOf(trace, since);
    found += rows.length;
    if (dry || !rows.length) continue;
    // One INSERT per trace; ON CONFLICT skips what is counted already.
    const vals = [], params = [];
    rows.forEach((r, k) => {
      vals.push(`($${k * 6 + 1}, $${k * 6 + 2}, $${k * 6 + 3}, $${k * 6 + 4}, $${k * 6 + 5}, to_timestamp($${k * 6 + 6} / 1000.0))`);
      params.push(r.model, r.kind, r.ms, r.trace_id, r.step_i, r.at);
    });
    const res = await q(`INSERT INTO model_calls(model, kind, ms, trace_id, step_i, at) VALUES ${vals.join(', ')} ON CONFLICT DO NOTHING`, params);
    added += res.rowCount;
  }
  log(`${traces} traces, ${found} model calls found, ${dry ? 'none written (--dry)' : `${added} new rows`}`);
  return { traces, found, added };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
  await backfill({ days: Number(arg('--days') ?? 365), dry: process.argv.includes('--dry') });
  await pool.end();
}
