import { navigate } from '../nav.js';

// The search page was retired into the map's search box (stage 1 of docs/UX_REDESIGN_PLAN.md,
// 1 Dec 2026). Its links (/search?q=&km=&at=lat,lon&from=) still work: they open the map with
// the words in the box and, with a place, the map there.
const ZOOM_FOR_KM = { 1: 15, 5: 13, 20: 11, 50: 10 };

export function mapSearchUrl(query) {
  const p = new URLSearchParams();
  const q = (query.get('q') ?? '').trim();
  if (q) p.set('q', q);
  const at = (query.get('at') ?? '').split(',').map(Number);
  if (at.length === 2 && at.every(Number.isFinite)) p.set('at', `${at[0]},${at[1]},${ZOOM_FOR_KM[query.get('km')] ?? 13}`);
  const s = p.toString();
  return s ? `/?${s}` : '/';
}

export default function searchView(root, _, query) {
  navigate(mapSearchUrl(query), { replace: true });
}
