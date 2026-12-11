// A note on a shelf photo (server/src/shelfnotes.js), from the shelf page: a sheet from the bottom
// (in thumb's reach) with a few answers to tap, pins on the photo where books were missed, and words.
// noteFlow({ play, frame, spine, onSent }): spine null: about the whole photo; else about that book.
import { api } from './api.js';
import { esc, toast } from './ui.js';
import { t } from './i18n.js';
import { backCloses } from './nav.js';

const SHELF_KINDS = ['missed', 'wrong', 'blurry', 'other'];
const BOOK_KINDS = ['not_this', 'two', 'not_book', 'outline'];

// One showing of the sheet. Resolves 'send', 'mark' (the reader wants to mark the photo) or null (closed).
function sheet(st, spine) {
  return new Promise((resolve) => {
    const kinds = spine ? BOOK_KINDS : SHELF_KINDS;
    const el = document.createElement('div');
    el.className = 'dialog-back bottom';
    el.innerHTML = `<div class="dialog note-sheet" role="dialog" aria-modal="true">
      <button type="button" class="sheet-x" data-r="close" aria-label="${esc(t('snote.close'))}">✕</button>
      <h2 dir="auto">${spine ? esc(t('snote.title_book', { title: spine.title ?? '' })) : t('snote.title_shelf')}</h2>
      <div class="chips">${kinds.map((k) => `<button type="button" class="chip" data-k="${k}" aria-pressed="${st.kinds.has(k)}">${t(`snote.k.${k}`)}</button>`).join('')}</div>
      ${spine ? '' : `<button type="button" class="btn mark-btn" data-r="mark">${st.pins.length ? t('snote.marked', { n: st.pins.length }) : t('snote.mark')}</button>`}
      <textarea rows="2" maxlength="1000" dir="auto" placeholder="${esc(t('snote.text_ph'))}">${esc(st.text)}</textarea>
      <div class="dialog-actions"><button type="button" class="btn primary" data-r="send">${t('snote.send')}</button></div>
    </div>`;
    const ta = el.querySelector('textarea');
    const sendBtn = el.querySelector('[data-r="send"]');
    const ready = () => { sendBtn.disabled = !st.kinds.size && !st.text.trim() && !st.pins.length; };
    ta.addEventListener('input', () => { st.text = ta.value; ready(); });
    let closeBack = null;
    const close = (r) => {
      if (!el.isConnected) return;
      el.remove();
      const c = closeBack; closeBack = null;
      c?.(); // takes back the history step the sheet added
      resolve(r);
    };
    el.addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (chip) {
        const k = chip.dataset.k;
        if (st.kinds.has(k)) st.kinds.delete(k); else st.kinds.add(k);
        chip.setAttribute('aria-pressed', String(st.kinds.has(k)));
        ready();
        return;
      }
      const b = e.target.closest('[data-r]');
      if (b) close(b.dataset.r === 'close' ? null : b.dataset.r);
      else if (e.target === el) close(null);
    });
    document.body.append(el);
    ready();
    // The phone's Back closes the sheet.
    closeBack = backCloses(() => { closeBack = null; close(null); });
  });
}

export async function noteFlow({ play, frame, spine = null, onSent = null }) {
  const st = { kinds: new Set(), text: '', pins: [] };
  for (;;) {
    const r = await sheet(st, spine);
    if (r === 'mark') {
      const pins = await play.mark(st.pins);
      if (pins) { st.pins = pins; if (pins.length) st.kinds.add('missed'); }
      continue;
    }
    if (r !== 'send') return;
    try {
      await api('/api/shelf-notes', { method: 'POST', json: { frame, item: spine?.item ?? null, kinds: [...st.kinds], text: st.text, pins: spine ? [] : st.pins } });
      toast(t('snote.sent'));
      onSent?.();
      return;
    } catch (e) {
      toast(e.message || t('offline'));
      // The sheet comes back with what was written, to try again.
    }
  }
}
