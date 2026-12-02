# ספרחוב · Seferehov

[![tests (home server)](https://img.shields.io/github/checks-status/amih/seferehov/master?label=tests)](#testing-and-pushing) [![licence: AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-blue)](LICENSE) [![live: seferehov.com](https://img.shields.io/badge/live-seferehov.com-8a5a2b)](https://seferehov.com)

**https://seferehov.com**: a shared map of free street libraries (book boxes, little free libraries, shelves in lobbies and parks) and of home bookshelves, with the books on them right now. Hebrew first, English too. It installs as an app on any phone (PWA).

<table>
  <tr>
    <td><img src="docs/screenshots/map.png" width="380" alt="The map of street libraries in Israel, with a search box at the top"></td>
    <td><img src="docs/screenshots/search.png" width="380" alt="Search results: two books, shown on the map and in a list with their spines"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/library.png" width="380" alt="A street library's page: its photo, when it was last photographed, how many books are known"></td>
    <td><img src="docs/screenshots/books.png" width="380" alt="Books in the library, each shown by its spine as cut out of a shelf photo"></td>
  </tr>
</table>

Photograph a shelf. Local AI models, all on one 8 GB graphics card from 2016, cut out each spine, read it, check the title against free public catalogues and add the books to the map. Everything is volunteer goodwill: one shelf, one photo, one book helps.

Full feature list, hardware and measurements: [docs/FEATURES.md](docs/FEATURES.md) ([PDF](docs/FEATURES.pdf)). Version history with benchmark numbers: [docs/VERSIONS.md](docs/VERSIONS.md). Roadmap: [docs/UX_REDESIGN_PLAN.md](docs/UX_REDESIGN_PLAN.md) and the [issues](https://github.com/amih/seferehov/issues) (epics are titled `SFR-xx`).

## What readers can do

- **Find a book**: search by title or author and see which libraries nearby have it.
- **Photograph a shelf**: a few photos or a short video. The books are read in the background; the reader gets an e-mail when they are ready. Partial shelves are welcome.
- **Report**: a book seen, taken or not there, a library that is gone, a better name or photo. All optional.
- **Home shelves**: catalogue your own books; private by default, public per shelf or per book (screen name and town only, never an address).
- **Reviews and "tell me when it shows up"** alerts for a book, author or words.
- **Points and levels** for every report that helps; trusted readers' reports are published at once.
- **Works offline**: photos taken without signal upload later.
- **Printable sign** per library (A5, QR code to `/l/<code>`). Seeded with every `amenity=public_bookcase` from OpenStreetMap.

## How a shelf photo becomes a list of books

All models run locally on the app's own server; no paid APIs. Details, numbers and dates: [docs/FEATURES.md](docs/FEATURES.md) and [docs/SCAN_PIPELINE.md](docs/SCAN_PIPELINE.md).

| Step | Model or rule | Made for this app? |
|---|---|---|
| Cut out each spine | YOLO11n-OBB spine cutter ([spines/](spines/)) + an edge fitter (MobileNetV3-Small) | trained on synthetic shelves and real cut-outs |
| Fast first reading | ScoutReader 2: Qwen3-VL 2B + LoRA ([fastread/](fastread/)) | fine-tuned on Hebrew spine lines |
| Hebrew text recognition | PaddleOCR Hebrew ([ocr/](ocr/)), with a guard against made-up text | ready-made |
| Reading the rest | Qwen3-VL 8B via Ollama ([server/src/vision.js](server/src/vision.js)) | ready-made, prompts written for spines |
| Which way is up, which script | scores from both readings, Tesseract to break ties | rules |
| Is it a real book? | local Open Library copy (CC0), a local Hebrew title index (Hebrew Wikipedia, Wikidata, Project Ben-Yehuda, publishers' sites), then the National Library of Israel, Google Books, Open Library | free and open sources |
| Confidence and approval | rules calibrated on past decisions ([server/src/confidence.js](server/src/confidence.js)) | rules |

Every catalogue search is logged (`lookups`, `lookup_calls`; summaries in the views `lookup_source_daily` and `lookup_match_quality`), and every scan keeps a step-by-step trace for review.

## Stack

| | |
|---|---|
| Web | Vite, vanilla JS, Leaflet + MapLibre vector map (OpenFreeMap, recoloured), Workbox service worker, ZXing WASM barcode reader. Hebrew (default, RTL) and English — strings in `web/src/i18n.js` |
| API | Node 22, Fastify 5, sharp (photos are re-encoded, which removes EXIF/GPS metadata) |
| DB | PostgreSQL 16 + PostGIS (Docker) |

## Try it in 5 minutes (no graphics card)

```bash
npm install
npm run demo        # needs Docker and Node 22
```

A database of its own, sample street libraries in Tel Aviv with about 30 books (spine pictures
drawn by the script), and the app on http://localhost:3870, with nothing outside asked: no
vision model, OCR, catalogues or mail. It prints a sign-in link for an admin account. Browse the
map, search ("Dracula", "ביאליק"), open a library and a book, and approve a read shelf photo in
the queue. Reading new photos needs the models (see Production). `npm run demo -- --fresh` starts
again from empty; `demo/run.mjs` explains each step.

## Run locally

```bash
cp .env.example .env          # set ADMIN_EMAILS to your email
npm install
npm run db:up && npm run migrate
npm run seed:osm -- 29.4,34.2,33.4,35.9   # bbox south,west,north,east; omit for the whole world
npm run dev:server            # API on :3870 (sign-in links are printed to this log without SMTP)
npm run dev:web               # app on :5173
```

## Production

One home server runs everything: nginx, the API (systemd `seferehov`, port 3870), PostGIS in Docker, Ollama, the spine cutter, the OCR services and the catalogue refresh timers. Local catalogues: the Open Library monthly dump (`deploy/ol-refresh.sh`), the Hebrew title index (`deploy/refs-refresh.sh`) and publishers' sites (`server/scripts/sites.js`, only where robots.txt and the terms allow; the bot explains itself at `/bot`).

- **Deploy**: `deploy/deploy.sh` — refuses a dirty tree, builds, rsyncs to `APP_DIR` on the server (from gitignored `deploy/target.private`: `SSH=user@host APP_DIR=/path`), runs migrations, restarts `seferehov`.
- **First install**: copy `deploy/seferehov.service`, `deploy/seferehov-ocr.service` (Surya OCR for Hebrew cover texts; venv steps in the file; also `apt install hspell tesseract-ocr-heb` for the Hebrew spelling fixes and the fallback) `deploy/seferehov-ol-refresh.{service,timer}` `deploy/seferehov-refs-refresh.{service,timer}`, `deploy/seferehov-sites.{service,timer}` and `deploy/seferehov-geoip.{service,timer}` (the monthly IP → country/city file, `GEOIP_DB` in `.env`; run `deploy/geoip-refresh.sh` once by hand) to `/etc/systemd/system/` (replace `APP_USER`/`APP_DIR`), and `deploy/nginx.conf` to `/etc/nginx/sites-available/` (replace `HOST`, `APP_DIR`).
- **fail2ban** (optional): `deploy/fail2ban/seferehov.conf` → `/etc/fail2ban/filter.d/`, `deploy/fail2ban/seferehov.local` → `/etc/fail2ban/jail.d/`: IPs the app blocks for write abuse are closed at the firewall for an hour.
- **Server `.env`**: `BASE_URL=https://seferehov.com`, SMTP (`noreply@seferehov.com`), Google sign-in, `ADMIN_EMAILS`. Google sign-in needs `BASE_URL/api/auth/google/callback` listed as a redirect URI in the Google Cloud console.

## Testing and pushing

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

## How updates reach installed apps

No version numbers to bump. Each build:

1. emits content-hashed asset names and a precache list (vite-plugin-pwa, `injectManifest`);
2. writes `version.json` (`<date>.<time>-<git sha>`), which the API echoes as `X-App-Version`.

The app checks for a new service worker on start, when it comes back to the foreground, hourly, and whenever the API reports a different version. The new worker installs in the background and is switched in at a safe moment: on the next screen change, or when the app is in the background, and never while uploads are queued. After the reload a toast shows the new version. For breaking API changes, set `MIN_CLIENT_BUILD` on the server: older clients get HTTP 426 and update immediately.

Server cache rules (see `deploy/nginx.conf`): `/assets/*` immutable for a year; `index.html`, `sw.js`, `version.json`, `manifest.webmanifest` always revalidated.

## Data and licences

Books data: Open Library (CC0), National Library of Israel, Wikidata (CC0), Hebrew Wikipedia (CC BY-SA), Project Ben-Yehuda (public domain).

Code: AGPL-3.0-or-later. Library locations include OpenStreetMap data © OpenStreetMap contributors, ODbL. IP geolocation (admin only) by [DB-IP](https://db-ip.com), CC BY 4.0.

## About the author

Built by Ami Heines with Claude Code. Outside links to the creator's blog (amiheines.com):
[Local AI on an 8 GB GPU: building Seferehov in two weeks](https://amiheines.com/blog/seferehov-local-ai-8gb-gpu-claude-code/) ·
[Ten days later: from 45% to 85% correct matches](https://amiheines.com/blog/seferehov-ten-days-later-measured/) ·
[A night shift for Claude Code, and a camera for shaky hands](https://amiheines.com/blog/seferehov-night-shift-shaky-hands/) ·
[An app that works for you](https://amiheines.com/blog/seferehov-app-works-for-you/) ·
[Measured, version by version](https://amiheines.com/blog/seferehov-measured-version-by-version/)
