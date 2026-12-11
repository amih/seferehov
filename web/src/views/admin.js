import { api, getMe } from '../api.js';
import { navigate, replaceUrl } from '../nav.js';
import { esc, toast, confirmDialog, photoPlaceText } from '../ui.js';
import { lang } from '../i18n.js';
import { tracked } from '../analytics.js';
import { todoTabs } from '../todo.js';

// For the admin only (English): the public pages search engines see, cover texts that
// wait for a check, readers' reviews (to hide one), how the app is used (counts) with
// Matomo's visitor numbers, and the readers one by one.
const TABS = [['pages', 'Search pages'], ['texts', 'Cover texts'], ['reviews', 'Reviews'], ['stats', 'Activity'], ['readers', 'Readers'], ['mail', 'Mail log'], ['blocks', 'Blocks'], ['camera', 'Camera'], ['queue', 'Queue'], ['notes', 'Shelf notes']];

export default async function adminView(root) {
  const me = await getMe();
  if (!me) return navigate('/login?next=/admin', { replace: true });
  if (me.trust_level < 3) { root.innerHTML = '<section class="page"><h1>Admins only</h1></section>'; return; }
  let tab = location.hash.slice(1) || 'pages';
  let data = null;

  root.innerHTML = `<section class="page admin" dir="ltr" lang="en">
    <div dir="auto" lang="${lang()}">${todoTabs('texts')}</div>
    <h1>Admin</h1>
    <p class="row"><a class="btn small" href="/admin/trace">🔬 Traces: every AI stage of each scan</a> <a class="btn small" href="/admin/outlines">✏️ Spine outlines: draw and fix</a> <a class="btn small" href="/admin/spine-check">🔎 Spine check: tag the cut-outs the lab asks about</a></p>
    <div class="seg" id="tabs">${TABS.map(([k, label]) => `<button data-k="${k}">${label}</button>`).join('')}</div>
    <div id="body"><p class="muted">Loading…</p></div></section>`;
  const body = root.querySelector('#body');
  root.querySelector('#tabs').onclick = (e) => {
    const b = e.target.closest('[data-k]');
    if (!b) return;
    tab = b.dataset.k;
    replaceUrl(`${location.pathname}${location.search}#${tab}`);
    show();
  };

  const n = (x) => Number(x ?? 0).toLocaleString('en');
  const day = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const country = (cc) => { try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(cc); } catch { return cc; } };
  const he = lang() === 'he';
  // The readers, mail log and blocks parts in the reader's language (the rest of /admin is English).
  const L = (en, heText) => (he ? heText : en);
  const place = (g) => (g ? esc([g.city, g.cc].filter(Boolean).join(', ')) : '—');
  const when = (d) => (d ? new Date(d).toLocaleString(he ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
  const openReader = Number(new URLSearchParams(location.search).get('reader')) || null;
  const table = (head, rows) => `<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

  function pages() {
    const s = data.seo;
    return `<p>Everything here is in the <a href="${esc(s.sitemap)}" target="_blank">sitemap</a>. Pages render from the live database; ?lang=en gives the English version.</p>
      <div class="stat-row">${[['Countries', s.counts.countries], ['Towns', s.counts.places], ['Libraries', s.counts.libraries], ['Books', s.counts.books]]
        .map(([k, v]) => `<div class="stat"><b>${n(v)}</b><span>${k}</span></div>`).join('')}</div>
      <details open><summary><h2>Books (${n(s.counts.books)})</h2></summary>
        ${table(['Book', 'Code', 'Covers', 'Blurb', 'Cover text', 'Updated'], s.books.map((b) => [
          `<a href="${esc(b.path)}" dir="auto">${esc(b.title)}</a><br><span class="muted small" dir="auto">${esc((b.authors ?? []).join(', '))}</span>`,
          b.isbn13 ? `ISBN ${b.isbn13}` : b.danacode ? `Danacode ${b.danacode}` : '—',
          b.catalog_cover ? '✓' : '—', b.blurb ? '✓' : '—', b.texts ? `✓ ${b.texts}` : '—', b.lastmod ? day(b.lastmod) : '']))}</details>
      <details><summary><h2>Libraries with books or added by readers (${n(s.libraries.length)})</h2></summary>
        ${table(['Library', 'Town', 'Books', 'Last report'], s.libraries.map((l) => [
          `<a href="/l/${l.code}" dir="auto">${esc(l.name || l.code)}</a>`, esc((he && l.place_he) || l.place || ''), n(l.books), l.last_report ? day(l.last_report) : '—']))}</details>
      <details><summary><h2>Towns (${n(s.counts.places)}, top ${s.places.length})</h2></summary>
        ${table(['Town', 'Country', 'Libraries'], s.places.map((p) => [
          `<a href="/p/${p.id}-${p.slug}">${esc(p.name)}</a>${p.name_he ? ` <span dir="rtl">${esc(p.name_he)}</span>` : ''}`, esc(country(p.country)), n(p.n)]))}</details>
      <details><summary><h2>Countries (${n(s.counts.countries)})</h2></summary>
        ${table(['Country', 'Libraries'], s.countries.map((c) => [`<a href="/c/${c.cc.toLowerCase()}">${esc(country(c.cc))}</a>`, n(c.n)]))}</details>`;
  }

  async function texts() {
    const d = await api('/api/admin/cover-texts');
    return `<p>Text read from cover photos. English and other Latin-script covers are shown on the book page at once;
      Hebrew reads are rough, so they wait here. Fix the text if needed, then approve, or reject.</p>
      <p class="muted small">Shown: ${n(d.counts.shown)} · waiting for a check: ${n(d.counts.review)} · not read yet: ${n(d.counts.waiting)} (read when no shelf photos are waiting)</p>
      ${d.items.length ? d.items.map((i) => `<div class="card ocr-item" data-id="${i.id}">
        <a href="/uploads/${esc(i.path)}" target="_blank"><img src="/uploads/${esc(i.path)}" alt=""></a>
        <div><p>${i.book_id ? `<a href="/b/${i.book_id}" dir="auto">${esc(i.title)}</a>` : '<span class="muted">(no book)</span>'} · ${i.kind === 'back' ? 'back' : 'front'}</p>
          <textarea dir="auto" rows="10">${esc(i.ocr_text)}</textarea>
          <p class="row"><button class="btn primary" data-s="approved">✓ Approve</button><button class="btn danger" data-s="rejected">✕ Reject</button></p></div></div>`).join('')
        : '<p class="note">Nothing waits for a check.</p>'}`;
  }

  // Live-camera sessions: the phone (model · system · browser), where the time went
  // (holding, moving on, too fast, too dark, glare, waiting for the barcode), the photos
  // and how each was taken, the median time from "ready" to the photo, books (front →
  // back) and how fast the phone moved (shelf: px of a 160-px-wide copy per 0.15 s tick;
  // bucket tops 0.5 1 1.5 2 2.5 3 4 6 10, last = faster / lost). Below: each upload from
  // the outbox (waited on the phone, upload time, server time). Full numbers under "…".
  async function camera() {
    const { sessions, uploads } = await api('/api/admin/camera-sessions');
    const sec = (ms) => (ms == null ? '—' : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);
    const share = (st, k) => (st.ms && st.states?.[k] ? `${Math.round((100 * st.states[k]) / st.ms)}%` : '—');
    const tops = [0.5, 1, 1.5, 2, 2.5, 3, 4, 6, 10];
    const median = (hist) => {
      const n = hist.reduce((a, b) => a + b, 0);
      let c = 0;
      for (let i = 0; i < hist.length; i++) if ((c += hist[i]) >= n / 2) return i < tops.length ? `<${tops[i]}` : '>10';
      return '—';
    };
    const mid = (xs) => { const v = xs.filter((x) => x != null).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : null; };
    const when = (d) => esc(new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }));
    // Model · system · browser, from userAgentData (Android Chrome) or the user agent string (iPhone, others).
    const phone = (d, ua) => {
      const u = d?.uaData, s = d?.ua ?? ua ?? '';
      const model = u?.model || (/iPhone|iPad/.exec(s)?.[0]) || (/Android [\d.]+; ([^;)]+)/.exec(s)?.[1]) || '';
      const os = u?.platform ? `${u.platform} ${u.platformVersion ?? ''}`.trim()
        : /OS ([\d_]+) like Mac/.test(s) ? `iOS ${/OS ([\d_]+)/.exec(s)[1].replace(/_/g, '.')}` : (/Android [\d.]+/.exec(s)?.[0] ?? (/Windows|Mac OS X|Linux/.exec(s)?.[0] ?? ''));
      const m = /(CriOS|FxiOS|EdgA|SamsungBrowser|Firefox|Chrome|Version)\/([\d.]+)/.exec(s);
      const br = u?.fullVersionList?.find((b) => !/Not.?A.?Brand|Chromium/i.test(b.brand)) ?? (m && { brand: m[1].replace('Version', 'Safari'), version: m[2] });
      return [model, os, br ? `${br.brand} ${br.version.split('.')[0]}` : ''].filter(Boolean).join(' · ') || '?';
    };
    const kb = (b) => (b == null ? '—' : `${Math.round(b / 1024)} KB`);
    return `<p>Each time a live camera was used (no pictures, only numbers). Hold = waiting for the phone to steady at new books, next = moving on after a photo,
      hunt = waiting for a barcode close-up, wait = animation / settling. Photos: shelf steady / rough / leaving; covers still (2 still ticks) / best (sharpest of a
      moment) / button / file (camera app). Ready → photo = median time from the moment a photo could be taken to the photo.</p>
      <p>Algo: v0 = the timed holds (steady.js), burst-v1 = a steady moment, then a burst (still.js). To flash = median ms from reaching a
      shelf to the flash; s / shelf = session time ÷ shelves (photos not counting second photos of a place); tick gap = median ms between looks (planned 100–150).</p>
      ${sessions.length ? table(['When', 'Reader', 'Phone', 'Kind', 'Algo', 'Camera', 'Open', 'Time', 'Photos', 'Ready → photo', 'To flash', 's / shelf', 'Tick gap', 'Books (front→back)', 'Codes', 'Hold', 'Next', 'Too fast', 'Dark', 'Glare', 'Speed (median)', 'Ended', ''], sessions.map((c) => {
        const st = c.stats, ph = st.photos ?? [], by = (h) => ph.filter((p) => p.how === h).length, bk = st.books ?? [];
        const hows = [...new Set(ph.map((p) => p.how))].map((h) => `${h} ${by(h)}`).join(' / ');
        const codes = (st.events ?? []).filter((e) => e.e === 'code').length + bk.filter((b) => b.code === 'still').length;
        const shelves = ph.filter((p) => p.how !== 'extra' && p.how !== 'burst2').length;
        const hand = (st.events ?? []).find((e) => e.e === 'hand');
        const set = c.camera?.settings;
        return [when(c.created_at),
          c.user_id ? `<a href="/r/${c.user_id}">${esc(c.screen_name ?? `#${c.user_id}`)}</a>` : '—',
          esc(phone(c.device, c.ua)),
          esc(`${c.kind} · ${st.screen ?? st.detector ?? ''}`),
          esc(c.kind === 'capture' ? st.algo ?? 'v0' : '—'),
          esc(set ? `${set.width}×${set.height}${set.frameRate ? ` @${Math.round(set.frameRate)}` : ''}` : st.cam ?? '—'),
          st.openError ? `<b>${esc(st.openError)}</b>` : sec(st.openMs),
          sec(st.ms ?? 0), `<b>${ph.length}</b> <span class="muted small">${esc(hows)}</span>`,
          sec(mid(ph.map((p) => p.wait))),
          sec(mid(ph.map((p) => p.toFlash))),
          shelves && st.ms ? sec(st.ms / shelves) : '—',
          hand?.gapMs != null ? `${hand.gapMs} ms` : '—',
          bk.length ? `${bk.length} <span class="muted small">(${sec(mid(bk.map((b) => b.frontToBack)))})</span>` : '—',
          codes || '—',
          share(st, 'hold'), share(st, 'next'), share(st, 'fast'), share(st, 'dark'), share(st, 'glare'), st.ticks ? median(st.speed) : '—', esc(st.ended ?? ''),
          `<details><summary>…</summary><pre class="small">${esc(JSON.stringify({ ...st, device: c.device, camera: c.camera, ua: c.ua }, null, 1))}</pre></details>`];
      })) : '<p class="note">No camera sessions yet.</p>'}
      <h2>Uploads</h2>
      <p>Each try of an upload from the phone's outbox. On phone = stored on the phone → sent (no signal, batch still being taken);
        upload = sent → answer, on the phone; server = handling time.</p>
      ${uploads?.length ? table(['When', 'Reader', 'What', 'Size', 'On phone', 'Upload', 'Server', 'Try', 'Net', 'Status', 'Became'], uploads.map((u) => [
        when(u.created_at), esc(u.screen_name ?? '—'), esc(`${u.label ?? ''} · ${u.files ?? 0} files`), kb(u.bytes),
        sec(u.queued_ms), sec(u.client_ms), sec(u.server_ms), u.tries + 1, esc(`${u.sender ?? ''} ${u.net ?? ''}`), u.status,
        esc(u.result ? Object.entries(u.result).filter(([, v]) => v != null).map(([k, v]) => `${k} ${v}`).join(', ') : '')]))
        : '<p class="note">No uploads timed yet.</p>'}`;
  }

  async function reviews() {
    const d = await api('/api/admin/reviews');
    const q = { summary: 'In one sentence', liked: 'Liked', recommend_to: 'Recommend to', when: 'When' };
    return `<p>Newest written reviews. They are public at once; hide one that should not be.</p>
      ${d.reviews.length ? d.reviews.map((r) => `<div class="card review-admin${r.hidden ? ' muted' : ''}" data-review="${r.id}">
        <p><a href="/b/${r.book_id}" dir="auto">${esc(r.title)}</a> · <a href="/r/${r.user_id}">${esc(r.screen_name)}</a>
          ${r.rating ? '★'.repeat(r.rating) : ''} · ${day(r.updated_at)}${r.hidden ? ' · <b>hidden</b>' : ''}</p>
        ${Object.entries(r.answers).map(([k, v]) => `<p dir="auto"><span class="muted small">${q[k] ?? k}:</span> ${esc(v)}</p>`).join('')}
        <p><button class="btn small" data-hide="${r.hidden ? '0' : '1'}">${r.hidden ? 'Show again' : 'Hide'}</button></p></div>`).join('')
        : '<p class="note">No written reviews yet.</p>'}`;
  }

  async function readersTab() {
    const { readers } = await api('/api/admin/readers');
    const ago = (d) => {
      if (!d) return '—';
      const m = (Date.now() - new Date(d)) / 60000;
      return m < 60 ? `${Math.max(1, Math.round(m))} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : m < 2880 ? 'yesterday' : day(d);
    };
    const since = (d, days) => d && Date.now() - new Date(d) < days * 864e5;
    const count = (f) => readers.filter(f).length;
    const LEVEL = [L('new', 'חדש'), L('trusted', 'מהימן'), L('reviewer', 'בודק'), L('admin', 'מנהל')];
    // The trust level, set here (server/src/trust.js): admin only from ADMIN_EMAILS, never user 1.
    const trustCell = (r) => {
      const change = r.trust_change && `<br><span class="muted small">${{ auto_trust: L('trusted automatically', 'קיבל אמון אוטומטית'), set_trust: L('set by an admin', 'נקבע בידי מנהל'),
        clear_and_trust: L('cleared and trusted', 'נוקה וקיבל אמון') }[r.trust_change.action] ?? ''} ${day(r.trust_change.at)}</span>`;
      if (r.id === 1 || r.trust_level >= 3) return `${LEVEL[r.trust_level]}${change || ''}`;
      return `<select class="trust-pick" data-trust="${r.id}" aria-label="${L('Trust level', 'רמת אמון')}">${[0, 1, 2].map((l) =>
        `<option value="${l}"${l === r.trust_level ? ' selected' : ''}>${LEVEL[l]}</option>`).join('')}</select>${change || ''}`;
    };
    return `<div class="stat-row">${[['Readers', readers.length], ['Joined in 7 days', count((r) => since(r.created_at, 7))],
      ['In today', count((r) => since(r.last_seen, 1))], ['In this week', count((r) => since(r.last_seen, 7))],
      ['Did something', count((r) => r.scans + r.reports + r.home_books + r.reviews)], ['Phone alerts on', count((r) => r.phones)],
      [L('Suspects', 'חשודים'), count((r) => r.suspicion > 0 && !r.cleared_at)], [L('Blocked', 'חסומים'), count((r) => r.blocked)],
      [L('Trusted automatically', 'קיבלו אמון אוטומטית'), count((r) => r.trust_change?.action === 'auto_trust')]]
        .map(([k, v]) => `<div class="stat"><b>${n(v)}</b><span>${k}</span></div>`).join('')}</div>
      <p class="muted small">${L('Newest first. "Last in": last visit while signed in, or last report. Points: all time (this week). ▸ shows what a reader did, why they are suspected, and what you can do. Places from the IP (DB-IP, on our server): at sign-up → last seen.',
        'החדשים ראשונים. "נכנס לאחרונה": ביקור מחובר או דיווח אחרון. ▸ מראה מה הקורא עשה, למה הוא חשוד ומה אפשר לעשות. מקום לפי כתובת ה-IP (DB-IP, בשרת שלנו): בהרשמה ← לאחרונה.')}</p>
      <p class="muted small">${L('Trust: new readers\' book reports wait for review; trusted readers\' go live (unless far from the library); reviewers also review others. A new reader becomes trusted automatically after 20 approved books or reports and 7 days, if nothing of theirs was removed and they were never suspected or blocked. Admins only from ADMIN_EMAILS.',
        'אמון: דיווחי ספרים של קוראים חדשים מחכים לבדיקה; של קוראים מהימנים מתפרסמים מיד (אלא אם צולמו רחוק מהספרייה); בודקים גם בודקים דיווחים של אחרים. קורא חדש מקבל אמון אוטומטית אחרי 20 ספרים או דיווחים שאושרו ושבעה ימים, אם שום דבר שלו לא הוסר והוא לא נחשד ולא נחסם. מנהלים רק דרך ADMIN_EMAILS.')}</p>
      ${table(['Reader', L('Trust', 'אמון'), L('Signed up with', 'הרשמה'), 'Joined', L('Last login', 'כניסה אחרונה'), 'Last in', L('Place', 'מקום'), 'Points', 'Scans', L('Books', 'ספרים'), 'Reports', 'At home',
        L('Libraries', 'ספריות'), L('Edits', 'עריכות'), 'Reviews', L('Help votes', 'הצבעות'), 'Alerts', '📱', L('Suspicion', 'חשד')], readers.map((r) => [
        `<button class="link small" data-activity="${r.id}" aria-label="Activity">${r.id === openReader ? '▾' : '▸'}</button> #${r.id} <a href="/r/${r.id}" dir="auto">${esc(r.screen_name || '(no name yet)')}</a><br><span class="muted small">${esc(r.email)}</span>`,
        trustCell(r),
        r.signup_method === 'google' || (!r.signup_method && r.google) ? 'Google' : L('e-mail link', 'קישור במייל'),
        day(r.created_at), ago(r.last_login_at), ago(r.last_seen), `${place(r.signup_geo)}${r.last_geo && JSON.stringify(r.last_geo) !== JSON.stringify(r.signup_geo) ? ` → ${place(r.last_geo)}` : ''}`,
        `${n(r.karma)}${r.week_points ? ` <span class="muted small">(+${n(r.week_points)})</span>` : ''}`,
        n(r.scans), n(r.books), n(r.reports), n(r.home_books), n(r.libraries), n(r.edits), n(r.reviews), n(r.help_votes), n(r.watches), r.phones ? '✓' : '',
        `${r.blocked ? `<b>⛔ ${L('blocked', 'חסום')}</b> ` : ''}${r.suspicion ? `<b>${n(r.suspicion)}</b>` : '—'}${r.cleared_at ? ` <span class="muted small">${L('cleared', 'אושר')}</span>` : ''}`]))}`;
  }

  async function mailTab() {
    const d = await api('/api/admin/mail-log');
    return `<p class="muted small">${L('Every e-mail the app sent, newest first (the last 300). Failed ones in bold.', 'כל המיילים שהאפליקציה שלחה, החדשים ראשונים (300 האחרונים). מיילים שנכשלו מודגשים.')}</p>
      ${table([L('Kind', 'סוג'), L('Sent', 'נשלחו'), L('Failed', 'נכשלו'), L('Last', 'אחרון')], d.kinds.map((k) => [esc(k.kind), n(k.n - k.failed), k.failed ? `<b>${n(k.failed)}</b>` : '0', when(k.last)]))}
      ${table([L('When', 'מתי'), L('Kind', 'סוג'), L('To', 'אל'), L('Subject', 'נושא'), '', ''], d.mails.map((m) => [
        when(m.at), esc(m.kind), esc(m.to_addr), `<span dir="auto">${esc(m.subject)}</span>`, m.ok ? '✓' : `<b>✕ ${esc(m.error ?? '')}</b>`, m.user_id ? `<a href="/admin?reader=${m.user_id}#readers">#${m.user_id}</a>` : '']))}`;
  }

  async function blocksTab() {
    const d = await api('/api/admin/blocks');
    const lim = d.limits;
    return `<p>${L('Library-page guard', 'שומר דפי הספריות')}: <b>${d.guard.on ? L('on', 'פעיל') : L('off', 'כבוי')}</b> · ${L('anonymous library pages this minute', 'דפי ספרייה אנונימיים בדקה הזאת')}: ${n(d.guard.anonThisMinute)} (${L('guard from', 'השומר מתחיל מעל')} ${lim.GLOBAL_ANON_PER_MIN})</p>
      ${d.blocks.length ? table([L('What', 'מה'), L('Why', 'למה'), L('Since', 'מאז'), L('Until', 'עד'), ''], d.blocks.map((b) => [
        b.kind === 'user' ? `<a href="/admin?reader=${esc(b.value)}#readers">#${esc(b.value)} ${esc(b.screen_name ?? '')}</a> <span class="muted small">${esc(b.email ?? '')}</span>` : `IP ${esc(b.value)}`,
        esc(b.reason), when(b.created_at), b.lifted_at ? `${L('lifted', 'הוסר')} ${when(b.lifted_at)}` : b.expires_at ? when(b.expires_at) : L('until lifted', 'עד שמסירים'),
        b.active ? `<button class="btn small" data-lift="${b.id}">${L('Unblock', 'הסרת חסימה')}</button>` : '']))
        : `<p class="note">${L('No blocks.', 'אין חסימות.')}</p>`}
      <details><summary><h2>${L('Limits', 'מגבלות')}</h2></summary>
        ${table([L('Kind', 'סוג'), L('Reader: an hour / a day', 'קורא: בשעה / ביום'), L(`First ${lim.NEW_DAYS} days`, `${lim.NEW_DAYS} הימים הראשונים`)], Object.entries(lim.LIMITS).map(([k, v]) => [k, v.user.join(' / '), v.fresh.join(' / ')]))}
        <p class="muted small">${L('New readers', 'קוראים חדשים')}: ${lim.NEW_PHOTOS_PER_LIBRARY_DAY} ${L('photos per library a day', 'תמונות לספרייה ביום')} · IP: ${lim.IP_WRITES.join(' / ')} ${L('writes a minute / an hour', 'כתיבות בדקה / בשעה')} · ${L('library pages per IP', 'דפי ספרייה ל-IP')}: ${lim.READ_IP.join(' / ')} · ${L('blocked at suspicion', 'חסימה בציון חשד')} ${lim.BLOCK_AT}</p></details>`;
  }

  function stats() {
    const a = data.activity, m = data.matomo;
    const sum = (k) => a.daily.reduce((s, d) => s + d[k], 0);
    const max = Math.max(1, ...a.daily.map((d) => d.reports + d.home_books));
    const visits = m && !m.error ? m.days : [];
    const vmax = Math.max(1, ...visits.map((d) => d.visits));
    const bars = (rows, val, top, label) => `<div class="bars">${rows.map((r) => `<span title="${esc(label(r))}" style="height:${Math.round((val(r) / top) * 100)}%"></span>`).join('')}</div>`;
    return `<p class="muted small">Counts only — no one's own activity is shown. "Most reported" lists need three or more different readers.</p>
      <div class="stat-row">${[['Readers', a.totals.readers], ['Libraries', a.totals.libraries], ['Added by readers', a.totals.reader_libraries],
        ['Books in libraries', a.totals.books_in_libraries], ['Books at home', a.totals.books_at_home], ['Reports', a.totals.reports], ['Book alerts', a.totals.watches]]
        .map(([k, v]) => `<div class="stat"><b>${n(v)}</b><span>${k}</span></div>`).join('')}</div>
      <h2>Last 30 days</h2>
      <p>New readers ${n(sum('new_readers'))} · scans ${n(sum('scans'))} · book reports ${n(sum('reports'))} · books added at home ${n(sum('home_books'))} · new libraries ${n(sum('new_libraries'))}</p>
      <p class="muted small">Books reported + added at home, per day</p>
      ${bars(a.daily, (d) => d.reports + d.home_books, max, (d) => `${day(d.day)}: ${d.reports} reports, ${d.home_books} at home, ${d.active_readers} active readers`)}
      ${m?.error ? `<p class="note">Matomo: ${esc(m.error)}</p>` : m ? `
        <h2>Visitors (Matomo)</h2>
        <p>${n(visits.reduce((s, d) => s + d.visits, 0))} visits in 30 days${tracked() ? '' : ' · this device is not counted'}</p>
        ${bars(visits, (d) => d.visits, vmax, (d) => `${d.day}: ${d.visits} visits`)}
        <h3>Top pages</h3>${table(['Page', 'Views'], m.pages.map((p) => [esc(p.url), n(p.hits)]))}
        <h3>Where visitors came from</h3>${table(['Source', 'Visits'], m.referrers.map((r) => [esc(r.type), n(r.visits)]))}
        <h3>Countries</h3>${table(['Country', 'Visits'], m.countries.map((c) => [esc(c.country), n(c.visits)]))}`
        : '<p class="note">Matomo numbers: set MATOMO_URL, MATOMO_SITE_ID and MATOMO_TOKEN on the server.</p>'}
      <h2>How well photos are read</h2>
      ${table(['From', 'Books found', 'Kept as read', 'Fixed', 'Dropped', 'With ISBN/Danacode'], a.reading.map((r) => [esc(r.source), n(r.items), n(r.kept), n(r.edited), n(r.dropped), n(r.with_code)]))}
      ${a.topBooks.length ? `<h2>Most reported books</h2>${table(['Book', 'Reports'], a.topBooks.map((b) => [`<a href="${esc(b.path)}" dir="auto">${esc(b.title)}</a>`, n(b.n)]))}` : ''}
      ${a.topPlaces.length ? `<h2>Busiest towns</h2>${table(['Town', 'Reports'], a.topPlaces.map((p) => [`<a href="/p/${p.id}-${p.slug}">${esc(p.name)}</a>`, n(p.n)]))}` : ''}`;
  }

  // The scan queue: how long new shelf photos would wait, and (when it is long) the email
  // that tells waiting readers so. Sent only from here; the server emails the admins when
  // the wait passes the alert line.
  async function queueTab() {
    const d = await api('/api/admin/busy');
    const mins = (m) => (m < 90 ? `${Math.round(m)} min` : `${(m / 60).toFixed(1)} h`);
    return `<p>Shelf photos sent now would be read in about <b>${mins(d.maxMins)}</b>: ${n(d.photos)} photos from ${n(d.readers)} readers wait.
      You get an email when this passes ${d.alertHours} h${d.spell ? ` (a long queue since ${day(d.spell.since)})` : ''}.</p>
      ${d.tell.length ? `<h2>Readers waiting an hour or more, not told yet (${d.tell.length})</h2>
        ${table(['Reader', 'Photos', 'Ready in about', 'Language'], d.tell.map((r) => [esc(r.who), n(r.photos), mins(r.mins), r.lang]))}
        <h2>The email (English; Hebrew readers get the same in Hebrew)</h2>
        <div class="card"><p><b>${esc(d.preview.subject)}</b></p><p style="white-space:pre-line">${esc(d.preview.body)}</p></div>
        <p><button class="btn primary" data-busy-tell>✉️ Send to ${d.tell.length} ${d.tell.length === 1 ? 'reader' : 'readers'}</button></p>`
        : '<p class="note">Nobody waits an hour or more without having been told.</p>'}
      ${d.told ? `<p class="muted small">${n(d.told)} waiting scans were already told.</p>` : ''}`;
  }

  // Readers' notes on shelf photos (server/src/shelfnotes.js): the photo with its outlines (green:
  // approved, grey: the rest) and the reader's pins (red, numbered); read it again, answer, close.
  let notesStatus = 'open';
  const KIND = { missed: 'many not found', wrong: 'read wrongly', blurry: 'blurred / cut', other: 'other', not_this: 'not this book', two: 'two in one outline', not_book: 'not a book', outline: 'outline misplaced' };
  async function notesTab() {
    const d = await api(`/api/admin/shelf-notes?status=${notesStatus}`);
    const pts = (poly) => poly.map(([x, y]) => `${x},${y}`).join(' ');
    return `<p><button class="btn small ${notesStatus === 'open' ? 'primary' : ''}" data-notes-status="open">Open (${n(d.counts.open)})</button>
      <button class="btn small ${notesStatus === 'done' ? 'primary' : ''}" data-notes-status="done">Done (${n(d.counts.done)})</button></p>
      ${d.notes.length ? d.notes.map((x) => `<div class="note-card" data-note="${x.id}">
        <div class="note-photo"><img src="${esc(x.photo)}" alt="" loading="lazy">
          <svg viewBox="0 0 1 1" preserveAspectRatio="none">${x.spines.map((sp) => `<polygon points="${pts(sp.poly)}" class="${sp.decision === 'approved' ? 'ok' : ''}"></polygon>`).join('')}
            ${x.book?.poly ? `<polygon points="${pts(x.book.poly)}" class="flagged"></polygon>` : ''}</svg>
          ${x.pins.map(([px, py], i) => `<span class="sp-pin" style="left:${px * 100}%; top:${py * 100}%">${i + 1}</span>`).join('')}</div>
        <div class="note-meta">
          <p><b>${when(x.at)}</b> · ${esc(x.reader ?? `#${x.user_id}`)} · ${x.library ? `<a href="/l/${esc(x.library.code)}/shelf">${esc(x.library.name ?? x.library.code)}</a>` : 'home shelf'}</p>
          ${x.book ? `<p>About the book: <b dir="auto">${esc(x.book.title ?? '?')}</b></p>` : ''}
          <p>${[...x.kinds.map((k) => KIND[k] ?? k), x.pins.length ? `${x.pins.length} pins` : ''].filter(Boolean).map(esc).join(' · ')}</p>
          ${x.text ? `<p dir="auto">“${esc(x.text)}”</p>` : ''}
          <p class="muted small">${x.spines.filter((sp) => sp.decision === 'approved').length} approved outlines, ${x.spines.length} in all on this photo</p>
          <p class="row"><button class="btn small" data-note-reread="${x.id}">🔬 Read again (trace)</button></p>
          ${x.status === 'open' ? `<textarea rows="2" dir="auto" placeholder="Answer the reader sees (optional)"></textarea>
            <p><button class="btn small primary" data-note-done="${x.id}">Done</button></p>`
    : `${x.reply ? `<p dir="auto">Answer: ${esc(x.reply)}</p>` : ''}<p><button class="btn small" data-note-reopen="${x.id}">Reopen</button></p>`}
        </div></div>`).join('') : '<p class="muted">None.</p>'}`;
  }

  async function show() {
    root.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.k === tab));
    body.innerHTML = '<p class="muted">Loading…</p>';
    try {
      if (tab === 'texts') { body.innerHTML = await texts(); return; }
      if (tab === 'reviews') { body.innerHTML = await reviews(); return; }
      if (tab === 'readers') {
        body.innerHTML = await readersTab();
        const open = openReader && body.querySelector(`[data-activity="${openReader}"]`);
        if (open) { open.textContent = '▸'; toggleActivity(open); open.closest('tr').scrollIntoView({ block: 'center' }); }
        return;
      }
      if (tab === 'mail') { body.innerHTML = await mailTab(); return; }
      if (tab === 'blocks') { body.innerHTML = await blocksTab(); return; }
      if (tab === 'camera') { body.innerHTML = await camera(); return; }
      if (tab === 'queue') { body.innerHTML = await queueTab(); return; }
      if (tab === 'notes') { body.innerHTML = await notesTab(); return; }
      data ??= await api('/api/admin/overview');
      body.innerHTML = tab === 'stats' ? stats() : pages();
    } catch (e) {
      body.innerHTML = `<p class="note">${esc(e.message)}</p>`;
    }
  }

  // A reader's own actions, in a row under theirs.
  async function toggleActivity(btn) {
    const tr = btn.closest('tr');
    if (tr.nextElementSibling?.classList.contains('activity-row')) { tr.nextElementSibling.remove(); btn.textContent = '▸'; return; }
    btn.textContent = '▾';
    const row = document.createElement('tr');
    row.className = 'activity-row';
    row.innerHTML = `<td colspan="19"><p class="muted small">Loading…</p></td>`;
    tr.after(row);
    try {
      const { activity } = await api(`/api/admin/readers/${btn.dataset.activity}`);
      row.firstElementChild.innerHTML = activity.length ? `<ul class="activity-list">${activity.map((a) => `<li><span class="muted small">${esc(new Date(a.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</span>
        <b>${esc(a.what)}</b>${a.detail ? ` <span class="muted small">${esc(a.detail)}</span>` : ''}${a.photos && photoPlaceText(a.photos) ? ` <span class="muted small">· ${esc(photoPlaceText(a.photos))}</span>` : ''}
        ${a.book_id ? ` · <a href="/b/${a.book_id}" dir="auto">${esc(a.title ?? `#${a.book_id}`)}</a>` : ''}
        ${a.code ? ` · <a href="/l/${esc(a.code)}" dir="auto">${esc(a.place || a.code)}</a>` : ''}</li>`).join('')}</ul>` : '<p class="muted small">Nothing yet.</p>';
      row.firstElementChild.insertAdjacentHTML('beforeend', `<p><button class="btn small danger" data-revert-fixes="${btn.dataset.activity}">↩ Undo all this reader's book fixes</button></p>`);
      const sg = await api(`/api/admin/readers/${btn.dataset.activity}/signals`);
      const uid = btn.dataset.activity;
      const at = await api(`/api/admin/readers/${uid}/auto-trust`).catch(() => null);
      if (at?.stats) {
        row.firstElementChild.insertAdjacentHTML('beforeend', `<h3>${L('Automatic trust', 'אמון אוטומטי')}</h3>
          <p class="muted small">${L('Approved', 'אושרו')}: ${n(at.stats.approved)} / ${at.rule.approved} (${n(at.stats.reports)} ${L('reports', 'דיווחים')}, ${n(at.stats.home_books)} ${L('home books', 'ספרים בבית')};
            ${L('approvals by the app alone not counted', 'אישורים של האפליקציה לבדה לא נספרים')}) · ${L('rejected', 'נדחו')}: ${n(at.stats.rejected)} · ${L('suspicion', 'חשד')}: ${n(at.stats.suspicion)}
            · ${at.ok ? `<b>${L('qualifies: trusted at the next check', 'עומד בתנאים: יקבל אמון בבדיקה הבאה')}</b>` : `${L('not yet', 'עוד לא')}: ${esc(at.why.join(', '))}`}</p>`);
      }
      row.firstElementChild.insertAdjacentHTML('beforeend', `<h3>${L('Suspicion', 'חשד')}: ${n(sg.score)}</h3>
        ${sg.reasons.length ? `<ul class="activity-list">${sg.reasons.map((r) => `<li><b>${n(r.points)}</b> ${esc(r.text)}${r.n > 1 ? ` ×${r.n}` : ''} <span class="muted small">${when(r.last)} ${esc(r.detail ? JSON.stringify(r.detail) : '')}</span></li>`).join('')}</ul>`
          : `<p class="muted small">${L('No signals.', 'אין סימנים.')}</p>`}
        <p class="row"><button class="btn small" data-reader-act="clear" data-id="${uid}">✓ ${L('Clear and trust', 'ניקוי ואמון')}</button>
          <button class="btn small" data-reader-act="block" data-id="${uid}">⛔ ${L('Block writes', 'חסימת כתיבה')}</button>
          <button class="btn small danger" data-reader-act="remove" data-id="${uid}">🗑 ${L('Remove content and block', 'הסרת התוכן וחסימה')}</button>
          <button class="btn small" data-reader-act="restore" data-id="${uid}">↩ ${L('Bring content back', 'החזרת התוכן')}</button></p>`);
    } catch (err) { row.firstElementChild.innerHTML = `<p class="note">${esc(err.message)}</p>`; }
  }

  // The trust level picked in a reader's row.
  body.addEventListener('change', async (e) => {
    const sel = e.target.closest('select[data-trust]');
    if (!sel) return;
    const level = Number(sel.value), was = [...sel.options].find((o) => o.defaultSelected)?.value;
    if (!await confirmDialog(L(`Set reader #${sel.dataset.trust} to "${sel.selectedOptions[0].textContent}"?`, `לשנות את קורא #${sel.dataset.trust} ל"${sel.selectedOptions[0].textContent}"?`), L('Yes', 'כן'))) {
      sel.value = was; return;
    }
    sel.disabled = true;
    await api(`/api/admin/readers/${sel.dataset.trust}/trust`, { method: 'POST', json: { level } })
      .then(() => { toast(L('Saved', 'נשמר')); show(); }, (err) => { toast(err.message); sel.value = was; sel.disabled = false; });
  });

  body.addEventListener('click', async (e) => {
    const ns = e.target.closest('[data-notes-status]');
    if (ns) { notesStatus = ns.dataset.notesStatus; show(); return; }
    const nd = e.target.closest('[data-note-done], [data-note-reopen]');
    if (nd) {
      nd.disabled = true;
      const done = 'noteDone' in nd.dataset;
      await api(`/api/admin/shelf-notes/${nd.dataset.noteDone ?? nd.dataset.noteReopen}`, { method: 'POST',
        json: { action: done ? 'done' : 'reopen', reply: nd.closest('.note-card').querySelector('textarea')?.value ?? '' } })
        .then(show, (err) => { toast(err.message); nd.disabled = false; });
      return;
    }
    const rr = e.target.closest('[data-note-reread]');
    if (rr) {
      rr.disabled = true;
      await api(`/api/admin/shelf-notes/${rr.dataset.noteReread}/reread`, { method: 'POST', json: {} })
        .then((r) => { toast(r.full ? 'Reading the full-size photo…' : 'Reading the shelf thumbnail (the full photo is no longer kept)…'); navigate(`/admin/trace/${r.trace}`); },
          (err) => { toast(err.message); rr.disabled = false; });
      return;
    }
    const bt = e.target.closest('[data-busy-tell]');
    if (bt) {
      if (!await confirmDialog('Email these readers that their photos wait longer than usual?', 'Send')) return;
      bt.disabled = true;
      await api('/api/admin/busy/tell', { method: 'POST', json: {} }).then((r) => { toast(`${r.sent} sent`); show(); }, (err) => { toast(err.message); bt.disabled = false; });
      return;
    }
    const ra = e.target.closest('[data-reader-act]');
    if (ra) {
      const what = ra.dataset.readerAct;
      const ask = { clear: L('Lift the block, bring their content back and trust this reader?', 'להסיר את החסימה, להחזיר את התוכן ולתת אמון בקורא?'),
        block: L('Block this reader from changing anything?', 'לחסום את הקורא משינויים?'),
        remove: L("Reject this reader's libraries, reports and changes, dismiss their scans, hide their reviews, and block them? (Can be brought back.)", 'לדחות את הספריות, הדיווחים והשינויים של הקורא, לבטל את הסריקות, להסתיר ביקורות ולחסום? (אפשר להחזיר.)'),
        restore: L('Bring back the content that was hidden or removed?', 'להחזיר את התוכן שהוסתר או הוסר?') }[what];
      if (!await confirmDialog(ask, L('Yes', 'כן'))) return;
      ra.disabled = true;
      await api(`/api/admin/readers/${ra.dataset.id}/${what}`, { method: 'POST', json: {} })
        .then((r) => { toast(JSON.stringify(r)); show(); }, (err) => { toast(err.message); ra.disabled = false; });
      return;
    }
    const lift = e.target.closest('[data-lift]');
    if (lift) {
      lift.disabled = true;
      await api(`/api/admin/blocks/${lift.dataset.lift}/lift`, { method: 'POST', json: {} }).then(show, (err) => { toast(err.message); lift.disabled = false; });
      return;
    }
    const act = e.target.closest('[data-activity]');
    if (act) { toggleActivity(act); return; }
    const rf = e.target.closest('[data-revert-fixes]');
    if (rf) {
      if (!await confirmDialog('Undo every live book fix by this reader and reject their waiting ones?', 'Undo all')) return;
      rf.disabled = true;
      await api(`/api/admin/readers/${rf.dataset.revertFixes}/revert-fixes`, { method: 'POST', json: {} })
        .then((r) => toast(`${r.undone} undone, ${r.rejected} rejected`), (err) => { toast(err.message); rf.disabled = false; });
      return;
    }
    const h = e.target.closest('[data-hide]');
    if (h) {
      await api(`/api/admin/reviews/${h.closest('[data-review]').dataset.review}`, { method: 'POST', json: { hidden: h.dataset.hide === '1' } })
        .then(show, (err) => toast(err.message));
      return;
    }
    const b = e.target.closest('[data-s]');
    const card = b?.closest('.ocr-item');
    if (!card) return;
    b.disabled = true;
    try {
      await api(`/api/admin/cover-texts/${card.dataset.id}`, { method: 'POST', json: { status: b.dataset.s, text: card.querySelector('textarea').value } });
      card.remove();
    } catch (err) { toast(err.message); b.disabled = false; }
  });
  show();
}
