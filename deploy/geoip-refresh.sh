#!/usr/bin/env bash
# The IP → country/city file for server/src/geoip.js: DB-IP "IP to City Lite" (free, CC BY 4.0,
# https://db-ip.com), a new one each month. Downloaded to GEOIP_DB (from .env); the server picks
# up the new file within an hour, no restart. Readers' IPs never leave the server.
set -euo pipefail
cd "$(dirname "$0")/.."
GEOIP_DB="$(grep -E '^GEOIP_DB=' .env | cut -d= -f2-)"
[[ -n "$GEOIP_DB" ]] || { echo "GEOIP_DB is not set in .env" >&2; exit 1; }
mkdir -p "$(dirname "$GEOIP_DB")"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
UA="Seferehov/1.0 (+https://seferehov.com/bot)"
# This month's file; early in the month it may not be out yet, so last month's.
for month in "$(date +%Y-%m)" "$(date -d '-1 month' +%Y-%m)"; do
  if curl -fsSL -A "$UA" -o "$tmp/db.mmdb.gz" "https://download.db-ip.com/free/dbip-city-lite-${month}.mmdb.gz"; then
    gunzip "$tmp/db.mmdb.gz"
    # A sane file only (the reader opens it in the server; a bad one would leave IP places empty).
    [[ "$(stat -c %s "$tmp/db.mmdb")" -gt 50000000 ]] || { echo "file too small" >&2; exit 1; }
    mv "$tmp/db.mmdb" "$GEOIP_DB"
    echo "GeoIP: dbip-city-lite-${month} → $GEOIP_DB"
    exit 0
  fi
done
echo "GeoIP: no file found for this or last month" >&2
exit 1
