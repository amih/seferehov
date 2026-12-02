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

// Every e-mail also goes as HTML made from its text (Ami, 1 Dec 2026): an iPhone shows a plain-text
// Hebrew e-mail left to right and left-aligned. The HTML is right to left when the text is mostly
// Hebrew, each paragraph finds its own direction (dir="auto": an English line stays left to right),
// links can be tapped, and the letters are larger. The text stays as the plain-text part.
const escHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export function textToHtml(text) {
  const t = String(text ?? '');
  const he = (t.match(/[\u0590-\u05FF]/g) ?? []).length, latin = (t.match(/[A-Za-z]/g) ?? []).length;
  const rtl = he > latin;
  const link = (s) => escHtml(s).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)\]]/g, (u) => `<a href="${u}" style="color:#1a5fb4" dir="ltr">${u}</a>`);
  const paras = t.trim().split(/\n\s*\n/).map((p) => `<p dir="auto" style="margin:0 0 14px">${p.split('\n').map(link).join('<br>')}</p>`).join('\n');
  return `<!DOCTYPE html><html${rtl ? ' lang="he" dir="rtl"' : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>` +
    `<body style="margin:0;padding:0;background:#ffffff"><div${rtl ? ' dir="rtl"' : ''} style="max-width:640px;margin:0 auto;padding:16px;` +
    `font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;font-size:17px;line-height:1.55;color:#222;text-align:${rtl ? 'right' : 'left'}">` +
    `${paras}</div></body></html>`;
}

export async function sendMail({ to, subject, text, html, replyTo, kind = 'other', userId = null }, log) {
  if (!transport) {
    (log ?? console).info({ to, subject }, `mail (SMTP not configured):\n${text}`);
    await logMail({ kind, to, subject, ok: true, error: 'no SMTP: printed to the log', userId }, log);
    return;
  }
  try {
    await transport.sendMail({ from: config.smtp.from, to, subject, text, html: html ?? textToHtml(text), ...(replyTo ? { replyTo } : {}) });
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
