// New readers: where and how they signed up (stored on users, IP place from the local GeoIP
// file), the last IP they used, and an e-mail to the admins about each new reader, sent a few
// minutes after the sign-up so the screen name and an accepted invite are in it.
import { config } from './config.js';
import { one, many, q } from './db.js';
import { geoOf, geoText } from './geoip.js';
import { mailAdmins } from './mail.js';
import { noteSignup } from './suspect.js';
import { isAdminIp } from './guard.js';

const MAIL_AFTER_MIN = 3;

// The web app keeps the first page and referrer of a visitor's first visit in this cookie
// (web/src/main.js), so the sign-up can say where the reader came from.
export function firstVisit(req) {
  try {
    const v = JSON.parse(req.cookies?.seferehov_first ?? 'null');
    if (!v || typeof v !== 'object') return null;
    const s = (x, n) => (typeof x === 'string' && x ? x.slice(0, n) : null);
    return { page: s(v.p, 300), referrer: s(v.r, 300), at: s(v.t, 40), lang: s(v.l, 5) };
  } catch { return null; }
}

const ua = (req) => String(req.headers['user-agent'] ?? '').slice(0, 400) || null;
const acceptLang = (req) => String(req.headers['accept-language'] ?? '').slice(0, 100) || null;

// Called once, when the account is made.
export async function recordSignup(userId, req, method) {
  const geo = await geoOf(req.ip);
  await q(`UPDATE users SET signup_method = $2, signup_ip = $3, signup_geo = $4, signup_ua = $5, signup_lang = $6, signup_from = $7,
                            last_ip = $3, last_geo = $4, last_ua = $5, login_ip = $3, login_geo = $4
            WHERE id = $1`, [userId, method, req.ip || null, geo, ua(req), acceptLang(req), firstVisit(req)]);
  if (!isAdminIp(req.ip)) await noteSignup(userId, { ip: req.ip, ua: ua(req), geo }).catch((err) => req.log?.warn({ err }, 'signup signals'));
}

// Every sign-in.
export async function recordLogin(userId, req) {
  const geo = await geoOf(req.ip);
  await q(`UPDATE users SET last_login_at = now(), login_ip = $2, login_geo = $3, last_ip = $2, last_geo = $3, last_ua = $4 WHERE id = $1`,
    [userId, req.ip || null, geo, ua(req)]);
}

// While signed in, with last_seen_at (at most every 10 minutes).
export async function recordSeen(userId, req) {
  const geo = await geoOf(req.ip);
  await q(`UPDATE users SET last_seen_at = now(), last_ip = $2, last_geo = $3, last_ua = $4
            WHERE id = $1 AND (last_seen_at IS NULL OR last_seen_at < now() - interval '10 minutes')`, [userId, req.ip || null, geo, ua(req)]);
}

// "Chrome 131 · Android 15 · phone (Pixel 8)", from the User-Agent text.
export function describeUa(s) {
  s = String(s ?? '');
  if (!s) return 'unknown';
  const browser = /Edg\/(\d+)/.exec(s)?.[1] ? `Edge ${/Edg\/(\d+)/.exec(s)[1]}`
    : /SamsungBrowser\/(\d+)/.test(s) ? `Samsung Internet ${/SamsungBrowser\/(\d+)/.exec(s)[1]}`
    : /Firefox\/(\d+)/.test(s) ? `Firefox ${/Firefox\/(\d+)/.exec(s)[1]}`
    : /CriOS\/(\d+)/.test(s) ? `Chrome ${/CriOS\/(\d+)/.exec(s)[1]} (iOS)`
    : /Chrome\/(\d+)/.test(s) ? `Chrome ${/Chrome\/(\d+)/.exec(s)[1]}`
    : /Version\/([\d.]+).*Safari/.test(s) ? `Safari ${/Version\/([\d.]+)/.exec(s)[1]}`
    : (/^([\w.-]+)\/[\d.]+/.exec(s)?.[1] ?? 'other browser');
  const os = /iPhone OS ([\d_]+)/.test(s) ? `iOS ${/iPhone OS ([\d_]+)/.exec(s)[1].replace(/_/g, '.')}`
    : /iPad.*OS ([\d_]+)/.test(s) ? `iPadOS ${/OS ([\d_]+)/.exec(s)[1].replace(/_/g, '.')}`
    : /Android ([\d.]+)/.test(s) ? `Android ${/Android ([\d.]+)/.exec(s)[1]}`
    : /Windows NT 10/.test(s) ? 'Windows 10/11' : /Windows/.test(s) ? 'Windows'
    : /Mac OS X/.test(s) ? 'macOS' : /CrOS/.test(s) ? 'ChromeOS' : /Linux/.test(s) ? 'Linux' : 'other OS';
  const model = /Android [\d.]+; ([^;)]+?)(?: Build|\))/.exec(s)?.[1];
  const device = /iPad|Tablet/.test(s) ? 'tablet' : /Mobile|iPhone|Android/.test(s) ? 'phone' : 'desktop';
  return `${browser} · ${os} · ${device}${model && model !== 'K' ? ` (${model})` : ''}`;
}

