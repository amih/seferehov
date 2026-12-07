-- One row per call to a model or rule in the reading of a scan, for the public "under the hood" page (/models):
-- which model, which step of the trace, how long it took. Written alongside the trace (src/trace.js), and from the
-- trace files of the past year by scripts/model-calls-backfill.js. No user, place or scan content: only the trace id
-- (to make the backfill idempotent) and the step's number and time.
CREATE TABLE IF NOT EXISTS model_calls (
  id        bigserial PRIMARY KEY,
  model     text NOT NULL,              -- the registry id (src/models-registry.js), e.g. 'stairscutter', 'qwen3-vl-8b'
  kind      text NOT NULL,              -- the trace step kind ('model', 'ocr', 'spine-cutter'…), or 'enhance'
  ms        integer,
  ok        boolean NOT NULL DEFAULT true,
  trace_id  text,                       -- the trace the step is in (null: a call outside a trace, e.g. the sharpener)
  step_i    integer,
  at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS model_calls_step ON model_calls (trace_id, step_i, at);
CREATE INDEX IF NOT EXISTS model_calls_model_at ON model_calls (model, at);
