// "Still here", "I took it", "Not there" for one book at one library: asked to confirm, sent with
// the reader's position when the phone gives it. Used by the library page (only "I took it" on
// each row, SFR-LP-05) and the book page (all three).
import { api, getMe } from './api.js';
import { confirmDialog, getPosition, toast } from './ui.js';
import { t } from './i18n.js';

// Returns the sighting's status ('approved' / 'pending'), or null when nothing was sent.
export async function reportSighting({ code, bookId, kind, title, label }) {
  if (!await getMe()) { location.href = `/login?next=${encodeURIComponent(location.pathname)}`; return null; }
  if (!await confirmDialog(t(`loc.confirm_${kind}`, { title }), label)) return null;
  const form = new FormData();
  form.append('book_id', bookId);
  form.append('kind', kind);
  try { const p = await getPosition({ timeout: 8000 }); form.append('lat', p.lat); form.append('lon', p.lon); } catch {}
  try {
    const r = await api(`/api/locations/${code}/sightings`, { method: 'POST', form });
    toast(t(r.sighting.status === 'approved' ? 'loc.thanks_updated' : 'loc.thanks_review'));
    return r.sighting.status;
  } catch (err) { toast(err.message); return null; }
}
