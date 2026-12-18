import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withoutAuthor } from '../src/authortitle.js';

test('withoutAuthor: the author written into the title is taken out', () => {
  assert.deepEqual(withoutAuthor('מיכל שלו שבועת רחל', 'מיכל שלו'), { title: 'שבועת רחל', author: 'מיכל שלו', why: 'author-in-title' });
  assert.equal(withoutAuthor('ירקים אדמה * יובי מליא', 'ירקים אדמה').title, 'יובי מליא');
  assert.equal(withoutAuthor('Amos Oz - A Tale of Love', 'amos oz').title, 'A Tale of Love');
  assert.equal(withoutAuthor('מִיכַל שָׁלֵו שבועת רחל', 'מיכל שלו').title, 'שבועת רחל');
});

test('withoutAuthor: the same text as title and author is a title with no author', () => {
  assert.deepEqual(withoutAuthor('מתי שביט', 'מתי שביט'), { title: 'מתי שביט', author: null, why: 'same' });
});

test('withoutAuthor: too little left, a short author, or no repeat: nothing to try', () => {
  assert.equal(withoutAuthor("אני צ'יטה", "צ'יטה"), null);
  assert.equal(withoutAuthor('סיפור עמוס עוז', 'עמוס עוז'), null);
  assert.equal(withoutAuthor('שבועת רחל', 'מיכל שלו'), null);
  assert.equal(withoutAuthor('אבא של', 'אבא'), null);
  assert.equal(withoutAuthor('something', ''), null);
});
