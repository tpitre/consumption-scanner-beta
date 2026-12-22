import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { runNode } from './cli-process.js';
import { readManifest } from '../src/core/manifest.js';
import { scanWithScope } from '../src/scan.js';

const cli = resolve('dist/cli.js');
const trials: string[] = [];
function trial() {
  const cwd = mkdtempSync(join(tmpdir(), 'scanner demo '));
  trials.push(cwd);
  return cwd;
}
afterEach(() => {
  for (const cwd of trials.splice(0)) rmSync(cwd, { recursive: true, force: true });
});

it('creates an inspectable fictional demo twice without touching prior files or the current product', () => {
  const cwd = trial();
  const localSource = 'const ui = <button/>;';
  writeFileSync(join(cwd, 'App.tsx'), localSource);
  mkdirSync(join(cwd, 'consumption-scanner-demo-existing'));
  writeFileSync(join(cwd, 'consumption-scanner-demo-existing', 'review.html'), 'prior bytes');
  const first = runNode([cli, 'demo'], cwd);
  expect(first.status, first.stderr).toBe(0);
  const firstName = readdirSync(cwd).find(
    (name) => name.startsWith('consumption-scanner-demo-') && !name.endsWith('-existing'),
  )!;
  expect(firstName).toBeTruthy();
  const folder = join(cwd, firstName);
  expect(first.stdout).toContain(join(folder, 'review.html'));
  expect(readdirSync(folder).sort()).toEqual([
    'manifest.json',
    'report.json',
    'review.html',
    'source',
  ]);
  if (process.platform !== 'win32') expect(statSync(folder).mode & 0o777).toBe(0o700);
  const manifest = readManifest(join(folder, 'manifest.json'));
  const expected = scanWithScope('fixtures/team-demo/product', manifest, 1, 'fixtures/team-demo');
  const report = readFileSync(join(folder, 'report.json'), 'utf8');
  expect(JSON.parse(report)).toEqual(expected.report);
  expect(expected.report.totals).toMatchObject({
    dsInstances: 24,
    rawEquivalents: 8,
    meaningfulOverrides: 4,
    lowOnlyOverrides: 2,
    adoption: { value: 0.75 },
  });
  expect(expected.report.coverage).toMatchObject({ eligibleFiles: 6, parsedFiles: 6 });
  expect(expected.scope.repeated[0]).toMatchObject({
    component: 'Button',
    property: 'minWidth',
    value: '144',
  });
  const contents = readFileSync(join(folder, 'source/billing/Invoices.tsx'));
  expect(contents).toEqual(readFileSync('fixtures/team-demo/product/billing/Invoices.tsx'));
  const review = readFileSync(join(folder, 'review.html'), 'utf8');
  expect(review).toContain('id="opportunityOptions"');
  expect(review).toContain('font-src data:');
  expect(review).toContain('SIL OPEN FONT LICENSE');
  const next = runNode([cli, 'demo'], cwd);
  expect(next.status, next.stderr).toBe(0);
  const secondName = readdirSync(cwd).find(
    (name) =>
      name.startsWith('consumption-scanner-demo-') &&
      ![firstName, 'consumption-scanner-demo-existing'].includes(name),
  )!;
  expect(secondName).toBeTruthy();
  expect(readFileSync(join(cwd, secondName, 'report.json'), 'utf8')).toBe(report);
  expect(readFileSync(join(cwd, secondName, 'review.html'), 'utf8')).toBe(review);
  expect(readFileSync(join(folder, 'review.html'), 'utf8')).toBe(review);
  expect(readFileSync(join(cwd, 'App.tsx'), 'utf8')).toBe(localSource);
  expect(readFileSync(join(cwd, 'consumption-scanner-demo-existing', 'review.html'), 'utf8')).toBe(
    'prior bytes',
  );
});

it.each([
  ['elsewhere'],
  ['--manifest', 'mapping.json'],
  ['--out', 'report.json'],
  ['--limit', '0'],
  ['--seed', 'custom'],
])('refuses extra demo arguments %j without creating output', (...args) => {
  const cwd = trial();
  const result = runNode([cli, 'demo', ...args], cwd);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Run dsconsume demo without paths or options.');
  expect(readdirSync(cwd)).toEqual([]);
});
