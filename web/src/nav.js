import { scrollPos } from './frame.js';
// The app's history: a stack of screens with the map at the bottom (Ami, 22 Nov 2026; until
// then it held only the map and one screen, so back from a book skipped its library).
//
// Each history entry's state carries the trail of screens under it, the map first:
//   { depth, trail: [..., url], scroll }
// Rules:
// - A link to another screen adds a step, so the phone's back button returns to the screen it
//   came from: map → library → book → back → library → back → map → back leaves the app.
// - Going to a screen already in the trail (the map, "← back to the library", the library after
//   its edit is saved) goes back down to it instead of piling up a copy: no loops of
//   library → book → library → book to press back through.
// - replace: a redirect (sign-in, a merged library), the book pager (next/previous book) and a
//   search being typed take the current step's place.
// - Back returns to where the screen was scrolled to.
const MAX_TRAIL = 50; // urls kept for lookup; depth still counts every step

const urlOf = (loc) => loc.pathname + loc.search + loc.hash;

// The state for an entry whose state predates the trail (or has none).
export function stateFor(state, here) {
  if (state?.trail) return state;
  if (new URL(here, 'https://x').pathname === '/') return { ...state, depth: 0, trail: [here] };
  if (state?.overMap) return { ...state, depth: 1, trail: ['/', here] }; // older versions
  return null;
}

// What navigate() does, without touching the browser (unit-tested).
//   { go: -n }               back down to a screen already in the trail
//   { push: state, url }     a new step
//   { replace: state, url }  in place of the current step
export function plan(state, here, to, { replace = false } = {}) {
  const s = stateFor(state, here) ?? { depth: 0, trail: [here] };
  const toPath = new URL(to, 'https://x').pathname;
  const top = s.trail.length - 1;
  if (to !== here) {
    // The map is always the bottom step.
    if (toPath === '/' && s.depth > 0) return { go: -s.depth };
    if (toPath === '/' && s.depth === 0) replace = true;
    const k = s.trail.lastIndexOf(to, top - 1);
    if (k >= 0 && s.depth - (top - k) >= 0) return { go: k - top };
  }
  const { scroll, layer, step, ...rest } = s;
  if (replace || to === here) return { replace: { ...rest, trail: [...s.trail.slice(0, -1), to] }, url: to };
  return { push: { ...rest, depth: s.depth + 1, trail: [...s.trail, to].slice(-MAX_TRAIL) }, url: to };
}

export function navigate(to, { replace = false } = {}) {
  // A picture viewer open over the screen goes with it. Its history step is reused: the new
  // screen takes its place, or a step back counts it.
  // The steps over this screen: picture viewers, the map's sheet.
  const layers = dropLayer();
  const here = urlOf(location);
  const p = plan(history.state, here, to, { replace });
  // Remember where this screen was scrolled to, for coming back to it.
  if (!p.replace && !layers) history.replaceState({ ...(stateFor(history.state, here) ?? { depth: 0, trail: [here] }), scroll: scrollPos() }, '');
  if (p.go) { // popstate renders the screen
    arriving = new URL(to, 'https://x').search ? to : null; // the map with a search (/?q=…): the step it lands on gets this address
    history.go(p.go - layers);
    return;
  }
  history[p.push && !layers ? 'pushState' : 'replaceState'](p.push ?? p.replace, '', p.url);
  window.dispatchEvent(new Event('seferehov:navigate'));
}

// Changes the address of the current step without drawing (the screen has done it itself).
export function replaceUrl(url) {
  history.replaceState(plan(history.state, urlOf(location), url, { replace: true }).replace ?? history.state, '', url);
}

// Opened straight on an inner page (a shared link, a search result): put the map under it.
// Entries from older versions get a trail.
export function mapUnderneath() {
  const here = urlOf(location);
  const s = stateFor(history.state, here);
  if (s) { if (s !== history.state) history.replaceState(s, ''); return; }
  history.replaceState({ depth: 0, trail: ['/'] }, '', '/');
  history.pushState({ depth: 1, trail: ['/', here] }, '', here);
}

// Where to scroll after a back/forward step has drawn its screen (null: the top).
export const savedScroll = () => history.state?.scroll ?? null;

// Going back down to a screen with an address of its own (navigate('/?q=…') from a screen above
// the map): main.js gives the entry it lands on this address before drawing it.
let arriving = null;
export function takeArrival() { const a = arriving; arriving = null; return a; }

// A full-screen layer (the picture viewer) takes one history step, so back closes it.
// Returns close(): call it to close the layer from a button.
const layersIn = (state) => Number(state?.layer) || 0; // older entries have layer: true (one)
export function backCloses(onClose) {
  history.pushState({ ...history.state, layer: layersIn(history.state) + 1 }, '', location.href);
  layers.push(onClose);
  return () => { if (layers.at(-1) === onClose) history.back(); };
}
// Layers over layers (a sheet over a book pulled out of the shelf): Back closes the top one.
const layers = [];
// popstate: true when it only closed a layer or moved between a screen's own steps (the screen
// stays as it is).
export function closeLayer() {
  if (layers.length) {
    layers.pop()();
    return true;
  }
  if (stepsShow && (history.state?.step || location.pathname === '/')) { stepsShow(history.state?.step ?? null); return true; }
  return false;
}
// Leaving the screen: close the layers that are open. Returns how many history entries the layers
// and steps over the screen take (navigate() goes back past them, or takes the top one's place).
function dropLayer() {
  const open = layers.splice(0).reverse();
  const n = layersIn(history.state);
  if (n) for (const f of open) f();
  return n;
}

// A screen's own steps in history (the map's sheet: search results, a library, the sheet raised):
// each one is an entry over the screen, so the phone's Back goes down one step at a time. The
// screen draws them itself: onSteps(show) is called with the step of the entry Back or Forward
// lands on (null: the screen with no step). An entry's step also lets the screen draw it again
// when it is opened from history later (back from a book to the library it was opened from).
let stepsShow = null;
export function onSteps(show) {
  stepsShow = show;
  return () => { if (stepsShow === show) stepsShow = null; };
}
export const currentStep = () => history.state?.step ?? null;
export function pushStep(step, url = urlOf(location)) {
  history.pushState({ ...history.state, layer: layersIn(history.state) + 1, step }, '', url);
}
export function replaceStep(step, url = urlOf(location)) {
  history.replaceState({ ...history.state, step }, '', url);
}
