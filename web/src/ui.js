import { t, lang } from './i18n.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const $ = (sel, root = document) => root.querySelector(sel);

export function toast(text, ms = 3500) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  document.body.append(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 400); }, ms);
}

// Modal with up to two buttons. Resolves true for `ok`, false for `cancel`/dismiss.
// read(el): when given, OK resolves with what it returns (e.g. form values) instead of true.
export function dialog({ title, html, ok, cancel, read }) {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.className = 'dialog-back';
    el.innerHTML = `<div class="dialog" role="dialog" aria-modal="true">
      ${title ? `<h2>${esc(title)}</h2>` : ''}<div class="dialog-body">${html}</div>
      <div class="dialog-actions">${ok ? `<button class="btn primary" data-r="1">${esc(ok)}</button>` : ''}${cancel ? `<button class="btn" data-r="0">${esc(cancel)}</button>` : ''}</div></div>`;
    const close = (r) => { const v = r && read ? read(el) : r; el.remove(); resolve(v); };
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-r]');
      if (b) close(b.dataset.r === '1');
      else if (e.target === el) close(false);
    });
    document.body.append(el);
    el.querySelector('[data-r]')?.focus();
  });
}

// A question with a few answers, each a button: [key, label, class]. Resolves the key of
// the button, or null when closed by a tap outside.
export function choose({ title, html, choices }) {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.className = 'dialog-back';
    el.innerHTML = `<div class="dialog" role="dialog" aria-modal="true">
      ${title ? `<h2>${esc(title)}</h2>` : ''}<div class="dialog-body">${html ?? ''}</div>
      <div class="dialog-actions choices">${choices.map(([key, label, cls]) => `<button class="btn ${cls ?? ''}" data-k="${esc(key)}">${esc(label)}</button>`).join('')}</div></div>`;
    const close = (k) => { el.remove(); resolve(k); };
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-k]');
      if (b) close(b.dataset.k);
      else if (e.target === el) close(null);
    });
    document.body.append(el);
    el.querySelector('[data-k]')?.focus();
  });
}

// "Are you sure?" before an update: resolves true on the OK button.
export function confirmDialog(text, ok) {
  return dialog({ html: `<p>${text}</p>`, ok: ok ?? t('confirm.yes'), cancel: t('cancel') });
}

// Shown when a library name/hint looks like it holds a door code, phone number etc.
// Resolves true when the user insists it is fine (a reviewer will still check).
export function privacyDialog(snippets = []) {
  return dialog({
    title: t('privacy.title'),
    html: `<p>${t('privacy.body')}</p>${snippets.length ? `<ul class="snips">${snippets.map((x) => `<li><mark>${esc(x)}</mark></li>`).join('')}</ul>` : ''}<p class="muted small">${t('privacy.note')}</p>`,
    ok: t('privacy.fix'),
    cancel: t('privacy.send_anyway'),
  }).then((fix) => !fix);
}

// Where and when a scan's photos were taken (server/src/photoplace.js), for the review queue and
// /admin: "photo's GPS: 40 m away · photo taken 2 h before upload". p: { place_how, distance_m, delay_s, taken_at }.
export function awayText(m) {
  return m >= 1000 ? t('review.away_km', { km: Math.round(m / 1000).toLocaleString('en') }) : t('review.away', { m });
}
export function delayText(s) {
  const m = Math.round(s / 60);
  if (m < 60) return t('review.delay_m', { n: Math.max(1, m) });
  const h = Math.round(s / 3600);
  return h < 48 ? t('review.delay_h', { n: h }) : t('review.delay_d', { n: Math.round(s / 86400) });
}
export function photoPlaceText(p) {
  if (!p) return '';
  const where = p.place_how === 'unknown' ? t('review.place_unknown')
    : p.distance_m == null ? (p.place_how ? t('review.no_gps') : '')
      : t(p.place_how === 'photo' ? 'review.place_photo' : p.place_how === 'device' ? 'review.place_device' : 'review.away', { d: awayText(p.distance_m), m: p.distance_m });
  const when = p.delay_s == null || p.delay_s < -600 ? (p.picked || p.delay_s != null ? t('review.taken_unknown') : '')
    : p.delay_s < 60 ? t('review.taken_now') : t('review.taken', { d: delayText(p.delay_s) });
  return [where, when].filter(Boolean).join(' · ');
}

export function timeAgo(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 90) return t('time.just_now');
  const rtf = new Intl.RelativeTimeFormat(lang(), { numeric: 'auto' });
  const units = [[60, 'minute'], [24, 'hour'], [30, 'day'], [12, 'month'], [Infinity, 'year']];
  let v = s / 60;
  for (const [n, name] of units) {
    if (v < n) return rtf.format(-Math.round(v), name);
    v /= n;
  }
}

