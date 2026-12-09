import { api, getMe } from '../api.js';
import { esc, getPosition, timeAgo, toast, thanks, avatarHtml, noStringsNote, dialog } from '../ui.js';
import { reportSighting } from '../sighting.js';
import { bookPic } from '../bookpic.js';
import { wireSummary } from './libsheet.js';
import { navigate } from '../nav.js';
import { t, lang } from '../i18n.js';
import { rememberList } from '../pager.js';
import { bookShots, coversTarget } from '../shots.js';

const STATES = ['ok', 'messy', 'damaged', 'empty', 'missing'];
const STALE_MS = 182 * 86400_000; // not seen for half a year: maybe gone

// preloaded: the library's answer when the map's sheet already has it (views/libsheet.js).
export default async function locationView(root, [code], _query = null, preloaded = null) {
  root.innerHTML = `<section class="page"><p class="muted">${t('loading')}</p></section>`;
  let data;
  try { data = preloaded ?? await api(`/api/locations/${code}`); } catch (e) {
    if (e.body?.error === 'merged') return navigate(`/l/${e.body.code}`, { replace: true });
    root.innerHTML = `<section class="page"><h1>${t('loc.notfound')}</h1><p>${t(e.status === 404 ? 'loc.notfound_404' : 'offline')}</p><p><a href="/">${t('back.map')}</a></p></section>`;
    return;
  }
  const { location: l, books, taken = [], activity, my_pending, my_pending_edits, my_scans = [], spines = [], help_n: helpN = 0 } = data;
  const readyScan = my_scans.find((x) => x.status === 'done');
  const busyScan = my_scans.find((x) => x.status === 'queued' || x.status === 'processing');
  const me = await getMe();
  const nav = `https://www.google.com/maps/dir/?api=1&destination=${l.lat},${l.lon}`;
  // A positive line: when its shelves were last photographed and how many books are known.
  const coverage = [data.last_photo_at ? t('ls.photographed', { when: timeAgo(data.last_photo_at) })
    : l.last_check ? '' : l.last_checked_at ? t('loc.checked', { when: timeAgo(l.last_checked_at) }) : t('ls.not_photographed'),
  books.length ? t('loc.known', { n: books.length }) : ''].filter(Boolean).join(' · ');
  const noFront = books.filter((b) => b.lacks_front).length;
  const noBack = books.filter((b) => b.lacks_back).length;
  const pts = data.cover_points ?? { front: 30, back: 40 };

  root.innerHTML = `
  <section class="page">
    ${l.photo ? `<img class="hero" src="${l.photo.url}" alt="${t('loc.photo_alt')}">` : ''}
    <h1>${esc(l.name || t('free_library'))}</h1>
    ${l.name_auto ? `<p class="muted small">${t('loc.auto_name_html', { href: `/l/${l.code}/edit` })}</p>` : ''}
    ${l.status === 'pending' ? `<p class="note">${t('loc.pending')}</p>` : ''}
    ${l.status === 'removed' ? `<p class="note">${t('loc.removed')}</p>` : ''}
    ${l.restricted ? `<p class="note">${t('loc.restricted')}</p>` : ''}
    ${l.description ? `<p class="desc">${esc(l.description)}</p>` : ''}
    <p class="muted">${[coverage, l.last_check ? t('loc.checked_state', { when: timeAgo(l.last_check.at), state: t(`loc.state.${l.last_check.state}`) }) : '']
      .filter(Boolean).join(' · ')}
      · ${t('loc.code')} <strong dir="ltr">${l.code}</strong>${l.source === 'osm' ? ` · ${t('loc.from_osm_html', { url: l.osm })}` : ''}</p>
    ${l.place ? `<p><a href="/p/${l.place.id}-${l.place.slug}">${esc(t('seo.place_h1', { inPlace: t('seo.in', (lang() === 'he' && l.place.name_he) || l.place.name) }))}</a></p>` : ''}
    <div class="ls-actions loc-actions">
      <a class="btn primary" href="/l/${l.code}/add">📷 ${t('ls.photo')}</a>
      <a class="btn" href="${nav}" target="_blank" rel="noopener">🧭 ${t('ls.navigate')}</a>
      <button type="button" class="btn ls-more-btn" aria-haspopup="true" aria-expanded="false" aria-label="${esc(t('ls.more'))}">⋯</button>
    </div>
    <p class="muted small even-one">${t('loc.even_one')}</p>
    <ul class="ls-more" hidden>
      <li><a href="/l/${l.code}/edit">${t('loc.edit')}</a></li>
      <li><a href="/l/${l.code}/edit?removed=1">🚫 ${t('ls.gone')}</a></li>
      <li><a href="/api/locations/${l.code}/sign?lang=${lang()}" target="_blank">🖨️ ${t('ls.sign')}</a></li>
    </ul>
    <p><button class="btn" id="check">${t('loc.still_here')}</button></p>
    ${my_pending ? `<p class="note">${t('loc.my_pending', { n: my_pending })}</p>` : ''}
    ${my_pending_edits ? `<p class="note">${t('loc.my_pending_edits', { n: my_pending_edits })}</p>` : ''}
    ${readyScan ? `<p><a class="btn primary" href="/l/${l.code}/check">${t('loc.scan_ready')}</a></p>`
      : busyScan ? `<p class="note"><a href="/queue">${t('loc.scan_waiting')}</a></p>` : ''}
    ${helpN ? `<p class="note"><a href="/l/${l.code}/help">${t('hc.loc_line', { n: helpN })}</a></p>` : ''}
    ${noStringsNote()}

    ${spines.length ? `<h2>📕 ${t('spines.title')} <span class="count">${spines.length}</span></h2>
    <p>${t('spines.lead')}</p>
    <ul class="check-fresh" id="spines">${spines.map((i) => `<li data-item="${i.id}">
      <a href="${esc(i.frame || i.crop)}" target="_blank" class="spine"><img src="${esc(i.crop)}" alt="" loading="lazy"></a>
      <p dir="auto"><b>${esc(i.title)}</b>${i.author ? ` · ${esc(i.author)}` : ''} <span class="muted small">· ${timeAgo(i.created_at)}${i.mine ? ` · ${t('spines.yours')}` : ''}</span></p>
      <p><button class="btn primary small" data-covers="${i.id}">📷 ${t('check.take_out')}</button></p></li>`).join('')}</ul>
    <div class="shots" id="shots" hidden></div>` : ''}

    <h2>${t('loc.shelf')} <span class="count">${books.length}</span></h2>
    ${books.length ? '' : `<p class="muted">${t('loc.no_books')}</p>`}
    ${books.length && data.last_photo_at ? `<p><a class="btn" href="/l/${l.code}/shelf">📚 ${t('shelf.see')}</a></p>` : ''}
    ${noFront || noBack ? `<div class="note covers-card"><p>📷 ${[noFront ? t('loc.covers_front', { n: noFront }) : '', noBack ? t('loc.covers_back', { n: noBack }) : '']
      .filter(Boolean).join(t('loc.covers_and'))}. ${t('loc.covers_points', pts)}</p>
      <p><a class="btn primary small" href="/l/${l.code}/add">📸 ${t('capture.start')}</a></p></div>` : ''}
    <ul class="books">
      ${books.map((b) => `
        <li data-id="${b.id}"${Date.now() - new Date(b.last_seen) > STALE_MS ? ' class="stale"' : ''}>
          ${bookPic(b, { href: `/l/${l.code}/b/${b.id}`, attrs: 'data-book' }).cover}
          <div class="meta">
            <a href="/l/${l.code}/b/${b.id}" class="title-link" data-book><strong>${esc(b.title)}</strong></a>
            <span>${esc(b.authors.join(', '))}${b.year ? ` · ${b.year}` : ''}</span>
            <span class="muted small">${t('loc.seen', { when: timeAgo(b.last_seen) })}${b.lacks_front ? ` · <span title="${esc(t('loc.no_front'))}" aria-label="${esc(t('loc.no_front'))}">📷</span>` : ''}</span>
            ${b.missed_visits ? `<span class="tag muted small" title="${esc(t('loc.missed', { n: b.missed_visits }))}">❔ ${t('loc.missed_tag')}</span>` : ''}
            ${b.waiting?.others ? `<span class="waiting">👥 ${t('watch.waiting', { n: b.waiting.others, mine: b.waiting.mine })}</span>` : ''}
            <span class="row"><button class="chip" data-kind="taken">${t('loc.took')}</button>${b.spine ? ` <a class="small" href="/l/${l.code}/shelf?book=${b.id}">📍 ${t('shelf.where')}</a>` : ''}</span>
          </div>
          ${bookPic(b, { href: `/l/${l.code}/b/${b.id}`, attrs: 'data-book' }).strip}
        </li>`).join('')}
    </ul>

    ${taken.length ? `<h2>${t('loc.taken_title')} <span class="count">${taken.length}</span></h2>
    <ul class="books taken">${taken.map((b) => `
        <li>
          <a href="/l/${l.code}/b/${b.id}" class="cover-link" data-book>${b.cover_url ? `<img src="${esc(b.cover_url)}" alt="" loading="lazy">` : '<div class="nocover">📖</div>'}</a>
          <div class="meta">
            <a href="/l/${l.code}/b/${b.id}" class="title-link" data-book><strong>${esc(b.title)}</strong></a>
            <span>${esc(b.authors.join(', '))}${b.year ? ` · ${b.year}` : ''}</span>
            <span class="muted">${t(b.kind === 'gone' ? 'loc.gone_when' : 'loc.taken_when', { when: timeAgo(b.taken_at) })}</span>
            ${b.waiting?.others ? `<span class="waiting">👥 ${t('watch.waiting', { n: b.waiting.others, mine: b.waiting.mine })}</span>` : ''}
          </div>
        </li>`).join('')}</ul>` : ''}

    ${activity.length ? `<h2>${t('loc.activity')}</h2><ul class="activity">${activity.map((a) =>
      `<li>${avatarHtml({ avatar: a.avatar, name: a.who }, 22)} ${t(`activity.${a.kind}_html`, { who: esc(a.who), title: esc(a.title) })} · ${timeAgo(a.created_at)}</li>`).join('')}</ul>` : ''}

  </section>`;

  const needLogin = () => { if (!me) { location.href = `/login?next=${encodeURIComponent(location.pathname)}`; return true; } };

  root.querySelector('#check').onclick = async (e) => {
    if (needLogin()) return;
    const ok = await dialog({
      title: t('loc.check_title'),
      html: `<p class="muted small">${t('loc.check_lead')}</p><div class="choices">${STATES.map((s, i) =>
        `<label><input type="radio" name="state" value="${s}" ${i ? '' : 'checked'}> ${t(`loc.state.${s}`)}</label>`).join('')}</div>`,
      ok: t('loc.check_send'), cancel: t('cancel'),
      read: (el) => el.querySelector('input[name=state]:checked').value,
    });
    if (!ok) return;
    e.target.disabled = true;
    try {
      const p = await getPosition();
      const r = await api(`/api/locations/${code}/check`, { method: 'POST', json: { ...p, state: ok } });
      if (ok === 'missing') { toast(t('loc.missing_next')); navigate(`/l/${code}/edit?removed=1`); return; }
      thanks(t('loc.thanks_checked'), { points: r.points });
    } catch (err) {
      toast(err.body?.error === 'too_far' ? t('loc.too_far') : err.message);
      e.target.disabled = false;
    }
  };

  rememberList(root);

  // Spines nobody could identify yet: whoever is here takes the book out for its covers.
  let shots = null;
  const spineList = root.querySelector('#spines');
  if (spineList) {
    shots = bookShots({ on: root, panel: root.querySelector('#shots') });
    spineList.onclick = async (e) => {
      const c = e.target.closest('[data-covers]');
      if (!c || needLogin()) return;
      const li = c.closest('li');
      const pos = await getPosition({ timeout: 8000 }).catch(() => null);
      shots.start({ single: true, intro: t('check.covers_intro', { title: esc(li.querySelector('b').textContent) }), target: coversTarget({ code, kind: 'seen', pos, replaces: c.dataset.covers }),
        sent: () => { li.remove(); toast(t('spines.sent')); return null; } });
    };
  }

  wireSummary(root);
  root.querySelector('.books').onclick = async (e) => {
    const btn = e.target.closest('button[data-kind]');
    if (!btn) return;
    const li = btn.closest('li');
    const title = books.find((b) => String(b.id) === li.dataset.id)?.title ?? '';
    const status = await reportSighting({ code, bookId: li.dataset.id, kind: btn.dataset.kind, title: esc(title), label: btn.textContent });
    if (status === 'approved') li.remove();
  };
  return () => shots?.stop();
}
