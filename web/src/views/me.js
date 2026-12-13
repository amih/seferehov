import { api, getMe, forgetReader } from '../api.js';
import { navigate, backCloses } from '../nav.js';
import { esc, toast, avatarHtml, contactHtml } from '../ui.js';
import { t } from '../i18n.js';
import { levelOf } from '../levels.js';

const NAME_ERRORS = ['invalid_screen_name', 'screen_name_taken'];

export default async function meView(root, _, query) {
  if (location.hash === '#notify') return navigate('/settings#notify', { replace: true }); // links in older e-mails
  const me = await getMe(true);
  if (!me) return navigate('/login', { replace: true });
  const welcome = query.get('welcome');
  const goNext = () => {
    const next = sessionStorage.getItem('seferehov:next');
    sessionStorage.removeItem('seferehov:next');
    if (next) { navigate(next, { replace: true }); return true; }
    return false;
  };
  if (welcome && me.screen_name && goNext()) return;

  const needsName = !me.screen_name;
  if (needsName) return welcomeView(root, goNext);

  // The picture and the name, as others see them; tapping either one edits it. Below: a plain list.
  const { level, next, toNext, share } = levelOf(me.karma);
  root.innerHTML = `
  <section class="page me-page">
    <div class="me-head">
      <button type="button" class="me-pic" id="pic" aria-label="${esc(t('me.edit_pic'))}">${avatarHtml(me, 96)}<span class="me-pic-cam" aria-hidden="true">📷</span></button>
      <div class="me-name-wrap">
        <button type="button" class="me-name" id="name-show" aria-label="${esc(t('me.edit_name'))}"><h1 dir="auto">${esc(me.screen_name)}</h1><span class="me-pen" aria-hidden="true">✎</span></button>
        <form class="me-name-form" id="name" hidden>
          <input name="screen_name" maxlength="30" minlength="3" required value="${esc(me.screen_name)}" aria-label="${esc(t('me.screen_name'))}" autocomplete="nickname" dir="auto">
          <div class="row"><button class="btn primary">${t('me.save')}</button> <button type="button" class="btn" id="name-cancel">${t('cancel')}</button></div>
          <p class="field-error" id="name-err" hidden></p>
        </form>
      </div>
    </div>
    <div class="me-level">
      <p><span class="level-badge">${level.badge}</span> <b>${t(`level.${level.key}`)}</b> · ${me.karma.toLocaleString()} ${t('stat.points')}</p>
      ${next ? `<div class="level-bar"><i style="width:${Math.round(share * 100)}%"></i></div>
        <p class="muted small">${t('level.next', { n: toNext, name: `${next.badge} ${t(`level.${next.key}`)}` })}</p>` : ''}
      <p class="muted small">${me.locations} ${t('stat.libraries')} · ${me.sightings} ${t('stat.reports')}</p>
      ${me.trust_level === 0 ? `<p class="muted small">${t('me.first')}</p>` : ''}
    </div>
    <nav class="me-list">
      <a href="/books">📚 ${t('menu.mybooks')}</a>
      <a href="/messages">✉️ ${t('msg.menu')}</a>
      <details id="watches-box"><summary>🔔 ${t('watch.mine')}</summary><ul class="watches" id="watches"><li class="muted">${t('loading')}</li></ul></details>
      ${me.trust_level >= 2 ? `<a href="/review">✔️ ${t('me.review')}</a>` : ''}
      <a href="/r/${me.id}">${t('reader.my_page')}</a>
      <a href="/invite">💌 ${t('invite.menu')}</a>
      <a href="/settings">⚙️ ${t('settings.title')}</a>
      <details><summary>💬 ${t('contact.title')}</summary><div class="me-contact">${contactHtml()}</div></details>
      <a href="/about">ℹ️ ${esc(t('me.about'))}</a>
      <button type="button" id="logout">↩️ ${t('me.logout')}</button>
    </nav>
    <p class="muted small">${t('me.signed_as_html', { email: esc(me.email), google: me.has_google })}</p>
  </section>`;

  const rerender = () => meView(root, _, new URLSearchParams());
  const form = root.querySelector('#name');
  const shown = root.querySelector('#name-show');
  const editing = (on) => { form.hidden = !on; shown.hidden = on; if (on) { form.screen_name.focus(); form.screen_name.select(); } };
  shown.onclick = () => editing(true);
  root.querySelector('#name-cancel').onclick = () => { form.screen_name.value = me.screen_name; root.querySelector('#name-err').hidden = true; editing(false); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (await saveName(root, form.screen_name.value)) { toast(t('saved')); rerender(); }
  };
  root.querySelector('#pic').onclick = () => picSheet(me, rerender);
  const watchList = root.querySelector('#watches');
  if (watchList) {
    const showWatches = async () => {
      let watches = [];
      try { ({ watches } = await api('/api/watches')); } catch { /* offline */ }
      watchList.innerHTML = watches.length ? watches.map((w) => `<li><span><strong>${esc(w.kind === 'book' || !w.kind ? w.title : t(`watch.kind_${w.kind}`, { q: w.query }))}</strong> · ${esc(
        w.scope === 'here' ? t('watch.scope_here', { lib: w.location_name || t('free_library') })
          : w.scope === 'near' ? t('watch.scope_near', { km: w.km }) : t('watch.scope_anywhere'))}</span>
        <button class="link" data-unwatch="${w.id}">${t('watch.remove')}</button></li>`).join('')
        : `<li class="muted">${t('watch.none')}</li>`;
    };
    watchList.onclick = async (e) => {
      const b = e.target.closest('[data-unwatch]');
      if (!b) return;
      await api(`/api/watches/${b.dataset.unwatch}`, { method: 'DELETE' }).catch(() => {});
      showWatches();
    };
    const box = root.querySelector('#watches-box');
    let loaded = false;
    box.addEventListener('toggle', () => { if (box.open && !loaded) { loaded = true; showWatches(); } });
    if (location.hash === '#watches') { box.open = true; box.scrollIntoView({ block: 'center' }); }
  }

  root.querySelector('#logout')?.addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    await forgetReader();
    await getMe(true);
    document.dispatchEvent(new Event('seferehov:me'));
    navigate('/');
  });
}

