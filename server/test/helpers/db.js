// A fresh, migrated database for one test file, for tests of routes and queries.
//
//   const db = await freshDb();          // before importing anything from src/ (config reads env)
//   test('...', { skip: !db && NO_DB }, async () => { ... });
//   after(() => db?.drop());
//
// TEST_DATABASE_URL names a Postgres+PostGIS server to create it on (the test gate's throwaway
// container; locally e.g. `docker run -d --rm -p 127.0.0.1:5499:5432 -e POSTGRES_USER=seferehov
// -e POSTGRES_PASSWORD=seferehov -e POSTGRES_DB=seferehov postgis/postgis:16-3.4-alpine`).
// Without it these tests are skipped. Each test file gets its own database (sfr_t_<pid>_…), so
// files run in parallel and never see each other's rows; it is dropped at the end.
// Nothing outside is asked: no vision model, OCR, catalogues, web search or SMTP.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pg from 'pg';

export const NO_DB = 'no TEST_DATABASE_URL (a Postgres+PostGIS for the database tests)';
const SERVER = resolve(import.meta.dirname, '../..');
const DEAD = 'http://127.0.0.1:9'; // nothing listens there: every outside service is "down"

export async function freshDb(env = {}) {
  const base = process.env.TEST_DATABASE_URL;
  if (!base) return null;
  const name = `sfr_t_${process.pid}_${Date.now().toString(36)}`;
  const admin = new pg.Client(base);
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(base);
  url.pathname = `/${name}`;
  const dir = mkdtempSync(join(tmpdir(), 'seferehov-unit-'));
  Object.assign(process.env, {
    // Scan media, kept and reviewed scans and traces: all inside the temporary folder.
    DATABASE_URL: url.toString(), UPLOAD_DIR: join(dir, 'uploads'), SCAN_DIR: join(dir, 'scan-media'), TRACE_DIR: join(dir, 'trace'),
    BASE_URL: 'http://test.local',
    OLLAMA_URL: DEAD, OCR_URL: DEAD, SPINE_OCR_URL: DEAD, SPINES_URL: DEAD, SEARCH_URL: '', SMTP_HOST: '', GOOGLE_CLIENT_ID: '',
    MATOMO_URL: '', NO_OUTSIDE: '1', TRACE: '0', NOTIFY_ADMIN_MINUTES: '0', ADMIN_EMAILS: 'admin@example.com', NODE_ENV: 'test',
    ...env,
  });
  execFileSync(process.execPath, ['src/migrate.js'], { cwd: SERVER, env: process.env, stdio: 'ignore' });
  return {
    url: url.toString(),
    dir, // the temporary folder (uploads/ is in it)
    async drop() {
      try { await (await import('../../src/db.js')).pool.end(); } catch { /* already closed */ }
      const c = new pg.Client(base);
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
      await c.end();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
