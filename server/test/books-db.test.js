// Finding books in the catalogues (src/books.js) against a real database, with the catalogues
// answered in this process: fetch is replaced by stand-ins for Open Library, Google Books and
// the National Library of Israel (MARC XML), and refuses every other address, so nothing ever
// leaves the machine. By ISBN (the order differs for Israeli ISBNs), by title (the reader's
// own books first, never a same-title book by another author), Danacodes, and a catalogue
// that is down or refuses (429) is "not available now", not "not found".
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NO_DB } from './helpers/db.js';

const db = await freshDb();
const skip = !db && NO_DB;

const asked = [];
const answers = new Map(); // url prefix → (url) => Response; the longest matching prefix answers
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.startsWith('http://127.0.0.1') || u.startsWith('http://localhost')) return realFetch(url, opts);
  asked.push(u);
  const hit = [...answers.keys()].filter((p) => u.startsWith(p)).sort((a, b) => b.length - a.length)[0];
  if (hit) return answers.get(hit)(u);
  throw new Error(`test: no outside request (${u})`);
};

const OL = 'https://openlibrary.org/api/books?bibkeys=ISBN:';
const GB = 'https://www.googleapis.com/books/v1/volumes?';
const NLI = 'https://nli.alma.exlibrisgroup.com/view/sru/972NNL_INST';
const OLS = 'https://openlibrary.org/search.json';
const marc = ({ id, title, sub = '', author, credit = '', isbn, year = '2015', publisher = 'כנרת' }) => `<record xmlns="http://www.loc.gov/MARC21/slim">
  <leader>00000nam a2200000 i 4500</leader><controlfield tag="001">${id}</controlfield>
  <controlfield tag="008">150101s${year}    is            000 0 heb d</controlfield>
  ${isbn ? `<datafield tag="020" ind1=" " ind2=" "><subfield code="a">${isbn}</subfield></datafield>` : ''}
  <datafield tag="100" ind1="1" ind2=" "><subfield code="a">${author}</subfield><subfield code="9">heb</subfield></datafield>
  <datafield tag="245" ind1="1" ind2="0"><subfield code="a">${title} :</subfield>${sub ? `<subfield code="b">${sub} /</subfield>` : ''}<subfield code="c">${credit}</subfield></datafield>
  <datafield tag="264" ind1=" " ind2="1"><subfield code="b">${publisher},</subfield><subfield code="c">${year}.</subfield></datafield>
</record>`;
const sru = (...records) => new Response(`<searchRetrieveResponse><records>${records.join('')}</records></searchRetrieveResponse>`);

