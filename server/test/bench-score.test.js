import { test } from 'node:test';
import assert from 'node:assert/strict';
import { score, like } from '../../bench/score.mjs';
import key from '../../bench/fixed-9/key-v1.json' with { type: 'json' };

const by = (decision) => Object.fromEntries(key.cases.map((c) => [c.file, c.items.filter((i) => i.decision === decision).map((i) => ({ title: i.title, author: i.author }))]));

test('fixed-9: the approved answers find all 58 books, nothing wrong', () => {
  const r = score(by('approved'));
  assert.equal(r.approved, 58);
  assert.equal(r.found, 58);
  assert.equal(r.wrong, 0);
});

test('fixed-9: the declined readings find nothing and are all wrong', () => {
  const r = score(by('declined'));
  assert.equal(r.found, 0);
  assert.equal(r.wrong, 40);
});

test('a reading with the title and author run together, or reversed, still finds the book', () => {
  const it = { title: 'ספר קטן על משמעת החיים', book: 'ספר קטן על משמעת החיים' };
  assert.ok(like({ title: 'אסא כשר ספר קטן על משמעת החיים' }, it));
  assert.ok(like({ title: 'אסא כשר', author: 'ספר קטן על משמעת החיים' }, it));
  assert.ok(!like({ title: 'משהו אחר לגמרי' }, it));
});
