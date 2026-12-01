// Every two weeks, while every settled spine is also read by the big model (FAST_READER_SHADOW=1, since
// 1 Dec 2026), e-mail the admins a reminder that turning it down saves big-model calls, with the last two
// weeks of server/scripts/fast-reads-report.js. Ami, 1 Dec 2026: "remind me every two weeks ... until I agree
// to turn it off". Stops by itself once FAST_READER_SHADOW is below 1 or the fast reader is off.
// Run daily by seferehov-shadow-reminder.timer; sends only when the last reminder is 13+ days old.
//   node --env-file=../.env scripts/shadow-reminder.js [--force]
import { execFileSync } from 'node:child_process';
import { config } from '../src/config.js';
import { one } from '../src/db.js';
import { mailAdmins } from '../src/mail.js';

const log = console;
if (!config.fastReader || config.fastShadow < 1) { console.log(`no reminder: fast reader ${config.fastReader ? 'on' : 'off'}, shadow ${config.fastShadow}`); process.exit(0); }
// Switched on 1 Dec 2026: the first reminder two weeks later.
const last = (await one(`SELECT max(at) AS at FROM mail_log WHERE kind = 'shadow_reminder' AND ok`))?.at ?? new Date('2026-12-01T12:00:00+02:00');
if (Date.now() - new Date(last) < 13.5 * 864e5 && !process.argv.includes('--force')) { console.log(`no reminder: last one ${new Date(last).toISOString()}`); process.exit(0); }

let report;
try {
  report = execFileSync(process.execPath, ['scripts/fast-reads-report.js', '--days', '14'], { encoding: 'utf8', timeout: 300000 });
} catch (err) { report = `(the report failed: ${err.message.split('\n')[0]})`; }
const text = `Every spine ScoutReader 2 settles is still read by the big model as well (FAST_READER_SHADOW=1, since 1 Dec 2026), so the app saves no big-model calls yet.

Turning it down (for example FAST_READER_SHADOW=0.2, or 0) saves about 8% of big-model calls per book found (lab 096). Reply to Claude when you want it changed; this reminder comes every two weeks until then.

The last 14 days (server/scripts/fast-reads-report.js --days 14):

${report.trim()}`;
await mailAdmins({ subject: 'Seferehov: still double-checking every ScoutReader 2 spine (switch it down to save calls?)', text, kind: 'shadow_reminder' }, log);
console.log('sent');
process.exit(0);