// precise: GPS (slow indoors); otherwise Wi-Fi / cell towers, a recent fix accepted (fast, ~50-500 m).
// The error carries the browser's code (1 denied, 2 unavailable, 3 timeout) for the logs.
export function getPosition({ timeout = 15000, precise = true, maxAge = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(Object.assign(new Error(t('geo.none')), { code: 0 }));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy }),
      (e) => reject(Object.assign(new Error(t(e.code === 1 ? 'geo.denied' : 'geo.fail')), { code: e.code })),
      { enableHighAccuracy: precise, timeout, maximumAge: maxAge },
    );
  });
}

// Fresh GPS fixes for up to maxMs: onFix(p) on each one more accurate than the last; stops at goodM metres,
// at maxMs, or when stop() is called. The phone's first fix is often a Wi-Fi/cell guess hundreds of metres off
// (Ami, 26 Nov 2026: wrong on opening, right after reopening), so one getCurrentPosition is not enough.
// Resolves with the best fix (or null); rejects only on a refusal (code 1) with no fix at all.
export function watchBest({ onFix, goodM = 25, maxMs = 60000 } = {}) {
  let stop = () => {};
  const done = new Promise((resolve, reject) => {
    if (!navigator.geolocation) return resolve(null);
    let best = null;
    const finish = (err) => {
      navigator.geolocation.clearWatch(id); clearTimeout(timer);
      if (err && !best) reject(err); else resolve(best);
    };
    const id = navigator.geolocation.watchPosition(
      (g) => {
        const p = { lat: g.coords.latitude, lon: g.coords.longitude, accuracy: g.coords.accuracy };
        if (best && p.accuracy >= best.accuracy) return;
        best = p; onFix?.(p);
        if (p.accuracy <= goodM) finish();
      },
      (e) => { if (e.code === 1) finish(Object.assign(new Error(t('geo.denied')), { code: 1 })); },
      { enableHighAccuracy: true, maximumAge: 0, timeout: maxMs },
    );
    const timer = setTimeout(() => finish(best ? null : Object.assign(new Error(t('geo.fail')), { code: 3 })), maxMs);
    stop = () => finish();
  });
  return { done, stop: () => stop() };
}

// Phone photos are 3–12 MB; send at most 2000px JPEG.
export async function shrinkImage(file, maxSide = 2000) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
}

// Round picture, or the first letter of the screen name on a colour picked from it.
const AVATAR_COLORS = ['#3d7cb5', '#3f8f6b', '#c0443a', '#c9962a', '#9a5b2e', '#7b5ea7'];
export function avatarHtml({ avatar, screen_name, name }, size = 32) {
  const label = screen_name ?? name ?? '?';
  if (avatar) return `<img class="avatar" src="${esc(avatar)}" alt="" width="${size}" height="${size}" style="width:${size}px;height:${size}px">`;
  const color = AVATAR_COLORS[[...label].reduce((a, c) => a + c.codePointAt(0), 0) % AVATAR_COLORS.length];
  return `<span class="avatar letter" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.45)}px;background:${color}">${esc([...label][0]?.toUpperCase() ?? '?')}</span>`;
}

// Opens the reader's own mail app with a ready subject and greeting.
export const CONTACT_EMAIL = 'ami@seferehov.com';
export function contactHtml() {
  const body = `${t('contact.greeting')}\n\n\n\n--\n${t('contact.version')}: ${__APP_VERSION__}`;
  const href = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(t('contact.subject'))}&body=${encodeURIComponent(body)}`;
  return `<p>${t('contact.body')}</p>
    <p class="row"><a class="btn" href="${href}">✉️ ${t('contact.button')}</a> <a href="${href}" dir="ltr">${CONTACT_EMAIL}</a></p>`;
}

// "Nothing is required" box; hidden for good once dismissed.
const NOTE_KEY = 'seferehov:nostrings';
export function noStringsNote() {
  try { if (localStorage.getItem(NOTE_KEY)) return ''; } catch { /* show it */ }
  return `<div class="card nostrings"><strong>${t('how.title')}</strong><p>${t('how.body_html')}</p>
    <button class="link" data-dismiss-nostrings>${t('how.dismiss')}</button></div>`;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-dismiss-nostrings]');
  if (!b) return;
  try { localStorage.setItem(NOTE_KEY, '1'); } catch { /* session only */ }
  b.closest('.nostrings')?.remove();
});

// Waits before looking again at something the server is still working on: longer each time
// (from `base` up to `max`), with a random spread so phones don't ask in step, and not at
// all while the app is out of view (it looks once it is back).
export function nextLook(n, { base = 8000, max = 60_000 } = {}) {
  const ms = Math.min(base * 1.5 ** n, max) * (0.8 + Math.random() * 0.4);
  return new Promise((resolve) => {
    const go = () => { if (document.hidden) document.addEventListener('visibilitychange', go, { once: true }); else resolve(); };
    setTimeout(go, ms);
  });
}

// A thank-you with the points it earned (SFR-GW-05): "Thanks — updated. · +10 points 🎉"; when the
// report waits for a reviewer, the points it will earn then (later: that number, or nothing).
export function thanks(text, { points = 0, later = 0 } = {}) {
  toast(points > 0 ? `${text} · ${t('thanks.plus', { n: points })}` : later > 0 ? `${text} · ${t('thanks.later', { n: later })}` : text);
}
