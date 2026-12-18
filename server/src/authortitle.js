// A spine reading with the author written into the title too ("מיכל שלו שבועת רחל | מיכל שלו"), or the same text
// as title and author ("מתי שביט | מתי שביט"): 37 of 1,854 spine readings with an author (18 Dec 2026). The model
// cannot tell which printed line is the author. withoutAuthor gives the title to look up besides the one read:
// the title with the author's words taken out, or, when both are the same, the text as a title with no author.
// Only a lookup the catalogue confirms changes the reading (scans.js), so "אני צ'יטה | צ'יטה" never becomes "אני":
// a remainder shorter than 6 letters is not tried.
const NIKUD = /[\u0591-\u05C7]/g;
const norm = (s) => String(s ?? '').replace(NIKUD, '').replace(/\s+/g, ' ').trim().toLowerCase();
const SEP = /^[\s•*|/\\\-–—:;,.·]+|[\s•*|/\\\-–—:;,.·]+$/g;
const letters = (s) => (s.match(/\p{L}/gu) ?? []).length;
const MIN_LETTERS = 6;

export function withoutAuthor(title, author) {
  const t = norm(title), a = norm(author);
  if (letters(a) < 4 || !t) return null;
  if (t === a) return { title: String(title).trim(), author: null, why: 'same' };
  const base = String(title).replace(NIKUD, '').replace(/\s+/g, ' ').trim(); // t without lower-casing
  const i = t.indexOf(a);
  if (i < 0 || base.length !== t.length) return null;
  const rest = `${base.slice(0, i)} ${base.slice(i + a.length)}`.replace(/\s+/g, ' ').replace(SEP, '').replace(/\s+[•*|/\\\-–—:;,.·]+\s+/g, ' ').trim();
  if (letters(rest) < MIN_LETTERS) return null;
  return { title: rest, author: String(author).trim(), why: 'author-in-title' };
}
