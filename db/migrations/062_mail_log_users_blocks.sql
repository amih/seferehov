-- Every e-mail the app sends, sent or failed (server/src/mail.js), for /admin.
CREATE TABLE mail_log (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL,              -- signin_link, new_user, autoname_cap, autoname_failed, review_digest, ...
  to_addr text NOT NULL,
  subject text NOT NULL,
  ok boolean NOT NULL,
  error text,
  user_id bigint REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX mail_log_at_idx ON mail_log (at DESC);
CREATE INDEX mail_log_kind_idx ON mail_log (kind, at DESC);

-- Where and how a reader signed up and was last seen (IP place from the local GeoIP file,
-- server/src/geoip.js; never asked of an outside service). told_admin_at: the new-reader
-- e-mail went out (server/src/newuser.js); readers from before it count as told.
ALTER TABLE users
  ADD COLUMN signup_method text,
  ADD COLUMN signup_ip inet,
  ADD COLUMN signup_geo jsonb,
  ADD COLUMN signup_ua text,
  ADD COLUMN signup_lang text,
  ADD COLUMN signup_from jsonb,
  ADD COLUMN last_ip inet,
  ADD COLUMN last_geo jsonb,
  ADD COLUMN last_ua text,
  ADD COLUMN login_ip inet,
  ADD COLUMN login_geo jsonb,
  ADD COLUMN told_admin_at timestamptz,
  -- Suspicion (server/src/suspect.js): the sum of the signals' points, and when an admin
  -- cleared the reader ("trusted": the checks no longer apply).
  ADD COLUMN suspicion int NOT NULL DEFAULT 0,
  ADD COLUMN cleared_at timestamptz;
UPDATE users SET told_admin_at = created_at,
  signup_method = CASE WHEN google_sub IS NOT NULL THEN 'google' ELSE 'email' END;

-- Blocked IPs and readers (server/src/guard.js): no writes until expires_at (NULL = until an
-- admin lifts it).
CREATE TABLE blocks (
  id bigserial PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('ip', 'user')),
  value text NOT NULL,
  reason text NOT NULL,
  detail jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  created_by bigint REFERENCES users(id) ON DELETE SET NULL,
  lifted_at timestamptz,
  lifted_by bigint REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX blocks_active_idx ON blocks (kind, value) WHERE lifted_at IS NULL;

-- Signals that a new reader may be fake (server/src/suspect.js). One row per signal and key
-- (e.g. one per pair of points for impossible travel), so a signal is counted once.
CREATE TABLE suspect_signals (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  signal text NOT NULL,
  key text NOT NULL DEFAULT '',
  points int NOT NULL,
  detail jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, signal, key)
);

-- Where a reader was when they did something with a position (a new library, a scan, a
-- report, a check, camera photos): for the impossible-travel check.
CREATE TABLE user_positions (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  lat double precision NOT NULL,
  lon double precision NOT NULL,
  what text NOT NULL,
  ref text
);
CREATE INDEX user_positions_user_idx ON user_positions (user_id, at DESC);

-- The same photo used for more than one library.
ALTER TABLE photos ADD COLUMN sha256 text;
CREATE INDEX photos_sha256_idx ON photos (sha256) WHERE sha256 IS NOT NULL;
