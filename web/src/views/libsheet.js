// A library in the map's sheet (stage 1 of docs/UX_REDESIGN_PLAN.md): one tap on its pin opens it
// at half height: its name, how many books, when its shelves were last photographed, the latest
// its photo (or its best shelf photo), and three buttons: 📷 photograph a shelf, 🧭 directions, ⋯
// (edit the details, the library is gone, print a sign). Raised to full height it is the whole
// library page (views/location.js) inside the sheet, at /l/<code> (views/map.js).
import { api } from '../api.js';
import { esc, timeAgo } from '../ui.js';
import { t, lang } from '../i18n.js';

// One copy per library while the map is open: half and full height use the same answer (library
// pages are counted against scrapers, server/src/guard.js).
const cache = new Map();
export function loadLibrary(code, { fresh = false } = {}) {
  if (fresh || !cache.has(code)) cache.set(code, api(`/api/locations/${code}`).catch((e) => { cache.delete(code); throw e; }));
  return cache.get(code);
}
export const forgetLibraries = () => cache.clear();

// found: the books of the current search that are on this library's shelf (titles).
export function librarySummaryHtml(data, { found = [], newHere = null } = {}) {
  const { location: l, books } = data;
  const nav = `https://www.google.com/maps/dir/?api=1&destination=${l.lat},${l.lon}`;
  const place = l.place ? (lang() === 'he' && l.place.name_he) || l.place.name : null;
  const photographed = data.last_photo_at ? t('ls.photographed', { when: timeAgo(data.last_photo_at) })
    : l.last_checked_at ? t('loc.checked', { when: timeAgo(l.last_checked_at) }) : t('ls.not_photographed');
  // The library's own photo; without one its best shelf photo; never a picture of one book (Ami, 9 Dec 2026).
  const pic = l.photo ? { src: l.photo.thumb ?? l.photo.url, alt: t('loc.photo_alt'), href: null }
    : l.shelf_photo ? { src: l.shelf_photo.photo, alt: t('ls.shelf_photo'), href: `/l/${l.code}/shelf?frame=${l.shelf_photo.id}` } : null;
  const strip = pic ? `<div class="ls-pic">${pic.href ? `<a href="${esc(pic.href)}" aria-label="${esc(t('shelf.see'))}">` : ''}<img class="ls-photo" src="${esc(pic.src)}" alt="${esc(pic.alt)}" loading="lazy">${pic.href ? '</a>' : ''}</div>` : '';
  return `<div class="ls" data-code="${esc(l.code)}">
    <h2 class="sheet-title" dir="auto">${esc(l.name || t('free_library'))}</h2>
    <p class="muted small">${[place, books.length ? t('map.books', { n: books.length }) : t('map.no_books'), photographed].filter(Boolean).map(esc).join(' · ')}</p>
    ${l.status === 'pending' ? `<p class="note small">${t('loc.pending')}</p>` : ''}
    ${l.status === 'removed' ? `<p class="note small">${t('loc.removed')}</p>` : ''}
    ${found.length ? `<p class="ls-found">🔍 ${esc(t('ls.found', { titles: found.join(', ') }))}</p>` : ''}
    <div class="ls-actions">
      <a class="btn primary" href="/l/${l.code}/add">📷 ${t('ls.photo')}</a>
      <a class="btn" href="${nav}" target="_blank" rel="noopener">🧭 ${t('ls.navigate')}</a>
      <button type="button" class="btn ls-more-btn" aria-haspopup="true" aria-expanded="false" aria-label="${esc(t('ls.more'))}">⋯</button>
    </div>
    <ul class="ls-more" hidden>
      <li><a href="/l/${l.code}/edit">✏️ ${t('loc.edit')}</a></li>
      <li><a href="/l/${l.code}/edit?removed=1">🚫 ${t('ls.gone')}</a></li>
      <li><a href="/api/locations/${l.code}/sign?lang=${lang()}" target="_blank">🖨️ ${t('ls.sign')}</a></li>
    </ul>
    ${strip}
    ${newHere ? `<p class="small"><a href="${esc(newHere)}">➕ ${t('ls.new_anyway')}</a></p>` : ''}
    <p><button type="button" class="btn sheet-up">⬆ ${t('ls.whole')}</button></p>
  </div>`;
}

// Wires the ⋯ button of a summary drawn in `root`.
export function wireSummary(root) {
  const btn = root.querySelector('.ls-more-btn');
  const more = root.querySelector('.ls-more');
  if (!btn) return;
  btn.onclick = () => {
    more.hidden = !more.hidden;
    btn.setAttribute('aria-expanded', String(!more.hidden));
    if (!more.hidden) more.querySelector('a').focus();
  };
}
