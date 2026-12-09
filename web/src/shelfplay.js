// "The shelf": a shelf photo with its books' spines outlined. One book at a time is pulled
// out of the photo (its own pixels, from exactly where it stood), turns to show its front
// cover, then its back cover; a swipe puts it back in its gap and pulls out the next book on
// that side. Used by the library's shelf page (views/shelf.js) and, for one book, by the
// approval queue and the admin review, to show where a spine came from.
//
// shelfPlay(el, { photo, spines, start, mode, onAddCover, bookHref })
//   spines: [{ poly: [[x, y] ×4] (fractions of the photo), title, authors, front, back, lacks_front, lacks_back }]
//   mode: 'shelf' (swipe between books) or 'one' (just this book, played once, "again" button)
// Returns { show(i), destroy() }.
import { esc } from './ui.js';
import { t } from './i18n.js';
import { backCloses } from './nav.js';

const HEBREW = /[֐-׿]/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const extent = (poly) => {
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const x1 = Math.max(0, Math.min(...xs)), y1 = Math.max(0, Math.min(...ys));
  return { x1, y1, w: Math.max(0.002, Math.min(1, Math.max(...xs)) - x1), h: Math.max(0.002, Math.min(1, Math.max(...ys)) - y1) };
};
const pts = (poly) => poly.map(([x, y]) => `${x},${y}`).join(' ');
const loadImg = (src, ms = 2500) => new Promise((res) => {
  if (!src) return res(null);
  const img = new Image();
  const done = (ok) => res(ok ? img : null);
  img.onload = () => done(true); img.onerror = () => done(false);
  setTimeout(() => done(img.naturalWidth > 0), ms);
  img.src = src;
});

// The spine's own pixels from the photo: a box the size of its outline's extent, showing that
// part of the photo, cut to the outline. Lying books (wider than tall) are stood upright.
function spinePixels(photo, sp, aspect) {
  const e = extent(sp.poly);
  const clip = sp.poly.map(([x, y]) => `${(((x - e.x1) / e.w) * 100).toFixed(2)}% ${(((y - e.y1) / e.h) * 100).toFixed(2)}%`).join(', ');
  const bg = `background-image: url("${encodeURI(photo)}"); background-size: ${(100 / e.w).toFixed(3)}% ${(100 / e.h).toFixed(3)}%;
    background-position: ${e.w >= 1 ? 0 : ((e.x1 / (1 - e.w)) * 100).toFixed(3)}% ${e.h >= 1 ? 0 : ((e.y1 / (1 - e.h)) * 100).toFixed(3)}%;
    clip-path: polygon(${clip});`;
  // The spine's long side and its angle, in photo pixels (x scaled by the aspect). rot turns it upright
  // (long side vertical) the short way: diagonal books straighten a little, lying books a quarter turn.
  const q = sp.poly.map(([x, y]) => [x * aspect, y]);
  const len = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const [a, b] = len(q[0], q[1]) >= len(q[1], q[2]) ? [q[0], q[1]] : [q[1], q[2]];
  const L = Math.max(len(q[0], q[1]), len(q[1], q[2])), S = Math.min(len(q[0], q[1]), len(q[1], q[2]));
  const theta = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  let rot = -90 - theta;
  while (rot < -90) rot += 180;
  while (rot >= 90) rot -= 180;
  const lying = Math.abs(rot) > 45;
  return { e, bg, lying, rot, L, S };
}

// The spine's box of photo pixels at the book's scale, centred and turned by deg (inside a face that clips it).
// extra scales it further (the small strip under a missing cover).
function pixelsTurned(g, deg, extra = 1) {
  const w = g.box.width * g.k * extra, h = g.box.height * g.k * extra;
  return `<div class="sp-px turned" style="${g.bg.replace(/"/g, '&quot;')} width:${w.toFixed(1)}px; height:${h.toFixed(1)}px;
    transform: translate(-50%, -50%) rotate(${deg.toFixed(1)}deg)"></div>`;
}

// The spine lying across under a missing cover, so the reader sees which book this is.
function stripUnder(g, Wb) {
  const thick = g.S * g.H * g.k, long = g.Hb; // the spine at the book's scale, upright
  const extra = Math.min(48 / thick, (Wb - 28) / long);
  return `<div class="sp-miss-spine" style="width:${(long * extra).toFixed(1)}px; height:${(thick * extra).toFixed(1)}px">${pixelsTurned(g, g.rot - 90, extra)}</div>`;
}

