import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runNode } from './cli-process.js';
import { inspect, renderInventory } from '../src/inspect.js';
import { manifestSchema, readManifest, type Manifest } from '../src/core/manifest.js';
import { scan, scanWithScope } from '../src/scan.js';
import { reportSchema } from '../src/core/report.js';
import { renderTerminal } from '../src/reporters/terminal.js';
import { renderReview } from '../src/reporters/review.js';

const manifest = {
  version: '1',
  packages: ['@team/ui'],
  overrideProps: ['style'],
  components: [{ name: 'Button', export: 'Button', replaces: ['button'] }],
};
const roots: string[] = [];
const source = "import {Button} from '@team/ui'; const view=<><Button/><button/></>;";
const target = 'apps/site/src/e2e';
const cli = resolve('dist/cli.js');

function project(extra: Record<string, string | object> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsconsume-include-'));
  roots.push(root);
  const files = {
    'package.json': { private: true, workspaces: ['apps/*', 'packages/*'] },
    'apps/site/package.json': { name: 'site', dependencies: { '@team/ui': 'workspace:*' } },
    'packages/ui/package.json': { name: '@team/ui', exports: { '.': './src/index.ts' } },
    'packages/ui/src/index.ts': 'export const Button=()=>null;',
    'packages/ui/src/e2e/view.tsx': source,
    'apps/site/src/page.tsx':
      "import {Button} from '@team/ui'; import {Action} from './e2e/barrel'; const view=<><Button/><Action/><button/></>;",
    'apps/site/src/e2e/barrel.ts': "export {Button as Action} from '@team/ui';",
    'apps/site/src/e2e/view.tsx':
      "import {Button} from '@team/ui'; const view=<><Button style={{width:12}}/><button/></>;",
    'apps/site/src/e2e/ignored.tsx': source,
    'apps/site/src/e2e/dialog.spec.tsx': source,
    'apps/site/src/e2e/dialog.stories.tsx': source,
    'apps/site/src/e2e/tests/test.tsx': source,
    'apps/site/src/e2e/node_modules/dep/view.tsx': source,
    'apps/site/src/e2e/generated/view.tsx': source,
    'apps/site/src/e2e2/view.tsx': source,
    'apps/other/src/e2e/view.tsx': source,
    'apps/site/build/e2e/view.tsx': source,
    'apps/site/src/tests/e2e/view.tsx': source,
    '.dsconsumeignore': 'apps/site/src/e2e/ignored.tsx\n',
    'mapping.json': manifest,
    ...extra,
  };
  for (const [name, content] of Object.entries(files)) {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function run(root: string, args: string[]) {
  return runNode([cli, ...args], root);
}

function scanArgs(extra: string[] = []) {
  return [
    'scan',
    '-m',
    'mapping.json',
    '-o',
    'usage.json',
    '--review',
    'review.html',
    '--sites',
    'sites.json',
    ...extra,
  ];
}

function verifyMapped(
  root: string,
  config: Manifest = { ...manifest, includeDefaultDirectories: [target] },
) {
  const data = inspect(root, config);
  const { report, scope, inventory } = scanWithScope(root, config, 2, root, true);
  expect(report.coverage).toEqual(data.coverage);
  expect(report.coverage).toMatchObject({ eligibleFiles: 4, parsedFiles: 4, failures: [] });
  expect(report.totals).toMatchObject({
    dsInstances: 4,
    rawEquivalents: 3,
    meaningfulOverrides: 1,
    adoption: { value: 4 / 7 },
  });
  expect(data.system).toMatchObject([{ label: 'Button', count: 4 }]);
  expect(data.raw).toMatchObject([{ label: 'Button', count: 3 }]);
  expect(inventory?.sites.map((x) => [x.file, x.kind])).toEqual([
    ['apps/site/src/e2e/view.tsx', 'ds'],
    ['apps/site/src/e2e/view.tsx', 'raw'],
    ['apps/site/src/e2e2/view.tsx', 'ds'],
    ['apps/site/src/e2e2/view.tsx', 'raw'],
    ['apps/site/src/page.tsx', 'ds'],
    ['apps/site/src/page.tsx', 'ds'],
    ['apps/site/src/page.tsx', 'raw'],
  ]);
  expect(scope.messages.join(' ')).toContain(target);
  expect(renderInventory(data, 20)).toContain(target);
  expect(renderTerminal(report, 20, scope)).toContain(target);
  expect(renderReview(report, scope)).toContain(target);
  return report;
}

describe('explicit production directory scope', () => {
  it('keeps default eligibility and ignored barrel resolution unchanged without an opt-in', () => {
    const root = project();
    const report = scan(root, manifest);
    expect(report.coverage).toMatchObject({ eligibleFiles: 2, parsedFiles: 2 });
    expect(report.totals).toMatchObject({
      dsInstances: 2,
      rawEquivalents: 2,
      meaningfulOverrides: 0,
    });
    expect(inspect(root, manifest).coverage).toEqual(report.coverage);
    expect(report.manifest.sha256).toBe(
      createHash('sha256').update(JSON.stringify(manifest)).digest('hex'),
    );
  });

  it('recovers the intended production views and local barrel without re-opening neighboring exclusions', () => {
    const root = project();
    const report = verifyMapped(root);
    expect(reportSchema.safeParse(report).success).toBe(true);
    expect(report.manifest.sha256).not.toBe(scan(root, manifest).manifest.sha256);
    expect(report.manifest.sha256).toBe(
      createHash('sha256')
        .update(JSON.stringify({ ...manifest, includeDefaultDirectories: [target] }))
        .digest('hex'),
    );
  });

  it('accepts the opt-in in a persisted manifest and portable separator spelling', () => {
    const root = project({ 'explicit.json': { ...manifest, includeDefaultDirectories: [target] } });
    const config = readManifest(join(root, 'explicit.json'));
    const report = verifyMapped(root, config);
    const windows = verifyMapped(root, {
      ...manifest,
      includeDefaultDirectories: [target.replaceAll('/', '\\')],
    });
    expect(windows).toEqual(report);
  });

  it('normalizes the declared list order and duplicate path spellings without counting twice', () => {
    const root = project();
    const a = { ...manifest, includeDefaultDirectories: [target, 'apps/other/src/e2e'] };
    const b = {
      ...manifest,
      includeDefaultDirectories: ['apps/other/src/e2e', target.replaceAll('/', '\\'), target],
    };
    expect(scan(root, a)).toEqual(scan(root, b));
    expect(scan(root, a).coverage.eligibleFiles).toBe(5);
    expect(scan(root, a).totals.dsInstances).toBe(5);
  });

  it('uses the same setting for both component and stylesheet discovery in token scans', () => {
    const root = project({
      'tokens.json': { color: { primary: '#112233' } },
      'apps/site/src/e2e/theme.css': 'a { color: #112233; }',
      'apps/site/src/e2e/example.spec.css': 'a { color: #000000; }',
      'apps/site/src/e2e/tests/example.css': 'a { color: #000000; }',
      'apps/other/src/e2e/theme.css': 'a { color: #000000; }',
    });
    const config = {
      ...manifest,
      tokens: { source: 'tokens.json' },
      includeDefaultDirectories: [target],
    };
    const report = scan(root, config, 2, root);
    expect(report.schemaVersion).toBe('2.0.0');
    if (report.schemaVersion !== '2.0.0') throw new Error('Expected token report');
    expect(report.tokens.stylesheets).toMatchObject({ eligibleFiles: 1, parsedFiles: 1 });
    expect(inspect(root, config).coverage).toEqual(report.coverage);
  });

  it('keeps the same effective manifest hash when directory and token settings are supplied through the CLI or manifest', () => {
    const root = project({
      'tokens.json': { color: { primary: '#112233' } },
      'explicit.json': {
        ...manifest,
        tokens: { source: 'tokens.json' },
        includeDefaultDirectories: [target],
      },
    });
    const persisted = run(root, ['scan', '-m', 'explicit.json', '-o', 'persisted.json']);
    const cli = run(root, [
      'scan',
      '-m',
      'mapping.json',
      '--include-default-dir',
      target,
      '--tokens',
      'tokens.json',
      '-o',
      'cli.json',
    ]);
    expect(persisted.status, persisted.stderr).toBe(0);
    expect(cli.status, cli.stderr).toBe(0);
    expect(readFileSync(join(root, 'cli.json'))).toEqual(
      readFileSync(join(root, 'persisted.json')),
    );
  }, 20_000);

  it('can include a nested conventional source directory only after its ancestor is explicitly included', () => {
    const root = project();
    const config = {
      ...manifest,
      includeDefaultDirectories: ['apps/site/src/tests', 'apps/site/src/tests/e2e'],
    };
    const report = scan(root, config);
    expect(report.coverage.eligibleFiles).toBe(3);
    expect(report.totals).toMatchObject({ dsInstances: 3, rawEquivalents: 3 });
    expect(inspect(root, config).coverage).toEqual(report.coverage);
  });

  it('refuses an opt-in when the scan root itself is a listed system package', () => {
    const root = project({ 'package.json': { name: '@team/ui' } });
    const config = { ...manifest, includeDefaultDirectories: [target] };
    expect(() => scan(root, config)).toThrow(/listed design system package/);
    expect(() => inspect(root, config)).toThrow(/listed design system package/);
  });

  it.each([
    ['', /scan-root relative/],
    ['/tmp/e2e', /scan-root relative/],
    ['C:\\repo\\e2e', /scan-root relative/],
    ['C:e2e', /scan-root relative/],
    ['../e2e', /scan-root relative/],
    ['apps/site/src/../e2e', /scan-root relative/],
    ['apps/site/src//e2e', /scan-root relative/],
    ['apps/site/src/e2e2', /default-excluded source directory/],
    ['apps/site/src/missing/e2e', /existing ordinary directory/],
    ['apps/site/src/e2e/view.tsx', /default-excluded source directory/],
    ['apps/site/src/e2e/node_modules', /default-excluded source directory|protected/],
    ['apps/site/build/e2e', /protected/],
    ['apps/site/src/e2e/generated', /default-excluded source directory|protected/],
    ['apps/site/src/tests/e2e', /include.*ancestor|ancestor.*include/],
    ['packages/ui/src/e2e', /listed design system package/],
  ])('refuses invalid or ineffective path %s consistently', (path, error) => {
    const root = project();
    const config = { ...manifest, includeDefaultDirectories: [path] };
    expect(() => scan(root, config)).toThrow(error);
    expect(() => inspect(root, config)).toThrow(error);
  });

  it('keeps root ignore precedence and refuses explicitly excluded directories', () => {
    const root = project({ '.dsconsumeignore': 'apps/site/src/e2e/\n' });
    const config = { ...manifest, includeDefaultDirectories: [target] };
    expect(() => scan(root, config)).toThrow(/\.dsconsumeignore/);
    expect(() => inspect(root, config)).toThrow(/\.dsconsumeignore/);
  });

  it('does not open symlinks or symlink ancestors', () => {
    const root = project();
    symlinkSync(join(root, 'apps/site/src/e2e'), join(root, 'e2e'), 'dir');
    symlinkSync(join(root, 'apps/site/src'), join(root, 'link'), 'dir');
    for (const path of ['e2e', 'link/e2e']) {
      const config = { ...manifest, includeDefaultDirectories: [path] };
      expect(() => scan(root, config)).toThrow(/existing ordinary directory|link/);
      expect(() => inspect(root, config)).toThrow(/existing ordinary directory|link/);
    }
  });

  it('supports repeatable CLI flags in direct/mapped inspection and scan with a separate report hash', () => {
    const root = project();
    const extra = ['--include-default-dir', target, '--include-default-dir', 'apps/other/src/e2e'];
    const direct = run(root, ['inspect', '--package', '@team/ui', ...extra]);
    expect(direct.status, direct.stderr).toBe(0);
    expect(direct.stdout).toContain('Parsed 5/5 source files');
    expect(direct.stdout).toContain(target);
    const mapped = run(root, ['inspect', '-m', 'mapping.json', ...extra]);
    expect(mapped.status, mapped.stderr).toBe(0);
    expect(mapped.stdout).toContain('Resolved system components  ·  5 sites');
    const result = run(root, scanArgs(extra));
    expect(result.status, result.stderr).toBe(0);
    const saved = JSON.parse(readFileSync(join(root, 'usage.json'), 'utf8'));
    expect(saved).toEqual(
      scan(root, { ...manifest, includeDefaultDirectories: [target, 'apps/other/src/e2e'] }),
    );
    expect(result.stdout).toContain(target);
  }, 20_000);

  it('CLI paths replace the persisted list and rejected options preserve existing outputs', () => {
    const root = project({
      'mapping.json': { ...manifest, includeDefaultDirectories: ['apps/other/src/e2e'] },
    });
    const valid = run(root, scanArgs(['--include-default-dir', target]));
    expect(valid.status, valid.stderr).toBe(0);
    const saved = JSON.parse(readFileSync(join(root, 'usage.json'), 'utf8'));
    expect(saved.coverage.eligibleFiles).toBe(4);
    const files = ['usage.json', 'review.html', 'sites.json'];
    const before = files.map((n) => readFileSync(join(root, n)));
    for (const args of [
      scanArgs(['--include-default-dir', '../e2e']),
      ['inspect', '-m', 'mapping.json', '--include-default-dir', '../e2e'],
    ]) {
      const failed = run(root, args);
      expect(failed.status).toBe(1);
      expect(failed.stderr).toMatch(/scan-root relative/);
      expect(failed.stdout).toBe('');
      expect(files.map((n) => readFileSync(join(root, n)))).toEqual(before);
    }
  }, 20_000);

  it('accepts the explicit field in the manifest schema but refuses empty arrays', () => {
    expect(
      manifestSchema.safeParse({ ...manifest, includeDefaultDirectories: [target] }).success,
    ).toBe(true);
    expect(manifestSchema.safeParse({ ...manifest, includeDefaultDirectories: [] }).success).toBe(
      false,
    );
  });
});
