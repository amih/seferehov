// Sending e-mail (src/mail.js) through a stand-in SMTP server on a local port: the message
// goes out with its plain text and the HTML made from it, every e-mail is written to mail_log,
// a failure is logged and thrown, and the admins (ADMIN_EMAILS) each get one.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { freshDb, NO_DB } from './helpers/db.js';

// The smallest SMTP server nodemailer will talk to (no TLS, no login). `refuse` makes it
// answer 550 to the recipient.
const smtp = { messages: [], refuse: false };
const server = createServer((sock) => {
  let data = false, buf = '', msg = { rcpt: [], body: '' };
  sock.write('220 test ESMTP\r\n');
  sock.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (data) {
        if (line === '.') { data = false; smtp.messages.push(msg); msg = { rcpt: [], body: '' }; sock.write('250 queued\r\n'); } else msg.body += `${line}\n`;
        continue;
      }
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250-test\r\n250 8BITMIME\r\n');
      else if (cmd === 'MAIL') { msg.from = line; sock.write('250 ok\r\n'); }
      else if (cmd === 'RCPT') { if (smtp.refuse) sock.write('550 no such user\r\n'); else { msg.rcpt.push(line); sock.write('250 ok\r\n'); } }
      else if (cmd === 'DATA') { data = true; sock.write('354 go\r\n'); }
      else if (cmd === 'QUIT') { sock.end('221 bye\r\n'); }
      else sock.write('250 ok\r\n');
    }
  });
  sock.on('error', () => {});
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
server.unref();

const db = await freshDb({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(server.address().port), MAIL_FROM: 'Seferehov <noreply@test.local>',
  ADMIN_EMAILS: 'a1@example.com, A2@example.com' });
const skip = !db && NO_DB;
let mail, one, many;
const log = { info() {}, warn() {} };

before(async () => {
  if (!db) return;
  mail = await import('../src/mail.js');
  ({ one, many } = await import('../src/db.js'));
});
after(async () => { await db?.drop(); server.close(); });

test('mail: sent with text and right-to-left HTML, and written to mail_log', { skip }, async () => {
  await mail.sendMail({ to: 'reader@example.com', subject: 'שלום', text: 'שלום לך\n\nhttps://seferehov.com/x', kind: 'signin_link', replyTo: 'r@example.com' }, log);
  assert.equal(smtp.messages.length, 1);
  const m = smtp.messages[0];
  assert.match(m.rcpt[0], /reader@example\.com/);
  assert.match(m.body, /Reply-To: r@example\.com/i);
  assert.match(m.body, /text\/plain/);
  assert.match(m.body, /text\/html/);
  const row = await one(`SELECT kind, to_addr, ok, error FROM mail_log ORDER BY id DESC LIMIT 1`);
  assert.deepEqual(row, { kind: 'signin_link', to_addr: 'reader@example.com', ok: true, error: null });
});

test('mail: a refused e-mail is logged as failed and the error is thrown', { skip }, async () => {
  smtp.refuse = true;
  await assert.rejects(mail.sendMail({ to: 'nobody@example.com', subject: 'x', text: 'y', kind: 'new_user' }, log));
  smtp.refuse = false;
  const row = await one(`SELECT kind, ok, error FROM mail_log ORDER BY id DESC LIMIT 1`);
  assert.equal(row.kind, 'new_user');
  assert.equal(row.ok, false);
  assert.match(row.error, /550|no such user/i);
});

test('mail: every admin gets one; a failed log write never stops an e-mail', { skip }, async () => {
  const n = smtp.messages.length;
  await mail.mailAdmins({ subject: 'Admins', text: 'Hello admins', kind: 'admin_note' }, log);
  assert.equal(smtp.messages.length, n + 2);
  const rows = await many(`SELECT to_addr FROM mail_log WHERE kind = 'admin_note' ORDER BY id`);
  assert.deepEqual(rows.map((r) => r.to_addr), ['a1@example.com', 'a2@example.com']);
  const warned = [];
  await mail.logMail({ kind: 'x', to: 'a', subject: 's', ok: true }, { info() {}, warn: (o) => warned.push(o) }, { db: () => Promise.reject(new Error('db down')) });
  assert.equal(warned.length, 1);
});
