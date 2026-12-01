-- Where and when a photo picked from the phone's gallery was taken (Ami, 1 Dec 2026): the phone
-- reads the photo's EXIF (DateTimeOriginal, GPS) before it re-encodes it (the stored JPEG has no
-- EXIF) and sends it with the upload (server/src/capture.js). Kept per shot, never shown on public
-- pages; the coordinates are not kept for photos of home or a friend's books.
ALTER TABLE capture_shots
  ADD COLUMN taken_at timestamptz,
  ADD COLUMN photo_lat double precision,
  ADD COLUMN photo_lon double precision;

-- How a scan's distance to its library was known (server/src/photoplace.js): 'photo' (the photos'
-- own GPS), 'device' (the phone's position when the photos were sent), 'unknown' (gallery photos
-- without GPS: the distance is unknown, not far). NULL: scans from before this.
ALTER TABLE scans ADD COLUMN place_how text CHECK (place_how IN ('photo', 'device', 'unknown'));
