// Was Seferehov opened on this phone before this visit? Read once, before anything else writes
// to storage (imported first in main.js). A sticker's QR (views/sticker.js) welcomes a first-time
// visitor before showing the library; someone who knows the app goes straight to it.
const KEY = 'seferehov:seen';
const OLDER = ['seferehov:me', 'seferehov:mapView', 'seferehov:lang', 'seferehov:comicSeen'];
let before = false;
try {
  before = [KEY, ...OLDER].some((k) => localStorage.getItem(k) != null);
  localStorage.setItem(KEY, '1');
} catch { /* private mode: every visit is a first one */ }
export const seenBefore = () => before;
