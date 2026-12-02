// The search box floating at the top of the map (stage 1 of docs/UX_REDESIGN_PLAN.md): ☰ at the
// start, the reader's picture (or "sign in") at the end. Suggestions while typing (books,
// libraries, towns: GET /api/search, asked after a 250 ms pause); Enter shows every result in
// the sheet, and the libraries that have the books light up on the map (views/map.js).
import { api, getMe } from '../api.js';
import { esc, avatarHtml, timeAgo } from '../ui.js';
import { t, lang } from '../i18n.js';
import { openMenu } from '../menu.js';

const DEBOUNCE_MS = 250;
const SUGGEST_EACH = 3;

export const awayKm = (m) => (m == null ? '' : t('find.away', { km: (m / 1000).toFixed(m < 10000 ? 1 : 0) }));

// The search, as the map asks it: words, where distances are measured from, the area (or none).
export function searchApi({ q = '', pos = null, box = null }) {
  const p = new URLSearchParams({ lang: lang() });
  if (q) p.set('q', q);
  if (pos) { p.set('lat', pos.lat.toFixed(5)); p.set('lon', pos.lon.toFixed(5)); }
  if (box) p.set('bbox', box.map((n) => n.toFixed(5)).join(','));
  return api(`/api/search?${p}`);
}

// The box. onSubmit(words): Enter; onPick(kind, item): a suggestion; position(): where the
// distances are measured from.
export async function mountSearchBox(root, { onSubmit, onPick, onClear, position }) {
  const me = await getMe().catch(() => null);
  root.insertAdjacentHTML('beforeend', `
    <div class="ms">
      <form class="ms-box" role="search">
        <button type="button" class="ms-menu" aria-label="${esc(t('menu.open'))}">☰</button>
        <input class="ms-input" type="search" name="q" enterkeyhint="search" autocomplete="off" spellcheck="false"
          placeholder="${esc(t('ms.ph'))}" aria-label="${esc(t('ms.ph'))}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="ms-sugg">
        <button type="button" class="ms-clear" aria-label="${esc(t('ms.clear'))}" hidden>✕</button>
        ${me ? `<a class="ms-me" href="/me" aria-label="${esc(me.screen_name || t('menu.me'))}">${avatarHtml(me, 30)}</a>`
          : `<a class="ms-signin" href="/login">${t('nav.signin')}</a>`}
      </form>
      <ul class="ms-sugg" id="ms-sugg" role="listbox" aria-label="${esc(t('ms.suggestions'))}" hidden></ul>
    </div>`);
  const form = root.querySelector('.ms-box');
  const input = form.q;
  const list = root.querySelector('.ms-sugg');
  const clear = form.querySelector('.ms-clear');
  form.querySelector('.ms-menu').onclick = () => openMenu();

  let items = [];
  let active = -1;
  let asked = 0;
  let timer = null;
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); active = -1; };
  const mark = (i) => {
    active = i;
    list.querySelectorAll('[role=option]').forEach((li, k) => li.setAttribute('aria-selected', String(k === i)));
    if (i >= 0) input.setAttribute('aria-activedescendant', `ms-o${i}`); else input.removeAttribute('aria-activedescendant');
  };
  async function suggest() {
    const q = input.value.trim();
    const n = ++asked;
    if (q.length < 2) { close(); return; }
    let r;
    try { r = await searchApi({ q, pos: position() }); } catch { return; }
    if (n !== asked || document.activeElement !== input) return; // a newer word, or the reader left the box
    items = [
      ...r.books.slice(0, SUGGEST_EACH).map((b) => ['book', b, '📖', b.title, [b.authors?.join(', '), awayKm(b.places[0]?.distance_m)].filter(Boolean).join(' · ')]),
      ...r.libraries.slice(0, SUGGEST_EACH).map((l) => ['library', l, '📚', l.name || t('free_library'), [l.place, awayKm(l.distance_m)].filter(Boolean).join(' · ')]),
      ...r.places.slice(0, SUGGEST_EACH).map((p) => ['place', p, '📍', p.name, '']),
    ];
    list.innerHTML = items.length
      ? items.map(([, , icon, title, sub], i) => `<li id="ms-o${i}" role="option" aria-selected="false" data-i="${i}">
          <span class="ms-icon" aria-hidden="true">${icon}</span><span><b dir="auto">${esc(title)}</b>${sub ? `<small dir="auto">${esc(sub)}</small>` : ''}</span></li>`).join('')
      : `<li class="ms-none">${t('ms.no_suggestions')}</li>`;
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    active = -1;
  }
  input.addEventListener('input', () => {
    clear.hidden = !input.value;
    clearTimeout(timer);
    timer = setTimeout(suggest, DEBOUNCE_MS);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && items.length && !list.hidden) { e.preventDefault(); mark((active + 1) % items.length); }
    else if (e.key === 'ArrowUp' && items.length && !list.hidden) { e.preventDefault(); mark((active - 1 + items.length) % items.length); }
    else if (e.key === 'Escape') { close(); }
  });
  input.addEventListener('blur', () => setTimeout(close, 200)); // after a tap on a suggestion
  list.addEventListener('pointerdown', (e) => e.preventDefault()); // keep the box focused while tapping
  list.addEventListener('click', (e) => {
    const li = e.target.closest('[data-i]');
    if (li) pick(Number(li.dataset.i));
  });
  const pick = (i) => {
    const [kind, item] = items[i];
    close();
    asked++;
    input.blur();
    onPick(kind, item);
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (active >= 0 && !list.hidden) { pick(active); return; }
    clearTimeout(timer);
    asked++;
    close();
    input.blur();
    onSubmit(input.value.trim());
  });
  clear.onclick = () => { input.value = ''; clear.hidden = true; close(); asked++; onClear(); input.focus(); };

  return {
    set(q) { input.value = q ?? ''; clear.hidden = !input.value; },
    get value() { return input.value.trim(); },
  };
}

