# ספרחוב · Seferehov

[![tests (home server)](https://img.shields.io/github/checks-status/amih/seferehov/master?label=tests)](docs/TESTING.md) [![licence: AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-blue)](LICENSE) [![live: seferehov.com](https://img.shields.io/badge/live-seferehov.com-8a5a2b)](https://seferehov.com)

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

<p align="center"><img src="docs/screenshots/find-a-book.gif" width="320" alt="Finding a book on a phone: typing a title on the map, the library that has it, then its books shown by their spines"><br>
<sub>Finding a book: search on the map, open the library that has it, scroll its shelf.</sub></p>

Photograph a shelf. Local AI models, all on one 8 GB graphics card from 2016, cut out each spine, read it, check the title against free public catalogues and add the books to the map. Everything is volunteer goodwill: one shelf, one photo, one book helps.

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

```mermaid
flowchart TD
  A["Shelf photo or short video<br/>from a reader's phone"] --> B["Spine cutter: StairsCutter<br/>(YOLO11n-OBB, trained here)"]
  B --> C["Fitter: each cut moved to the book's own edges<br/>(MobileNetV3-Small, trained here)"]
  C --> D{"ScoutReader 2 reads it<br/>(Qwen3-VL 2B + LoRA, fine-tuned here)<br/>A catalogue knows the reading,<br/>and PaddleOCR sees at least half of it?"}
  D -- "yes" --> G
  D -- "no" --> E["Qwen3-VL 8B reads the cut-out,<br/>both ways up"]
  E --> F["PaddleOCR Hebrew confirms the reading<br/>(Surya checks again; Tesseract breaks up/down ties;<br/>a guard against the wrong script)"]
  F --> G["Is it a real book? Local Open Library copy, Hebrew title index,<br/>National Library of Israel, Google Books, a web check"]
  G --> H{"Confidence score<br/>(rules calibrated on readers' decisions)"}
  H -- "75 or more" --> I["Approved automatically"]
  H -- "below 75" --> J["The reader's queue: approve or fix"]
  I --> K["On the library's page and the map,<br/>shown by its spine"]
  J --> K
```

Since 1 Dec 2026 every spine ScoutReader 2 settles is also read by Qwen3-VL 8B, to measure how often they agree before the big model is skipped.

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

## Try it

```bash
npm install
npm run demo        # Docker and Node 22; no graphics card, no models
```

Sample libraries and books on http://localhost:3870, with a sign-in link printed for an admin
account. More, and how to run it for development: [docs/GETTING_STARTED.md](docs/GETTING_STARTED.md).

## Documentation

| | |
|---|---|
| [Getting started](docs/GETTING_STARTED.md) | The demo, running it for development, where things are in the code |
| [Features](docs/FEATURES.md) ([PDF](docs/FEATURES.pdf)) | Every feature, model and rule, the hardware and the measurements |
| [The scan pipeline](docs/SCAN_PIPELINE.md) | What happens to a shelf photo, step by step |
| [Versions](docs/VERSIONS.md) | Each version with its benchmark numbers |
| [Testing and pushing](docs/TESTING.md) | The test gate on the home server, pull requests, coverage |
| [Production](docs/PRODUCTION.md) | The server, deploying, how installed apps update |
| [Data sources and licences](docs/DATA_SOURCES.md) | Catalogues, map data and their licences |
| [All documents](docs/README.md) | Plans, reviews and the roadmap |

## Contributing

Ideas, bug reports and pull requests are welcome: [CONTRIBUTING.md](.github/CONTRIBUTING.md). Small first tasks are labelled
[good first issue](https://github.com/amih/seferehov/labels/good%20first%20issue). Security problems: [SECURITY.md](.github/SECURITY.md).
Code: AGPL-3.0-or-later ([LICENSE](LICENSE)).

## About the author

Built by Ami Heines with Claude Code. Outside links to the creator's blog (amiheines.com):
[Local AI on an 8 GB GPU: building Seferehov in two weeks](https://amiheines.com/blog/seferehov-local-ai-8gb-gpu-claude-code/) ·
[Ten days later: from 45% to 85% correct matches](https://amiheines.com/blog/seferehov-ten-days-later-measured/) ·
[A night shift for Claude Code, and a camera for shaky hands](https://amiheines.com/blog/seferehov-night-shift-shaky-hands/) ·
[An app that works for you](https://amiheines.com/blog/seferehov-app-works-for-you/) ·
[Measured, version by version](https://amiheines.com/blog/seferehov-measured-version-by-version/)
