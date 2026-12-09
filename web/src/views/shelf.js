// The shelf: a shelf photo, its books pulled out one by one (shelfplay.js).
//   /l/:code/shelf   a street library's shelf photos   (?frame=<id> a photo, ?book=<id> start at that book)
//   /books/shelf     my own shelves at home (private)  (same parameters; no ?frame: choose a photo first)
import { api } from '../api.js';
import { esc, timeAgo, toast, thanks, getPosition } from '../ui.js';
import { t } from '../i18n.js';
import { shelfPlay } from '../shelfplay.js';
import { bookShots } from '../shots.js';
import { navigate } from '../nav.js';

const NEAR_M = 300; // close enough to photograph a book on its shelf (as on the book's page)
const distanceM = (a, b) => {
  const R = 6371000, rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad), y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * R;
};
const paramsOf = (query) => {
  const p = new URLSearchParams();
  for (const k of ['frame', 'book']) if (query?.get(k)) p.set(k, query.get(k));
  return p.size ? `?${p}` : '';
};

// The photos to choose from: a strip over the shelf, or a grid when none is chosen yet.
const framesHtml = (frames, on, grid = false) => `<div class="sp-frames${grid ? ' grid' : ''}">${frames.map((f) => `
  <button type="button" data-frame="${f.id}" class="${f.id === on ? 'on' : ''}" aria-label="${esc(t('shelf.photo_n', { n: f.n }))}">
    <img src="${esc(f.photo)}" alt="" loading="lazy"><span>${t('shelf.photo_n', { n: f.n })}${grid && f.at ? ` · ${esc(timeAgo(f.at))}` : ''}</span></button>`).join('')}</div>`;

// The page: heading, the photos to choose from, the shelf itself, the camera for a missing cover.
function renderShelf(root, { data, back, title, framePath, onAddCover, bookHref, empty }) {
  const { spines = [], frames = [] } = data;
  const chooser = frames.length > 1;
  root.innerHTML = `
  <section class="page shelf-page">
    <p>${back}</p>
    <h1>${title}</h1>
    ${spines.length ? `
      ${chooser ? `<h2 class="sp-choose">${t('shelf.choose', { n: frames.length })}</h2>${framesHtml(frames, data.id)}` : ''}
      <p class="muted small">${t('shelf.lead')}${data.at ? ` · ${t('shelf.when', { when: timeAgo(data.at) })}` : ''}</p>
      <div id="sp"></div>
      <div class="shots" id="shots" hidden></div>`
    : frames.length ? `<p class="muted">${t('shelf.choose_lead')}</p>${framesHtml(frames, null, true)}` : empty}
  </section>`;
  root.querySelector('.sp-frames')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-frame]');
    if (b && Number(b.dataset.frame) !== data.id) navigate(framePath(b.dataset.frame), { replace: !!data.id });
  });
  if (!spines.length) return () => {};
  const play = shelfPlay(root.querySelector('#sp'), { photo: data.photo, spines, start: data.start ?? 0, mode: 'shelf', onAddCover, bookHref });
  return () => play.destroy();
}

export default async function shelfView(root, [code], query) {
  root.innerHTML = `<section class="page"><p class="muted">${t('loading')}</p></section>`;
  let data;
  try { data = await api(`/api/locations/${code}/shelf${paramsOf(query)}`); } catch (e) {
    root.innerHTML = `<section class="page"><h1>${t('loc.notfound')}</h1><p>${t(e.status === 404 ? 'loc.notfound_404' : 'offline')}</p><p><a href="/">${t('back.map')}</a></p></section>`;
    return;
  }
  const l = data.location;
  const name = l.name || t('free_library');
  let shots = null;
  // No front cover yet: whoever stands at the library can photograph it now.
  const onAddCover = async (sp) => {
    const p = await getPosition({ timeout: 8000 }).catch(() => null);
    if (!p || distanceM(p, l) > NEAR_M) { toast(t('shelf.add_near')); return; }
    shots?.stop();
    shots = bookShots({
      on: root, panel: root.querySelector('#shots'),
      target: () => ({ url: `/api/locations/${code}/books/${sp.book_id}/photos`, fields: { lat: p.lat, lon: p.lon }, label: 'photo' }),
      sent: (r) => { if (r?.sighting) thanks(t(r.sighting.status === 'approved' ? 'shots.thanks' : 'loc.thanks_review'), { points: r.sighting.points }); return ''; },
    });
    shots.start({ only: 'front' });
  };
  const done = renderShelf(root, {
    data, title: t('shelf.title', { name: esc(name) }),
    back: `<a href="/l/${esc(l.code)}">${t('back.to', { name: esc(name) })}</a>`,
    framePath: (id) => `/l/${l.code}/shelf?frame=${id}`,
    onAddCover, bookHref: (s) => `/l/${l.code}/b/${s.book_id}`,
    empty: `<p class="note">${t('shelf.empty')}</p><p><a class="btn primary" href="/l/${esc(l.code)}/add">📷 ${t('ls.photo')}</a></p>`,
  });
  return () => { done(); shots?.stop(); };
}

// My shelves at home: every home shelf photo of mine; choose one, then swipe through its books.
export async function homeShelfView(root, _params, query) {
  root.innerHTML = `<section class="page"><p class="muted">${t('loading')}</p></section>`;
  let data;
  try { data = await api(`/api/my-books/shelf${paramsOf(query)}`); } catch (e) {
    if (e.status === 401) return navigate('/login', { replace: true });
    root.innerHTML = `<section class="page"><p>${t('offline')}</p></section>`;
    return;
  }
  let shots = null;
  // At home there is no distance rule: the reader photographs their own book.
  const onAddCover = (sp) => {
    shots?.stop();
    shots = bookShots({
      on: root, panel: root.querySelector('#shots'),
      target: () => ({ url: `/api/my-books/${sp.my_book_id}/photos`, fields: {}, label: 'photo' }),
      sent: () => { toast(t('shelf.cover_saved')); return ''; },
    });
    shots.start({ only: 'front' });
  };
  const done = renderShelf(root, {
    data, title: t('shelf.home_title'),
    back: `<a href="/books">${t('shelf.back_books')}</a>`,
    framePath: (id) => `/books/shelf?frame=${id}`,
    onAddCover, bookHref: (s) => `/books/${s.my_book_id}`,
    empty: `<p class="note">${t('shelf.home_empty')}</p><p><a class="btn primary" href="/books/add">📷 ${t('shelf.home_photo')}</a></p>`,
  });
  return () => { done(); shots?.stop(); };
}
