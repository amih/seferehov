#!/usr/bin/env bash
# Sets up (or updates) the test gate on the server, from the laptop. Safe to run again: it
# only refreshes the hooks and creates what is missing.
#   deploy/ci/install.sh
#
# The server is the one in deploy/target.private (SSH=user@host), unless deploy/ci/target.private
# says otherwise (CI_SSH=user@host). On the server, as that user (no sudo):
#   ~/git/seferehov.git        a bare repo, first filled from GitHub, with the hooks
#                              deploy/ci/hooks/{pre-receive,post-receive,ci-mail.mjs}
#   ~/.local/bin/gitleaks      the secrets scanner (a pinned release, checked by sha256)
#   ~/ci-logs/                 one log per tested commit (last 50) and the list that passed
#   ~/ci-cache/seferehov/      node_modules, one copy per package-lock.json
#   ~/.config/seferehov-ci/config   optional e-mail settings, written once (see below)
#
# Needs Docker for the user (the throwaway test database) and Node 22.
# By hand, once:
#   - SSH key for GitHub: ssh-keygen -t ed25519 -f ~/.ssh/seferehov_github_deploy on the server,
#     a Host alias in ~/.ssh/config:
#         Host github-seferehov
#           HostName github.com
#           User git
#           IdentityFile ~/.ssh/seferehov_github_deploy
#           IdentitiesOnly yes
#     and on the laptop: gh repo deploy-key add <the .pub> -R amih/seferehov --allow-write
#   - On the laptop: git remote add tv user@host:git/seferehov.git
set -euo pipefail
cd "$(dirname "$0")/../.."
source deploy/target.private
[[ -f deploy/ci/target.private ]] && source deploy/ci/target.private
host="${CI_SSH:-$SSH}"
GITLEAKS_VERSION=8.26.0
GITLEAKS_SHA256=32faa8a77f6ce4b483921072ea89f78a794ad1d96471f2ad6e01ad3b0ebafa00

ssh "$host" bash -s -- "$GITLEAKS_VERSION" "$GITLEAKS_SHA256" <<'REMOTE'
set -euo pipefail
ver="$1"; sum="$2"
mkdir -p ~/git ~/ci-logs ~/ci-cache/seferehov ~/.local/bin ~/.config/seferehov-ci
if [[ ! -d ~/git/seferehov.git ]]; then
  git clone --bare github-seferehov:amih/seferehov.git ~/git/seferehov.git
fi
cd ~/git/seferehov.git
git remote get-url github >/dev/null 2>&1 || git remote add github github-seferehov:amih/seferehov.git
# A bare clone maps GitHub's branches straight onto its own; keep it that way (no fetch refspec
# that would move the tested branches behind the gate's back).
git config --unset-all remote.origin.fetch 2>/dev/null || true
git config receive.denyDeletes false
git config receive.denyNonFastForwards true
if ! ~/.local/bin/gitleaks version 2>/dev/null | grep -qx "$ver"; then
  tmp="$(mktemp -d)"
  curl -sSL --fail -o "$tmp/g.tgz" "https://github.com/gitleaks/gitleaks/releases/download/v$ver/gitleaks_${ver}_linux_x64.tar.gz"
  echo "$sum  $tmp/g.tgz" | sha256sum -c - >/dev/null
  tar -xzf "$tmp/g.tgz" -C "$tmp" gitleaks && mv "$tmp/gitleaks" ~/.local/bin/ && rm -rf "$tmp"
fi
conf=~/.config/seferehov-ci/config
if [[ ! -f "$conf" ]]; then
  cat > "$conf" <<'EOF'
# Seferehov test gate settings (sourced by the git hooks).
# E-mail on a failed run: a file with SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS/MAIL_FROM (the
# app's .env works; it is only read). Empty = no e-mail.
MAIL_ENV=
# Who gets it (empty = the first address of ADMIN_EMAILS in that file).
MAIL_TO=
# A green "tests (home server)" status on GitHub for each commit that passed: a fine-grained
# token for this repository only, with "Commit statuses: read and write". Empty = none.
STATUS_TOKEN=
EOF
fi
echo "server side ready: ~/git/seferehov.git"
REMOTE

scp -q deploy/ci/hooks/pre-receive deploy/ci/hooks/post-receive deploy/ci/hooks/sync-github.sh deploy/ci/hooks/ci-mail.mjs "$host:git/seferehov.git/hooks/"
ssh "$host" 'chmod +x ~/git/seferehov.git/hooks/pre-receive ~/git/seferehov.git/hooks/post-receive ~/git/seferehov.git/hooks/sync-github.sh'
# Every 5 minutes: branches that passed but did not reach GitHub (a push whose connection broke).
ssh "$host" '(crontab -l 2>/dev/null | grep -v seferehov-ci-sync; echo "*/5 * * * * $HOME/git/seferehov.git/hooks/sync-github.sh >> $HOME/ci-logs/sync.log 2>&1 # seferehov-ci-sync") | crontab -'
echo "hooks installed. Laptop remote: git remote add tv $host:git/seferehov.git"
