import { api, getMe } from '../api.js';
import { navigate } from '../nav.js';
import { esc, getPosition, thanks, toast } from '../ui.js';
import { t } from '../i18n.js';
import { seenBefore } from '../visits.js';
import { isInstalled, install } from '../install.js';

const introHtml = (l) => `<div class="sticker-hello"><img src="/icons/icon-v2-192.png" alt="" width="72" height="72">
    <div><h1>${t('sticker.welcome')}</h1>${l ? `<p dir="auto">${esc(l.name ? t('sticker.here_named', { name: l.name }) : t('sticker.here'))}</p>` : ''}</div></div>
  <p>${t('sticker.what')}</p>`;

// The library near the reader: how many books, a few covers, its page and "photograph the shelf".
const libraryHtml = (l, d) => `<h2>${d.books_n ? t('sticker.books', { n: d.books_n }) : t('sticker.books_none')}</h2>
  ${d.books.length ? `<div class="sticker-books">${d.books.map((b) => `<a href="/l/${l.code}/b/${b.id}"><img src="${esc(b.img)}" alt="${esc(b.title)}" loading="lazy"></a>`).join('')}</div>` : ''}
  <p class="row"><a class="btn${d.books_n ? ' primary' : ''}" href="/l/${l.code}">${t('sticker.all_books')}</a>
    <a class="btn${d.books_n ? '' : ' primary'}" href="/l/${l.code}/add">📷 ${t('sticker.photo')}</a></p>
  <p class="muted small">${t('sticker.help')}</p>`;

const extrasHtml = () => `${isInstalled() ? '' : `<div class="note"><p>${t('sticker.install_why')}</p><p><button class="btn primary" data-install>📲 ${t('sticker.install')}</button></p></div>`}
  <p class="muted small">${t('sticker.take_one')}</p>
  <p><a href="/">${t('sticker.open_map')}</a> · <a href="/comic">${t('menu.comic')}</a></p>`;

const granted = () => navigator.permissions?.query({ name: 'geolocation' }).then((p) => p.state === 'granted').catch(() => false) ?? Promise.resolve(false);

// /K: the QR printed on every sticker (#114). Someone who knows Seferehov goes to the library they
// stand at when the phone already shares its position (else the map); a first-time visitor is
// welcomed and asked, with one button, which library this is.
export async function stickerHomeView(root) {
  const first = !seenBefore() && !(await getMe());
  const visit = api('/api/stickers/visit', { method: 'POST', json: { first } }).then((r) => r?.id).catch(() => null);
  const near = async (pos) => api(`/api/stickers/near?lat=${pos.lat}&lon=${pos.lon}&visit=${(await visit) ?? ''}`);
  if (!first) {
    if (await granted()) {
      try {
        const d = await near(await getPosition({ timeout: 8000 }));
        if (d.location) return navigate(`/l/${d.location.code}`, { replace: true });
      } catch { /* no position: the map */ }
    }
    return navigate('/', { replace: true });
  }
  root.innerHTML = `<section class="page sticker-page">
    ${introHtml(null)}
    <div data-where><p><button class="btn primary" data-find>📍 ${t('sticker.find')}</button></p><p class="muted small">${t('sticker.find_why')}</p></div>
    ${extrasHtml()}
  </section>`;
  root.querySelector('[data-install]')?.addEventListener('click', () => install());
  const where = root.querySelector('[data-where]');
  root.querySelector('[data-find]').addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = t('sticker.locating');
    try {
      const d = await near(await getPosition({ maxAge: 0 }));
      if (!d.location) {
        where.innerHTML = `<p>${t('sticker.no_library')}</p><p class="row"><a class="btn primary" href="/add">${t('sticker.add_library')}</a> <a class="btn" href="/">${t('sticker.open_map')}</a></p>`;
        return;
      }
      const l = d.location;
      root.querySelector('.sticker-hello div').insertAdjacentHTML('beforeend', `<p dir="auto">${esc(l.name ? t('sticker.here_named', { name: l.name }) : t('sticker.here'))}</p>`);
      where.innerHTML = libraryHtml(l, d);
    } catch {
      where.innerHTML = `<p>${t('sticker.no_position')}</p><p><a class="btn primary" href="/">${t('sticker.open_map')}</a></p>`;
    }
  });
}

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
  const place = d.placed ? '' : `<div class="note sticker-new"><h2>${t('sticker.new_title')}</h2><p>${t('sticker.new_body')}</p>
    <p>${me ? `<button class="btn primary" data-place>📍 ${t('sticker.place')}</button>`
      : `<a class="btn primary" href="/login?next=${encodeURIComponent(location.pathname)}">${t('sticker.signin')}</a>`}</p><p class="small" data-msg></p></div>`;
  root.innerHTML = `<section class="page sticker-page">
    ${known ? '' : introHtml(l)}
    ${place}
    ${l ? libraryHtml(l, d) : ''}
    ${known ? '' : extrasHtml()}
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
