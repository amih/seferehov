import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textToHtml } from '../src/mail.js';

test('a Hebrew e-mail is right to left, an English one left to right (iPhone showed Hebrew text e-mails LTR; 1 Dec 2026)', () => {
  const he = textToHtml('קראנו את התמונות ששלחת ומצאנו 61 ספרים:\n\n🟢 25 ספרים בביטחון גבוה: אישרנו בשבילכם.\nhttps://seferehov.com/queue');
  assert.match(he, /<html lang="he" dir="rtl">/);
  assert.match(he, /text-align:right/);
  assert.match(he, /<a href="https:\/\/seferehov.com\/queue"[^>]*>https:\/\/seferehov.com\/queue<\/a>/);
  assert.equal((he.match(/<p dir="auto"/g) ?? []).length, 2);
  const en = textToHtml('Your books are ready.\nSee https://seferehov.com/queue.');
  assert.doesNotMatch(en, /dir="rtl"/);
  assert.match(en, /text-align:left/);
  assert.match(en, /href="https:\/\/seferehov.com\/queue"/); // the full stop after the link is not part of it
  assert.match(textToHtml('<b> & "x"'), /&lt;b&gt; &amp; &quot;x&quot;/);
});
