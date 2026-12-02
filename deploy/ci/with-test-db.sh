#!/usr/bin/env bash
# Runs a command with TEST_DATABASE_URL pointing at a throwaway Postgres+PostGIS (the image
# production uses), for the database tests (server/test/*-db.test.js) and the end-to-end run.
#
#   deploy/ci/with-test-db.sh npm -w server test
#
# TEST_DATABASE_URL already set (the test gate, GitHub Actions): the command runs as it is.
# Else a Docker container on a random local port, removed afterwards. No Docker: the command
# runs anyway and the database tests are skipped (they say so).
set -uo pipefail
if [[ -n "${TEST_DATABASE_URL:-}" ]]; then exec "$@"; fi
if ! command -v docker >/dev/null || ! docker info >/dev/null 2>&1; then
  echo "with-test-db: no Docker: the database tests are skipped" >&2
  exec "$@"
fi
container="seferehov-testdb-$$"
trap 'docker rm -f "$container" >/dev/null 2>&1' EXIT
trap 'exit 1' TERM INT HUP
docker run -d --rm --name "$container" -e POSTGRES_DB=seferehov -e POSTGRES_USER=seferehov \
  -e POSTGRES_PASSWORD=seferehov -p 127.0.0.1::5432 postgis/postgis:16-3.4-alpine >/dev/null || exit 1
port="$(docker port "$container" 5432/tcp | head -1 | sed 's/.*://')"
export TEST_DATABASE_URL="postgres://seferehov:seferehov@127.0.0.1:$port/seferehov"
ready=""
for _ in $(seq 90); do
  if docker exec "$container" pg_isready -U seferehov -h 127.0.0.1 >/dev/null 2>&1 \
    && docker exec "$container" psql -U seferehov -h 127.0.0.1 -tAc 'SELECT postgis_version()' >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[[ -n "$ready" ]] || { echo "with-test-db: the test database did not start" >&2; exit 1; }
"$@"
