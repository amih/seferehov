-- A reader's note on a shelf photo (src/shelfnotes.js; the shelf page /l/:code/shelf and /books/shelf):
-- "many books were not found", "a book read wrongly", with pins where books were missed (fractions 0..1 of
-- the photo) and/or words. item_id: the note is about one spine of the photo (null: the whole photo).
-- The admins see them at /admin#notes; the reader sees their own and the answer.
CREATE TABLE IF NOT EXISTS shelf_notes (
  id          bigserial PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scan_id     uuid REFERENCES scans(id) ON DELETE CASCADE,
  frame_path  text NOT NULL,                 -- the photo (scan_items.frame_path)
  location_id bigint REFERENCES locations(id) ON DELETE SET NULL, -- null: a home shelf
  item_id     bigint REFERENCES scan_items(id) ON DELETE SET NULL,
  kinds       text[] NOT NULL DEFAULT '{}',
  text        text,
  pins        jsonb NOT NULL DEFAULT '[]',
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  reply       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  done_at     timestamptz,
  done_by     bigint REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS shelf_notes_open ON shelf_notes (created_at) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS shelf_notes_user ON shelf_notes (user_id, frame_path);
