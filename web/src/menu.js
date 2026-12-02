import { getMe } from './api.js';
import { todoCounts, lastTodoCounts } from './todo.js';
import { esc, avatarHtml } from './ui.js';
import { t } from './i18n.js';

// ☰ in the header (and in the map's search box): the app's places in one short list (docs/
// UX_REDESIGN_PLAN.md, "Smaller menu", 1 Dec 2026). The map is home and search is on it; my
// books, watches and invites are in the profile; the comic, towns and feedback are in About.
export function initMenu() {
  const btn = document.getElementById('menu-btn');
  btn.onclick = openMenu;
  document.addEventListener('seferehov:me', () => getMe(true)); // name or picture changed
}

const waitingIn = (todo) => (todo ? ['mine', 'review', 'fixes', 'duplicates', 'libraries', 'texts'].reduce((n, k) => n + (todo[k] ?? 0), 0) : 0);
// Tasks: the queue, reviews, and books waiting for a volunteer's check, in one item.
const tasksIn = (todo) => waitingIn(todo) + (todo?.help ?? 0);
const tasksHref = (todo) => (!waitingIn(todo) && todo?.help ? '/help' : '/queue');

// Opens at once, with the last known counts; the to-do count is brought up to date after.
export async function openMenu() {
  if (document.querySelector('.menu-back')) return;
  // On a bad connection the menu opens anyway, after a moment, as if signed out.
  const me = await Promise.race([getMe(), new Promise((r) => setTimeout(() => r(null), 1500))]);
  const last = me && lastTodoCounts(me.id);
  const waiting = tasksIn(last);
  // The list opens with the reader: their own picture and screen name, or "sign in".
  const items = [
    me ? [avatarHtml(me, 30), me.screen_name || t('menu.me'), '/me', 'me'] : ['👤', 'menu.signin', '/login'],
    ...(me ? [['✅', 'menu.tasks', tasksHref(last), 'todo', waiting]] : []),
    ['🏆', 'menu.top_help', '/top'],
    ['🏷️', 'menu.offers', '/offers'],
    ['ℹ️', 'menu.about', '/about'],
    ['⚙️', 'settings.title', '/settings'],
    ...(me?.trust_level >= 3 ? [['📊', 'menu.admin', '/admin']] : []),
  ];
  const el = document.createElement('div');
  el.className = 'menu-back';
  el.innerHTML = `<nav class="menu" aria-label="${esc(t('menu.open'))}">
    <button class="x" data-close aria-label="${esc(t('menu.close'))}">✕</button>
    <ul>${items.map(([icon, key, href, cls, n]) => cls === 'me'
      ? `<li><a class="me" href="/me">${icon}${esc(key)}</a></li>`
      : `<li${cls === 'todo' && !n && !(me?.trust_level >= 2) ? ' hidden' : ''}><a href="${esc(href)}"${cls ? ` class="${cls}"` : ''}><span>${icon}</span>${esc(t(key))}${n ? ` <b class="count">${n}</b>` : ''}</a></li>`).join('')}</ul>
    <p class="muted small">${esc(__APP_VERSION__)}</p>
  </nav>`;
  const close = () => { el.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  el.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (a) setTimeout(close); // let the router handle the click first
    else if (e.target === el || e.target.closest('[data-close]')) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.append(el);
  el.querySelector('a').focus();
  if (me) {
    todoCounts(me.id).then((todo) => {
      const a = el.querySelector('a.todo');
      if (!a) return;
      const n = tasksIn(todo);
      a.querySelector('.count')?.remove();
      if (n) a.insertAdjacentHTML('beforeend', ` <b class="count">${n}</b>`);
      a.setAttribute('href', tasksHref(todo));
      a.parentElement.hidden = !n && !(me.trust_level >= 2);
    }, () => {});
  }
}
