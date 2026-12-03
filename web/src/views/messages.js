import { api } from '../api.js';
import { esc, toast } from '../ui.js';
import { t } from '../i18n.js';

// /messages: conversations about offered books. Every message goes through the app; no reader sees
// another reader's e-mail address (Ami, 3 Dec 2026). A new message is announced by e-mail.
export default async function messagesView(root) {
  root.innerHTML = `<section class="page"><h1>${t('msg.title')}</h1><p class="muted small">${t('msg.lead')}</p><div id="threads"><p class="muted">${t('loading')}</p></div></section>`;
  const box = root.querySelector('#threads');
  let threads;
  try { ({ threads } = await api('/api/messages')); } catch { box.innerHTML = `<p class="note">${t('offline')}</p>`; return; }
  if (!threads.length) { box.innerHTML = `<p class="muted">${t('msg.none')} <a href="/offers">${t('offer.list_title')}</a></p>`; return; }
  const when = (at) => new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  box.innerHTML = threads.map((th, i) => `
    <article class="card thread">
      <h2 class="small"><a href="${esc(th.path)}">${esc(th.title)}</a> · ${esc(th.other_name ?? '?')} ${th.my_offer ? `<span class="muted">(${t('msg.your_offer')})</span>` : ''}</h2>
      ${th.messages.map((m) => `<p class="msg ${m.mine ? 'mine' : 'theirs'}${m.unread ? ' unread' : ''}" dir="auto"><span class="small muted">${m.mine ? t('msg.me') : esc(th.other_name ?? '?')}, ${when(m.at)}</span><br>${esc(m.body)}</p>`).join('')}
      <form data-i="${i}" class="row"><textarea name="text" rows="2" maxlength="1000" placeholder="${esc(t('msg.reply_ph'))}" dir="auto" required></textarea><button class="btn small">${t('msg.send')}</button></form>
    </article>`).join('');
  box.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target, th = threads[Number(f.dataset.i)];
    const text = f.text.value.trim();
    if (text.length < 2) return;
    f.querySelector('button').disabled = true;
    try {
      await api('/api/messages', { method: 'POST', json: { my_book_id: th.my_book_id, to: th.other, text } });
      toast(t('msg.sent'));
      messagesView(root);
    } catch (err) {
      toast(err?.body?.error === 'too_many' ? t('offer.too_many') : t('offline'));
      f.querySelector('button').disabled = false;
    }
  });
}
