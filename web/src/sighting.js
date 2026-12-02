// "Still here", "I took it", "Not there" for one book at one library: asked to confirm, sent with
// the reader's position when the phone gives it. Used by the library page (only "I took it" on
// each row, SFR-LP-05) and the book page (all three).
import { api, getMe } from './api.js';
import { confirmDialog, getPosition, toast, thanks } from './ui.js';
import { t } from './i18n.js';

// Returns the sighting's status ('approved' / 'pending'), or null when nothing was sent.
export async function reportSighting({ code, bookId, kind, title, label }) {
  const me = await getMe();
  if (!me) { location.href = `/login?next=${encodeURIComponent(location.pathname)}`; return null; }
  if (!await confirmDialog(t(`loc.confirm_${kind}`, { title }), label)) return null;
  const form = new FormData();
  form.append('book_id', bookId);
  form.append('kind', kind);
  try { const p = await getPosition({ timeout: 8000 }); form.append('lat', p.lat); form.append('lon', p.lon); } catch {}
  try {
    const r = await api(`/api/locations/${code}/sightings`, { method: 'POST', form });
    const ok = r.sighting.status === 'approved';
    const each = { seen: me.points?.sighting, taken: me.points?.taken, gone: me.points?.gone }[kind] ?? 0;
    thanks(t(ok ? 'loc.thanks_updated' : 'loc.thanks_review'), ok ? { points: r.sighting.points } : { later: each });
    return r.sighting.status;
  } catch (err) { toast(err.message); return null; }
}
