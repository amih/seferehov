import { api, getMe } from '../api.js';
import { navigate } from '../nav.js';
import { esc, getPosition, thanks, toast } from '../ui.js';
import { t } from '../i18n.js';
import { seenBefore } from '../visits.js';
import { isInstalled, install } from '../install.js';

// /K/<code>: the QR on a Seferehov sticker (server/src/stickers.js). A placed sticker opens its
// library; a first-time visitor is welcomed first (what the app is, install it, photograph this
// shelf). A new sticker is placed by the reader standing at the library, for points.
export default async function stickerView(root, [raw]) {
  const code = raw.toUpperCase();
  root.innerHTML = `<section class="page"><p class="muted">${t('loading')}</p></section>`;
  let d;
  try { d = await api(`/api/stickers/${encodeURIComponent(code)}`); } catch {
    root.innerHTML = `<section class="page"><h1>${t('sticker.notfound')}</h1><p><a href="/">${t('back.map')}</a></p></section>`;
    return;
  }
  const me = await getMe();
  const known = Boolean(me) || seenBefore();
  if (d.placed && known) return navigate(`/l/${d.location.code}`, { replace: true });

  const l = d.location;
  const intro = `<div class="sticker-hello"><img src="/icons/icon-v2-192.png" alt="" width="72" height="72">
      <div><h1>${t('sticker.welcome')}</h1>${l ? `<p dir="auto">${esc(l.name ? t('sticker.here_named', { name: l.name }) : t('sticker.here'))}</p>` : ''}</div></div>
    <p>${t('sticker.what')}</p>`;
  const books = l ? `<h2>${d.books_n ? t('sticker.books', { n: d.books_n }) : t('sticker.books_none')}</h2>
    ${d.books.length ? `<div class="sticker-books">${d.books.map((b) => `<a href="/l/${l.code}/b/${b.id}"><img src="${esc(b.img)}" alt="${esc(b.title)}" loading="lazy"></a>`).join('')}</div>` : ''}
    <p class="row"><a class="btn${d.books_n ? ' primary' : ''}" href="/l/${l.code}">${t('sticker.all_books')}</a>
      <a class="btn${d.books_n ? '' : ' primary'}" href="/l/${l.code}/add">📷 ${t('sticker.photo')}</a></p>
    <p class="muted small">${t('sticker.help')}</p>` : '';
  const place = d.placed ? '' : `<div class="note sticker-new"><h2>${t('sticker.new_title')}</h2><p>${t('sticker.new_body')}</p>
    <p>${me ? `<button class="btn primary" data-place>📍 ${t('sticker.place')}</button>`
      : `<a class="btn primary" href="/login?next=${encodeURIComponent(location.pathname)}">${t('sticker.signin')}</a>`}</p><p class="small" data-msg></p></div>`;
  const installer = !isInstalled() ? `<div class="note"><p>${t('sticker.install_why')}</p><p><button class="btn primary" data-install>📲 ${t('sticker.install')}</button></p></div>` : '';
  root.innerHTML = `<section class="page sticker-page">
    ${known ? '' : intro}
    ${place}
    ${books}
    ${known ? '' : installer}
    ${known ? '' : `<p class="muted small">${t('sticker.take_one')}</p>`}
    <p><a href="/">${t('sticker.open_map')}</a> · <a href="/comic">${t('menu.comic')}</a></p>
  </section>`;
  root.querySelector('[data-install]')?.addEventListener('click', () => install());
  const btn = root.querySelector('[data-place]');
  btn?.addEventListener('click', async () => {
    const msg = root.querySelector('[data-msg]');
    btn.disabled = true;
    msg.textContent = t('sticker.locating');
    try {
      const pos = await getPosition({ maxAge: 0 });
      const r = await api(`/api/stickers/${encodeURIComponent(code)}/place`, { method: 'POST', json: { lat: pos.lat, lon: pos.lon } });
      thanks(t('sticker.placed'), { points: r.points });
      navigate(`/l/${r.location.code}`, { replace: true });
    } catch (err) {
      btn.disabled = false;
      const e = err.body?.error;
      if (e === 'no_library_near') msg.innerHTML = `${t('sticker.no_library')} <a href="/add">${t('sticker.add_library')}</a>`;
      else if (e === 'already_placed') { toast(t('sticker.already')); stickerView(root, [code]); }
      else msg.textContent = err.message;
    }
  });
}