// Saves the screen name; shows the error under the field. True when saved.
async function saveName(root, value) {
  const err = root.querySelector('#name-err');
  try {
    await api('/api/me', { method: 'POST', json: { screen_name: value } });
    await getMe(true);
    document.dispatchEvent(new Event('seferehov:me'));
    return true;
  } catch (ex) {
    err.textContent = t(NAME_ERRORS.includes(ex.body?.error) ? `me.err.${ex.body.error}` : 'me.save_fail');
    err.hidden = false;
    return false;
  }
}

// First visit: only the screen name.
function welcomeView(root, goNext) {
  root.innerHTML = `
  <section class="page">
    <h1>${t('me.welcome')}</h1><p>${t('shelves.note_html')}</p><p>${t('me.choose')}</p>
    <form class="form" id="name">
      <label>${t('me.screen_name')}
        <input name="screen_name" maxlength="30" minlength="3" required placeholder="${t('me.name_ph')}" autocomplete="nickname"></label>
      <p class="field-error" id="name-err" hidden></p>
      <button class="btn primary big">${t('me.continue')}</button>
    </form>
  </section>`;
  root.querySelector('#name').onsubmit = async (e) => {
    e.preventDefault();
    if (!(await saveName(root, e.target.screen_name.value))) return;
    if (goNext()) return;
    toast(t('saved'));
    meView(root, null, new URLSearchParams());
  };
}

// The picture: a sheet from the bottom with what can be done with it.
function picSheet(me, done) {
  const el = document.createElement('div');
  el.className = 'dialog-back bottom';
  el.innerHTML = `<div class="dialog note-sheet me-pic-sheet" role="dialog" aria-modal="true">
    <button type="button" class="sheet-x" data-x aria-label="${esc(t('snote.close'))}">✕</button>
    <h2>${t('me.picture')}</h2>
    <div class="me-pic-big">${avatarHtml(me, 160)}</div>
    <label class="btn primary">📷 ${t(me.avatar ? 'me.replace' : 'me.addpic')}<input type="file" accept="image/*" hidden></label>
    ${me.avatar_source === 'upload' ? `<button type="button" class="btn" data-reset>${t(me.can_use_google_picture ? 'me.use_google' : 'me.remove')}</button>` : ''}
    ${me.avatar_source === 'google' ? `<p class="muted small">${t('me.google_note')}</p>` : ''}
  </div>`;
  let closeBack = null;
  const close = (changed) => {
    if (!el.isConnected) return;
    el.remove();
    const c = closeBack; closeBack = null; c?.();
    if (changed) done();
  };
  el.addEventListener('click', async (e) => {
    if (e.target === el || e.target.closest('[data-x]')) return close(false);
    if (e.target.closest('[data-reset]')) {
      await api('/api/me/avatar', { method: 'DELETE' }).catch(() => {});
      document.dispatchEvent(new Event('seferehov:me'));
      close(true);
    }
  });
  el.querySelector('input[type=file]').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('avatar', file);
    try {
      await api('/api/me/avatar', { method: 'POST', form: fd });
      document.dispatchEvent(new Event('seferehov:me'));
      toast(t('me.pic_updated'));
      close(true);
    } catch { toast(t('me.pic_bad')); }
  });
  document.body.append(el);
  closeBack = backCloses(() => { closeBack = null; close(false); });
}
