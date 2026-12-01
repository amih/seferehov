#!/usr/bin/env bash
# The full test run for one commit, on the home server (called by deploy/ci/hooks/pre-receive,
# which unpacks the pushed commit into a fresh folder and runs this script from it).
#
#   deploy/ci/run-tests.sh            (in an unpacked copy of the commit; no .git needed)
#
# Steps, in order; the first failure stops the run:
#   1. secrets scan   gitleaks over the commits this push adds (skipped with a note if absent)
#   2. install        node_modules from a cache, rebuilt only when package-lock.json changes
#   3. lint           npm run lint
#   4. migrations     every migration on an empty Postgres+PostGIS, then a second run that
#                     must apply nothing
#   5. unit tests     server/test/*.test.js under c8, with line/branch/function coverage; the
#                     database tests (*-db.test.js) each make their own database in that
#                     Postgres (server/test/helpers/db.js)
#   6. build          npm run build (the phone app)
#   7. end to end     test/e2e.test.js against the database from step 4, also under c8: the
#                     server it starts writes its coverage when it stops, added to step 5's
#   8. coverage       totals (unit + end to end) against deploy/ci/coverage-baseline.json (may
#                     only go up), the unit tests' own totals, the weakest files, and how many
#                     of the pushed changed lines the tests run
#
# Optional settings (environment), set by the hook:
#   CI_GIT_DIR        the git repo holding the pushed commits (for the secrets scan and diff)
#   CI_LOG_OPTS       which commits are new, as git log arguments (e.g. "old..new")
#   CI_BASE / CI_SHA  the commit before the push and the pushed commit (for changed lines)
#   CI_LOG            where the full output goes (default: ./ci.log); the screen gets one
#                     line per step and, on a failure, the lines that matter
#   CI_CACHE          the node_modules cache folder (default: ~/ci-cache/seferehov)
#
# Nothing here touches the production app: the database is its own Docker container on a
# random local port, removed at the end, and the server under test uses random ports.
set -uo pipefail
cd "$(dirname "$0")/../.."
root="$PWD"
log="${CI_LOG:-$root/ci.log}"
cache="${CI_CACHE:-$HOME/ci-cache/seferehov}"
: > "$log"
export PATH="$HOME/.local/bin:$PATH"
# About 80% of the cores for anything that runs in parallel.
cores=$(nproc); par=$(( cores * 8 / 10 )); (( par < 1 )) && par=1
export GOMAXPROCS=$par UV_THREADPOOL_SIZE=$par

container=""
cleanup() { [[ -n "$container" ]] && docker rm -f "$container" >/dev/null 2>&1; }
trap cleanup EXIT
trap 'exit 1' TERM INT HUP

t0=$SECONDS
step_no=0
# step NAME CMD...: runs CMD with its output in the log; prints one line with the time taken.
# On failure: the lines that look like errors, the end of the output, and a stop.
step() {
  local name="$1"; shift
  step_no=$((step_no + 1))
  local s=$SECONDS out; out="$(mktemp)"
  printf '%s\n== %d. %s\n' "" "$step_no" "$name" >> "$log"
  if "$@" > "$out" 2>&1; then
    cat "$out" >> "$log"
    printf '  ok    %-14s %4ss\n' "$name" $((SECONDS - s))
    rm -f "$out"
  else
    cat "$out" >> "$log"
    printf '  FAIL  %-14s %4ss\n\n' "$name" $((SECONDS - s))
    echo "---- what failed (from the $name output) ----"
    grep -E "error|Error|not ok|✖|FAIL|fail |leaks found|^\s+(/|console|page error|still loading|at )|below the baseline|expected|actual" "$out" \
      | grep -vE "^# (fail|pass) 0$|^ok |^# Subtest|^npm error (path|workspace|location|code)" | head -40
    echo "---- last lines ----"
    tail -15 "$out"
    rm -f "$out"
    exit 1
  fi
}

# 1. Secrets: only the commits this push adds (a range, like the GitHub workflows use).
secrets() {
  if ! command -v gitleaks >/dev/null; then echo "gitleaks not installed: secrets scan skipped"; return 0; fi
  if [[ -z "${CI_GIT_DIR:-}" || -z "${CI_LOG_OPTS:-}" ]]; then echo "no git repo given: secrets scan skipped"; return 0; fi
  gitleaks git "$CI_GIT_DIR" --log-opts="-m $CI_LOG_OPTS" --redact --no-banner
}
if command -v gitleaks >/dev/null && [[ -n "${CI_GIT_DIR:-}" ]]; then step "secrets scan" secrets
else echo "  skip  secrets scan    (gitleaks or the git repo is missing)"; fi

