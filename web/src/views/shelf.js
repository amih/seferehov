// The shelf: a shelf photo, its books pulled out one by one (shelfplay.js).
//   /l/:code/shelf   a street library's shelf photos   (?frame=<id> a photo, ?book=<id> start at that book)
//   /books/shelf     my own shelves at home (private)  (same parameters; no ?frame: choose a photo first)
import { api, getMe } from '../api.js';
import { esc, timeAgo, toast, thanks, getPosition } from '../ui.js';
import { t } from '../i18n.js';
import { shelfPlay } from '../shelfplay.js';
import { bookShots } from '../shots.js';
import { navigate } from '../nav.js';
import { noteFlow } from '../shelfnote.js';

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
// noted: photo URL → how many notes I sent about it (a 💬 on the photo).
const framesHtml = (frames, on, grid = false, noted = new Map()) => `<div class="sp-frames${grid ? ' grid' : ''}">${frames.map((f) => `
  <button type="button" data-frame="${f.id}" class="${f.id === on ? 'on' : ''}" aria-label="${esc(t('shelf.photo_n', { n: f.n }))}">
    <img src="${esc(f.photo)}" alt="" loading="lazy"><span>${t('shelf.photo_n', { n: f.n })}${grid && f.at ? ` · ${esc(timeAgo(f.at))}` : ''}${noted.get(f.photo) ? ` · 💬 ${noted.get(f.photo)}` : ''}</span></button>`).join('')}</div>`;

// My notes about this photo, with the answer when there is one.
const myNotesHtml = (notes) => (notes.length ? `<details class="sp-mynotes"><summary>💬 ${t('snote.mine', { n: notes.length })}</summary><ul>${notes.map((n) => `
  <li><span class="muted small">${esc(timeAgo(n.created_at))} · ${t(n.status === 'done' ? 'snote.done' : 'snote.open')}</span>
    ${n.title ? `<b dir="auto">${esc(n.title)}</b>: ` : ''}${[...n.kinds.map((k) => t(`snote.k.${k}`)), n.pins.length ? `📍 ${n.pins.length}` : ''].filter(Boolean).map(esc).join(' · ')}
    ${n.text ? `<div dir="auto">${esc(n.text)}</div>` : ''}
    ${n.reply ? `<div class="note-reply" dir="auto"><b>${t('snote.reply')}:</b> ${esc(n.reply)}</div>` : ''}</li>`).join('')}</ul></details>` : '');

// The page: heading, the photos to choose from, the shelf itself, the camera for a missing cover.
function renderShelf(root, { data, back, title, framePath, onAddCover, bookHref, empty, open, notes = [], signedIn = false, next }) {
  const { spines = [], frames = [] } = data;
  const noted = new Map();
  for (const n of notes) noted.set(n.photo, (noted.get(n.photo) ?? 0) + 1);
  const chooser = frames.length > 1;
  root.innerHTML = `
  <section class="page shelf-page">
    <p>${back}</p>
    <h1>${title}</h1>
    ${spines.length ? `
      ${chooser ? `<h2 class="sp-choose">${t('shelf.choose', { n: frames.length })}</h2>${framesHtml(frames, data.id, false, noted)}` : ''}
      <p class="muted small">${t('shelf.lead')}${data.at ? ` · ${t('shelf.when', { when: timeAgo(data.at) })}` : ''}</p>
      <div id="sp"></div>
      <div id="mynotes">${myNotesHtml(notes.filter((n) => n.photo === data.photo))}</div>
      <div class="shots" id="shots" hidden></div>`
    : frames.length ? `<p class="muted">${t('shelf.choose_lead')}</p>${framesHtml(frames, null, true, noted)}` : empty}
  </section>`;
  root.querySelector('.sp-frames')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-frame]');
    if (b && Number(b.dataset.frame) !== data.id) navigate(framePath(b.dataset.frame), { replace: !!data.id });
  });
  if (!spines.length) return () => {};
  // A note on the photo or on one book: signed in only (the sign-in comes back here).
  const onNote = (spine) => {
    if (!signedIn) { toast(t('snote.login')); navigate(`/login?next=${encodeURIComponent(next)}`); return; }
    noteFlow({
      play, frame: data.id, spine,
      onSent: async () => {
        const mine = await api('/api/shelf-notes/mine').catch(() => null);
        if (mine) root.querySelector('#mynotes').innerHTML = myNotesHtml(mine.notes.filter((n) => n.photo === data.photo));
      },
    });
  };
  const play = shelfPlay(root.querySelector('#sp'), { photo: data.photo, spines, start: data.start ?? 0, mode: 'shelf', open, onAddCover, bookHref, onNote });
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
  const me = await getMe().catch(() => null);
  const notes = me ? (await api('/api/shelf-notes/mine').catch(() => ({ notes: [] }))).notes : [];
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
    open: !!query?.get('book'), notes, signedIn: !!me, next: `/l/${l.code}/shelf${paramsOf(query)}`,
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
    open: !!query?.get('book'), notes: (await api('/api/shelf-notes/mine').catch(() => ({ notes: [] }))).notes, signedIn: true, next: `/books/shelf${paramsOf(query)}`,
    empty: `<p class="note">${t('shelf.home_empty')}</p><p><a class="btn primary" href="/books/add">📷 ${t('shelf.home_photo')}</a></p>`,
  });
  return () => { done(); shots?.stop(); };
}
