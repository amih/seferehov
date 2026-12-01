// E-mail for the test gate: node ci-mail.mjs "<subject>" <log file>
// SMTP settings are read (never printed) from the file named by MAIL_ENV (the app's own .env
// works: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM). The mail goes to MAIL_TO, or
// else to the first address in that file's ADMIN_EMAILS. The body is the summary lines of the
// log and its last 80 lines. nodemailer comes from the newest CI node_modules cache.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';

const [subject, logPath] = process.argv.slice(2);
const env = {};
for (const line of readFileSync(process.env.MAIL_ENV, 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
}
const to = process.env.MAIL_TO || (env.ADMIN_EMAILS || '').split(',')[0].trim();
if (!env.SMTP_HOST || !to) process.exit(2);

const cache = join(homedir(), 'ci-cache/seferehov');
const dir = readdirSync(cache).map((d) => join(cache, d)).filter((d) => existsSync(join(d, 'node_modules/nodemailer')))
  .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
const nodemailer = createRequire(join(dir, 'package.json'))('nodemailer');

const log = existsSync(logPath) ? readFileSync(logPath, 'utf8').split('\n') : [];
const body = [...log.filter((l) => /^== |FAIL|error|not ok/.test(l)).slice(0, 40), '', '--- last lines ---', ...log.slice(-80)].join('\n');
await nodemailer.createTransport({
  host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 587), secure: Number(env.SMTP_PORT) === 465,
  auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
}).sendMail({ from: env.MAIL_FROM || env.SMTP_USER, to, subject, text: `${body}\n\nFull log on the server: ${logPath}\n` });
