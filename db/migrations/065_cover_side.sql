-- Cover photos checked by the vision model (server/src/coverside.js, Ami 2 Dec 2026): which side
-- it shows, whether it is the book it was taken for, and whether its text can be read. A photo
-- labelled the wrong side moves to the right one; one that is not this book's cover is kept for
-- the record but no longer shown (discard_why). A back cover's barcode (EAN-13) is kept too.
ALTER TABLE photos
  ADD COLUMN IF NOT EXISTS side_check text CHECK (side_check IN ('front', 'back', 'spine', 'inside', 'not_a_book', 'unsure')),
  ADD COLUMN IF NOT EXISTS side_this_book text CHECK (side_this_book IN ('yes', 'no', 'unsure')),
  ADD COLUMN IF NOT EXISTS side_readable boolean,
  ADD COLUMN IF NOT EXISTS side_why text,
  ADD COLUMN IF NOT EXISTS side_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS discard_why text,
  ADD COLUMN IF NOT EXISTS barcode text;
