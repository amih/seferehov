#!/usr/bin/env bash
# docs/FEATURES.md → docs/FEATURES.pdf and docs/CONFIDENCE_REVIEW.md → docs/CONFIDENCE_REVIEW.pdf
# (pandoc for the HTML, Chrome for the PDF; FEATURES through pdf-pages.mjs, Playwright's Chrome).
set -euo pipefail
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp pdf.css "$tmp/"
pandoc FEATURES.md -s --toc --toc-depth=2 -c pdf.css -o "$tmp/features.html"
# A title page, contents with page numbers, and page numbers at the foot (pdf-pages.mjs).
node pdf-pages.mjs "$tmp/features.html" FEATURES.pdf \
  --subtitle "A shared map of free street libraries and home bookshelves, read by local AI models: every feature, model and rule, the hardware and the measurements." \
  --image screenshots/map.png
echo 'h1 { break-after: avoid; } table { font-size: 0.85em; } tr { break-inside: avoid; }' > "$tmp/review.css"
pandoc CONFIDENCE_REVIEW.md -s -c pdf.css -c review.css -o "$tmp/review.html"
google-chrome --headless --no-sandbox --disable-gpu --no-pdf-header-footer \
  --print-to-pdf="$PWD/CONFIDENCE_REVIEW.pdf" "file://$tmp/review.html" 2>/dev/null
echo "docs/CONFIDENCE_REVIEW.pdf"
