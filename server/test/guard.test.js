import { test } from 'node:test';
import assert from 'node:assert/strict';
import { userWriteVerdict, readVerdict, kindOf, count, loginLinkOk, actionTime, _resetGuard, LIMITS, READ_IP, GLOBAL_ANON_PER_MIN, FP_PER_MIN, isAdminIp } from '../src/guard.js';

const T0 = Date.parse('2026-11-30T10:00:00Z');
const old = { id: 8, trust_level: 0, created_at: '2026-10-01T00:00:00Z' }; // watched, past the first days
const fresh = { id: 9, trust_level: 0, created_at: new Date(T0 - 3600_000).toISOString() };
const trusted = { id: 2, trust_level: 1, created_at: new Date(T0 - 3600_000).toISOString() };

test('counter: a fixed window counts up and starts again', () => {
  _resetGuard();
  assert.equal(count('k', 1000, T0), 1);
  assert.equal(count('k', 1000, T0 + 500), 2);
  assert.equal(count('k', 1000, T0 + 1000), 1);
});

test('routes map to kinds; unknown writes are "other"', () => {
  assert.equal(kindOf('POST', '/api/locations'), 'library');
  assert.equal(kindOf('POST', '/api/locations/:code/scans'), 'scan');
  assert.equal(kindOf('PUT', '/api/books/:id/review'), 'review');
  assert.equal(kindOf('POST', '/api/offers/:id/contact'), 'message');
  assert.equal(kindOf('POST', '/api/something/new'), 'other');
});

test('write limits: a real busy hour passes; past the hourly limit: refused', () => {
  _resetGuard();
  // Ami's busiest real hour: 11 scans, 49 reports; a reader past the first days gets 60 scans an hour
  for (let i = 0; i < 11; i++) assert.equal(userWriteVerdict(old, 'scan', T0 + i), null);
  for (let i = 11; i < LIMITS.scan.user[0]; i++) assert.equal(userWriteVerdict(old, 'scan', T0 + i), null);
  const v = userWriteVerdict(old, 'scan', T0 + 100);
  assert.match(v.why, /scan: over 60 an hour/);
  assert.equal(v.fresh, false);
  // the next hour: allowed again (the day still has room)
  assert.equal(userWriteVerdict(old, 'scan', T0 + 3600_000 + 1), null);
});

test('write limits: a new reader (first 7 days) gets the tighter numbers; a trusted one the normal', () => {
  _resetGuard();
  for (let i = 0; i < LIMITS.message.fresh[0]; i++) assert.equal(userWriteVerdict(fresh, 'message', T0 + i), null);
  const v = userWriteVerdict(fresh, 'message', T0 + 50);
  assert.ok(v && v.fresh);
  for (let i = 0; i < LIMITS.message.fresh[0] + 1; i++) assert.equal(userWriteVerdict(trusted, 'message', T0 + i), null);
  // Ami is never asked (guardRequest skips user 1 and admins); a daily limit counts across hours
  _resetGuard();
  const day = LIMITS.review.fresh[1];
  let refused = null;
  for (let i = 0; i <= day && !refused; i++) refused = userWriteVerdict(fresh, 'review', T0 + i * 400_000);
  assert.match(refused.why, /a day/);
});

test('library pages: one IP over 60 a minute is refused; a real reader (4 a minute) never', () => {
  _resetGuard();
  for (let i = 0; i < 4; i++) assert.equal(readVerdict({ ip: '203.0.113.50', ua: 'Mozilla/5.0 (iPhone)', lang: 'he-IL' }, T0 + i), null);
  _resetGuard();
  let v = null;
  for (let i = 0; i < READ_IP[0] + 1; i++) v = readVerdict({ ip: '5.5.5.5', ua: 'x', lang: 'en', signedIn: true }, T0 + i);
  assert.equal(v.why, 'ip');
});

test('library pages: a scraper on thousands of IPs turns the guard on; its fingerprint is refused, a signed-in reader is not', () => {
  _resetGuard();
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
  let refused = 0;
  for (let i = 0; i < 150; i++) {
    const ip = `${10 + (i % 200)}.${i}.${(i * 7) % 250}.${i % 250}`;
    if (readVerdict({ ip, ua, lang: 'en-US' }, T0 + i * 300)) refused++;
  }
  assert.ok(refused >= 150 - GLOBAL_ANON_PER_MIN - FP_PER_MIN * 2, `refused ${refused}`);
  assert.equal(readVerdict({ ip: '1.2.3.4', ua, lang: 'en-US', signedIn: true }, T0 + 46_000), null);
  // a normal visitor with another browser still gets a few pages while the guard is on
  assert.equal(readVerdict({ ip: '2.3.4.5', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Safari/604.1', lang: 'he-IL' }, T0 + 46_000), null);
});

test('library pages: a headless browser (Lightpanda) is limited per fingerprint even without a flood', () => {
  _resetGuard();
  let v = null;
  for (let i = 0; i <= FP_PER_MIN; i++) v = readVerdict({ ip: `9.9.${i}.1`, ua: 'Lightpanda/1.0', lang: '' }, T0 + i);
  assert.equal(v.why, 'automation');
});

test('sign-in links: 5 an hour per address', () => {
  _resetGuard();
  for (let i = 0; i < 5; i++) assert.equal(loginLinkOk('8.8.8.8', 'a@b.c', T0 + i), true);
  assert.equal(loginLinkOk('8.8.8.8', 'a@b.c', T0 + 10), false);
  assert.equal(loginLinkOk('8.8.8.8', 'other@b.c', T0 + 11), true);
});

test('admin IPs: private and loopback addresses are never limited', () => {
  assert.equal(isAdminIp('127.0.0.1'), true);
  assert.equal(isAdminIp('10.0.0.1'), true);
  assert.equal(isAdminIp('203.0.113.50'), false);
});

test('action time: from the outbox header, else null', () => {
  const at = Date.parse('2026-11-30T09:00:00Z');
  assert.equal(actionTime({ headers: { 'x-upload-timing': encodeURIComponent(JSON.stringify({ created: at })) } }), at);
  assert.equal(actionTime({ headers: {} }), null);
});
