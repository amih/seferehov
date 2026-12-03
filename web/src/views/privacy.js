import { lang, t } from '../i18n.js';
import { privacyHtml } from '../privacy-text.js';

// /privacy: what the app collects, keeps and sends (text in privacy-text.js, shared with the server page).
export default function privacyView(root) {
  root.innerHTML = `<section class="page"><h1>${t('privacy.page_title')}</h1>${privacyHtml(lang())}</section>`;
}
