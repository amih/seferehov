// /admin: the e-mails the app sent (mail_log), blocks (with lift), and what an admin can do
// about one reader: clear and trust, block, remove their content and block, bring it back.
import { many } from './db.js';
import { requireUser } from './auth.js';
import { listBlocks, liftBlock, blockUser, readGuardState, LIMITS, NEW_PHOTOS_PER_LIBRARY_DAY, IP_WRITES, READ_IP, GLOBAL_ANON_PER_MIN, FP_PER_MIN } from './guard.js';
import { clearAndTrust, setAsideContent, restoreContent, scoreOf, OWNER_ID, BLOCK_AT, NEW_DAYS } from './suspect.js';
import { setTrust, readerStats, autoTrustCheck, AUTO_TRUST } from './trust.js';

const ADMIN = { preHandler: requireUser(3) };
const id = (req) => Number(req.params.id);

export default async function abuseRoutes(app) {
  app.get('/api/admin/mail-log', ADMIN, async (req) => ({
    mails: await many(`SELECT m.id, m.at, m.kind, m.to_addr, m.subject, m.ok, m.error, m.user_id FROM mail_log m
      WHERE ($1::text IS NULL OR m.kind = $1) ORDER BY m.at DESC LIMIT 300`, [req.query.kind || null]),
    kinds: await many(`SELECT kind, count(*)::int AS n, count(*) FILTER (WHERE NOT ok)::int AS failed, max(at) AS last FROM mail_log GROUP BY 1 ORDER BY last DESC`),
  }));

  app.get('/api/admin/blocks', ADMIN, async () => ({
    blocks: await listBlocks(),
    guard: readGuardState(),
    limits: { LIMITS, NEW_PHOTOS_PER_LIBRARY_DAY, IP_WRITES, READ_IP, GLOBAL_ANON_PER_MIN, FP_PER_MIN, BLOCK_AT, NEW_DAYS },
  }));
  app.post('/api/admin/blocks/:id/lift', ADMIN, async (req, reply) => {
    const b = await liftBlock(id(req), req.user.id);
    return b ? { ok: true } : reply.code(404).send({ error: 'not_found' });
  });

  app.get('/api/admin/readers/:id/signals', ADMIN, async (req) => ({
    ...(await scoreOf(id(req))),
    signals: await many('SELECT signal, key, points, detail, created_at FROM suspect_signals WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100', [id(req)]),
  }));

  // The reader's trust level: new (0), trusted (1) or reviewer (2). Not admin (only ADMIN_EMAILS),
  // never user 1; written to audit_log (trust.js).
  app.post('/api/admin/readers/:id/trust', ADMIN, async (req, reply) => {
    const r = await setTrust(id(req), Number(req.body?.level), req.user.id);
    return r.error ? reply.code(r.status).send({ error: r.error }) : r;
  });

  // How far a new reader is from automatic trust (trust.js).
  app.get('/api/admin/readers/:id/auto-trust', ADMIN, async (req) => {
    const s = await readerStats(id(req));
    return { rule: AUTO_TRUST, stats: s, ...(s ? autoTrustCheck(s) : { ok: false, why: ['not a new reader'] }) };
  });

  // "Clear and trust": block lifted, hidden content back, trusted from now on.
  app.post('/api/admin/readers/:id/clear', ADMIN, async (req) => clearAndTrust(id(req), req.user.id));

  // Block writes only (content stays as it is).
  app.post('/api/admin/readers/:id/block', ADMIN, async (req, reply) => {
    if (id(req) === OWNER_ID) return reply.code(400).send({ error: 'never_owner' });
    const b = await blockUser(id(req), { reason: 'admin', by: req.user.id, log: req.log });
    return b ? { ok: true } : reply.code(400).send({ error: 'cannot_block' });
  });

  // "Remove and block": libraries, book reports and waiting changes rejected, scans dismissed,
  // reviews hidden (all written to audit_log, so "Bring back" can undo it), and writes blocked.
  app.post('/api/admin/readers/:id/remove', ADMIN, async (req, reply) => {
    if (id(req) === OWNER_ID) return reply.code(400).send({ error: 'never_owner' });
    const b = await blockUser(id(req), { reason: 'admin: content removed', by: req.user.id, log: req.log });
    if (!b) return reply.code(400).send({ error: 'cannot_block' });
    return { removed: await setAsideContent(id(req), { by: req.user.id, mode: 'remove' }) };
  });

  app.post('/api/admin/readers/:id/restore', ADMIN, async (req) => ({ restored: await restoreContent(id(req), req.user.id) }));
}
