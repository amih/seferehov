#!/usr/bin/env bash
# Coverage on this machine, counted the way the test gate counts it (deploy/ci/run-tests.sh):
# the unit tests (with a throwaway database, deploy/ci/with-test-db.sh), the build, and the
# end-to-end run, whose server writes its coverage too; then the report against the baseline.
#
#   npm run test:coverage            (needs Docker, and Chromium: npx playwright install chromium)
#   npm run test:coverage -- --unit  (the unit tests only; no baseline check)
#
# When coverage went up, raise the baseline:
#   node deploy/ci/coverage.mjs coverage/lcov.info deploy/ci/coverage-baseline.json --update
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ -z "${TEST_DATABASE_URL:-}" ]]; then exec deploy/ci/with-test-db.sh "$0" "$@"; fi
c8opts=(--all --src server/src --include 'server/src/**' --reporter=lcovonly --reporter=text-summary
  --reporter=json-summary --report-dir coverage)
npx c8 "${c8opts[@]}" npm -w server test
cp coverage/lcov.info coverage/unit-lcov.info
if [[ "${1:-}" == "--unit" ]]; then exit 0; fi
npm run build
npx c8 --clean=false "${c8opts[@]}" node --test test/e2e.test.js
node deploy/ci/coverage.mjs coverage/lcov.info deploy/ci/coverage-baseline.json --unit coverage/unit-lcov.info
