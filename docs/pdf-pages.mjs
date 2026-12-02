/* global document */
// A document's HTML (from pandoc, with --toc) → a PDF with a title page, a table of contents
// with page numbers, and "page N of M" at the foot of every page (Ami, 2 Dec 2026).
//   node docs/pdf-pages.mjs <in.html> <out.pdf> [--subtitle TEXT] [--image FILE]
// Chrome cannot number a table of contents by itself, so the PDF is made twice: the first time
// to find the page each heading starts on (pdftotext, page by page, in document order), the
// second with those numbers filled in. The contents keep their size, so nothing moves.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const [inHtml, outPdf] = process.argv.slice(2);
const opt = (k) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : null);
const subtitle = opt('--subtitle');
const image = opt('--image');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

let html = readFileSync(inHtml, 'utf8');
const title = html.match(/<h1 class="title">([\s\S]*?)<\/h1>/)?.[1] ?? '';
const date = html.match(/<p class="date">([\s\S]*?)<\/p>/)?.[1] ?? '';
let version = '';
try { version = execFileSync('git', ['log', '-1', '--format=%h, %cs'], { encoding: 'utf8' }).trim(); } catch { /* not in git */ }

// The title page, instead of pandoc's title block.
const cover = `<section class="cover">
  <div class="cover-top"><h1 class="cover-title">${title}</h1>${subtitle ? `<p class="cover-sub">${esc(subtitle)}</p>` : ''}</div>
  ${image ? `<img class="cover-img" src="${pathToFileURL(resolve(image))}" alt="">` : ''}
  <div class="cover-foot"><p>${date}${version ? ` · version ${esc(version)}` : ''}</p><p>https://seferehov.com · github.com/amih/seferehov</p></div>
</section>`;
html = html.replace(/<header id="title-block-header">[\s\S]*?<\/header>/, cover);

// Each contents entry gets a page-number slot.
html = html.replace(/<a\s+href="#([^"]+)"(\s+id="toc-[^"]*")?>([\s\S]*?)<\/a>/g, (m, id, tid, text) =>
  `<a href="#${id}"${tid ? ` ${tid.trim()}` : ''}><span class="toc-text">${text}</span><span class="toc-pg" data-for="${id}">00</span></a>`);
html = html.replace(/<nav id="TOC"([^>]*)>/, '<nav id="TOC"$1><h1 class="toc-head">Contents</h1>');

const css = `<style>
  .cover { height: 245mm; display: flex; flex-direction: column; justify-content: space-between; break-after: page; }
  .cover-top { border-bottom: 4px solid #9a5b2e; padding-top: 30mm; }
  .cover-title { font-size: 28pt; color: #6b3a17; border: 0; margin: 0 0 6mm; line-height: 1.2; }
  .cover-sub { font-size: 13pt; color: #555; margin: 0 0 6mm; }
  .cover-img { display: block; max-width: 70mm; max-height: 120mm; margin: 0 auto; border-radius: 4mm; box-shadow: 0 1mm 4mm rgba(0,0,0,.25); }
  .cover-foot { color: #777; font-size: 10pt; border-top: 1px solid #ddd; padding-top: 3mm; }
  .cover-foot p { margin: 1mm 0; }
  nav#TOC { columns: 1 !important; background: none !important; border: 0 !important; padding: 0 !important; font-size: 10pt !important; break-after: page; }
  .toc-head { margin-top: 0; }
  nav#TOC a { display: flex; gap: 2mm; color: inherit; text-decoration: none; }
  nav#TOC a .toc-text { flex: 0 1 auto; }
  nav#TOC a::after { content: ""; order: 1; flex: 1 1 auto; border-bottom: 1px dotted #aaa; margin-bottom: 1.2mm; }
  nav#TOC a .toc-pg { order: 2; flex: none; min-width: 7mm; text-align: right; font-variant-numeric: tabular-nums; }
  nav#TOC ul { list-style: none; padding-inline-start: 0 !important; }
  nav#TOC ul ul { padding-inline-start: 6mm !important; }
  nav#TOC > ul > li { margin-top: 2mm; font-weight: bold; }
  nav#TOC > ul > li li { font-weight: normal; }
</style>`;
html = html.replace('</head>', `${css}</head>`);

const tmp = mkdtempSync(join(tmpdir(), 'pdf-pages-'));
const browser = await chromium.launch();
const pdf = async (doc, file) => {
  const page = await browser.newPage();
  const f = join(dirname(resolve(inHtml)), `pdf-pages-${process.pid}.html`); // beside the input: its stylesheet links resolve
  writeFileSync(f, doc);
  await page.goto(pathToFileURL(f).href, { waitUntil: 'load' });
  await page.pdf({ path: file, preferCSSPageSize: true, printBackground: true, displayHeaderFooter: true,
    headerTemplate: '<span></span>',
    footerTemplate: '<div style="font: 8pt DejaVu Sans, sans-serif; color: #888; width: 100%; text-align: center;">page <span class="pageNumber"></span> of <span class="totalPages"></span></div>' });
  const ids = await page.$$eval('nav#TOC .toc-pg', (els) => els.map((e) => e.dataset.for));
  const heads = await page.$$eval('nav#TOC .toc-pg', (els) => els.map((e) => {
    const h = document.getElementById(e.dataset.for);
    return (h?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }));
  await page.close();
  rmSync(f, { force: true });
  return { ids, heads };
};

const first = join(tmp, 'first.pdf');
const { ids, heads } = await pdf(html, first);
const pages = Number(execFileSync('pdfinfo', [first], { encoding: 'utf8' }).match(/Pages:\s+(\d+)/)[1]);
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const text = Array.from({ length: pages }, (_, i) => norm(execFileSync('pdftotext', ['-f', String(i + 1), '-l', String(i + 1), '-layout', first, '-'], { encoding: 'utf8' })));
// The contents end on the first page that names the last heading; the headings come after it.
const tocLast = text.findIndex((t) => t.includes(norm(heads.at(-1) ?? '').slice(0, 40)));
let from = Math.max(1, tocLast + 1);
const found = {};
let missing = 0;
for (const [k, id] of ids.entries()) {
  const want = norm(heads[k]).slice(0, 40);
  let at = -1;
  for (let p = from; p < pages; p++) if (text[p].includes(want)) { at = p; break; }
  if (at < 0) { missing++; continue; }
  found[id] = at + 1;
  from = at;
}
const numbered = html.replace(/<span class="toc-pg" data-for="([^"]+)">00<\/span>/g, (m, id) => `<span class="toc-pg" data-for="${id}">${found[id] ?? ''}</span>`);
await pdf(numbered, resolve(outPdf));
await browser.close();
const after = Number(execFileSync('pdfinfo', [resolve(outPdf)], { encoding: 'utf8' }).match(/Pages:\s+(\d+)/)[1]);
rmSync(tmp, { recursive: true, force: true });
console.log(`${outPdf}: ${after} pages, ${ids.length - missing} of ${ids.length} contents entries numbered${after !== pages ? ' (WARNING: the page count changed between the two passes)' : ''}`);
