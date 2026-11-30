import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newUserMail, describeUa, firstVisit } from '../src/newuser.js';
import { logMail } from '../src/mail.js';

const base = {
  id: 10, screen_name: 'דנה', email: 'dana@example.com', signup_method: 'google', google_picture: 'https://lh3.googleusercontent.com/a/xyz',
  invited_by: 1, inviter: 'AmiH', signup_ip: '203.0.113.50', signup_geo: { cc: 'IL', country: 'Israel', region: 'Central District', city: "Ra'anana" },
  signup_ua: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  signup_lang: 'he-IL,he;q=0.9,en;q=0.8', signup_from: { page: '/l/D836UU', referrer: 'https://www.facebook.com/', at: '2026-11-30T08:00:00Z', lang: 'he' },
  created_at: '2026-11-30T08:05:00Z',
};

test('new-user mail: everything Ami asked for', () => {
  const { subject, text } = newUserMail(base);
  assert.match(subject, /new reader דנה \(IL\)/);
  for (const want of ['Screen name: דנה', 'E-mail: dana@example.com', 'Google (e-mail verified by Google: yes)', 'Google picture: https://lh3.googleusercontent.com/a/xyz',
    'Invited by: AmiH (#1)', "IP place: Ra'anana, Central District, Israel (IP 203.0.113.50)", 'Device: Chrome 131 · Android 15 · phone (Pixel 8)',
    'Language: he-IL,he;q=0.9,en;q=0.8 (app: he)', 'Came from: https://www.facebook.com/', 'First page: /l/D836UU',
    'Joined: Mon, 30 Nov 2026, 10:05 Israel time', '/admin?reader=10#readers', 'DB-IP']) {
    assert.ok(text.includes(want), `missing: ${want}\n${text}`);
  }
});

test('new-user mail: an e-mail link sign-up, no invite, nothing known about where they came from', () => {
  const { subject, text } = newUserMail({ ...base, screen_name: null, signup_method: 'email', google_picture: null, invited_by: null, inviter: null,
    signup_geo: null, signup_ip: null, signup_ua: null, signup_lang: null, signup_from: null });
  assert.match(subject, /new reader Reader #10$/);
  assert.match(text, /Screen name: \(not chosen yet\)/);
  assert.match(text, /Signed up with: e-mail link/);
  assert.match(text, /Invited by: no one/);
  assert.match(text, /IP place: unknown/);
  assert.match(text, /Device: unknown/);
  assert.match(text, /Came from: no referrer/);
  assert.ok(!text.includes('Google picture'));
});

test('user agents: phone, iPhone, desktop', () => {
  assert.equal(describeUa('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1'), 'Safari 18.7 · iOS 18.7 · phone');
  assert.equal(describeUa('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0'), 'Edge 142 · Windows 10/11 · desktop');
  assert.equal(describeUa('Lightpanda/1.0'), 'Lightpanda · other OS · desktop');
});

test('first visit: from the web app cookie; junk is ignored', () => {
  assert.deepEqual(firstVisit({ cookies: { seferehov_first: JSON.stringify({ p: '/', r: 'https://google.com/', t: '2026-11-30T08:00:00Z', l: 'en' }) } }),
    { page: '/', referrer: 'https://google.com/', at: '2026-11-30T08:00:00Z', lang: 'en' });
  assert.equal(firstVisit({ cookies: { seferehov_first: '{bad' } }), null);
  assert.equal(firstVisit({ cookies: {} }), null);
});

test('mail log: every e-mail is written with its kind, sent or failed; a failed write does not throw', async () => {
  const rows = [];
  const db = async (sql, params) => { rows.push(params); return { rowCount: 1 }; };
  const log = { info() {}, warn() {} };
  await logMail({ kind: 'new_user', to: 'ami@example.com', subject: 'Seferehov: new reader', ok: true }, log, { db });
  await logMail({ kind: 'signin_link', to: 'x@example.com', subject: 's', ok: false, error: 'ECONNREFUSED' }, log, { db });
  assert.deepEqual(rows[0].slice(0, 4), ['new_user', 'ami@example.com', 'Seferehov: new reader', true]);
  assert.equal(rows[1][3], false);
  assert.equal(rows[1][4], 'ECONNREFUSED');
  await logMail({ kind: 'x', to: 'y', subject: 'z', ok: true }, log, { db: async () => { throw new Error('db down'); } });
});
