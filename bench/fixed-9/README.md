# fixed-9: a shelf-reading benchmark

9 phone photos of bookshelves, mostly Hebrew books, with the answers a person checked: **58 books**
that are really on the shelves, and **40 readings a person declined** (wrong titles the app once read).
Frozen on 23 Nov 2026 and never changed, so every version of Seferehov, and any other shelf reader,
can be compared on the same photos. New photos or answers will be a version 2 beside it.

| | |
|---|---|
| Photos | 9 JPEGs, 2160×3840, taken with a phone, no metadata (no location). 8 at 3 public street libraries in Israel, 1 of a home shelf. All taken by Ami Heines. |
| Answers | [`key-v1.json`](key-v1.json): per photo, its file and SHA-256, and every checked book: the title and author as read, the catalogue's title and authors, the decision (approved or declined), and for most the spine's outline on the photo (`spot.poly`, corners as fractions of the width and height). |
| Download | `npm run bench` downloads them, or get [`fixed-9-v1-photos.tar.gz`](https://github.com/amih/seferehov/releases/tag/bench-fixed-9-v1) yourself. |
| Licence | Photos and answers: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), credit "Ami Heines, Seferehov (github.com/amih/seferehov)". The scorer is AGPL-3.0, like the app. Book titles and spine designs belong to their publishers; they are here only so readers can be measured. |

## Scoring

```bash
npm run bench:score -- my-readings.json     # your reader: { "<photo file>": [{ "title", "author" }, ...] }
npm run bench                               # Seferehov's own pipeline (needs its models)
```

A book counts as **found** when one of your readings matches it: the title, the author, or a part of
the title split at "/" is at least 0.7 similar to the book's title (as read or as catalogued, whole
or its main part before ":"), or contains that title whole. **Wrong readings** are the ones that match
a reading a person declined, or match nothing on the photo. Details in [`../score.mjs`](../score.mjs).
Report **books found of 58** and **wrong readings**, and if you can, the **seconds per book found**
(seconds per photo × 9 / books found) and the hardware.

## Results

| Reader | Date | Books found | Seconds per book found | Hardware |
|---|---|---|---|---|
| Seferehov v0.15: YOLO spine cutter, Qwen3-VL 8B | 18 Nov 2026 | 49 of 58 | 62 | one GTX 1080 (8 GB), 2016 |
| Seferehov v0.16: + PaddleOCR Hebrew first | 21 Nov 2026 | 52 of 58 | 65 | same |
| Seferehov v0.17: cut-outs kept as cut | 23 Nov 2026 | 52 of 58 | 61 | same |
| Seferehov v0.18: StairsCutter, fitter, ScoutReader 2 (lab 096) | 1 Dec 2026 | 50 of 58, 0 wrong books settled by ScoutReader 2 | about 61 | same |

Earlier versions and how each was measured: [docs/VERSIONS.md](../../docs/VERSIONS.md). Ran your own
reader on it? Add a row in a pull request, or post it in
[Discussions](https://github.com/amih/seferehov/discussions) (Show and tell).
