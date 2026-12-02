import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import 'leaflet.markercluster/dist/MarkerCluster.Default.css';
import { api, getMe } from '../api.js';
import { esc, getPosition, toast, watchBest } from '../ui.js';
import { t, lang } from '../i18n.js';
import { navigate, onSteps, pushStep, replaceStep, currentStep } from '../nav.js';
import { captureShots, captureFiles, askMotion } from '../capture.js';
import { createSheet } from '../sheet.js';
import { watchDialog } from '../watch.js';
import { mountSearchBox, searchApi, resultsHtml } from './mapsearch.js';
import { loadLibrary, librarySummaryHtml, wireSummary } from './libsheet.js';
import locationView from './location.js';
import { syncFrameButtons } from '../frame.js';
import { installOfferHtml, wireInstallOffer } from '../install.js';

const VIEW_KEY = 'seferehov:mapView';
export const COMIC_KEY = 'seferehov:comicSeen'; // set when the comic was opened
const ISRAEL = [[29.45, 34.25], [33.34, 35.9]]; // first-visit view
const NEW_LIBRARY_M = 50; // nothing known closer than this: "a new library here"
const LONG_PRESS_MS = 600;
const OWN_MOVE_MS = 2500; // a move the app made itself (not the reader) ends within this

// Green = added in the app or has books reported; pale = imported from OpenStreetMap, nothing known yet.
// hit: holds books of the search (n of them), faded others stay behind it.
const isLive = (l) => l.source !== 'osm' || l.books > 0;
const pin = (books, kind) => L.divIcon({
  className: '',
  html: kind === 'hit' ? `<div class="pin hit"><span>📚</span></div><b class="pin-badge">${esc(books)}</b>`
    : `<div class="pin ${kind}"><span>${books || '📚'}</span></div>`,
  ...(kind === 'osm'
    ? { iconSize: [26, 32], iconAnchor: [13, 30] }
    : { iconSize: [34, 42], iconAnchor: [17, 40] }),
});

const bubble = (n) => {
  const size = Math.round(Math.min(28 + 8 * Math.log10(n), 56));
  return L.divIcon({
    className: '',
    html: `<div class="bubble" style="width:${size}px;height:${size}px">${n >= 10000 ? `${Math.round(n / 1000)}k` : n}</div>`,
    iconSize: [size, size],
  });
};

// Opening the app (a fresh load, or back to it after a while) moves the map to where the reader
// is (Ami, 24 Nov), not to where the map was left. Coming back to the map from a library inside
// the app keeps the view.
const RECENTRE_AFTER_MS = 30_000; // back in the app after this long = opening it (Android resumes a recent app)
let centredThisLoad = false;

function savedView() {
  try { return JSON.parse(localStorage.getItem(VIEW_KEY)) || null; } catch { return null; }
}

// The map's address for a search: /?q=<words>&in=<w,s,e,n> (in: "search this area").
const searchUrl = (q, box) => {
  const p = new URLSearchParams();
  if (q) p.set('q', q);
  if (box) p.set('in', box.map((n) => n.toFixed(5)).join(','));
  return `/?${p}`;
};
const parseBox = (s) => {
  const n = String(s ?? '').split(',').map(Number);
  return n.length === 4 && n.every(Number.isFinite) ? n : null;
};
const sameBox = (a, b) => String(a ?? '') === String(b ?? '');

