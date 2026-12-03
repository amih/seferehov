// Messages about offered books (src/offers.js): everything goes through the app, and no reader
// ever receives another reader's e-mail address (Ami, 3 Dec 2026). The e-mails go to a stand-in
// SMTP server, so their bodies and headers can be checked.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { freshDb, NO_DB } from './helpers/db.js';

const smtp = [];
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
        if (line === '.') { data = false; smtp.push(msg); msg = { rcpt: [], body: '' }; sock.write('250 queued\r\n'); } else msg.body += `${line}\n`;
        continue;
      }
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250-test\r\n250 8BITMIME\r\n');
      else if (cmd === 'RCPT') { msg.rcpt.push(line); sock.write('250 ok\r\n'); }
      else if (cmd === 'DATA') { data = true; sock.write('354 go\r\n'); }
      else if (cmd === 'QUIT') sock.end('221 bye\r\n');
      else sock.write('250 ok\r\n');
    }
  });
  sock.on('error', () => {});
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
server.unref();

const db = await freshDb({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(server.address().port), MAIL_FROM: 'Seferehov <noreply@test.local>' });
const skip = !db && NO_DB;
let app, h, one, seller, buyer, stranger, offerId;
const SELLER = 'seller-secret@example.com', BUYER = 'buyer-secret@example.com';

before(async () => {
  if (!db) return;
  h = await import('./helpers/app.js');
  ({ one } = await import('../src/db.js'));
  app = await h.testApp((await import('../src/offers.js')).default);
  seller = await h.reader({ name: 'Seller', email: SELLER });
  buyer = await h.reader({ name: 'Buyer', email: BUYER });
  stranger = await h.reader({ name: 'Stranger' });
  const b = await h.book('A Book To Give', ['Some Author']);
  offerId = (await one(`INSERT INTO my_books(user_id, book_id, offer) VALUES ($1, $2, 'give') RETURNING id`, [seller.id, b.id])).id;
});
after(async () => { await app?.close(); await db?.drop(); server.close(); });

const post = (who, url, payload) => app.inject({ method: 'POST', url, cookies: who.cookies, payload, remoteAddress: who.ip });
const waitMail = async (n) => { for (let i = 0; i < 100 && smtp.length < n; i++) await new Promise((r) => setTimeout(r, 20)); };

test('messages: the buyer writes, the seller is told without the buyer\'s address, and answers in the app', { skip }, async () => {
  assert.equal((await post(buyer, `/api/offers/${offerId}/contact`, { text: 'Is it still there?' })).statusCode, 200);
  await waitMail(1);
  const toSeller = smtp.at(-1);
  assert.match(toSeller.rcpt[0], /seller-secret/);
  assert.doesNotMatch(toSeller.body, /buyer-secret/i, 'the buyer\'s e-mail is not in the mail');
  assert.doesNotMatch(toSeller.body, /^Reply-To:/im, 'no reply-to');
  assert.match(toSeller.body, /\/messages/);

  const inbox = (await app.inject({ method: 'GET', url: '/api/messages', cookies: seller.cookies })).json().threads;
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].other_name, 'Buyer');
  assert.ok(!JSON.stringify(inbox).includes('buyer-secret'), 'no address in the API');

  assert.equal((await post(seller, '/api/messages', { my_book_id: offerId, to: buyer.id, text: 'Yes, come tomorrow' })).statusCode, 200);
  await waitMail(2);
  const toBuyer = smtp.at(-1);
  assert.match(toBuyer.rcpt[0], /buyer-secret/);
  assert.doesNotMatch(toBuyer.body, /seller-secret/i);
  assert.doesNotMatch(toBuyer.body, /^Reply-To:/im);
  const mine = (await app.inject({ method: 'GET', url: '/api/messages', cookies: buyer.cookies })).json().threads;
  assert.deepEqual(mine[0].messages.map((m) => [m.mine, m.body]), [[true, 'Is it still there?'], [false, 'Yes, come tomorrow']]);
});

test('messages: a reader outside the conversation cannot write into it', { skip }, async () => {
  assert.equal((await post(stranger, '/api/messages', { my_book_id: offerId, to: buyer.id, text: 'hello there' })).statusCode, 404);
  assert.equal((await post(stranger, '/api/messages', { my_book_id: offerId, to: seller.id, text: 'hello there' })).statusCode, 404);
});
