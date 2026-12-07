// The public "under the hood" page (/models, server-rendered by src/seo.js, shown in the app by views/page.js):
// one card per model or rule in src/models-registry.js, with live numbers from the last 30 days.
// Calls and times come from model_calls (written alongside each scan's trace), fast_reads (ScoutReader 2),
// lookup_calls (catalogues) and scan_items (confidence). Only totals and percentiles leave the database:
// no scan, reader, place, photo or text read.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.js';
import { many, one } from './db.js';
import { escapeHtml as esc } from './util.js';
import { MODELS, POSTS, postLink, postLive } from './models-registry.js';
import { titleSimilarity } from './vision.js';
import { closeToRead } from './refindex.js';

const DAYS = 30;
const CACHE_MS = 10 * 60_000;
const REPO = 'https://github.com/amih/seferehov';

// The commit the server runs (web/dist/version.json: "2026.12.03.113546-a6a92c3"), to pin source links to it.
export function deployedCommit() {
  try {
    const v = JSON.parse(readFileSync(join(config.webDist, 'version.json'), 'utf8')).version;
    const m = String(v).match(/-([0-9a-f]{7,40})$/);
    return m ? m[1] : 'master';
  } catch { return 'master'; }
}

const sec = (ms) => (ms == null ? null : Math.round(Number(ms)) / 1000);
const r2 = (x) => (x == null ? null : Math.round(Number(x) * 100) / 100);

// Same test as scripts/fast-reads-report.js: did the big model read the same book as ScoutReader 2?
const agree = (r) => r.qwen_title && (titleSimilarity(r.title, r.qwen_title) >= 0.8 || titleSimilarity(r.cat_title ?? '', r.qwen_title) >= 0.8
  || closeToRead(r.qwen_title, r.cat_title ?? r.title, []));

export async function liveStats() {
  const since = `now() - interval '${DAYS} days'`;
  const out = {};
  for (const r of await many(`SELECT model, count(*)::int AS calls, count(ms)::int AS timed,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) AS p50, percentile_cont(0.9) WITHIN GROUP (ORDER BY ms) AS p90
      FROM model_calls WHERE at > ${since} GROUP BY model`)) {
    out[r.model] = { calls: r.calls, p50: r.timed ? sec(r.p50) : null, p90: r.timed ? sec(r.p90) : null };
  }

  // ScoutReader 2: one call = one cut-out read both ways up (fast_s); failed batches (fast_s 0) are not calls.
  const f = await one(`SELECT count(*) FILTER (WHERE fast_s > 0)::int AS calls, count(*) FILTER (WHERE settled)::int AS settled,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY fast_s) FILTER (WHERE fast_s > 0) AS p50,
      percentile_cont(0.9) WITHIN GROUP (ORDER BY fast_s) FILTER (WHERE fast_s > 0) AS p90
      FROM fast_reads WHERE created_at > ${since}`);
  const shadow = await many(`SELECT title, cat_title, qwen_title FROM fast_reads
      WHERE created_at > ${since} AND shadow AND used = 'qwen' AND qwen_title IS NOT NULL`);
  out['scoutreader-2'] = {
    calls: f.calls, p50: r2(f.p50), p90: r2(f.p90),
    quality: f.calls ? { kind: 'settled', n: f.settled, of: f.calls } : null,
    quality2: shadow.length ? { kind: 'shadow', n: shadow.filter(agree).length, of: shadow.length } : null,
  };

  const cats = await many(`SELECT source, count(*)::int AS calls, count(*) FILTER (WHERE outcome = 'hit')::int AS hits,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) AS p50, percentile_cont(0.9) WITHIN GROUP (ORDER BY ms) AS p90
      FROM lookup_calls WHERE at > ${since} GROUP BY source ORDER BY count(*) DESC`);
  out.catalogues = {
    calls: cats.reduce((a, r) => a + r.calls, 0),
    sources: cats.map((r) => ({ source: r.source, calls: r.calls, hits: r.hits, p50: sec(r.p50), p90: sec(r.p90) })),
  };

  const c = await one(`SELECT count(*)::int AS items, count(*) FILTER (WHERE auto)::int AS auto,
      count(*) FILTER (WHERE decision = 'approved' AND NOT coalesce(auto, false))::int AS by_hand,
      count(*) FILTER (WHERE decision = 'declined')::int AS declined
      FROM scan_items WHERE created_at > ${since}`);
  out.confidence = { calls: c.items, quality: c.items ? { kind: 'auto', n: c.auto, of: c.items } : null, threshold: config.autoApproveAt };
  return out;
}

