// A bottom sheet, as in Google Maps (docs/UX_REDESIGN_PLAN.md, stage 1): a panel over the bottom of
// a screen at one of three heights:
//   peek: about 120 px, a line or two;  half: half the screen;  full: the whole screen.
// It is dragged by its top (touch or mouse), or moved with the keyboard on its handle (↑ ↓, Home,
// End, Enter), and Escape lowers it. Screen readers hear it as a region with an expand button.
//
// The sheet only draws; the screen that owns it decides what a height means (a history step, so
// the phone's Back lowers it: see onSteps() in nav.js). A drag or a key asks onAsk(height); the
// screen answers with set(height). Without onAsk the sheet just moves.
import { t } from './i18n.js';

export const PEEK_PX = 120;
const HEIGHTS = ['peek', 'half', 'full'];
const DRAG_PX = 6; // a smaller move is a tap, not a drag

export function createSheet({ parent, label, onAsk = null, onHeight = null }) {
  const el = document.createElement('section');
  el.className = 'sheet';
  el.setAttribute('role', 'region');
  el.setAttribute('aria-label', label);
  el.innerHTML = `<div class="sheet-top">
      <button type="button" class="sheet-handle" aria-label="${t('sheet.handle')}"><span></span></button>
      <button type="button" class="sheet-close" aria-label="${t('menu.close')}" hidden>✕</button>
    </div>
    <div class="sheet-body"></div>`;
  parent.append(el);
  const body = el.querySelector('.sheet-body');
  const handle = el.querySelector('.sheet-handle');
  const closeBtn = el.querySelector('.sheet-close');
  let height = 'peek';

  const room = () => parent.clientHeight || window.innerHeight;
  const px = (h) => (h === 'peek' ? PEEK_PX : h === 'half' ? Math.round(room() * 0.5) : room());
  const show = (h, { animate = true } = {}) => {
    el.classList.toggle('dragging', !animate);
    el.style.height = `${typeof h === 'number' ? h : px(h)}px`;
  };
  function set(h) {
    height = h;
    el.dataset.h = h;
    show(h);
    handle.setAttribute('aria-expanded', String(h !== 'peek'));
    parent.style.setProperty('--sheet-h', `${h === 'full' ? 0 : px(h)}px`);
    onHeight?.(h);
  }
  const ask = (h) => { if (h === height) { show(h); return; } if (onAsk) onAsk(h, height); else set(h); };
  const step = (dir) => HEIGHTS[Math.min(Math.max(HEIGHTS.indexOf(height) + dir, 0), HEIGHTS.length - 1)];

  // Dragging by the top of the sheet: it follows the finger, then settles at the nearest height,
  // or the next one in the direction of a quick flick.
  let drag = null;
  el.querySelector('.sheet-top').addEventListener('pointerdown', (e) => {
    if (e.button > 0 || e.target.closest('.sheet-close')) return;
    drag = { y: e.clientY, start: el.getBoundingClientRect().height, at: performance.now(), moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  });
  el.querySelector('.sheet-top').addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dy = drag.y - e.clientY;
    if (!drag.moved && Math.abs(dy) < DRAG_PX) return;
    drag.moved = true;
    show(Math.min(Math.max(drag.start + dy, 48), room()), { animate: false });
  });
  const end = (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.moved) return; // a tap: the handle's click decides
    const now = el.getBoundingClientRect().height;
    const speed = (now - d.start) / Math.max(performance.now() - d.at, 1); // px per ms, up is +
    let to;
    if (Math.abs(speed) > 0.5) to = step(speed > 0 ? 1 : -1);
    else to = HEIGHTS.reduce((best, h) => (Math.abs(px(h) - now) < Math.abs(px(best) - now) ? h : best), 'peek');
    handle.dataset.dragged = '1'; // the click that follows a drag is not a tap
    setTimeout(() => { delete handle.dataset.dragged; });
    ask(to);
    e.preventDefault();
  };
  el.querySelector('.sheet-top').addEventListener('pointerup', end);
  el.querySelector('.sheet-top').addEventListener('pointercancel', end);

  // A tap on the handle: up one height (from full, back to half).
  handle.addEventListener('click', () => {
    if (handle.dataset.dragged) return;
    ask(height === 'full' ? 'half' : step(1));
  });
  handle.addEventListener('keydown', (e) => {
    const to = { ArrowUp: step(1), ArrowDown: step(-1), Home: 'full', End: 'peek' }[e.key];
    if (!to) return;
    e.preventDefault();
    ask(to);
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && height !== 'peek') { e.stopPropagation(); ask(step(-1)); }
  });
  closeBtn.onclick = () => ask('peek');
  const onResize = () => { show(height); parent.style.setProperty('--sheet-h', `${height === 'full' ? 0 : px(height)}px`); };
  window.addEventListener('resize', onResize);

  set('peek');
  return {
    el, body,
    get height() { return height; },
    set,
    // What the sheet shows; `closable` adds ✕ (it asks for peek).
    content(html, { closable = false } = {}) {
      if (typeof html === 'string') body.innerHTML = html; else body.replaceChildren(html);
      closeBtn.hidden = !closable;
      body.scrollTop = 0;
    },
    px,
    destroy() { window.removeEventListener('resize', onResize); el.remove(); },
  };
}