# The changed lines (for step 8), while the pushed commits are still readable.
if [[ -n "${CI_GIT_DIR:-}" && -n "${CI_BASE:-}" && -n "${CI_SHA:-}" ]]; then
  git --git-dir="$CI_GIT_DIR" diff -U0 "$CI_BASE" "$CI_SHA" -- server/src > "$root/ci-changes.diff" 2>/dev/null || true
fi
# From here on nothing should see the hook's git settings (vite asks git for the version).
unset GIT_DIR GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_PUSH_OPTION_COUNT

# 2. node_modules: one cached copy per package-lock.json + Node version, hard-linked in (a
#    second or two instead of a minute of npm ci). The last 3 caches are kept.
install() {
  local key; key="$( (cat package-lock.json; node -v) | sha256sum | cut -c1-16)"
  local dir="$cache/$key"
  if [[ ! -d "$dir/ready" ]]; then
    echo "package-lock.json changed: npm ci into $dir"
    rm -rf "$dir"; mkdir -p "$dir/server" "$dir/web"
    cp package.json package-lock.json "$dir/"
    cp server/package.json "$dir/server/"; cp web/package.json "$dir/web/"
    (cd "$dir" && npm ci --no-audit --no-fund) || return 1
    mkdir "$dir/ready"
    # shellcheck disable=SC2012
    ls -1dt "$cache"/*/ | tail -n +4 | xargs -r rm -rf
  fi
  touch "$dir/ready"
  for nm in node_modules server/node_modules web/node_modules; do
    [[ -d "$dir/$nm" ]] && cp -al "$dir/$nm" "$nm"
  done
  # The headless Chromium that matches this Playwright version (downloaded once per version).
  npx playwright install chromium
}
step "install" install

step "lint" npm run lint

# 4. A throwaway Postgres+PostGIS (the image production uses), on a random local port.
dbup() {
  container="seferehov-ci-$$"
  docker run -d --rm --name "$container" -e POSTGRES_DB=seferehov -e POSTGRES_USER=seferehov \
    -e POSTGRES_PASSWORD=seferehov -p 127.0.0.1::5432 postgis/postgis:16-3.4-alpine >/dev/null || return 1
  local port; port="$(docker port "$container" 5432/tcp | head -1 | sed 's/.*://')"
  export TEST_DATABASE_URL="postgres://seferehov:seferehov@127.0.0.1:$port/seferehov"
  for _ in $(seq 90); do
    docker exec "$container" pg_isready -U seferehov -h 127.0.0.1 >/dev/null 2>&1 \
      && docker exec "$container" psql -U seferehov -h 127.0.0.1 -tAc 'SELECT postgis_version()' >/dev/null 2>&1 && return 0
    sleep 1
  done
  echo "test database did not start"; return 1
}
migrations() {
  local want got again
  want=$(find db/migrations -name '*.sql' | wc -l)
  got=$(cd server && DATABASE_URL="$TEST_DATABASE_URL" node src/migrate.js | tee /dev/stderr | grep -c '^applied ')
  [[ "$got" == "$want" ]] || { echo "error: $got of $want migrations applied to an empty database"; return 1; }
  again=$(cd server && DATABASE_URL="$TEST_DATABASE_URL" node src/migrate.js | grep -c '^applied ')
  [[ "$again" == 0 ]] || { echo "error: a second run applied $again migrations again"; return 1; }
  echo "all $want migrations applied to an empty database; a second run applied none"
}
dbup_and_migrate() { dbup && migrations; }
step "migrations" dbup_and_migrate

# 5. Unit tests with coverage of every file in server/src (files no test loads count as 0%).
#    The database tests make their own databases in the container from step 4.
c8opts=(--all --src server/src --include 'server/src/**' --reporter=lcovonly --reporter=text-summary
  --reporter=json-summary --report-dir coverage)
unit() { npx c8 "${c8opts[@]}" npm -w server test && cp coverage/lcov.info coverage/unit-lcov.info; }
step "unit tests" unit

step "build" npm run build

# 7. End to end on the database from step 4 (already migrated; the test seeds it). Under c8
#    too, without clearing step 5's data: the server the test starts inherits NODE_V8_COVERAGE
#    and writes its coverage when the test stops it (SIGTERM, src/index.js), so the report
#    counts the server code the end-to-end run reached as well.
step "end to end" npx c8 --clean=false "${c8opts[@]}" node --test test/e2e.test.js

step "coverage" node deploy/ci/coverage.mjs coverage/lcov.info deploy/ci/coverage-baseline.json "$root/ci-changes.diff" --unit coverage/unit-lcov.info
sed -n '/^Coverage/,$p' "$log" | sed 's/^/  /'

printf '\nAll checks passed in %ss.\n' $((SECONDS - t0))