let cache = null;
export function cachedStats() {
  if (!cache || cache.at < Date.now() - CACHE_MS) {
    const p = liveStats();
    cache = { at: Date.now(), p };
    p.catch(() => { cache = null; });
  }
  return cache.p;
}

const TX = {
  he: {
    title: 'מתחת למכסה המנוע: המודלים שקוראים את המדפים',
    desc: 'אילו מודלים של בינה מלאכותית קוראים את הספרים בספרחוב, באיזה שלב, בכמה משקלים, כמה זמן ובאיזו הצלחה. מספרים חיים מ־30 הימים האחרונים.',
    lead: 'כל המודלים רצים על השרת של האפליקציה: כרטיס גרפי אחד, GTX 1080 עם 8 GB משנת 2016, ומעבד. אין שירותים בתשלום, ואף תמונה לא נשלחת למודל בענן. כאן אפשר לראות מה כל שלב עושה, איזה מודל עושה אותו ואיך הוא מצליח.',
    howread: 'המספרים החיים הם מ־30 הימים האחרונים ומתעדכנים כל 10 דקות. מספרי "מבחן המעבדה" נמדדו על סטים קבועים, שלא שימשו לאימון. הזמנים של מודלים על הכרטיס הגרפי כוללים המתנה לתור, כי גם אפליקציות אחרות משתמשות בו.',
    order: 'הסדר, מתמונה לספר',
    origin: { trained: 'אומן לספרחוב', 'fine-tuned': 'הותאם לספרחוב', 'ready-made': 'מודל מוכן', rule: 'כלל בקוד', data: 'מקורות פתוחים' },
    off: 'כבוי כרגע',
    base: 'מודל', weights: 'משקלים', runs: 'רץ על', since: 'מאז',
    live: 'ב־30 הימים האחרונים', calls: (n) => `${n.toLocaleString('he')} קריאות`, median: 'חציון', p90: '90% תוך', s: 'שנ׳',
    nocalls: 'עדיין אין מספרים חיים לשלב הזה.',
    lab: 'מבחן המעבדה',
    settled: (n, of) => `סידר לבד ${n} מתוך ${of} שדרות (${pct(n, of)})`,
    shadow: (n, of) => `המודל הגדול קרא את אותו ספר ב־${n} מתוך ${of} בדיקות חוזרות (${pct(n, of)})`,
    auto: (n, of, t) => `אושרו לבד ${n} מתוך ${of} ספרים שנמצאו (${pct(n, of)})${t ? `, בציון ${t} ומעלה` : ''}`,
    src: { local_ol: 'Open Library, עותק מקומי', nli: 'הספרייה הלאומית', googlebooks: 'Google Books', openlibrary: 'Open Library ברשת', cache: 'זיכרון מקומי' },
    hits: (h, c) => `נמצא ב־${pct(h, c)}`,
    code: 'קוד המקור', hf: 'ב־Hugging&nbsp;Face',
    outside: 'קישור חיצוני: הבלוג של יוצר האפליקציה (amiheines.com)',
    outsideAll: 'קישורים חיצוניים: מספרחוב לבלוג של יוצר האפליקציה (amiheines.com)',
    more: 'עוד: <a href="/en">דף באנגלית למפתחים</a> · <a href="https://github.com/amih/seferehov">הקוד ב־GitHub</a> · <a href="https://huggingface.co/datasets/amih/seferehov-spines" rel="noopener" target="_blank">מאגר השדרות ↗</a>',
  },
  en: {
    title: 'Under the hood: the models that read the shelves',
    desc: 'Which AI models read the books in Seferehov, at which step, how many weights, how long they take and how well they do. Live numbers from the last 30 days.',
    lead: 'All the models run on the app\'s own server: one graphics card, a GTX 1080 with 8 GB from 2016, and a CPU. There are no paid services, and no photo is sent to a cloud model. Here you can see what each step does, which model does it and how well it does.',
    howread: 'Live numbers are from the last 30 days and update every 10 minutes. "Lab test" numbers were measured on fixed test sets never used in training. Times of models on the graphics card include waiting for their turn, since other apps share the card.',
    order: 'The order, from photo to book',
    origin: { trained: 'trained for Seferehov', 'fine-tuned': 'fine-tuned for Seferehov', 'ready-made': 'ready-made', rule: 'a rule in code', data: 'open sources' },
    off: 'off at the moment',
    base: 'Model', weights: 'Weights', runs: 'Runs on', since: 'Since',
    live: 'Last 30 days', calls: (n) => `${n.toLocaleString('en')} calls`, median: 'median', p90: '90% within', s: 's',
    nocalls: 'No live numbers for this step yet.',
    lab: 'Lab test',
    settled: (n, of) => `settled ${n} of ${of} spines by itself (${pct(n, of)})`,
    shadow: (n, of) => `the big model read the same book in ${n} of ${of} double checks (${pct(n, of)})`,
    auto: (n, of, t) => `${n} of ${of} books found were approved by themselves (${pct(n, of)})${t ? `, at a score of ${t} or more` : ''}`,
    src: { local_ol: 'Open Library, local copy', nli: 'National Library of Israel', googlebooks: 'Google Books', openlibrary: 'Open Library online', cache: 'local cache' },
    hits: (h, c) => `found ${pct(h, c)}`,
    code: 'Source code', hf: 'on Hugging&nbsp;Face',
    outside: 'Outside link: the creator\'s blog (amiheines.com)',
    outsideAll: 'Outside links: from Seferehov to the creator\'s blog (amiheines.com)',
    more: 'More: <a href="/en">an English page for developers</a> · <a href="https://github.com/amih/seferehov">the code on GitHub</a> · <a href="https://huggingface.co/datasets/amih/seferehov-spines" rel="noopener" target="_blank">the spines dataset ↗</a>',
  },
};
function pct(n, of) { return of ? `${Math.round((100 * n) / of)}%` : '-'; }
const fmtS = (s, L) => (s == null ? '' : `${s < 1 ? Number(s).toFixed(2) : s < 10 ? Number(s).toFixed(1) : Math.round(s)} ${L.s}`);

