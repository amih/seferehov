-- Visits to /K, the QR printed on every Seferehov sticker (#114): one row per visit (not crawlers),
-- whether the phone had opened Seferehov before, and the library found near the reader, if any.
CREATE TABLE IF NOT EXISTS sticker_visits (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  first_visit boolean NOT NULL,
  location_id bigint REFERENCES locations(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS sticker_visits_at ON sticker_visits (at);