// The home screen: the map, the search box over it and the sheet under it (docs/UX_REDESIGN_PLAN.md,
// stage 1). What the sheet shows is a step in the phone's history (nav.js onSteps), so Back goes
// down one step at a time: the full library → the library at half height → the search results →
// the map. A step: { v: 'home' | 'results' | 'lib', h: 'half' | 'full', q, box, code }.
export default function mapView(root, _, query) {
  root.innerHTML = `
    <div id="map"></div>
    <button class="ms-area" hidden>🔍 ${t('ms.area')}</button>
    <button class="fab-frame" type="button"></button>
    <button class="fab-locate" title="${t('map.locate')}" aria-label="${t('map.locate')}">◎</button>
    <div class="fab-row"><button class="fab-cam" aria-label="${esc(t('map.camera'))}">📸 ${t('map.camera')}</button></div>
    <div class="cam-sheet" hidden><button class="sheet-x" aria-label="${esc(t('menu.close'))}">✕</button>
      <div class="shots" id="capture-panel" hidden></div>
      <input type="file" accept="image/*" multiple hidden id="cam-files"></div>`;
  // /?at=lat,lon,zoom — links from the place pages
  const at = (query?.get('at') ?? '').split(',').map(Number);
  const linked = at.length === 3 && at.every(Number.isFinite);
  const firstBox = parseBox(query?.get('in'));
  const start = linked ? { lat: at[0], lon: at[1], zoom: at[2] } : savedView();
  const mapEl = root.querySelector('#map');
  const map = L.map(mapEl, { zoomControl: false, maxZoom: 19 });
  if (firstBox) map.fitBounds([[firstBox[1], firstBox[0]], [firstBox[3], firstBox[2]]]);
  else if (start) map.setView([start.lat, start.lon], start.zoom);
  else map.fitBounds(ISRAEL);
  let removed = false;
  import('../basemap.js').then((m) => m.basemap()).then((layer) => { if (!removed) layer.addTo(map); });
  const cluster = L.markerClusterGroup({
    showCoverageOnHover: false,
    maxClusterRadius: 50,
    iconCreateFunction: (c) => {
      const n = c.getChildCount();
      const live = c.getAllChildMarkers().some((m) => m.options.live);
      const size = n < 10 ? 'small' : n < 100 ? 'medium' : 'large';
      return L.divIcon({ html: `<div><span>${n}</span></div>`, className: `marker-cluster marker-cluster-${size}${live ? ' live' : ''}`, iconSize: L.point(40, 40) });
    },
  });
  map.addLayer(cluster);
  const bubbles = L.layerGroup().addTo(map);
  const hits = L.layerGroup().addTo(map); // the search's libraries, over the others
  const shown = new Map(); // code → marker
  let me = null;
  let mePos = null;
  let ownMoveUntil = 0;
  let search = null; // { q, box, data }: the search the map shows
  const areaBtn = root.querySelector('.ms-area');
  const ownMove = (ms = OWN_MOVE_MS) => { ownMoveUntil = Date.now() + ms; };

  const sheet = createSheet({
    parent: root, label: t('sheet.label'), onAsk: askHeight,
    onHeight: (h) => root.classList.toggle('sheet-full', h === 'full'),
  });
  let box = null;
  mountSearchBox(root, {
    position: () => mePos ?? { lat: map.getCenter().lat, lon: map.getCenter().lng },
    onSubmit: (q) => commit(q),
    onPick: pick,
    onClear: () => { if (currentStep()) history.back(); },
  }).then((b) => {
    if (removed) return;
    box = b;
    box.set(search?.q ?? '');
  });

  // The area asked for is widened to a grid of half map tiles at this zoom (and the width to
  // 200 px steps), so that small moves ask for nothing new and many phones ask for the same
  // areas, which the server and the network can then answer from their copies.
  let lastAsked = null;
  async function load() {
    const b = map.getBounds();
    const zoom = map.getZoom();
    const step = 360 / 2 ** Math.floor(zoom) / 2;
    const snap = (n, round, lim) => Math.min(Math.max(round(n / step) * step, -lim), lim).toFixed(5);
    const bbox = [snap(b.getWest(), Math.floor, 180), snap(b.getSouth(), Math.floor, 90), snap(b.getEast(), Math.ceil, 180), snap(b.getNorth(), Math.ceil, 90)].join(',');
    const px = Math.max(200, Math.round(map.getSize().x / 200) * 200);
    const ask = `/api/locations?bbox=${bbox}&zoom=${Math.floor(zoom)}&px=${px}`;
    if (ask === lastAsked) { homeTitle(); return; }
    lastAsked = ask;
    try {
      const { locations, clusters } = await api(ask);
      if (zoom !== map.getZoom()) return; // a newer load is coming
      bubbles.clearLayers();
      if (clusters) {
        map.removeLayer(cluster);
        for (const c of clusters) {
          if (c.n === 1) { bubbles.addLayer(L.marker([c.lat, c.lon], { icon: pin(0, 'osm') }).on('click', () => { ownMove(); map.setView([c.lat, c.lon], 15); })); continue; }
          bubbles.addLayer(L.marker([c.lat, c.lon], { icon: bubble(c.n) }).on('click', () => { ownMove(); map.setView([c.lat, c.lon], Math.min(zoom + 3, 16)); }));
        }
        homeTitle();
        return;
      }
      map.addLayer(cluster);
      for (const l of locations) {
        if (shown.has(l.code)) continue;
        const kind = l.status === 'pending' ? 'pending' : isLive(l) ? 'live' : 'osm';
        const name = l.name || t('free_library');
        // One tap opens the library in the sheet (until 1 Dec 2026 a popup needed a second tap).
        const m = L.marker([l.lat, l.lon], { icon: pin(l.books, kind), live: kind !== 'osm', zIndexOffset: kind === 'osm' ? 0 : 1000, title: name, alt: name })
          .on('click', () => openLibrary(l.code));
        m.options.code = l.code;
        cluster.addLayer(m);
        shown.set(l.code, m);
      }
      homeTitle();
      newHere();
    } catch { lastAsked = null; /* offline: keep what is shown */ }
  }

  let timer;
  map.on('moveend', () => {
    const c = map.getCenter();
    try { localStorage.setItem(VIEW_KEY, JSON.stringify({ lat: c.lat, lon: c.lng, zoom: map.getZoom() })); } catch {}
    clearTimeout(timer);
    timer = setTimeout(load, 250);
    // The reader moved the map while a search is shown: offer to search where they are looking.
    if (Date.now() > ownMoveUntil && search) areaBtn.hidden = false;
  });
  load();

  // ---- the search
  const viewBox = () => { const b = map.getBounds(); return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]; };
  const where = () => mePos ?? { lat: map.getCenter().lat, lon: map.getCenter().lng };

  function highlight() {
    hits.clearLayers();
    mapEl.classList.toggle('searching', !!search);
    if (!search) return;
    const seen = new Set();
    const add = (code, name, lat, lon, n) => {
      if (seen.has(code) || lat == null) return;
      seen.add(code);
      hits.addLayer(L.marker([lat, lon], { icon: pin(n, 'hit'), zIndexOffset: 5000, title: name || t('free_library'), alt: name || t('free_library') })
        .on('click', () => openLibrary(code)));
    };
    for (const p of search.data.pins) add(p.code, p.name, p.lat, p.lon, p.n);
    for (const l of search.data.libraries) add(l.code, l.name, l.lat, l.lon, '✓');
  }
  async function ensureSearch(q, area) {
    if (search && search.q === q && sameBox(search.box, area)) return;
    let data;
    try { data = await searchApi({ q, pos: where(), box: area }); } catch (e) {
      toast(e.message);
      data = { books: [], libraries: [], places: [], pins: [] };
    }
    search = { q, box: area, data };
    areaBtn.hidden = true;
    highlight();
  }
  function clearSearch() {
    search = null;
    areaBtn.hidden = true;
    box?.set('');
    highlight();
  }
  // Enter in the box: every result in the sheet; nothing typed: the books in this area.
  async function commit(q, area = null) {
    if (q && q.length < 2) return;
    if (!q && !area) area = viewBox();
    const step = { v: 'results', q, box: area, h: 'half' };
    if (currentStep()?.v === 'results') replaceStep(step, searchUrl(q, area)); else pushStep(step, searchUrl(q, area));
    await show(step);
    if (!area) fitResults();
  }
  areaBtn.onclick = () => commit(search?.q ?? '', viewBox());
  // The map shows the nearest few results, above the half sheet.
  function fitResults() {
    const points = [...search.data.pins, ...search.data.libraries].filter((p) => p.lat != null).map((p) => L.latLng(p.lat, p.lon));
    if (!points.length) return;
    const c = L.latLng(where().lat, where().lon);
    const near = points.sort((a, b) => c.distanceTo(a) - c.distanceTo(b)).slice(0, 5);
    ownMove();
    map.fitBounds(L.latLngBounds(near), { paddingTopLeft: [40, 90], paddingBottomRight: [40, sheet.px('half') + 30], maxZoom: 16 });
  }
  // A suggestion: a book shows every library that has it; a library opens; a town is gone to.
  function pick(kind, item) {
    if (kind === 'book') { box?.set(item.title); commit(item.title); return; }
    if (kind === 'library') { openLibrary(item.code, { at: [item.lat, item.lon] }); return; }
    ownMove(3500);
    map.flyTo([item.lat, item.lon], 14);
    box?.set('');
  }

  // ---- what the sheet shows: one function for every step (also when Back or Forward lands on one)
  let shows = 0;
  let pageCleanup = null;
  async function show(step) {
    const n = ++shows;
    pageCleanup?.();
    pageCleanup = null;
    if (!step) { clearSearch(); home(); sheet.set('peek'); return; }
    if (step.q || step.box) await ensureSearch(step.q ?? '', step.box ?? null);
    else if (step.v !== 'lib') clearSearch();
    if (n !== shows || removed) return;
    box?.set(search?.q ?? '');
    if (step.v === 'results') results(step);
    else if (step.v === 'lib') await library(step, n);
    else { home(); sheet.set(step.h ?? 'half'); }
  }
  const offSteps = onSteps(show);

  function results(step) {
    sheet.content(resultsHtml(search.data, { q: search.q, area: !!search.box }), { closable: true });
    sheet.set(step.h ?? 'half');
  }
  sheet.body.addEventListener('click', (e) => {
    const b = e.target.closest('.ms-row, [data-watch-words], .sheet-up');
    if (!b || !search && !b.matches('.sheet-up')) return;
    if (b.matches('.sheet-up')) { askHeight('full', sheet.height); return; }
    if (b.dataset.watchWords !== undefined) { watchDialog({ kind: 'words', query: search.q, pos: where(), km: 5 }); return; }
    if (b.dataset.book) {
      const book = search.data.books[Number(b.dataset.book)];
      const near = book.places.find((p) => p.present) ?? book.places[0];
      openLibrary(near.code, { at: [near.lat, near.lon] });
    } else if (b.dataset.lib) {
      const l = search.data.libraries.find((x) => x.code === b.dataset.lib);
      openLibrary(l.code, { at: [l.lat, l.lon] });
    } else {
      const p = search.data.places[Number(b.dataset.place)];
      ownMove(3500);
      map.flyTo([p.lat, p.lon], 14);
      history.back(); // the results close; the town is on the map
    }
  });

  // ---- a library: one tap on its pin
  function openLibrary(code, { at: point = null, newHere: add = null } = {}) {
    const step = { v: 'lib', code, h: 'half', ...(search ? { q: search.q, box: search.box } : {}), ...(add ? { add } : {}) };
    const top = currentStep();
    if (top?.v === 'lib' && top.h === 'half') replaceStep(step); else pushStep(step);
    const m = shown.get(code);
    const ll = point ?? (m && [m.getLatLng().lat, m.getLatLng().lng]);
    if (ll) above(ll);
    show(step);
  }
  // Moves the map so the point is in the middle of what the half sheet leaves of it.
  function above([lat, lon]) {
    const z = Math.max(map.getZoom(), 15);
    ownMove();
    map.setView(map.unproject(map.project([lat, lon], z).add([0, sheet.px('half') / 2]), z), z);
  }
  async function library(step, n) {
    sheet.content(`<p class="muted">${t('loading')}</p>`, { closable: true });
    sheet.set(step.h);
    let data;
    try { data = await loadLibrary(step.code); } catch (e) {
      if (n !== shows) return;
      if (e.body?.error === 'merged') { replaceStep({ ...step, code: e.body.code }); show(currentStep()); return; }
      sheet.content(`<p>${t(e.status === 404 ? 'loc.notfound_404' : 'offline')}</p>`, { closable: true });
      return;
    }
    if (n !== shows || removed) return;
    if (step.h === 'full') {
      const page = document.createElement('div');
      sheet.content(page, { closable: true });
      pageCleanup = (await locationView(page, [step.code], null, data)) || null;
      return;
    }
    const found = search ? search.data.books.filter((b) => b.places.some((p) => p.code === step.code && p.present)).map((b) => b.title).slice(0, 5) : [];
    sheet.content(librarySummaryHtml(data, { found, newHere: step.add }), { closable: true });
    wireSummary(sheet.body);
  }

  // A drag, the handle or a key asks for a height: lowering is one step back; raising a library to
  // full height is a step of its own, at its address (/l/<code>); the rest only change the step.
  function askHeight(to) {
    const step = currentStep();
    if (to === 'peek') { if (step) history.back(); else sheet.set('peek'); return; }
    if (!step) { pushStep({ v: 'home', h: to }); show(currentStep()); return; }
    if (step.v === 'lib') {
      if (to === 'full' && step.h !== 'full') { pushStep({ ...step, h: 'full' }, `/l/${step.code}`); show(currentStep()); }
      else if (to === 'half' && step.h === 'full') history.back();
      else sheet.set(step.h);
      return;
    }
    replaceStep({ ...step, h: to });
    sheet.set(to);
  }

  // ---- the sheet with nothing chosen: how many libraries are in view, the comic for newcomers,
  // "a new library here" when none is near the reader, towns.
  function home() {
    let seen = true;
    try { seen = !!localStorage.getItem(COMIC_KEY); } catch {}
    sheet.content(`<h2 class="sheet-title" id="home-title">${t('home.title')}</h2>
      <ul class="home-list">
        ${installOfferHtml()}
        ${seen ? '' : `<li><a href="/comic">📖 ${t('comic.hint')} <b>${t('comic.hint_go')}</b></a></li>`}
        <li id="new-here" hidden><a href="/add">➕ ${t('ls.new_here')}</a></li>
        <li class="muted small">💡 ${t('home.long_press')}</li>
        <li><a href="/places">🌍 ${t('menu.places')}</a></li>
        <li><a href="/about">ℹ️ ${t('menu.about')}</a></li>
      </ul>`);
    wireInstallOffer(sheet.body);
    homeTitle();
    newHere();
  }
  // Chrome's install event can come after the sheet was drawn.
  const onInstallReady = () => {
    if (!root.isConnected) { document.removeEventListener('seferehov:install-ready', onInstallReady); return; }
    const list = sheet.body.querySelector('#home-title') && sheet.body.querySelector('.home-list');
    if (!list || list.querySelector('.install-offer')) return;
    list.insertAdjacentHTML('afterbegin', installOfferHtml());
    wireInstallOffer(sheet.body);
  };
  document.addEventListener('seferehov:install-ready', onInstallReady);
  function homeTitle() {
    const el = sheet.body.querySelector('#home-title');
    if (!el) return;
    const b = map.getBounds();
    const n = [...shown.values()].filter((m) => b.contains(m.getLatLng())).length;
    el.textContent = map.getZoom() >= 10 ? t('home.in_view', { n }) : t('home.title');
  }
  const nearestTo = (ll) => {
    let best = null;
    for (const [code, m] of shown) {
      const d = ll.distanceTo(m.getLatLng());
      if (!best || d < best.m) best = { code, m: d };
    }
    return best;
  };
  const addAt = (lat, lon) => `/add?at=${lat.toFixed(6)},${lon.toFixed(6)}`;
  function newHere() {
    const li = sheet.body.querySelector('#new-here');
    if (!li || !mePos || map.getZoom() < 14) return;
    const near = nearestTo(L.latLng(mePos.lat, mePos.lon));
    li.hidden = !!near && near.m <= NEW_LIBRARY_M;
    li.querySelector('a').href = addAt(mePos.lat, mePos.lon);
  }

  // ---- a long press on the map: a new library there (or the one already there, with the choice)
  let press = null;
  let lastLong = 0;
  const cancelPress = () => { if (press) { clearTimeout(press.timer); press = null; } };
  mapEl.addEventListener('pointerdown', (e) => {
    cancelPress();
    if ((e.pointerType === 'mouse' && e.button !== 0) || e.target.closest('.leaflet-marker-icon, .leaflet-control')) return;
    const ll = map.mouseEventToLatLng(e);
    press = { x: e.clientX, y: e.clientY, timer: setTimeout(() => { press = null; longPress(ll); }, LONG_PRESS_MS) };
  });
  mapEl.addEventListener('pointermove', (e) => { if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) cancelPress(); });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) mapEl.addEventListener(ev, cancelPress);
  map.on('zoomstart', cancelPress);
  map.on('contextmenu', (e) => longPress(e.latlng)); // a right click, and Android's own long press
  function longPress(ll) {
    if (Date.now() - lastLong < 1000) return;
    lastLong = Date.now();
    navigator.vibrate?.(30);
    const add = addAt(ll.lat, ll.lng);
    const near = nearestTo(ll);
    if (near && near.m <= NEW_LIBRARY_M) openLibrary(near.code, { newHere: add });
    else navigate(add);
  }

  // ---- where the reader is
  // fly: animate there at street level (the button); centre: jump there (opening the app).
  // Opening the app: a quick rough fix (Wi-Fi / cell, a recent one accepted) centres the map at once, then GPS
  // refines the dot, and the view too unless the reader moved the map meanwhile. A failure on opening is silent on
  // screen but reported to the server log (26 Nov 2026: Ami saw the map not move on opening; no evidence why).
  const showMe = (p) => {
    mePos = { lat: p.lat, lon: p.lon };
    if (me) me.setLatLng([p.lat, p.lon]);
    else me = L.circleMarker([p.lat, p.lon], { radius: 8, color: '#fff', weight: 3, fillColor: '#2a7de1', fillOpacity: 1 }).addTo(map);
    newHere();
  };
  async function locate(fly = true, centre = false) {
    if (fly) {
      try {
        const p = await getPosition();
        if (!root.isConnected) return;
        showMe(p);
        ownMove(3500);
        map.flyTo([p.lat, p.lon], Math.max(map.getZoom(), 16)); // street level, like Google Maps
        if (p.accuracy > 25) map.once('moveend', () => locate(false, true)); // then follow better GPS fixes
      } catch (e) { toast(e.message); }
      return;
    }
    let moved = false;
    const onMove = () => { moved = true; };
    const rough = await getPosition({ precise: false, timeout: 5000, maxAge: 2 * 60_000 }).catch((e) => e);
    if (!root.isConnected) return;
    if (!(rough instanceof Error)) {
      showMe(rough);
      if (centre) { ownMove(); map.setView([rough.lat, rough.lon], Math.max(map.getZoom(), 15)); }
    }
    if (rough instanceof Error && rough.code === 1) return report('denied', rough.code);
    map.once('dragstart zoomstart', onMove);
    // Better and better fixes for up to a minute (a cold GPS needs 20-60 s); the map follows each one
    // until the reader moves it.
    watching?.stop();
    watching = watchBest({ onFix: (p) => {
      if (!root.isConnected) return watching?.stop();
      showMe(p);
      if (centre && !moved) { ownMove(); map.setView([p.lat, p.lon], map.getZoom()); }
    } });
    const fine = await watching.done.catch((e) => e);
    map.off('dragstart zoomstart', onMove);
    if (!root.isConnected) return;
    if ((fine instanceof Error || !fine) && rough instanceof Error) report('failed', `${rough.code}/${fine?.code ?? '-'}`);
  }
  let watching = null;
  async function report(what, code) {
    const state = await navigator.permissions?.query({ name: 'geolocation' }).then((p) => p.state).catch(() => '?');
    navigator.sendBeacon?.('/api/client-error', new Blob([JSON.stringify({ message: `map open: location ${what} (code ${code}, permission ${state})`,
      where: 'map.locate', path: location.pathname, version: __APP_VERSION__ })], { type: 'application/json' }));
  }
  root.querySelector('.fab-locate').onclick = () => locate(true);
  syncFrameButtons();
  // Where the reader is: on opening the app the map moves there; coming back to the map from another screen of the
  // app moves only the blue dot. A link to a place or a search keeps its view.
  const firstQ = (query?.get('q') ?? '').trim();
  const step0 = currentStep();
  // As if the reader tapped ◎ (Ami, 26 Nov 2026): also when the phone would ask first (Android's "only this time"
  // permission asks again on the next opening). Only a refusal stops it.
  // Decided before any await: centredThisLoad is set right below, and reading it after the permission query
  // (as until 26 Nov 2026) always found it set, so with a saved view the map never moved on opening.
  const centreNow = !start || (!linked && !centredThisLoad && !firstQ && !firstBox && !step0);
  (async () => {
    const state = await navigator.permissions?.query({ name: 'geolocation' }).then((p) => p.state).catch(() => 'prompt');
    if (state === 'denied') return;
    locate(false, centreNow);
  })();
  centredThisLoad = true;
  let hiddenAt = 0;
  const onVisible = () => {
    if (!root.isConnected) return document.removeEventListener('visibilitychange', onVisible);
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (hiddenAt && Date.now() - hiddenAt > RECENTRE_AFTER_MS) locate(false, true);
  };
  document.addEventListener('visibilitychange', onVisible);

  // What the sheet shows on opening: the step of this history entry (back from a book to its
  // library), or a search link (/?q=…, /search?q=…): the map under it, the results one step up.
  if (step0) show(step0);
  else if (firstQ || firstBox) {
    history.replaceState({ ...history.state, trail: [...(history.state?.trail ?? ['/']).slice(0, -1), '/'] }, '', '/');
    commit(firstQ, firstBox);
  } else show(null);

  // One camera for everything (docs/ONE_CAMERA_PLAN.md): no question first. The phone's hints go
  // with the photos and the server guesses where they were taken; the reader checks it in the queue.
  const camSheet = root.querySelector('.cam-sheet');
  const request = () => ({ lang: lang() });
  const cam = captureShots({ panel: camSheet.querySelector('#capture-panel'), request, guess: true, screen: 'map' });
  root.querySelector('.fab-cam').onclick = async () => {
    askMotion(); // iPhone: the motion sensors are asked for within the tap (cam.start() comes after an await)
    if (!await getMe()) return navigate('/login?next=/');
    camSheet.hidden = false;
    if (!await cam.start()) camSheet.querySelector('#cam-files').click();
  };
  camSheet.querySelector('#cam-files').onchange = async (e) => {
    const pos = await getPosition({ timeout: 8000 }).catch(() => null);
    const n = await captureFiles(e.target.files, () => ({ lang: lang(), guess: '1', hints: JSON.stringify(pos ? { lat: pos.lat, lon: pos.lon, acc: Math.round(pos.accuracy) } : {}) }));
    e.target.value = '';
    if (n) toast(t('capture.sent_guess', { n }));
    camSheet.hidden = true;
  };
  camSheet.querySelector('.sheet-x').onclick = async () => { await cam.stop(); camSheet.hidden = true; };

  return () => {
    removed = true;
    offSteps();
    pageCleanup?.();
    sheet.destroy();
    document.removeEventListener('visibilitychange', onVisible);
    cam.stop(false);
    map.remove();
  };
}
