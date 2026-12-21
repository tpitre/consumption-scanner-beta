import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { runNode } from './cli-process.js';
import type { Manifest } from '../src/core/manifest.js';
import { inspect, renderInventory } from '../src/inspect.js';
import { scanWithScope, scannerVersion } from '../src/scan.js';
import { renderReview } from '../src/reporters/review.js';
import { renderTerminal } from '../src/reporters/terminal.js';

const policy: Manifest = {
  version: 'test',
  packages: ['@acme/ds'],
  overrideProps: ['style', 'className'],
  components: [
    { name: 'Item', export: 'Menu.Item', replaces: ['button'] },
    { name: 'Link', export: 'Link', replaces: ['a'] },
  ],
};
const cli = resolve('dist/cli.js');
const roots: string[] = [];
const risky = 'root may be changed or passed to other code';
const setup = "import {Menu} from '@acme/ds';";
function app(view: string, files: Record<string, string> = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'private locations '));
  roots.push(cwd);
  for (const [path, text] of Object.entries({
    'View.tsx': view,
    'ui.json': JSON.stringify(policy),
    ...files,
  })) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  }
  return cwd;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it.each([
  ['one child', '<Menu.Item><a/></Menu.Item>', 1, 1],
  ['two children', '<Menu.Item><a/><a/></Menu.Item>', 1, 2],
  ['siblings', '<><Menu.Item><a/></Menu.Item><Menu.Item><a/></Menu.Item></>', 2, 2],
  ['indirect link', '<Menu.Item><div><a/></div></Menu.Item>', 1, 1],
  ['intrinsic alias', '<local><a/></local>', 0, 1],
] as const)('reports one withheld site per actual opening for %s', (_, view, count, links) => {
  const cwd = app(setup + 'unknown(Menu);const local=Menu.Item; const x=' + view);
  const audit = inspect(cwd, policy);
  const { report, scope, inventory } = scanWithScope(cwd, policy, 1, cwd, true);
  expect(report.totals).toMatchObject({ dsInstances: 0, rawEquivalents: links });
  expect(inventory!.sites.map((s) => s.component)).toEqual(Array(links).fill('Link'));
  expect(report.findings.every((f) => !f.suggestion.includes('This link is inside'))).toBe(true);
  expect.soft(audit.compoundRefusals.map((r) => r.count)).toEqual(count ? [count] : []);
  for (const output of [renderTerminal(report, 0, scope), renderReview(report, scope)]) {
    if (count) expect.soft(output).toContain(count + ' mapped compound JSX site');
    else expect.soft(output).not.toContain('mapped compound JSX site');
  }
  expect(JSON.stringify(report)).not.toContain(risky);
});

it.each(['Menu.Item', 'button'])('keeps the link warning inside a confirmed %s', (tag) => {
  const cwd = app(setup + 'const x=<' + tag + '><a/></' + tag + '>;');
  const { report } = scanWithScope(cwd, policy);
  expect(report.findings.find((f) => f.tag === 'a')!.suggestion).toContain(
    'This link is inside <' + tag + '>',
  );
  expect(inspect(cwd, policy).compoundRefusals).toEqual([]);
});

it('keeps an excluded alias distinct from a project with no package uses', () => {
  const cwd = app(setup + 'unknown(Menu); const View=Menu.Item; const x=<View/>;');
  const text = renderInventory(inspect(cwd, policy), 5);
  expect(text).toContain('Mapped compound paths withheld');
  expect(text).not.toContain('No package uses found');
  expect(renderInventory(inspect(app('const x=<div/>'), policy), 5)).toContain(
    'No package uses found',
  );
});

it('anchors multiline examples to the opening rather than the member name', () => {
  const cwd = app(setup + 'unknown(Menu);const x=<\n Menu.Item/>;');
  const { report, scope } = scanWithScope(cwd, policy);
  expect.soft(inspect(cwd, policy).compoundRefusals[0]!.example).toBe('View.tsx:1  <Menu.Item>');
  expect.soft(renderTerminal(report, 0, scope)).toContain('View.tsx:1 (Item)');
});

function readList(cwd: string, ...options: string[]) {
  const r = runNode([cli, 'inspect', '-m', 'ui.json', '--withheld', ...options], cwd);
  expect(r.status, r.stderr).toBe(0);
  expect(r.stderr).toBe('');
  return r.stdout;
}

