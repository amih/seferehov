// Signing in (src/auth.js, src/google.js) against a real database: the one-time e-mail link,
// sessions and sign-out, the profile (screen name, picture), and Google sign-in end to end with
// a stand-in Google (its token endpoint, its signing keys and the profile picture answered in
// this process with a key made here): a token signed by another key, for another app, expired
// or with an unverified address is refused.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import sharp from 'sharp';
import { freshDb, NO_DB } from './helpers/db.js';

const CLIENT = 'test-client.apps.googleusercontent.com';
const db = await freshDb({ GOOGLE_CLIENT_ID: CLIENT, GOOGLE_CLIENT_SECRET: 'secret' });
const skip = !db && NO_DB;

// ---- the stand-in Google
const keys = { good: generateKeyPairSync('rsa', { modulusLength: 2048 }), other: generateKeyPairSync('rsa', { modulusLength: 2048 }) };
const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
function idToken(claims, key = keys.good.privateKey, kid = 'k1') {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'RS256', kid })}.${b64({ iss: 'https://accounts.google.com', aud: CLIENT, exp: now + 600, email_verified: true, ...claims })}`;
  return `${body}.${sign('RSA-SHA256', Buffer.from(body), key).toString('base64url')}`;
}
const google = { token: null, calls: [] };
const realFetch = globalThis.fetch;
let picture;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u === 'https://www.googleapis.com/oauth2/v3/certs') {
    google.calls.push('certs');
    return Response.json({ keys: [{ ...keys.good.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] });
  }
  if (u === 'https://oauth2.googleapis.com/token') {
    google.calls.push(`token:${new URLSearchParams(String(opts.body)).get('code')}`);
    return google.token ? Response.json({ id_token: google.token }) : Response.json({ error: 'invalid_grant' }, { status: 400 });
  }
  if (u.startsWith('https://lh3.googleusercontent.com/')) { google.calls.push(`pic:${u}`); return new Response(picture); }
  return realFetch(url, opts);
};

let app, h, one, q;
before(async () => {
  if (!db) return;
  picture = await sharp({ create: { width: 96, height: 96, channels: 3, background: '#4a8' } }).png().toBuffer();
  h = await import('./helpers/app.js');
  ({ one, q } = await import('../src/db.js'));
  app = await h.testApp((await import('../src/auth.js')).default);
  await h.reader({ trust: 3, name: 'Owner' }); // user 1 (never the reader under test)
});
after(async () => { globalThis.fetch = realFetch; await app?.close(); await db?.drop(); });

const IP = '203.0.113.40';
const inject = (o) => app.inject({ remoteAddress: IP, ...o });
const sessionOf = (res) => res.cookies.find((c) => c.name === 'seferehov_session')?.value;
async function linkFor(email) { // the token the e-mail would carry (the e-mail itself only goes to the log here)
  const token = `tok-${Math.random().toString(36).slice(2)}`;
  await q(`INSERT INTO login_tokens(token_hash, email, expires_at) VALUES ($1, $2, now() + interval '20 minutes')`, [createHash('sha256').update(token).digest(), email]);
  return token;
}

test('e-mail link: asked for (bad addresses refused, logged as sent), used once, makes the account and a session', { skip }, async () => {
  assert.equal((await inject({ method: 'POST', url: '/api/auth/request', payload: { email: 'not-an-email' } })).json().error, 'invalid_email');
  const r = await inject({ method: 'POST', url: '/api/auth/request', payload: { email: ' New.Reader@Example.com ', lang: 'en' } });
  assert.equal(r.statusCode, 200);
  const sent = await one(`SELECT to_addr, subject FROM mail_log WHERE kind = 'signin_link'`);
  assert.deepEqual(sent, { to_addr: 'new.reader@example.com', subject: 'Your Seferehov sign-in link' });
  assert.ok(await one('SELECT 1 FROM login_tokens WHERE email = $1', ['new.reader@example.com']));

  const token = await linkFor('new.reader@example.com');
  const v = await inject({ url: `/api/auth/verify?t=${token}`, headers: { 'user-agent': 'Mozilla/5.0 (iPhone)' } });
  assert.equal(v.statusCode, 302);
  assert.equal(v.headers.location, '/me?welcome=1');
  const session = sessionOf(v);
  assert.ok(session);
  const c = v.cookies.find((x) => x.name === 'seferehov_session');
  assert.equal(c.httpOnly, true);
  assert.equal(c.sameSite, 'Lax');
  const u = await one(`SELECT id, trust_level, signup_method, signup_ip FROM users WHERE email = 'new.reader@example.com'`);
  assert.deepEqual({ ...u, id: undefined }, { id: undefined, trust_level: 0, signup_method: 'email', signup_ip: IP });
  // Once only; an unknown or empty token goes back to the sign-in page.
  for (const t of [token, 'nonsense', '']) assert.equal((await inject({ url: `/api/auth/verify?t=${t}` })).headers.location, '/login?error=expired');

  const me = (await inject({ url: '/api/me', cookies: { seferehov_session: session } })).json().user;
  assert.equal(me.email, 'new.reader@example.com');
  assert.equal(me.karma, 0);
  assert.deepEqual((await inject({ url: '/api/me' })).json(), { user: null });
  // Sign out: the session is gone from the database too.
  await inject({ method: 'POST', url: '/api/auth/logout', cookies: { seferehov_session: session } });
  assert.deepEqual((await inject({ url: '/api/me', cookies: { seferehov_session: session } })).json(), { user: null });
});

test('e-mail link: an address in ADMIN_EMAILS signs in as admin; too many links for one address are refused', { skip }, async () => {
  const v = await inject({ url: `/api/auth/verify?t=${await linkFor('admin@example.com')}` });
  assert.equal(v.statusCode, 302);
  assert.equal((await one(`SELECT trust_level FROM users WHERE email = 'admin@example.com'`)).trust_level, 3);
  const codes = [];
  for (let i = 0; i < 7; i++) {
    codes.push((await inject({ method: 'POST', url: '/api/auth/request', payload: { email: 'flood@example.com' }, remoteAddress: `198.51.100.${i + 1}` })).statusCode);
  }
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429, 429], '5 an hour per address, whatever the IP');
});

test('profile: screen names (letters in any script, 3–30, no @, unique ignoring case)', { skip }, async () => {
  const a = await h.reader({ name: null });
  const b = await h.reader({ name: null });
  const set = (who, screen_name) => inject({ method: 'POST', url: '/api/me', payload: { screen_name }, cookies: who.cookies });
  for (const bad of ['ab', 'x@y.com', '-dash', 'a'.repeat(31), '']) assert.equal((await set(a, bad)).json().error, 'invalid_screen_name', bad);
  assert.deepEqual((await set(a, '  דנה   כהן ')).json(), { ok: true, screen_name: 'דנה כהן' });
  assert.equal((await set(b, 'דנה כהן')).statusCode, 409);
  assert.equal((await set(a, 'Reader One')).statusCode, 200);
  assert.equal((await set(b, 'reader one')).json().error, 'screen_name_taken');
  assert.equal((await inject({ method: 'POST', url: '/api/me', payload: { screen_name: 'Anon' } })).statusCode, 401);
});

test('profile picture: uploaded (re-encoded), refused when not an image, removed', { skip }, async () => {
  const a = await h.reader();
  const form = (buf) => {
    const bd = 'avatarboundary';
    return { payload: Buffer.concat([Buffer.from(`--${bd}\r\nContent-Disposition: form-data; name="avatar"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`), buf, Buffer.from(`\r\n--${bd}--\r\n`)]),
      headers: { 'content-type': `multipart/form-data; boundary=${bd}` } };
  };
  const up = await inject({ method: 'POST', url: '/api/me/avatar', cookies: a.cookies, ...form(picture) });
  assert.equal(up.statusCode, 200, up.body);
  assert.match(up.json().avatar, /^\/uploads\/avatars\/\d+-[0-9a-f]{8}\.webp$/);
  assert.equal((await inject({ method: 'POST', url: '/api/me/avatar', cookies: a.cookies, ...form(Buffer.from('not an image')) })).json().error, 'bad_image');
  assert.equal((await inject({ method: 'POST', url: '/api/me/avatar', cookies: a.cookies, payload: {} })).json().error, 'no_image');
  assert.deepEqual((await inject({ method: 'DELETE', url: '/api/me/avatar', cookies: a.cookies })).json(), { avatar: null });
  assert.deepEqual(await one('SELECT avatar_path, avatar_source FROM users WHERE id = $1', [a.id]), { avatar_path: null, avatar_source: null });
});

test('Google: the state cookie must match; a good token signs in (account by e-mail kept), with the Google picture', { skip }, async () => {
  assert.deepEqual((await inject({ url: '/api/auth/config' })).json(), { google: true });
  const start = await inject({ url: '/api/auth/google' });
  assert.equal(start.statusCode, 302);
  const loc = new URL(start.headers.location);
  assert.equal(loc.origin + loc.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(loc.searchParams.get('client_id'), CLIENT);
  const state = start.cookies.find((c) => c.name === 'seferehov_oauth_state').value;
  assert.equal(loc.searchParams.get('state'), state);

  const cb = (q2, st = state) => inject({ url: `/api/auth/google/callback?${q2}`, cookies: st ? { seferehov_oauth_state: st } : {} });
  assert.equal((await cb(`code=c1&state=${state}`, null)).headers.location, '/login?error=expired', 'no state cookie');
  assert.equal((await cb('code=c1&state=forged')).headers.location, '/login?error=expired');
  assert.equal((await cb('error=access_denied')).headers.location, '/login');

  // A reader who signed in by e-mail link before: the same account.
  const before = (await one(`INSERT INTO users(email, screen_name) VALUES ('g.user@example.com', 'GUser') RETURNING id`)).id;
  google.token = idToken({ sub: 'g-123', email: 'G.User@example.com', picture: 'https://lh3.googleusercontent.com/a/xyz=s96-c' });
  const ok = await cb(`code=good&state=${state}`);
  assert.equal(ok.headers.location, '/me?welcome=1');
  assert.ok(sessionOf(ok));
  const u = await one('SELECT id, google_sub, avatar_source, avatar_path FROM users WHERE id = $1', [before]);
  assert.equal(u.google_sub, 'g-123');
  assert.equal(u.avatar_source, 'google');
  assert.ok(u.avatar_path);
  assert.ok(google.calls.includes('pic:https://lh3.googleusercontent.com/a/xyz=s256-c'), 'asked for the larger picture');
  // Next time the Google id alone finds it (the e-mail changed at Google).
  google.token = idToken({ sub: 'g-123', email: 'renamed@example.com' });
  await cb(`code=again&state=${state}`);
  assert.equal((await one(`SELECT count(*)::int AS n FROM users WHERE google_sub = 'g-123'`)).n, 1);
  // A new reader by Google.
  google.token = idToken({ sub: 'g-new', email: 'fresh.google@example.com' });
  await cb(`code=new&state=${state}`);
  const n = await one(`SELECT trust_level, signup_method FROM users WHERE google_sub = 'g-new'`);
  assert.deepEqual(n, { trust_level: 0, signup_method: 'google' });
});

test('Google: tokens signed by another key, for another app, expired, unverified, or refused by Google: no sign-in', { skip }, async () => {
  const state = 's1';
  const now = Math.floor(Date.now() / 1000);
  const bad = [
    ['another key', idToken({ sub: 'x1', email: 'x1@example.com' }, keys.other.privateKey)],
    ['another app', idToken({ sub: 'x2', email: 'x2@example.com', aud: 'someone-else' })],
    ['expired', idToken({ sub: 'x3', email: 'x3@example.com', exp: now - 10 })],
    ['not yet valid', idToken({ sub: 'x4', email: 'x4@example.com', nbf: now + 3600 })],
    ['unverified e-mail', idToken({ sub: 'x5', email: 'x5@example.com', email_verified: false })],
    ['another issuer', idToken({ sub: 'x6', email: 'x6@example.com', iss: 'https://evil.example' })],
    ['unknown key id', idToken({ sub: 'x7', email: 'x7@example.com' }, keys.good.privateKey, 'k9')],
    ['no identity', idToken({ email: 'x8@example.com' })],
    ['not a token', 'abc.def'],
    ['refused by Google', null],
  ];
  for (const [why, token] of bad) {
    google.token = token;
    const r = await inject({ url: `/api/auth/google/callback?code=x&state=${state}`, cookies: { seferehov_oauth_state: state } });
    assert.equal(r.headers.location, '/login?error=google', why);
    assert.ok(!sessionOf(r), why);
  }
  assert.equal(await one(`SELECT 1 FROM users WHERE email LIKE 'x_@example.com'`), null);
});