// The results in the sheet: books (with the nearest library that has each), libraries, places.
export function resultsHtml(r, { q, area }) {
  const n = r.books.length + r.libraries.length + r.places.length;
  const head = `<h2 class="sheet-title">${esc(area && !q ? t('ms.area_books') : t('ms.results_for', { q }))}${n ? ` <span class="count">${n}</span>` : ''}</h2>`;
  if (!n) {
    return `${head}<p>${t(area ? 'ms.none_area' : 'ms.none')}</p>
      ${q ? `<p><button class="btn" data-watch-words>${t('watch.words_button')}</button></p>` : ''}`;
  }
  const book = (b, i) => {
    const near = b.places.find((p) => p.present) ?? b.places[0];
    const more = b.places.filter((p) => p.present).length - 1;
    return `<li><button type="button" class="ms-row" data-book="${i}">
      ${b.img || b.cover_url ? `<img src="${esc(b.img || b.cover_url)}" alt="" loading="lazy">`
        : b.spine ? `<img class="ms-spine" src="${esc(b.spine)}" alt="" loading="lazy">` : '<span class="ms-icon" aria-hidden="true">📖</span>'}
      <span><b dir="auto">${esc(b.title)}</b>${b.authors?.length ? `<small dir="auto">${esc(b.authors.join(', '))}</small>` : ''}
        <small>${near.present ? '📚' : '🕓'} ${esc(near.name || t('free_library'))}${near.distance_m != null ? ` · ${awayKm(near.distance_m)}` : ''}${
          near.present ? '' : ` · ${t('find.taken', { when: timeAgo(near.at) })}`}${more > 0 ? ` · ${t('ms.more_libraries', { n: more })}` : ''}</small></span></button></li>`;
  };
  const lib = (l) => `<li><button type="button" class="ms-row" data-lib="${esc(l.code)}">
      <span class="ms-icon" aria-hidden="true">📚</span>
      <span><b dir="auto">${esc(l.name || t('free_library'))}</b>
        <small>${[l.place, l.books ? t('map.books', { n: l.books }) : t('map.no_books'), awayKm(l.distance_m)].filter(Boolean).map(esc).join(' · ')}</small></span></button></li>`;
  const place = (p, i) => `<li><button type="button" class="ms-row" data-place="${i}"><span class="ms-icon" aria-hidden="true">📍</span>
      <span><b dir="auto">${esc(p.name)}</b></span></button></li>`;
  return `${head}
    ${r.books.length ? `<h3>${t('ms.books')}</h3><ul class="ms-list">${r.books.map(book).join('')}</ul>` : ''}
    ${r.libraries.length ? `<h3>${t('ms.libraries')}</h3><ul class="ms-list">${r.libraries.map(lib).join('')}</ul>` : ''}
    ${r.places.length ? `<h3>${t('ms.places')}</h3><ul class="ms-list">${r.places.map(place).join('')}</ul>` : ''}
    ${q ? `<p class="muted small"><button class="link" data-watch-words>${t('watch.words_button')}</button></p>` : ''}`;
}
