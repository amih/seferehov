import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserLang } from '../../web/src/i18n.js';

test('browserLang: Hebrew anywhere in the browser\'s list, else English', () => {
  assert.equal(browserLang(['en-US', 'en']), 'en');
  assert.equal(browserLang(['fr-FR', 'de']), 'en');
  assert.equal(browserLang([]), 'en');
  assert.equal(browserLang(undefined), 'en');
  assert.equal(browserLang(['he-IL']), 'he');
  assert.equal(browserLang(['en-US', 'he']), 'he');
  assert.equal(browserLang(['iw']), 'he'); // the old code for Hebrew
  assert.equal(browserLang(['iw-IL']), 'he');
  assert.equal(browserLang(['hr-HR', 'hu', 'hi-IN']), 'en'); // not Hebrew
});
