#!/usr/bin/env bash
# Round 70 mm (or any size) Seferehov stickers for a printer: one page per sticker, each with its
# own QR code (https://seferehov.com/K/<code>); the page is the gross size, 2 mm of bleed past the cut on
# each side, all green outside the circle. PNGs at 300 DPI: pdftoppm -r 300 -png out.pdf prefix (874x874 for 70 mm).
#   [URL=… (the same QR on every sticker)] [TAGLINE='…'] print/stickers/make-pdf.sh codes.txt out.pdf [diameter-mm, default 70] [--cut]
# codes.txt: from server/scripts/sticker-codes.js. Needs qrencode and google-chrome.
set -euo pipefail
codes=$1 out=$2 d=${3:-70} cut=0
[[ ${4:-} == --cut ]] && cut=1 # a pink cut line, for proofs only: the printer cuts by its own template
tagline=${TAGLINE:-המפה של ספריות הרחוב} # Ami's choice, 15 Dec 2026 (earlier: GPS לספרים)
here=$(cd "$(dirname "$0")" && pwd)
pub=$here/../../web/public
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
zoom=$(python3 -c "print($d/70)")
page=$(python3 -c "print($d+4)") # gross size: 2 mm bleed each side (the printer: 7.4 cm for a 7 cm sticker)
{
  cat <<HTML
<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><style>
@font-face{font-family:V;src:url($pub/comic-art/varelaround-hebrew.v1.woff2)}
@font-face{font-family:V;src:url($pub/comic-art/varelaround-latin.v1.woff2);unicode-range:U+0000-00FF}
@page{size:${page}mm ${page}mm;margin:0}
body{font-family:V;margin:0;color:#3b2415}
.p{width:${page}mm;height:${page}mm;background:#7fc47a;overflow:hidden;display:flex;align-items:center;justify-content:center;page-break-after:always;position:relative}
.bleed{position:absolute;width:$(python3 -c "print($d+4)")mm;height:$(python3 -c "print($d+4)")mm;border-radius:50%;background:#7fc47a}
.a{position:relative}
.cut{position:absolute;width:${d}mm;height:${d}mm;border-radius:50%;outline:0.2mm solid #e0008a;outline-offset:0;display:$([[ $cut == 1 ]] && echo block || echo none)}
.a{zoom:$zoom;width:70mm;height:70mm;border-radius:50%;background:#fdf3e1;border:2.5mm solid #7fc47a;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
.n{font-size:46pt;line-height:1.08;margin-top:-2mm;position:relative;top:3mm}.s{font-size:14.9pt;line-height:1.1;margin:1.6mm 0 1.2mm;position:relative;top:2mm;white-space:nowrap}
.row{display:flex;align-items:center;gap:1.5mm}
.n,.s,.row{transform:translate(1mm,1mm)} /* everything 1 mm right and 1 mm down (Ami, 15 Dec 2026) */
.row img{width:29mm;height:29mm;object-fit:contain}
.qw{width:21mm;height:21mm;background:#fff;padding:.9mm;border-radius:1.2mm;box-sizing:border-box}.qw svg{display:block;width:100%;height:100%}
</style><body>
HTML
  while read -r c; do
    [[ -z $c ]] && continue
    qr=$(qrencode -t SVG -l M -m 0 -o - "${URL:-HTTPS://SEFEREHOV.COM/K/$c}" | sed 's/<?xml[^>]*>//')
    echo "<div class=p><div class=bleed></div><div class=a><div class=n>סֵפֶרְחוֹב</div><div class=s>$tagline</div><div class=row><img src=\"$pub/icons/icon-v2-512.png\"><div class=qw>$qr</div></div></div><div class=cut></div></div>"
  done < "$codes"
  echo '</body></html>'
} > "$work/s.html"
google-chrome --headless --disable-gpu --no-pdf-header-footer --print-to-pdf="$out" "$work/s.html" 2>/dev/null
echo "$out: $(grep -c . "$codes") stickers, ${d} mm"
