-- When a library was last given a try at an automatic name (server/src/autoname.js): set before
-- the try starts, so two page views or scans at once name it only once, and a try that found no
-- name (or failed: Overpass down) is not repeated within 24 hours.
ALTER TABLE locations ADD COLUMN auto_name_tried_at timestamptz;