it('lists each uncounted opening once, using exact UTF-16 locations and no source values', () => {
  const line =
    '\tconst x=<>😀<Alias className="SECRET" style={{height:12}} {...rest}><a/></Alias><Alias style={null} style={width}/><';
  const text = [
    setup + 'unknown(Menu); const Alias=Menu.Item;',
    line,
    ' Alias css={PRIVATE}/><button/></>;',
  ].join('\r\n');
  const cwd = app(text, {
    'ignored.tsx': text,
    'bad.tsx': 'const x= <PRIVATE',
    '.dsconsumeignore': 'ignored.tsx\n',
  });
  const names = readdirSync(cwd);
  const first = readList(cwd);
  expect(readList(cwd)).toBe(first);
  expect(readdirSync(cwd)).toEqual(names);
  expect(first).not.toMatch(/Alias|PRIVATE|SECRET|height|width|ignored|bad\.tsx|snippet/);
  expect(first).not.toContain(cwd);
  const { inventory, report, scope } = scanWithScope(cwd, policy, 1, cwd, true);
  const row = { file: 'View.tsx', line: 2, component: 'Item', reason: risky };
  const hash = createHash('sha256')
    .update(JSON.stringify(['View.tsx', text]) + '\n')
    .digest('hex');
  expect(inventory!.parsedSourceSha256).toBe(hash);
  expect(JSON.parse(first)).toEqual({
    format: 1,
    scannerVersion,
    coverage: { eligibleFiles: 2, parsedFiles: 1 },
    parsedSourceSha256: hash,
    sites: [
      {
        ...row,
        column: line.indexOf('<Alias') + 1,
        writtenProps: ['style', 'className'],
        hasSpread: true,
      },
      { ...row, column: line.lastIndexOf('<Alias') + 1, writtenProps: ['style'], hasSpread: false },
      { ...row, column: line.length, writtenProps: [], hasSpread: false },
    ],
  });
  expect(report.totals).toMatchObject({ dsInstances: 0, rawEquivalents: 2 });
  expect(inspect(cwd, policy).compoundRefusals.map((r) => r.count)).toEqual([3]);
  for (const output of [
    JSON.stringify(report),
    JSON.stringify(inventory),
    renderReview(report, scope),
    renderTerminal(report, 0, scope),
    renderInventory(inspect(cwd, policy), 100),
  ])
    expect(output).not.toContain('writtenProps');
}, 20_000);

it('separates an unconfirmed barrel from a known member and unrelated imports', () => {
  const cwd = app(
    "import {Menu} from './index';import {Menu as Other} from 'other';" +
      'const x=<><Menu.Item/><Other.Item/></>;',
    {
      'index.ts': "export * from '@acme/ds';export * from 'elsewhere';",
    },
  );
  const data = JSON.parse(readList(cwd));
  expect(data.sites).toEqual([
    expect.objectContaining({ component: 'Item', reason: 'binding could not be confirmed' }),
  ]);
  const clean = app(setup + 'const x=<><Menu.Item/><a/></>;');
  expect(JSON.parse(readList(clean)).sites).toEqual([]);
}, 20_000);

it('keeps full locations under an opted-in directory even beyond the normal limit', () => {
  const source = setup + 'unknown(Menu);const x=<>' + '<Menu.Item/>'.repeat(22) + '</>;';
  const cwd = app('const x=<div/>', { 'e2e/app.tsx': source });
  expect(JSON.parse(readList(cwd)).sites).toEqual([]);
  const rows = JSON.parse(readList(cwd, '--include-default-dir', 'e2e')).sites;
  expect(rows).toHaveLength(22);
  expect(rows[21]).toMatchObject({
    file: 'e2e/app.tsx',
    column: source.lastIndexOf('<Menu.Item') + 1,
  });
}, 20_000);

it.skipIf(process.platform === 'win32')(
  'round-trips control characters in filenames without emitting terminal controls',
  () => {
    const file = 'area/a\u001b[31m\u009b\u202e"b.tsx';
    const cwd = app('const x=<div/>', { [file]: setup + 'unknown(Menu);const x=<Menu.Item/>;' });
    const output = readList(cwd);
    expect(output).not.toMatch(/[\u001b\u009b\u202e]/);
    expect(JSON.parse(output).sites[0].file).toBe(file);
  },
  20_000,
);

it('keeps withdrawn matches private and separate when a metadata change leaves the source hash fixed', () => {
  const cwd = app("import { Menu } from 'alias';unknown(Menu);const x=<Menu.Item/>;", {
    'package.json': JSON.stringify({ dependencies: { alias: 'npm:@acme/ds@1' } }),
  });
  const first = JSON.parse(readList(cwd));
  expect(first.sites).toHaveLength(1);
  writeFileSync(
    join(cwd, 'package.json'),
    JSON.stringify({ dependencies: { alias: 'npm:other@1' } }),
  );
  const changed = JSON.parse(readList(cwd));
  expect(changed.parsedSourceSha256).toBe(first.parsedSourceSha256);
  expect(changed.sites).toEqual([]);
}, 20_000);

it.each([
  ['inspect', '--package', '@acme/ds'],
  ['inspect', '-m', 'ui.json', '--limit', '0'],
  ['inspect', '-m', 'ui.json', '--withheld'],
  ['inspect', '-m', 'ui.json', '--sites', 'existing.json'],
  ['scan', '-m', 'ui.json', '-o', 'existing.json'],
])(
  'refuses incompatible lists before writing %#',
  (...args) => {
    const cwd = app('const x=<a/>', { 'existing.json': 'prior' });
    const files = readdirSync(cwd);
    const r = runNode([cli, ...args, '--withheld'], cwd);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(/--withheld|--sites/);
    expect(readFileSync(join(cwd, 'existing.json'), 'utf8')).toBe('prior');
    expect(readdirSync(cwd)).toEqual(files);
  },
  20_000,
);
