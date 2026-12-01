-- One search box on the map (server/src/search.js, Ami, 1 Dec 2026): libraries are found by
-- their name, their "how to find it" hint, their code, and the street of an automatic name,
-- with the same trigram match as books (word_similarity). The text is normalized by
-- search_norm (009_book_search_watches.sql) and indexed, so the search stays fast.
CREATE FUNCTION location_search(name text, description text, code text, auto_name jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT search_norm(coalesce(name, '') || ' ' || coalesce(description, '') || ' ' || coalesce(code, '') || ' '
    || coalesce(auto_name->'street'->>'he', '') || ' ' || coalesce(auto_name->'street'->>'en', '') || ' ' || coalesce(auto_name->'street'->>'name', ''))
$$;
CREATE INDEX locations_search_trgm ON locations
  USING gin (location_search(name, description, code, auto_name) gin_trgm_ops)
  WHERE status = 'approved' AND merged_into IS NULL;
