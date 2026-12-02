# Contributing to Seferehov

Thank you for helping. Seferehov (ספרחוב) is a free, crowd-sourced map of street libraries and
home bookshelves, and the books on them. Bug reports, ideas, translations and code are all welcome.

## Reporting a bug or suggesting an idea

Open an [issue](https://github.com/amih/seferehov/issues/new/choose). For a bug, say what you
did, what you expected and what happened, with the phone and browser if you know them. A
screenshot helps. Please don't post photos of private homes or anyone's personal details.

Security problems: see [SECURITY.md](SECURITY.md) (please report them privately).

## Changing the code

1. Read [Getting started](../docs/GETTING_STARTED.md) to run the app locally (Node 22, Docker for the database).
2. Make a branch, keep the change small and on one subject, and add or update tests.
3. Run `npm test` (lint, unit tests, migrations, build, end to end). It needs Docker and
   Chromium (`npx playwright install chromium`).
4. If you change what readers see or how the app works, update [docs/FEATURES.md](../docs/FEATURES.md).
5. Open a pull request against `master`, filling in the template.

### How changes are tested and merged

The tests run on the maintainer's home server, not on GitHub's machines. Every change goes
through a pull request: the branch is pushed to the home server first, which runs the full
suite (secrets scan, lint, migrations, unit tests with coverage, build, end to end) and only then
sends the branch to GitHub. A pull request is merged by moving `master` to its tested commit, so
`master` only ever holds commits that passed. For a pull request from a fork, the maintainer
runs it through the same gate. Coverage may not drop below
[deploy/ci/coverage-baseline.json](../deploy/ci/coverage-baseline.json).

### Style

- Plain JavaScript (ES modules), no TypeScript, no front-end framework; `npm run lint` must pass.
- Texts for readers are in Hebrew and English (`web/src/i18n.js`). The app works *for* its
  readers: invite ("אפשר"), never demand ("צריך").
- Only free and open data sources; no paid APIs.
- Commit messages say what changed and why, in plain words.

## Code of conduct

Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Licence

By contributing you agree that your contribution is licensed under the
[GNU AGPL v3 or later](../LICENSE), like the rest of the code.
