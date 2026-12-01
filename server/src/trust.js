// Trust levels (users.trust_level): 0 new, 1 trusted (their reports go live without review,
// unless far from the library), 2 reviewer (/review), 3 admin (only from ADMIN_EMAILS, at sign-in).
//
// An admin sets a reader's level on /admin#readers (setTrust), and a new reader becomes
// trusted by themselves (Ami, 1 Dec 2026) when all of AUTO_TRUST hold. Checked after each
// approval (theirs in the queue, or an admin's on /review) and once a day (jobs.js). Never
// lowered automatically: only the suspect checks (suspect.js) still block a reader.
//
// The numbers, against the readers' history on 1 Dec 2026 (9 readers, 3 with content):
//   - 20 approved books or book reports, not the 5 contributions of before: reader #2 had 2
//     approved reports and 25 waiting; reader #8 had 20 home books, 15 of them approved by the
//     app on its own. Approvals by the app alone (scan_items.auto) are not counted, since no person
//     looked at them ("approved by them or by an admin"): #8 has 5 so far.
//   - Rejections: "none" would have kept reader #2 out for good, for one report Ami rejected on 20 Oct
//     (1 of her 3 reviewed). One in 20 approved is allowed; content an admin removed (remove and
//     block, all book fixes undone, a review hidden) is not.
//   - Suspicion: at most 10 points (one 'round coordinates' signal, which a real GPS sometimes
//     gives); the automatic block is at 60. Never blocked, ever (a lifted block counts too).
import { config } from './config.js';
import { one, many, q } from './db.js';
import { mailAdmins } from './mail.js';
import { audit } from './moderation.js';

export const OWNER_ID = 1;
export const LEVELS = ['new', 'trusted', 'reviewer', 'admin'];
export const SETTABLE = [0, 1, 2]; // admin (3) only from ADMIN_EMAILS

// May an admin set this reader (users row) to this level? → null, or the error code.
export function trustChangeError(target, level) {
  if (!target) return 'not_found';
  if (!Number.isInteger(level) || !SETTABLE.includes(level)) return 'bad_level';
  if (target.id === OWNER_ID) return 'never_owner';
  if (target.trust_level >= 3) return 'admin_from_email';
  return null;
}

// The admin's change: written to audit_log. → { ok, from, to } or { error, status }.
export async function setTrust(targetId, level, by) {
  const target = await one('SELECT id, trust_level FROM users WHERE id = $1', [targetId]);
  const error = trustChangeError(target, level);
  if (error) return { error, status: error === 'not_found' ? 404 : 400 };
  if (target.trust_level === level) return { ok: true, from: level, to: level };
  await q('UPDATE users SET trust_level = $2 WHERE id = $1 AND trust_level < 3', [targetId, level]);
  await audit(by, 'set_trust', 'user', targetId, { from: target.trust_level, to: level });
  return { ok: true, from: target.trust_level, to: level };
}

export const AUTO_TRUST = { approved: 20, days: 7, maxSuspicion: 10, rejectedPer: 20 };

// One reader's numbers (from STATS_SQL) → { ok, why: [what is missing] }.
export function autoTrustCheck(s, now = Date.now()) {
  const why = [];
  if (!s || s.id === OWNER_ID || s.trust_level !== 0) return { ok: false, why: ['not a new reader'] };
  if (s.approved < AUTO_TRUST.approved) why.push(`${s.approved} of ${AUTO_TRUST.approved} approved`);
  const days = (now - new Date(s.created_at).getTime()) / 864e5;
  if (!(days >= AUTO_TRUST.days)) why.push(`joined ${Math.floor(days)} of ${AUTO_TRUST.days} days ago`);
  if (s.blocked) why.push('blocked');
  if (s.suspicion > AUTO_TRUST.maxSuspicion) why.push(`suspicion ${s.suspicion}`);
  if (s.removed) why.push('content removed by an admin');
  if (s.rejected > Math.floor(s.approved / AUTO_TRUST.rejectedPer)) why.push(`${s.rejected} rejected`);
  return { ok: !why.length, why };
}