const outLink = (slug, lng) => {
  const p = postLink(slug, lng);
  return `<a href="${esc(p.url)}" rel="noopener" target="_blank" hreflang="${p.lang}" lang="${p.lang}" dir="auto">${esc(p.title)} ↗</a>`;
};

function liveHtml(m, st, L) {
  if (m.id === 'catalogues') {
    if (!st?.sources?.length) return `<p class="small muted">${L.nocalls}</p>`;
    return `<p class="small"><strong>${L.live}:</strong></p><ul class="small">${st.sources.map((r) =>
      `<li>${esc(L.src[r.source] ?? r.source)}: ${L.calls(r.calls)}, ${L.hits(r.hits, r.calls)}, ${L.median} ${fmtS(r.p50, L)}, ${L.p90} ${fmtS(r.p90, L)}</li>`).join('')}</ul>`;
  }
  if (!st?.calls) return `<p class="small muted">${L.nocalls}</p>`;
  const parts = [L.calls(st.calls)];
  if (st.p50 != null) parts.push(`${L.median} ${fmtS(st.p50, L)}`, `${L.p90} ${fmtS(st.p90, L)}`);
  const qs = [st.quality, st.quality2].filter(Boolean).map((x) => (x.kind === 'auto' ? L.auto(x.n, x.of, st.threshold) : L[x.kind](x.n, x.of)));
  return `<p class="small"><strong>${L.live}:</strong> ${parts.join(' · ')}${qs.length ? `<br>${qs.join('<br>')}` : ''}</p>`;
}