let B, one;
// Where a lookup found its book: written to the lookups table (statistics), not returned.
const sourceOf = async (r) => (await one('SELECT source FROM lookups WHERE id = $1', [r.lookupId]))?.source ?? null;
const bare = ({ lookupId, ...r }) => r;
before(async () => {
  if (!db) return;
  B = await import('../src/books.js');
  ({ one } = await import('../src/db.js'));
  process.env.NO_OUTSIDE = '0'; // read at each request (polite.js): the stand-ins answer
  answers.set(`${OL}9780141439518`, () => Response.json({ 'ISBN:9780141439518': { title: 'Emma', subtitle: 'A Novel', authors: [{ name: 'Jane Austen' }], publishers: [{ name: 'Penguin' }], publish_date: 'May 2003', cover: { medium: 'https://covers.openlibrary.org/b/id/1-M.jpg' }, key: '/books/OL1M' } }));
  answers.set(`${OL}`, () => Response.json({}));
  answers.set(`${GB}q=isbn:9780441172719`, () => Response.json({ items: [{ id: 'gb1', volumeInfo: { title: 'Dune', authors: ['Frank Herbert'], publisher: 'Ace', publishedDate: '1990-09-01', language: 'en', imageLinks: { thumbnail: 'http://books.google.com/x.jpg' } } }] }));
  answers.set(`${GB}q=isbn:`, () => Response.json({ totalItems: 0 }));
  answers.set(`${GB}maxResults=5&q=intitle%3AThe%20Left%20Hand`, () => Response.json({ items: [
    { id: 'gb2', volumeInfo: { title: 'The Left Hand of Darkness', authors: ['Ursula K. Le Guin'], publishedDate: '1969', industryIdentifiers: [{ type: 'ISBN_13', identifier: '9780441478125' }] } }] }));
  answers.set(`${GB}maxResults=5&q=intitle%3ASolaris`, () => Response.json({ items: [
    { id: 'gb3', volumeInfo: { title: 'Solaris', authors: ['Someone Else Entirely'], publishedDate: '2001' } }] }));
  answers.set(`${GB}maxResults=5`, () => Response.json({ totalItems: 0 }));
  answers.set(OLS, () => Response.json({ docs: [] }));
  answers.set(`${NLI}?version=1.2&operation=searchRetrieve&recordSchema=marcxml&maximumRecords=10&query=alma.isbn%3D9789650701239`,
    () => sru(marc({ id: '990012345670205171', title: 'סיפור על אהבה וחושך', author: 'עוז, עמוס, 1939-2018', credit: 'עמוס עוז', isbn: '978-965-07-0123-4', year: '2002', publisher: 'כתר' })));
  answers.set(`${NLI}?version=1.2&operation=searchRetrieve&recordSchema=marcxml&maximumRecords=10&query=alma.title%3D%22%D7%9E%D7%99%D7%9B%D7%90%D7%9C%20%D7%A9%D7%9C%D7%99%22`,
    () => sru(marc({ id: '990099999990205171', title: 'מיכאל שלי', author: 'עוז, עמוס', credit: 'עמוס עוז', isbn: '9789650799996', year: '1968', publisher: 'עם עובד' })));
  answers.set(NLI, () => sru());
});
after(async () => { globalThis.fetch = realFetch; await db?.drop(); });

test('ISBN: Open Library first for a foreign book; kept, and found here the next time without asking', { skip }, async () => {
  const r = await B.lookupIsbn('978-0-14-143951-8');
  assert.equal(await sourceOf(r), 'openlibrary');
  assert.equal(r.book.title, 'Emma: A Novel');
  assert.deepEqual(r.book.authors, ['Jane Austen']);
  assert.equal(r.book.year, 2003);
  assert.equal(r.book.isbn13, '9780141439518');
  const n = asked.length;
  const again = await B.lookupIsbn('9780141439518');
  assert.equal(await sourceOf(again), 'cache');
  assert.equal(asked.length, n, 'no catalogue asked again');
  const calls = await one(`SELECT string_agg(c.source || ':' || c.outcome, ',' ORDER BY c.id) AS s FROM lookup_calls c WHERE c.lookup_id = $1`, [r.lookupId]);
  assert.equal(calls.s, 'local_ol:miss,openlibrary:hit', 'each source asked, and how it went, kept for the statistics');
});

test('ISBN: Google Books when Open Library does not know it; nothing found anywhere: { book: null }', { skip }, async () => {
  const r = await B.lookupIsbn('9780441172719');
  assert.equal(await sourceOf(r), 'googlebooks');
  assert.equal(r.book.title, 'Dune');
  assert.equal(r.book.publisher, 'Ace');
  assert.match(r.book.cover_url, /^https:/, 'covers over https');
  const none = await B.lookupIsbn('9780306406157');
  assert.deepEqual(bare(none), { book: null, isbn: '9780306406157' });
  assert.deepEqual(await B.lookupIsbn('123'), { error: 'invalid_isbn' });
});

