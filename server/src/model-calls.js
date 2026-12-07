// Model calls for the public page /models (src/models.js): one row per call to a model or rule, written alongside the
// scan's trace (src/trace.js). Kept apart from models.js so trace.js does not import the vision code.
import { q } from './db.js';
import { modelOf, msOf } from './models-registry.js';

// Writes one call (fire and forget: a failed write never touches the scan). s: a trace step.
export function recordStep(traceId, s) {
  const model = modelOf(s);
  if (!model) return;
  q(`INSERT INTO model_calls(model, kind, ms, trace_id, step_i, at) VALUES ($1, $2, $3, $4, $5, to_timestamp($6 / 1000.0))
     ON CONFLICT DO NOTHING`, [model, s.kind, msOf(s), traceId, s.i, s.at ?? Date.now()]).catch(() => {});
}
// A call outside a trace (the sharpener).
export function recordCall(model, kind, ms, ok = true) {
  q('INSERT INTO model_calls(model, kind, ms, ok) VALUES ($1, $2, $3, $4)', [model, kind, Math.round(ms), ok]).catch(() => {});
}