export function shelfPlay(el, { photo, spines, start = 0, mode = 'shelf', onAddCover = null, bookHref = null }) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const speed = reduce ? 0.01 : 1;
  const one = mode === 'one';
  let cur = -1, out = false, gen = 0, aspect = 1.33, closeLayer = null, dead = false;
  let pose = null; // the book's turn now: { deg, z, Wb, D }

  el.classList.add('shelfplay');
  if (one) el.classList.add('one');
  el.innerHTML = `
    <div class="sp-stage">
      <img class="sp-photo" src="${esc(photo)}" alt="">
      <div class="sp-dim"></div>
      <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
        ${spines.map((s, i) => `<polygon class="sp-out" data-i="${i}" points="${pts(s.poly)}"></polygon>`).join('')}
        <polygon class="sp-gap" points=""></polygon>
      </svg>
      <div class="sp-lift" hidden><div class="sp-px"></div></div>
      <div class="sp-book" hidden></div>
    </div>
    <div class="sp-bar" dir="ltr">
      ${one ? '' : `<button type="button" class="btn sp-prev" aria-label="${esc(t('shelf.prev'))}" title="${esc(t('shelf.prev'))}">‹</button>`}
      <div class="sp-cap" dir="auto" aria-live="polite"></div>
      ${one ? `<button type="button" class="btn small sp-again">↻ ${t('shelf.again')}</button>`
    : `<button type="button" class="btn sp-next" aria-label="${esc(t('shelf.next'))}" title="${esc(t('shelf.next'))}">›</button>`}
    </div>`;
  const stage = el.querySelector('.sp-stage');
  const img = el.querySelector('.sp-photo');
  const gap = el.querySelector('.sp-gap');
  const lift = el.querySelector('.sp-lift');
  const px = lift.firstElementChild;
  const book = el.querySelector('.sp-book');
  const cap = el.querySelector('.sp-cap');

  const fit = () => {
    if (!img.naturalWidth) return;
    aspect = img.naturalWidth / img.naturalHeight;
    stage.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`;
    // The photo and the ‹ › bar fit on the screen without scrolling (at least 260 px high).
    const top = el.getBoundingClientRect().top + scrollY;
    const maxH = one ? innerHeight * 0.44 : Math.min(innerHeight * 0.7, Math.max(260, innerHeight - top - 90));
    stage.style.width = `min(100%, ${Math.round(maxH * aspect)}px)`;
  };
  const ready = img.complete && img.naturalWidth ? Promise.resolve() : new Promise((r) => { img.onload = r; img.onerror = r; });

  const caption = (i) => {
    const s = spines[i];
    const notes = [!s.front ? t('shelf.no_front') : '', s.front && !s.back ? t('shelf.no_back') : ''].filter(Boolean);
    cap.innerHTML = `<b>${esc(s.title ?? '')}</b>${s.authors?.length ? ` · ${esc(s.authors.join(', '))}` : ''}
      <br><span class="muted small">${one ? t('shelf.from') : t('shelf.of', { i: i + 1, n: spines.length })}${notes.length ? ` · ${notes.map(esc).join(' · ')}` : ''}</span>
      ${bookHref && s.book_id ? ` <a class="small" href="${esc(bookHref(s))}">${t('shelf.book_page')}</a>` : ''}`;
  };

  // Where the spine stands, in pixels of the stage, and where it goes to be turned over.
  const geometry = (sp) => {
    const W = stage.clientWidth, H = stage.clientHeight;
    const p = spinePixels(photo, sp, aspect);
    const box = { left: p.e.x1 * W, top: p.e.y1 * H, width: p.e.w * W, height: p.e.h * H };
    const Hb = Math.min(H * 0.72, 420);
    const D = Math.max(Hb * 0.05, Math.min(Hb * 0.3, (Hb * p.S) / p.L)); // the book's thickness
    const k = Hb / (p.L * H); // the spine's long side (photo heights → stage px) grows to the book's height
    return { ...p, box, W, H, Hb, D, k };
  };

  // A book: front, back, spine and the edge of its pages, as faces of a box.
  async function buildBook(sp, g) {
    const front = await loadImg(sp.front);
    const ratio = front ? Math.min(0.9, Math.max(0.5, front.naturalWidth / front.naturalHeight)) : 0.68;
    const Wb = g.Hb * ratio, { Hb, D } = g;
    const heb = HEBREW.test(sp.title ?? '');
    const side = heb ? 90 : -90; // Hebrew books are bound on the right
    const spineFace = `<div class="sp-face sp-spine" style="width:${D}px; height:${Hb}px; left:${(Wb - D) / 2}px;
      transform: rotateY(${side}deg) translateZ(${Wb / 2}px)">
      ${pixelsTurned(g, g.rot)}</div>`;
    const pages = `<div class="sp-face sp-pages" style="width:${D}px; height:${Hb}px; left:${(Wb - D) / 2}px;
      transform: rotateY(${-side}deg) translateZ(${Wb / 2}px)"></div>`;
    const frontFace = front ? `<div class="sp-face sp-front" style="transform: translateZ(${D / 2}px)"><img src="${esc(sp.front)}" alt=""></div>`
      : `<div class="sp-face sp-front sp-missing" style="transform: translateZ(${D / 2}px)">
          <b dir="auto">${esc(sp.title ?? '')}</b><span>${t('shelf.no_front')}</span>
          ${stripUnder(g, Wb)}
          ${onAddCover ? `<button type="button" class="cam-icon" aria-label="${esc(t('shelf.add_front'))}" title="${esc(t('shelf.add_front'))}">📷</button>` : ''}</div>`;
    const backFace = sp.back ? `<div class="sp-face sp-back" style="transform: rotateY(180deg) translateZ(${D / 2}px)"><img src="${esc(sp.back)}" alt=""></div>`
      : `<div class="sp-face sp-back sp-missing" style="transform: rotateY(180deg) translateZ(${D / 2}px)"></div>`;
    book.style.cssText = `width:${Wb}px; height:${Hb}px; margin:${-Hb / 2}px 0 0 ${-Wb / 2}px;`;
    book.innerHTML = spineFace + pages + frontFace + backFace;
    book.querySelector('.cam-icon')?.addEventListener('click', (e) => { e.stopPropagation(); onAddCover(sp); });
    return { Wb, D, side };
  }
  // Turned by deg, pushed back so the face towards us stays where the spine was (perspective).
  const at = (deg, z) => `translateZ(${-z}px) rotateY(${deg}deg)`;
  async function turn(to, z, ms) {
    const from = pose;
    pose = { ...pose, deg: to, z };
    await anim(book, [{ transform: at(from.deg, from.z) }, { transform: at(to, z) }], ms);
  }

  const anim = (node, frames, ms, easing = 'ease-in-out') => node.animate(frames, { duration: ms * speed, easing, fill: 'forwards' }).finished.catch(() => {});
  const hold = async (ms, my) => { await sleep(ms); return my === gen && !dead; };
  const stopAll = () => { for (const a of el.getAnimations({ subtree: true })) a.finish(); };

  async function pull(i, my) {
    const sp = spines[i];
    const g = geometry(sp);
    caption(i);
    gap.setAttribute('points', pts(sp.poly));
    el.querySelectorAll('.sp-out').forEach((p) => p.classList.toggle('on', Number(p.dataset.i) === i));
    stage.classList.add('out');
    // The spine lifts out of its place and glides to the middle, upright.
    Object.assign(lift.style, { left: `${g.box.left}px`, top: `${g.box.top}px`, width: `${g.box.width}px`, height: `${g.box.height}px` });
    px.setAttribute('style', g.bg);
    lift.hidden = false;
    const dx = g.W / 2 - (g.box.left + g.box.width / 2), dy = g.H / 2 - (g.box.top + g.box.height / 2);
    const { k } = g;
    const upright = ` rotate(${g.rot.toFixed(1)}deg)`;
    const built = buildBook(sp, g); // the cover loads while the spine moves
    await anim(lift, [{ transform: 'none' }, { transform: 'translate(0, -4%) scale(1.08)', offset: 0.3 },
      { transform: `translate(${dx}px, ${dy}px) scale(${k})${upright}` }], 900);
    const { Wb, D, side } = await built;
    if (my !== gen || dead) return;
    // The spine becomes the book's spine face; the book turns to its front cover, then its back.
    pose = { deg: -side, z: Wb / 2, Wb, D, side }; // facing us: the spine
    book.style.transform = at(pose.deg, pose.z);
    lift.hidden = true;
    book.hidden = false;
    await turn(0, D / 2, 900);
    if (!await hold(1800, my) || !sp.back) return;
    await turn(side * 2, D / 2, 1100);
    if (!await hold(1800, my)) return;
    await turn(side * 4, D / 2, 1100);
    pose.deg = 0;
  }

  async function putBack(i) {
    const sp = spines[i];
    const g = geometry(sp);
    if (pose && !book.hidden) {
      const to = -pose.side; // back to the spine, the short way round
      while (pose.deg - to > 180) pose.deg -= 360;
      while (to - pose.deg > 180) pose.deg += 360;
      await turn(to, pose.Wb / 2, 450);
    }
    book.hidden = true; book.getAnimations().forEach((a) => a.cancel());
    lift.hidden = false;
    const dx = g.W / 2 - (g.box.left + g.box.width / 2), dy = g.H / 2 - (g.box.top + g.box.height / 2);
    const { k } = g;
    await anim(lift, [{ transform: `translate(${dx}px, ${dy}px) scale(${k}) rotate(${g.rot.toFixed(1)}deg)` }, { transform: 'none' }], 550, 'ease-in');
    lift.hidden = true; lift.getAnimations().forEach((a) => a.cancel());
    stage.classList.remove('out');
    gap.setAttribute('points', '');
  }

  async function show(i) {
    if (dead || !spines.length) return;
    i = Math.max(0, Math.min(spines.length - 1, i));
    const my = ++gen;
    stopAll();
    if (out && cur >= 0) await putBack(cur);
    if (my !== gen || dead) return;
    cur = i; out = true;
    if (!one && !closeLayer) closeLayer = backCloses(() => { closeLayer = null; gen++; stopAll(); if (out) { out = false; putBack(cur); } });
    preload(i);
    await pull(i, my);
  }
  const preload = (i) => { for (const j of [i - 1, i + 1]) { const s = spines[j]; if (s?.front) loadImg(s.front); if (s?.back) loadImg(s.back); } };
  const step = (d) => { if (spines.length) show(cur < 0 ? 0 : (cur + d + spines.length) % spines.length); };

  // Swipe: left brings the book to the right of this one (the photo's own sides, in Hebrew too).
  // Fingers use touch events: a real swipe drifts a little up or down, and the browser then takes it as a
  // scroll and cancels the pointer events (pointerup never comes). Once a move is mostly sideways we keep it.
  const swipe = (dx, dy) => { if (!one && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.2) { step(dx < 0 ? 1 : -1); return true; } return false; };
  let t0 = null;
  stage.addEventListener('touchstart', (e) => { const t = e.touches[0]; t0 = e.touches.length === 1 ? { x: t.clientX, y: t.clientY, side: false } : null; }, { passive: true });
  stage.addEventListener('touchmove', (e) => {
    if (!t0 || one) return;
    const t = e.touches[0], dx = t.clientX - t0.x, dy = t.clientY - t0.y;
    if (!t0.side && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) t0.side = true;
    if (t0.side && e.cancelable) e.preventDefault();
  }, { passive: false });
  stage.addEventListener('touchend', (e) => {
    if (!t0) return;
    const t = e.changedTouches[0], s0 = t0; t0 = null;
    if (swipe(t.clientX - s0.x, t.clientY - s0.y)) return;
    if (Math.abs(t.clientX - s0.x) < 12 && Math.abs(t.clientY - s0.y) < 12) {
      const hit = document.elementFromPoint(t.clientX, t.clientY)?.closest?.('.sp-out');
      if (hit && !one) { e.preventDefault(); show(Number(hit.dataset.i)); }
    }
  });
  stage.addEventListener('touchcancel', () => { t0 = null; });
  // Mouse.
  let downX = null, downY = null;
  stage.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') { downX = e.clientX; downY = e.clientY; } });
  stage.addEventListener('pointerup', (e) => {
    if (e.pointerType !== 'mouse' || downX == null) return;
    const dx = e.clientX - downX, dy = e.clientY - downY;
    downX = null;
    if (swipe(dx, dy)) return;
    const hit = e.target.closest?.('.sp-out');
    if (hit && !one) show(Number(hit.dataset.i));
  });
  stage.addEventListener('dragstart', (e) => e.preventDefault());
  el.querySelector('.sp-prev')?.addEventListener('click', () => step(-1));
  el.querySelector('.sp-next')?.addEventListener('click', () => step(1));
  el.querySelector('.sp-again')?.addEventListener('click', () => show(cur < 0 ? start : cur));
  const onKey = (e) => {
    if (one || e.target.closest?.('input, textarea')) return;
    if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
  };
  document.addEventListener('keydown', onKey);
  const onResize = () => fit();
  addEventListener('resize', onResize);

  ready.then(() => { fit(); if (!dead && spines.length) show(start); });

  return {
    show,
    update(i, patch) { Object.assign(spines[i], patch); if (i === cur) { gen++; stopAll(); out = true; pull(i, gen); } },
    destroy() { dead = true; gen++; document.removeEventListener('keydown', onKey); removeEventListener('resize', onResize); },
  };
}
