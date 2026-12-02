# Getting started

## Try it in 5 minutes (no graphics card)

```bash
npm install
npm run demo        # needs Docker and Node 22
```

A database of its own, sample street libraries in Tel Aviv with about 30 books (spine pictures
drawn by the script), and the app on http://localhost:3870, with nothing outside asked: no
vision model, OCR, catalogues or mail. It prints a sign-in link for an admin account. Browse the
map, search ("Dracula", "ביאליק"), open a library and a book, and approve a read shelf photo in
the queue. Reading new photos needs the models (see [PRODUCTION.md](PRODUCTION.md)). `npm run demo -- --fresh` starts
again from empty; `demo/run.mjs` explains each step.

## Run it for development

```bash
cp .env.example .env          # set ADMIN_EMAILS to your email
npm install
npm run db:up && npm run migrate
npm run seed:osm -- 29.4,34.2,33.4,35.9   # bbox south,west,north,east; omit for the whole world
npm run dev:server            # API on :3870 (sign-in links are printed to this log without SMTP)
npm run dev:web               # app on :5173
```

Without the models (Ollama with Qwen3-VL, the spine cutter, the OCR services) the app runs, and
photos wait in line to be read. To read photos, set them up as on the server: [PRODUCTION.md](PRODUCTION.md).
`.env.example` lists the settings.

## Where things are

| Folder | What is in it |
|---|---|
| `web/` | The app (PWA): Vite, vanilla JS. Screens in `web/src/views/`, texts in Hebrew and English in `web/src/i18n.js`, styles in `web/src/style.css`. |
| `server/` | The API (Node 22, Fastify 5). Routes and the reading pipeline in `server/src/` (`vision.js` reads spines, `scans.js` runs a scan, `finder.js` finds books, `confidence.js` scores them); one-off and maintenance scripts in `server/scripts/`; tests in `server/test/`. |
| `db/migrations/` | Every database change, in order (`npm run migrate`). |
| `spines/` | The spine cutter and fitter (Python, PyTorch): an HTTP service the server calls. |
| `fastread/` | ScoutReader 2, the fast first reader (Python, Qwen3-VL 2B + LoRA). |
| `ocr/` | The OCR services (PaddleOCR Hebrew, Surya). |
| `deploy/` | Deploying to the server, systemd units, nginx, the test gate (`deploy/ci/`). |
| `demo/` | `npm run demo`: the app with sample data, no models. |
| `test/` | The end-to-end test (a real server and a headless browser). |
| `docs/` | These documents, the feature list and the version history. |

## Next

- How a change gets tested and merged: [TESTING.md](TESTING.md).
- How to contribute: [CONTRIBUTING.md](../.github/CONTRIBUTING.md).
- Every feature, model and rule: [FEATURES.md](FEATURES.md).
