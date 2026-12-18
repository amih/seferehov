// A spine reading with the author written into the title too ("מיכל שלו שבועת רחל | מיכל שלו"): the model cannot
// tell which printed line is the author. withoutAuthor gives the title to look up besides the one read: the title
// with the author's words taken out. Tried on the 37 such readings of 18 Dec 2026 (of 1,854 with an author): 13
// found by a catalogue, all right. The same text as title and author ("מתי שביט | מתי שביט") is NOT looked up as a
// title alone: without the author the catalogue found 9, mostly other books (HONG KONG I SEA -> "A shimmering sea").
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
  if (t === a) return null;
  const base = String(title).replace(NIKUD, '').replace(/\s+/g, ' ').trim(); // t without lower-casing
  const i = t.indexOf(a);
  if (i < 0 || base.length !== t.length) return null;
  const rest = `${base.slice(0, i)} ${base.slice(i + a.length)}`.replace(/\s+/g, ' ').replace(SEP, '').replace(/\s+[•*|/\\\-–—:;,.·]+\s+/g, ' ').trim();
  if (letters(rest) < MIN_LETTERS) return null;
  return { title: rest, author: String(author).trim(), why: 'author-in-title' };
}
