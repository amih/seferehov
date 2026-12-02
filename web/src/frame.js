// On a laptop or desktop screen the app opens as a large phone floating on a grey background, the same
// screens a phone shows. ⤢ in the header fills the window; ⤡ brings the phone back. The choice is kept.
// index.html sets the class before the first paint; style.css applies it only on wide screens (FRAMED).
import { t } from './i18n.js';

export const FRAMED = '(min-width: 900px) and (min-height: 600px)';
const KEY = 'seferehov:wide';

// In the phone frame the screen scrolls inside #view, not the window.
const scroller = () => {
  const v = document.getElementById('view');
  return v && getComputedStyle(v).overflowY === 'auto' ? v : null;
};
export const scrollPos = () => scroller()?.scrollTop ?? window.scrollY;
export function scrollToY(y) {
  const s = scroller();
  if (s) s.scrollTop = y; else window.scrollTo(0, y);
}

export function initFrame() {
  // The header's button, and the map's own (the map screen has no header; like Google Maps' map
  // controls, it sits above ◎ at the bottom). Views that draw one call syncFrameButtons().
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.frame-btn, .fab-frame')) return;
    const framed = document.documentElement.classList.toggle('framed');
    try { localStorage.setItem(KEY, framed ? '0' : '1'); } catch { /* private mode: for this visit only */ }
    syncFrameButtons();
    window.dispatchEvent(new Event('resize')); // the map redraws for its new size
  });
  const show = syncFrameButtons;
  show();
  document.addEventListener('seferehov:lang', show);
}

export function syncFrameButtons() {
  const framed = document.documentElement.classList.contains('framed');
  for (const btn of document.querySelectorAll('.frame-btn, .fab-frame')) {
    btn.textContent = framed ? '⤢' : '⤡';
    btn.title = t(framed ? 'frame.max' : 'frame.phone');
    btn.setAttribute('aria-label', btn.title);
  }
}