test('ISBN: an Israeli ISBN goes to the National Library first (Hebrew names, the record number kept)', { skip }, async () => {
  const before = asked.length;
  const r = await B.lookupIsbn('9789650701239');
  assert.equal(await sourceOf(r), 'nli');
  assert.ok(asked[before].startsWith(NLI), 'the National Library before the others');
  assert.equal(r.book.title, 'סיפור על אהבה וחושך');
  assert.deepEqual(r.book.authors, ['עמוס עוז']);
  assert.equal(r.book.publisher, 'כתר');
  assert.equal(r.book.year, 2002);
  assert.deepEqual(B.nliCredit(r.book), { record: '990012345670205171' });
  assert.match(B.nliRecordUrl('990012345670205171', 'en'), /\/en\/books\/NNL_ALEPH990012345670205171\/NLI$/);
});

test('Danacode: only books someone here named already', { skip }, async () => {
  const { normalizeDanacode } = await import('../src/util.js');
  const dc = normalizeDanacode('1234-5678');
  const n = asked.length;
  assert.deepEqual(await B.lookupIsbn('1234-5678'), { book: null, isbn: null, danacode: dc });
  assert.equal(asked.length, n, 'no catalogue answers by Danacode');
  const b = await B.upsertBook({ title: 'ספר עם דאנאקוד', authors: [], danacode: dc, source: 'user' });
  assert.equal((await B.lookupIsbn('1234-5678')).book.id, b.id);
});

test('title: a Hebrew title from the National Library; a Latin one from Google Books; never another author\'s book', { skip }, async () => {
  const he = await B.lookupTitle('מיכאל שלי', 'עמוס עוז');
  assert.equal(await sourceOf(he), 'nli');
  assert.equal(he.book.title, 'מיכאל שלי');
  const en = await B.lookupTitle('The Left Hand of Darkness', 'Le Guin');
  assert.equal(await sourceOf(en), 'googlebooks');
  assert.equal(en.book.isbn13, '9780441478125');
  const other = await B.lookupTitle('Solaris', 'Stanislaw Lem');
  assert.equal(other.book, null, 'the same title by someone else is not this book');
  // The reader's own book (in no catalogue) is found first, without asking anyone.
  const mine = await B.findOrCreateBook({ title: 'A Book Only Readers Know', authors: ['Local Writer'], source: 'user' });
  const n = asked.length;
  const r = await B.lookupTitle('A Book Only Readers Know', 'Local Writer');
  assert.equal(await sourceOf(r), 'app');
  assert.equal(r.book.id, mine.id);
  assert.equal(asked.length, n);
});

test('a catalogue that refuses (429) is left alone for a while: "not available now", not an error', { skip }, async () => {
  answers.set(`${OL}9780000000002`, () => new Response('slow down', { status: 429, headers: { 'retry-after': '120' } }));
  const r = await B.lookupIsbn('9780000000002');
  assert.deepEqual(bare(r), { book: null, isbn: '9780000000002' });
  const n = asked.filter((u) => u.startsWith('https://openlibrary.org/')).length;
  await B.lookupIsbn('9780000000019');
  assert.equal(asked.filter((u) => u.startsWith('https://openlibrary.org/')).length, n, 'Open Library is resting: not asked');
});

test('MARC: not a book (a map, a recording) → null; editors and translators are not authors', { skip }, () => {
  assert.equal(B.bookFromMarc('<leader>00000nem a2200000 i 4500</leader>'), null);
  const xml = `<leader>00000nam a2200000 i 4500</leader><controlfield tag="001">1</controlfield><controlfield tag="008">150101s2015    is            000 0 heb d</controlfield>
    <datafield tag="245" ind1="1" ind2="0"><subfield code="a">שירים /</subfield><subfield code="c">דליה רביקוביץ ; עריכה: פלוני אלמוני</subfield></datafield>
    <datafield tag="700" ind1="1" ind2=" "><subfield code="a">רביקוביץ, דליה</subfield></datafield>
    <datafield tag="700" ind1="1" ind2=" "><subfield code="a">אלמוני, פלוני</subfield><subfield code="e">עורך</subfield></datafield>`;
  const b = B.bookFromMarc(xml);
  assert.equal(b.title, 'שירים');
  assert.deepEqual(b.authors, ['דליה רביקוביץ']);
  assert.equal(b.year, 2015);
  assert.equal(b.language, 'heb');
});
