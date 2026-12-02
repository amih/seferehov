#!/usr/bin/env bash
# Sends to GitHub every branch on the server that passed the tests (in ~/ci-logs/passed) and
# that GitHub does not have at that commit yet, then marks the commit there with a green
# "tests (home server)" status, with the test counts and coverage from its log (#79; needs
# STATUS_TOKEN in the config: a fine-grained token for this repository only, "Commit statuses:
# read and write").
# Run by post-receive after each push, and by cron every 5 minutes (deploy/ci/install.sh): a push
# whose connection broke after the branch moved never ran post-receive, and the branch stayed
# here (three times on 2 Dec 2026). Deleting a branch here does not delete it on GitHub.
#   sync-github.sh [--mail]    (--mail: an e-mail when GitHub refuses, as post-receive did)
set -uo pipefail
trap '' PIPE                     # the pusher gone: keep going without them
cd "$(dirname "$0")/.." || exit 1     # the bare repo (hooks/..)
logs="$HOME/ci-logs"
conf="$HOME/.config/seferehov-ci/config"
[[ -f "$conf" ]] && { set -a; source "$conf"; set +a; }
exec 8> "$logs/.sync.lock"
flock -w 120 8 || exit 0

summary() {
  local log="$logs/$1.log" unit e2e lines
  [[ -f "$log" ]] || { echo "Passed the tests on the home server"; return; }
  unit="$(grep -m1 '^# pass ' "$log" | awk '{print $3}')"
  e2e="$(grep '^# pass ' "$log" | sed -n 2p | awk '{print $3}')"
  lines="$(grep -m1 -E '^  lines +[0-9.]+%' "$log" | awk '{print $2}')"
  echo "${unit:-?} unit + ${e2e:-?} end-to-end tests passed${lines:+ · $lines of lines run}" | cut -c1-140
}
status_to_github() {
  [[ -n "${STATUS_TOKEN:-}" ]] || return 0
  local body
  body="$(printf '{"state":"success","context":"tests (home server)","description":"%s"}' "$(summary "$1")")"
  if curl -fsS -o /dev/null -X POST -H "Authorization: Bearer $STATUS_TOKEN" -H "Accept: application/vnd.github+json" \
       "https://api.github.com/repos/${STATUS_REPO:-amih/seferehov}/statuses/$1" -d "$body"; then
    echo "GitHub shows ${1:0:7} as tested: $(summary "$1")"
  else
    echo "WARNING: the test status for ${1:0:7} did not reach GitHub (the commit is there)." >&2
  fi
}

declare -A there=()
remote="$(git ls-remote --heads github 2>&1)" || { echo "WARNING: GitHub did not answer: $remote" >&2; exit 1; }
while read -r sha ref; do [[ -n "$ref" ]] && there[$ref]=$sha; done <<< "$remote"

git for-each-ref refs/heads --format '%(objectname) %(refname)' | while read -r sha ref; do
  [[ "${there[$ref]:-}" == "$sha" ]] && continue
  grep -qx "$sha" "$logs/passed" || continue
  if out="$(git push github "$sha:$ref" 2>&1)"; then
    echo "Sent to GitHub: ${sha:0:7} -> ${ref#refs/heads/}"
    status_to_github "$sha"
  else
    echo "$out"
    echo "WARNING: GitHub did not take ${sha:0:7} (${ref#refs/heads/}). It passed and is on the server." >&2
    if [[ "${1:-}" == --mail && -n "${MAIL_ENV:-}" && -f "${MAIL_ENV}" ]]; then
      printf '%s\n' "$out" > "/tmp/seferehov-ci-github-$$.log"
      node "$(dirname "$0")/ci-mail.mjs" "Seferehov: GitHub refused ${sha:0:7} (${ref#refs/heads/})" "/tmp/seferehov-ci-github-$$.log" >/dev/null 2>&1
      rm -f "/tmp/seferehov-ci-github-$$.log"
    fi
  fi
done
