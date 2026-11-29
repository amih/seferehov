-- A name given automatically to a library its reader left unnamed (server/src/autoname.js,
-- LIBRARY_AUTONAME=1): name_auto marks it (anyone may change it; a change clears the mark),
-- auto_name keeps both languages, the OpenStreetMap places and street it was made from, and why.
ALTER TABLE locations ADD COLUMN name_auto boolean NOT NULL DEFAULT false;
ALTER TABLE locations ADD COLUMN auto_name jsonb;
