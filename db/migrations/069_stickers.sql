-- Stickers with a QR code (seferehov.com/K/<code>), each with its own code (src/stickers.js).
-- Printed in batches (server/scripts/sticker-codes.js); the first reader who scans one at a
-- street library places it there (location_id) and gets points if that library had none yet.
CREATE TABLE IF NOT EXISTS stickers (
  code         text PRIMARY KEY,
  batch        text,
  location_id  bigint REFERENCES locations(id) ON DELETE SET NULL,
  placed_by    bigint REFERENCES users(id) ON DELETE SET NULL,
  placed_at    timestamptz,
  scans        int NOT NULL DEFAULT 0,
  last_scan_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stickers_location ON stickers (location_id) WHERE location_id IS NOT NULL;