const israelTime = (d) => new Date(d).toLocaleString('en-GB', { timeZone: 'Asia/Jerusalem', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

// The e-mail about one new reader (u: users row joined with the inviter's name).
export function newUserMail(u) {
  const who = u.screen_name || `Reader #${u.id}`;
  const method = u.signup_method === 'google'
    ? `Google (e-mail verified by Google: yes)${u.google_picture ? `\n  Google picture: ${u.google_picture}` : ''}`
    : u.signup_method === 'email' ? 'e-mail link' : (u.signup_method || 'unknown');
  const from = u.signup_from ?? {};
  const lines = [
    `A new reader joined Seferehov.`,
    ``,
    `Screen name: ${u.screen_name || '(not chosen yet)'}`,
    `E-mail: ${u.email}`,
    `Signed up with: ${method}`,
    `Invited by: ${u.inviter ? `${u.inviter} (#${u.invited_by})` : u.invited_by ? `#${u.invited_by}` : 'no one (no invite)'}`,
    `IP place: ${geoText(u.signup_geo)}${u.signup_ip ? ` (IP ${u.signup_ip})` : ''}`,
    `Device: ${describeUa(u.signup_ua)}`,
    `Language: ${u.signup_lang || 'unknown'}${from.lang ? ` (app: ${from.lang})` : ''}`,
    `Came from: ${from.referrer || 'no referrer (typed, a link in an app, or e-mail)'}`,
    `First page: ${from.page || 'unknown'}${from.at ? ` (first visit ${israelTime(from.at)} Israel time)` : ''}`,
    `Joined: ${israelTime(u.created_at)} Israel time`,
    ``,
    `In the admin page: ${config.baseUrl}/admin?reader=${u.id}#readers`,
    ``,
    `IP places by DB-IP (db-ip.com), looked up on our own server.`,
  ];
  return { subject: `Seferehov: new reader ${who}${u.signup_geo?.cc ? ` (${u.signup_geo.cc})` : ''}`, text: lines.join('\n') };
}

const NEW_USERS_SQL = `
  SELECT u.*, i.screen_name AS inviter FROM users u LEFT JOIN users i ON i.id = u.invited_by
   WHERE u.told_admin_at IS NULL AND u.created_at < now() - make_interval(mins => $1) ORDER BY u.id LIMIT 20`;

export async function mailNewUsers(log, { send = mailAdmins } = {}) {
  for (const u of await many(NEW_USERS_SQL, [MAIL_AFTER_MIN])) {
    // Claimed first: one e-mail per reader even if two runs overlap.
    const claimed = await one(`UPDATE users SET told_admin_at = now() WHERE id = $1 AND told_admin_at IS NULL RETURNING id`, [u.id]);
    if (!claimed) continue;
    const m = newUserMail(u);
    await send({ ...m, kind: 'new_user' }, log).catch((err) => log.warn({ err, user: u.id }, 'new-user mail'));
  }
}

export function startNewUserMailer(log) {
  const run = () => mailNewUsers(log).catch((err) => log.error({ err }, 'new-user mailer'));
  setTimeout(run, 20_000).unref();
  setInterval(run, 60_000).unref();
}