export function modelsHtml(stats, lng, { commit = 'master', now = Date.now() } = {}) {
  const L = TX[lng] ?? TX.en;
  const cards = MODELS.map((m) => {
    const on = m.enabled();
    const facts = [
      m.base && `<dt>${L.base}</dt><dd><bdi>${esc(m.base)}</bdi></dd>`,
      m.weights && `<dt>${L.weights}</dt><dd>${esc(m.weights[lng] ?? m.weights.en)}</dd>`,
      m.runs && `<dt>${L.runs}</dt><dd>${esc(m.runs[lng] ?? m.runs.en)}</dd>`,
      m.arrived && `<dt>${L.since}</dt><dd>${esc(m.arrived[lng] ?? m.arrived.en)}</dd>`,
    ].filter(Boolean).join('');
    const links = [`<a href="${REPO}/blob/${esc(commit)}/${esc(m.source)}" rel="noopener" target="_blank">${L.code}: <span dir="ltr">${esc(m.source)}</span> ↗</a>`];
    if (m.hf) links.push(`<a href="${esc(m.hf)}" rel="noopener" target="_blank">${L.hf} ↗</a>`);
    const posts = m.posts.filter((p) => postLive(p, now));
    return `<section class="model-card" id="m-${m.id}">
  <h2>${esc(m.name[lng] ?? m.name.en)}</h2>
  <p><span class="model-badge model-${m.origin}">${L.origin[m.origin]}</span>${on ? '' : ` <span class="model-badge model-off">${L.off}</span>`}</p>
  <p>${esc(m.text[lng] ?? m.text.en)}</p>
  ${facts ? `<dl class="model-facts small">${facts}</dl>` : ''}
  ${liveHtml(m, stats?.[m.id], L)}
  ${m.lab ? `<p class="small"><strong>${L.lab}:</strong> ${esc(m.lab[lng] ?? m.lab.en)}</p>` : ''}
  <p class="small">${links.join(' · ')}</p>
  ${posts.length ? `<div class="outside-links small"><p>${L.outside}</p><ul>${posts.map((p) => `<li>${outLink(p, lng)}</li>`).join('')}</ul></div>` : ''}
</section>`;
  }).join('\n');
  const all = Object.keys(POSTS).filter((p) => postLive(p, now)).sort((a, b) => POSTS[b].date.localeCompare(POSTS[a].date));
  return `<h1>${L.title}</h1>
<p>${L.lead}</p>
<p class="small muted">${L.howread}</p>
<h2>${L.order}</h2>
<ol class="model-order">${MODELS.map((m) => `<li><a href="#m-${m.id}">${esc(m.name[lng] ?? m.name.en)}</a></li>`).join('')}</ol>
${cards}
<div class="outside-links"><h2>${L.outsideAll}</h2><ul>${all.map((p) => `<li>${outLink(p, lng)}</li>`).join('')}</ul></div>
<p class="small">${L.more}</p>`;
}

export const modelsTitle = (lng) => (TX[lng] ?? TX.en).title;
export const modelsDesc = (lng) => (TX[lng] ?? TX.en).desc;

// The same numbers for researchers, as JSON (totals only).
export default async function modelsRoutes(app) {
  app.get('/api/models', async (req, reply) => {
    const stats = await cachedStats();
    reply.header('Cache-Control', 'public, max-age=600');
    return {
      days: DAYS, commit: deployedCommit(),
      models: MODELS.map((m) => ({ id: m.id, origin: m.origin, name: m.name.en, base: m.base, weights: m.weights?.en ?? null, runs: m.runs?.en ?? null,
        enabled: m.enabled(), source: m.source, hugging_face: m.hf, live: stats[m.id] ?? null })),
    };
  });
}