// approved: book reports (sightings) approved, and home books, except those only the app
// approved. rejected: reports, libraries and library changes rejected on review.
const STATS_SQL = `
  SELECT u.id, u.trust_level, u.created_at, u.suspicion, u.screen_name, u.email,
    (SELECT count(*) FROM sightings s WHERE s.user_id = u.id AND s.status = 'approved'
        AND NOT EXISTS (SELECT 1 FROM scan_items i WHERE i.sighting_id = s.id AND i.auto))::int AS reports,
    (SELECT count(*) FROM my_books m WHERE m.user_id = u.id
        AND NOT EXISTS (SELECT 1 FROM scan_items i WHERE i.my_book_id = m.id AND i.auto))::int AS home_books,
    ((SELECT count(*) FROM sightings WHERE user_id = u.id AND status = 'rejected')
      + (SELECT count(*) FROM locations WHERE created_by = u.id AND status = 'rejected')
      + (SELECT count(*) FROM location_edits WHERE user_id = u.id AND status = 'rejected'))::int AS rejected,
    (EXISTS (SELECT 1 FROM audit_log a WHERE a.ref_type = 'user' AND a.ref_id = u.id AND a.action IN ('remove_user_content', 'revert_fixes'))
      OR EXISTS (SELECT 1 FROM book_reviews r WHERE r.user_id = u.id AND r.hidden)) AS removed,
    EXISTS (SELECT 1 FROM blocks b WHERE b.kind = 'user' AND b.value = u.id::text) AS blocked
  FROM users u WHERE u.trust_level = 0 AND u.id <> ${OWNER_ID}`;

export async function readerStats(userId) {
  const s = await one(`${STATS_SQL} AND u.id = $1`, [userId]);
  return s && { ...s, approved: s.reports + s.home_books };
}

// Promote one reader if they qualify: trust 1, audit_log, one e-mail to the admins. → true if promoted.
export async function autoTrust(userId, log = console) {
  const s = await readerStats(userId);
  if (!autoTrustCheck(s).ok) return false;
  const done = await one('UPDATE users SET trust_level = 1 WHERE id = $1 AND trust_level = 0 RETURNING id', [userId]);
  if (!done) return false;
  const detail = { approved: s.approved, reports: s.reports, home_books: s.home_books, rejected: s.rejected, suspicion: s.suspicion, joined: s.created_at };
  await audit(null, 'auto_trust', 'user', userId, detail);
  const name = s.screen_name || `#${s.id}`;
  log.info?.({ user: userId, ...detail }, `seferehov-trust user=${userId} trusted automatically`);
  await mailAdmins({
    subject: `Seferehov: reader ${name} is now trusted (automatically)`,
    kind: 'auto_trust', userId,
    text: [
      `Reader ${name} (${s.email}) became trusted automatically: their book reports now go live without review (unless far from the library).`,
      '', `Approved: ${s.approved} (${s.reports} book reports, ${s.home_books} home books; approvals by the app alone not counted)`,
      `Rejected: ${s.rejected} · suspicion: ${s.suspicion} · joined ${new Date(s.created_at).toISOString().slice(0, 10)}`,
      '', `The rule: ${AUTO_TRUST.approved} approved, ${AUTO_TRUST.days} days since sign-up, never blocked, suspicion at most ${AUTO_TRUST.maxSuspicion}, nothing removed by an admin, at most one rejection in ${AUTO_TRUST.rejectedPer}.`,
      `To change their level: ${config.baseUrl}/admin?reader=${s.id}#readers`,
    ].join('\n'),
  }, log).catch((err) => log.warn?.({ err }, 'auto trust mail'));
  return true;
}

// After an approval: checked a moment later, out of the request (and after its transaction).
export function autoTrustSoon(userId, log = console) {
  if (!userId) return;
  setTimeout(() => autoTrust(userId, log).catch((err) => log.warn?.({ err }, 'auto trust')), 2000).unref?.();
}

// Daily (jobs.js): every new reader. → how many were promoted.
export async function autoTrustAll(log = console) {
  let n = 0;
  for (const { id } of await many(`SELECT id FROM users WHERE trust_level = 0 AND id <> ${OWNER_ID}`)) if (await autoTrust(id, log)) n++;
  return n;
}
