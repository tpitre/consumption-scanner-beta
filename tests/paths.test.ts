import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { runNode } from './cli-process.js';
import { readManifest } from '../src/core/manifest.js';
import { scan } from '../src/scan.js';

const cli = resolve('dist/cli.js');
const mapping = resolve('fixtures/acme.json');
const manifest = readManifest(mapping);
const oldReport = JSON.stringify(scan(resolve('fixtures/shop'), manifest));
const oldReview = '<!doctype html>\n<!-- dsconsume local review v1 -->\nPrevious review';
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'scanner paths '));
  for (const base of ['chosen', 'other']) {
    const put = (file: string, text: string) => writeFileSync(join(dir, base, file), text);
    mkdirSync(join(dir, base, 'child', 'sub'), { recursive: true });
    mkdirSync(join(dir, base, 'app'));
    put(
      'app/Main.tsx',
      base === 'chosen'
        ? "import {Button} from '@acme/ds'; const a=<Button/>"
        : 'const b=<button/>',
    );
    put('usage.json', oldReport);
    put('review.html', oldReview);
    put('mapping.json', JSON.stringify(manifest));
    put('catalog.json', '{"color":"#123456"}');
  }
  symlinkSync(join(dir, 'chosen/child'), join(dir, 'other/link'), 'junction');
  writeFileSync(
    join(dir, 'chosen/child/relative.json'),
    JSON.stringify({
      ...manifest,
      tokens: { source: '../catalog.json' },
    }),
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(...args: string[]) {
  return runNode([cli, ...args], dir);
}

// Keep the raw spelling. Joining these paths before running the CLI would
// erase the exact link traversal the tests are meant to catch.
const via = 'other/link/../';
const normal = ['scan', 'chosen/app', '-m', mapping];
it.each([
  ['draft', ['inspect', via + 'app', '--package', '@acme/ds']],
  ['mapped', ['inspect', via + 'app', '-m', mapping]],
  ['root', ['scan', via + 'app', '-m', mapping]],
  ['nested parents', ['scan', 'other/link/sub/.././../app', '-m', mapping]],
  ['manifest', ['scan', 'chosen/app', '-m', via + 'mapping.json']],
  ['catalog', [...normal, '--tokens', via + 'catalog.json']],
  ['relative catalog from linked folder', ['scan', 'chosen/app', '-m', 'other/link/relative.json']],
  ['output', [...normal, '-o', via + 'usage.json']],
  ['review', [...normal, '-o', 'other/usage.json', '--review', via + 'review.html']],
  [
    'sites',
    [
      ...normal,
      '-o',
      'other/usage.json',
      '--review',
      'other/review.html',
      '--sites',
      via + 'sites.json',
    ],
  ],
  ['missing parent', [...normal, '-o', 'other/missing/../usage.json']],
  ['file as parent', [...normal, '-o', 'other/catalog.json/../usage.json']],
  ['directory suffix', [...normal, '-o', 'other/usage.json/']],
  ['trailing dot', [...normal, '-o', 'other/usage.json/.']],
  ['empty root', ['inspect', '', '-m', mapping]],
  ['empty token path', [...normal, '--tokens', '']],
] as const)(
  'refuses an ambiguous or empty path for %s before producing output',
  (_, args) => {
    const entries = () => readdirSync(dir, { recursive: true }).sort();
    const prior = entries();
    const result = run(...args);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/path/i);
    expect(entries()).toEqual(prior);
    for (const base of ['chosen', 'other']) {
      expect(readFileSync(join(dir, base, 'usage.json'), 'utf8')).toBe(oldReport);
      expect(readFileSync(join(dir, base, 'review.html'), 'utf8')).toBe(oldReview);
    }
  },
  20_000,
);

it('allows ordinary parents and direct links, honoring an explicit catalog override', () => {
  const result = run(
    'scan',
    'chosen/child/../app',
    '-m',
    'other/link/relative.json',
    '--tokens',
    'chosen/child/../catalog.json',
    '-o',
    'other/link/sub/../new/usage.json',
    '--review',
    'chosen/child/../new/review.html',
    '--sites',
    'other/link/new/sites.json',
  );
  expect(result.status, result.stderr).toBe(0);
  const json = (path: string) => JSON.parse(readFileSync(join(dir, 'chosen', path), 'utf8'));
  expect(json('child/new/usage.json').totals).toMatchObject({
    dsInstances: 1,
    rawEquivalents: 0,
  });
  expect(json('child/new/sites.json').sites).toMatchObject([{ component: 'Button', kind: 'ds' }]);
  expect(readFileSync(join(dir, 'chosen/new/review.html'), 'utf8')).toContain(
    'dsconsume local review',
  );
}, 20_000);

it('keeps inspect independent of inactive catalog paths', () => {
  const result = run('inspect', 'chosen/child/../app', '-m', 'other/link/relative.json');
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain('Main.tsx');
}, 20_000);

// Use an unnormalized POSIX symlink target. A Windows junction cannot encode it.
it.skipIf(process.platform === 'win32')(
  'uses the physical output folder when a link target itself contains a parent step',
  () => {
    symlinkSync('other/link/..', join(dir, 'reports'));
    const result = run(
      ...normal,
      '-o',
      'reports/usage.json',
      '--review',
      'reports/review.html',
      '--sites',
      'reports/new/sites.json',
    );
    expect(result.status, result.stderr).toBe(0);
    const read = (path: string) => readFileSync(join(dir, path), 'utf8');
    expect(JSON.parse(read('chosen/usage.json')).totals.dsInstances).toBe(1);
    expect(read('chosen/review.html')).not.toBe(oldReview);
    expect(JSON.parse(read('chosen/new/sites.json')).sites).toHaveLength(1);
    expect(read('other/usage.json')).toBe(oldReport);
    expect(read('other/review.html')).toBe(oldReview);
    expect(readdirSync(join(dir, 'other'))).not.toContain('new');
  },
  20_000,
);
