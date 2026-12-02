// A book's picture in a list (SFR-LP-03): its cover (img: a reader's photo, the catalogue's front
// or cover), or, when there is none, its spine cut out of a shelf photo, as a level strip the
// width of the row. Library rows, the shelf check, search results, My books.
import { esc } from './ui.js';
import { t } from './i18n.js';

// cover: the picture beside the title ('' when the spine strip stands in for it);
// strip: the spine strip that goes under the title ('' when there is a cover).
export function bookPic(b, { href = null, attrs = '' } = {}) {
  const img = b.img ?? b.photo?.thumb ?? b.cover_url ?? null;
  const wrap = (html, cls) => (href ? `<a href="${esc(href)}" class="${cls}" ${attrs}>${html}</a>` : `<span class="${cls}">${html}</span>`);
  if (img) return { cover: wrap(`<img src="${esc(img)}" alt="" loading="lazy">`, 'cover-link'), strip: '' };
  if (b.spine) return { cover: '', strip: wrap(`<img src="${esc(b.spine)}" alt="${esc(t('loc.spine_alt', { title: b.title }))}" loading="lazy">`, 'spine-strip') };
  return { cover: wrap('<div class="nocover">📖</div>', 'cover-link'), strip: '' };
}
