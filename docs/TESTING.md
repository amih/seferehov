# Testing and pushing

Every change goes through a pull request (from 2 Dec 2026):

```sh
git switch -c fix-missing-covers          # a branch per change, from an up-to-date master
# ... commit ...
git push tv fix-missing-covers            # the home server tests it, then sends it to GitHub
gh pr create --fill --body "Closes #20"   # the pull request, linked to its issue
git switch master && git merge --ff-only fix-missing-covers   # (rebase first if master moved)
git push tv master                        # master moves to the tested commit; GitHub marks the PR merged
```

The merge is a fast-forward, so `master` gets exactly the commit that passed (already tested:
the push is instant). GitHub's merge button is not used: it would make a new, untested commit.

Push to the home server, not to GitHub. The server's git repo
(`deploy/ci/`) runs every check on the pushed commit before it accepts the push, and its output
streams back to your terminal:

1. secrets scan (gitleaks, only the commits this push adds), 2. `npm ci` (cached; only when
`package-lock.json` changes), 3. lint, 4. every migration on an empty Postgres+PostGIS (a
throwaway Docker container), and a second run that must apply none, 5. unit tests with coverage
(c8), the database tests among them in that container, 6. the build, 7. the end-to-end run, also
under c8 (the server it starts writes its coverage when the test stops it), 8. the coverage
report: unit and end-to-end totals together against `deploy/ci/coverage-baseline.json` (may only
go up), the unit tests' own totals, the 10 weakest files, and how many of the changed lines the
tests run.

A failure rejects the push (nothing changes on the server or on GitHub) and prints what failed;
an e-mail goes out too if `~/.config/seferehov-ci/config` on the server names an SMTP settings file.
When everything passes (about 3 minutes), the server pushes the commit to GitHub itself, and
marks it there with a green status, "tests (home server)", with the test counts and the coverage
(if `STATUS_TOKEN` is set in that config: a fine-grained token for this repository only, with
"Commit statuses: read and write"). `deploy/ci/hooks/sync-github.sh` does this, after each push
and every 5 minutes from cron, so a tested branch reaches GitHub even when the push's connection broke.
Full logs: `~/ci-logs/<sha>.log` on the server (the last 50).

- **Set up**: `deploy/ci/install.sh` (from the laptop; steps by hand are listed at its top), then
  `git remote add tv user@host:git/seferehov.git` and `npm run hooks`.
- **The laptop hook** (`.githooks/pre-push`): a push to `tv` runs nothing locally; a push straight
  to GitHub is refused with a hint (`SEFEREHOV_DIRECT_PUSH=1 git push origin master` allows it,
  after the full `npm test` runs locally).
- **Deploy** (`deploy/deploy.sh`) only builds a commit that is the tip of a branch on `tv` (it
  passed) or that passed locally (`.git/tested-commits`); otherwise it runs `npm test` first.
- **Database tests** (`server/test/*-db.test.js`): routes through `app.inject()` and queries
  against a real Postgres+PostGIS. Each test file makes its own database (`server/test/helpers/db.js`)
  in the server `TEST_DATABASE_URL` names; `npm run test:unit` starts a throwaway Docker container
  for them when it is not set (`deploy/ci/with-test-db.sh`; no Docker: they are skipped and say
  so). Nothing outside is asked: the vision model is a stand-in on a local port
  (`helpers/fake-model.js`), the catalogues, Google sign-in and SMTP are answered in the test
  process, and every other outside request fails.
- **Coverage locally**: `npm run test:coverage` (Docker and Chromium: unit tests, build, end to
  end, then the report, as the gate counts it); `npm run test:coverage -- --unit` for the unit
  tests alone. When coverage went up, raise the baseline:
  `node deploy/ci/coverage.mjs coverage/lcov.info deploy/ci/coverage-baseline.json --update`.
- Nothing runs on GitHub's machines: the home server's gate is the only test run.
