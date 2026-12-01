// The coverage report after the unit tests (deploy/ci/run-tests.sh, step 8).
//
//   node deploy/ci/coverage.mjs coverage/lcov.info deploy/ci/coverage-baseline.json [changes.diff]
//   node deploy/ci/coverage.mjs coverage/lcov.info deploy/ci/coverage-baseline.json --update
//
// Prints the totals for server/src (lines, branches, functions), fails when any of them is
// below the baseline file (so coverage can only go up), lists the 10 weakest files (where a
// new test helps most), and, given a diff of the push, how many of the changed lines the tests
// run. --update writes today's totals as the new baseline (commit it when coverage went up).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { relative } from 'node:path';

const [lcovPath, baselinePath, third] = process.argv.slice(2);
const files = [];
let f;
for (const line of readFileSync(lcovPath, 'utf8').split('\n')) {
  const [k, v = ''] = line.split(/:(.*)/s);
  if (k === 'SF') files.push(f = { path: relative(process.cwd(), v), lf: 0, lh: 0, brf: 0, brh: 0, fnf: 0, fnh: 0, da: new Map() });
  else if (k === 'LF') f.lf = +v; else if (k === 'LH') f.lh = +v;
  else if (k === 'BRF') f.brf = +v; else if (k === 'BRH') f.brh = +v;
  else if (k === 'FNF') f.fnf = +v; else if (k === 'FNH') f.fnh = +v;
  else if (k === 'DA') { const [n, hits] = v.split(','); f.da.set(+n, +hits); }
}
const sum = (k) => files.reduce((a, x) => a + x[k], 0);
const pct = (hit, all) => (all ? Math.round((1000 * hit) / all) / 10 : 100);
const now = {
  lines: pct(sum('lh'), sum('lf')), branches: pct(sum('brh'), sum('brf')), functions: pct(sum('fnh'), sum('fnf')),
};

if (third === '--update') {
  writeFileSync(baselinePath, JSON.stringify(now, null, 2) + '\n');
  console.log('baseline written:', now);
  process.exit(0);
}

const base = JSON.parse(readFileSync(baselinePath, 'utf8'));
console.log(`Coverage of server/src by the unit tests (${files.length} files):`);
let failed = false;
for (const [k, hit, all] of [['lines', 'lh', 'lf'], ['branches', 'brh', 'brf'], ['functions', 'fnh', 'fnf']]) {
  const low = now[k] < base[k];
  failed ||= low;
  console.log(`  ${k.padEnd(10)} ${String(now[k]).padStart(5)}%  (${sum(hit)}/${sum(all)})  baseline ${base[k]}%${low ? '  <- below the baseline' : now[k] > base[k] ? '  (up: raise the baseline)' : ''}`);
}

console.log('Weakest files (lines covered; a test here helps most):');
for (const x of [...files].filter((x) => x.lf > 0).sort((a, b) => a.lh / a.lf - b.lh / b.lf || b.lf - a.lf).slice(0, 10)) {
  console.log(`  ${String(pct(x.lh, x.lf)).padStart(5)}%  ${String(x.lf - x.lh).padStart(5)} lines not run  ${x.path}`);
}

// Changed lines: the "+" lines of the push's diff that the coverage counts as code.
if (third && existsSync(third) && readFileSync(third, 'utf8').trim()) {
  const byPath = new Map(files.map((x) => [x.path, x]));
  let total = 0, run = 0, file = null;
  const missed = [];
  for (const line of readFileSync(third, 'utf8').split('\n')) {
    if (line.startsWith('+++ ')) { file = byPath.get(line.slice(6)); continue; }
    const m = line.match(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/);
    if (!m || !file) continue;
    for (let n = +m[1]; n < +m[1] + Number(m[2] ?? 1); n++) {
      if (!file.da.has(n)) continue;
      total++;
      if (file.da.get(n) > 0) run++; else missed.push(`${file.path}:${n}`);
    }
  }
  if (total) {
    console.log(`Changed lines in server/src run by the unit tests: ${run}/${total} (${pct(run, total)}%)`);
    if (missed.length) console.log(`  not run: ${missed.slice(0, 15).join(' ')}${missed.length > 15 ? ' …' : ''}`);
  } else console.log('Changed lines in server/src: none that count as code.');
} else if (third && existsSync(third)) console.log('Changed lines in server/src: none in this push.');

if (failed) {
  console.error('error: coverage is below the baseline (deploy/ci/coverage-baseline.json). Add tests, or, if lines were removed on purpose, lower the baseline in the same commit and say why.');
  process.exit(1);
}
