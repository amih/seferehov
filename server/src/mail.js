import nodemailer from 'nodemailer';
import { config } from './config.js';
import { q } from './db.js';

const transport = config.smtp.host
  ? nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.port === 465,
      auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
    })
  : null;

// Every e-mail is written down, sent or failed: a line in the journal and a row in mail_log
// (shown on /admin). `kind` says what it is (signin_link, new_user, autoname_cap, ...).
// A failure to write the row never stops the e-mail.
export async function logMail({ kind, to, subject, ok, error = null, userId = null }, log, { db = q } = {}) {
  (log ?? console)[ok ? 'info' : 'warn']?.({ mail: kind, to, subject, ok, error }, `mail ${ok ? 'sent' : 'FAILED'}: ${kind}`);
  await db(`INSERT INTO mail_log(kind, to_addr, subject, ok, error, user_id) VALUES ($1, $2, $3, $4, $5, $6)`,
    [kind, String(to).slice(0, 320), String(subject).slice(0, 500), ok, error ? String(error).slice(0, 1000) : null, userId])
    .catch((err) => (log ?? console).warn?.({ err }, 'mail_log write failed'));
}

export async function sendMail({ to, subject, text, replyTo, kind = 'other', userId = null }, log) {
  if (!transport) {
    log.info({ to, subject }, `mail (SMTP not configured):\n${text}`);
    await logMail({ kind, to, subject, ok: true, error: 'no SMTP: printed to the log', userId }, log);
    return;
  }
  try {
    await transport.sendMail({ from: config.smtp.from, to, subject, text, ...(replyTo ? { replyTo } : {}) });
  } catch (err) {
    await logMail({ kind, to, subject, ok: false, error: err.message, userId }, log);
    throw err;
  }
  await logMail({ kind, to, subject, ok: true, userId }, log);
}

// To every admin (ADMIN_EMAILS).
export async function mailAdmins({ subject, text, kind, userId = null }, log) {
  for (const to of config.adminEmails) await sendMail({ to, subject, text, kind, userId }, log);
}
