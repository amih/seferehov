// /l/:code/shelf: the library's shelf photo, its books pulled out one by one (shelfplay.js).
// ?book=<id> starts at that book (on a photo it is in); ?frame=<id> shows another photo.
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

export default async function shelfView(root, [code], query) {
  root.innerHTML = `<section class="page"><p class="muted">${t('loading')}</p></section>`;
  const params = new URLSearchParams();
  if (query?.get('frame')) params.set('frame', query.get('frame'));
  if (query?.get('book')) params.set('book', query.get('book'));
  let data;
  try { data = await api(`/api/locations/${code}/shelf${params.size ? `?${params}` : ''}`); } catch (e) {
    root.innerHTML = `<section class="page"><h1>${t('loc.notfound')}</h1><p>${t(e.status === 404 ? 'loc.notfound_404' : 'offline')}</p><p><a href="/">${t('back.map')}</a></p></section>`;
    return;
  }
  const { location: l, spines = [], frames = [] } = data;
  const name = l.name || t('free_library');
  root.innerHTML = `
  <section class="page shelf-page">
    <p><a href="/l/${esc(l.code)}">${t('back.to', { name: esc(name) })}</a></p>
    <h1>${t('shelf.title', { name: esc(name) })}</h1>
    ${spines.length ? `<p class="muted small">${t('shelf.lead')}${data.at ? ` · ${t('shelf.when', { when: timeAgo(data.at) })}` : ''}</p>
      <div id="sp"></div>
      ${frames.length > 1 ? `<h2>${t('shelf.other_photo')}</h2><div class="sp-frames">${frames.map((f) => `
        <button type="button" data-frame="${f.id}" class="${f.id === data.id ? 'on' : ''}" aria-label="${esc(t('shelf.photo_n', { n: f.n }))}">
          <img src="${esc(f.photo)}" alt="" loading="lazy"><span>${t('shelf.photo_n', { n: f.n })}</span></button>`).join('')}</div>` : ''}
      <div class="shots" id="shots" hidden></div>`
    : `<p class="note">${t('shelf.empty')}</p><p><a class="btn primary" href="/l/${esc(l.code)}/add">📷 ${t('ls.photo')}</a></p>`}
  </section>`;
  if (!spines.length) return;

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
  const play = shelfPlay(root.querySelector('#sp'), {
    photo: data.photo, spines, start: data.start ?? 0, mode: 'shelf', onAddCover,
    bookHref: (s) => `/l/${l.code}/b/${s.book_id}`,
  });
  root.querySelector('.sp-frames')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-frame]');
    if (b && Number(b.dataset.frame) !== data.id) navigate(`/l/${l.code}/shelf?frame=${b.dataset.frame}`, { replace: true });
  });
  return () => { play.destroy(); shots?.stop(); };
}
