import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { runNode } from './cli-process.js';
import { manifestSchema, readManifest } from '../src/core/manifest.js';
import { parseCatalog } from '../src/tokens/catalog.js';
import { renderReview } from '../src/reporters/review.js';
import { writeReport } from '../src/reporters/json.js';
import { scanWithScope } from '../src/scan.js';

const config = {
  version: 'v1',
  packages: ['@team/ui'],
  overrideProps: ['style'],
  components: [{ name: 'Button', export: 'Button', replaces: ['button'] }],
};
const clean = JSON.stringify(config);
const duplicate = clean.replace('["button"]', '["button"],"replaces":[]');
const dirs: string[] = [];
function trial(manifest = clean) {
  const cwd = mkdtempSync(join(tmpdir(), 'dsconsume-input-'));
  dirs.push(cwd);
  writeFileSync(join(cwd, 'ui.json'), manifest);
  writeFileSync(
    join(cwd, 'app.tsx'),
    "import {Button} from '@team/ui'; const screen=<><Button/><button/></>",
  );
  const { report, scope } = scanWithScope(cwd, config);
  writeReport(join(cwd, 'old.json'), report, {
    path: join(cwd, 'old.html'),
    html: renderReview(report, scope, 'before'),
  });
  return cwd;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('rejects a decoded duplicate without exposing its text or value', () => {
  const text = clean.replace('["style"]', '["style"],\r\n  "\\u006fverrideProps":["secret"]');
  const file = join(trial(text), 'ui.json');
  expect(() => readManifest(file)).toThrow(/Duplicate.*manifest.*line 2.*column 3/);
  expect(() => readManifest(file)).not.toThrow(/secret|overrideProps/);
});

it('keeps repeated names in sibling objects and strings containing JSON punctuation', () => {
  const text = JSON.stringify({
    ...config,
    version: '}"key":"{","key":1\\',
    components: [...config.components, { name: 'Card', export: 'Card', replaces: [] }],
  });
  expect(readManifest(join(trial(text), 'ui.json'))).toEqual(JSON.parse(text));
  const tokens = parseCatalog('\uFEFF{"a":{"sm":"10px"},"b":{"sm":"10px"}}', 'json');
  expect([...tokens.tokens.keys()]).toEqual(['a.sm', 'b.sm']);
});

it.each([
  '{"space":{"sm":"12px","\\u0073m":"8px"}}',
  '{"space.sm":"12px","space":{"sm":{"$value":"8px"}}}',
  '{"space":{"sm":{"value":"8px"}},"space.sm":"12px"}',
  '{"space":{"sm":"8px"},"space":{"sm":"8px"}}',
  '{"a":"8px","$metadata":[{"\\uD83D\\uDE00":1,"😀":2}]}',
])('refuses ambiguous JSON catalog %s', (text) => {
  expect(() => parseCatalog(text, 'json')).toThrow(/Duplicate.*catalog/);
});

it.each(['.', '..', '@team/.', '@team/..', '@./ui', '@../ui'])(
  'excludes relative path segments in the package %s',
  (pkg) => {
    expect(manifestSchema.safeParse({ ...config, packages: [pkg] }).success).toBe(false);
  },
);

it('keeps dotted names and exact subpaths but disallows wildcard default paths', () => {
  const mapping = (subpath: string) =>
    manifestSchema.safeParse({
      ...config,
      packages: ['@team.one/ui.v2'],
      components: [{ ...config.components[0], subpaths: ['@team.one/ui.v2/' + subpath] }],
    });
  expect(mapping('Button.v1')).toMatchObject({ success: true });
  expect(mapping('forms/*')).toMatchObject({ success: false });
});

function cli(cwd: string, args: string[]) {
  return runNode([resolve('dist/cli.js'), ...args], cwd);
}
const scan = [
  'scan',
  '-m',
  'ui.json',
  '-o',
  'old.json',
  '--review',
  'old.html',
  '--sites',
  'sites.json',
];
it.each([
  { args: ['inspect', '-m', 'ui.json'], manifest: duplicate, reason: /Duplicate.*manifest/ },
  { args: scan, manifest: duplicate, reason: /Duplicate.*manifest/ },
  { args: ['inspect', '--package', '..'], reason: /npm package name/ },
  {
    args: ['inspect', '--package', 'private', '--package=@team/ui'],
    reason: /--package only once/,
  },
  { args: [...scan, '--manifest=ui.json'], reason: /--manifest only once/ },
  { args: [...scan, '--out=private.json'], reason: /--out only once/ },
  { args: [...scan, '--seed=private', '--seed=second'], reason: /--seed only once/ },
  { args: [...scan, '--tokens=bad.json'], reason: /Duplicate.*catalog/ },
])(
  'refuses $args before writing',
  ({ args, manifest, reason }) => {
    const dir = trial(manifest);
    writeFileSync(join(dir, 'bad.json'), '{"sm":"8px","sm":"12px"}');
    const files = () =>
      readdirSync(dir)
        .sort()
        .map((name) => [name, readFileSync(join(dir, name), 'utf8')]);
    const before = files();
    const result = cli(dir, args);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(reason);
    expect(result.stderr).not.toContain('private');
    expect(result.stdout).toBe('');
    expect(files()).toEqual(before);
  },
  20_000,
);

it('allows an explicit catalog override, option-like seed and one explicit limit', () => {
  const dir = trial(JSON.stringify({ ...config, tokens: { source: 'unused.json' } }));
  writeFileSync(join(dir, 'unused.json'), '{"sm":"8px","sm":"12px"}');
  writeFileSync(join(dir, 'valid.json'), '{"sm":"8px"}');
  const result = cli(dir, [...scan, '--seed=--manifest', '--tokens', 'valid.json', '--limit', '0']);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(readFileSync(join(dir, 'old.json'), 'utf8')).totals).toMatchObject({
    dsInstances: 1,
    rawEquivalents: 1,
  });
}, 20_000);

function utility(key: string, property = 'padding', token = 'space.sm') {
  return { ...config, tokens: { utilities: { [key]: { property, token } } } };
}

it.each([
  ['bg-[#ff0000]', 'backgroud'],
  ['p-sm', 'opacity'],
  ['unused', ' color'],
  ['unused', 'background-color '],
  ['p-sm bg-red'],
  ['p-sm\t'],
  ['__proto__'],
  ['p-sm', 'padding', '  '],
])('rejects an unusable utility %j %j %j', (...[key, property, token]) => {
  const input = utility(key, property, token);
  expect(manifestSchema.safeParse(input).success).toBe(false);
});

it.each([
  ['constructor', 'backgroundColor'],
  ['toString', 'color'],
  ['hover:rounded-sm', 'border-radius'],
  ['bg-[#ff0000]', 'background-color'],
  ['p-sm', 'padding', 'team spacing.small'],
])('keeps the exact utility %j %j %j', (...[key, property, token]) => {
  const input = utility(key, property, token);
  expect(manifestSchema.parse(input)).toEqual(input);
});

it.each(['inspect', 'scan'])(
  'stops %s before an invalid utility can hide a literal',
  (op) => {
    const dir = trial(JSON.stringify(utility('bg-[#ff0000]', 'backgroud', 'surface.red')));
    writeFileSync(join(dir, 'app.tsx'), 'const view=<div className="bg-[#ff0000]"/>');
    const files = () =>
      readdirSync(dir)
        .sort()
        .map((name) => [name, readFileSync(join(dir, name))]);
    const before = files();
    const result = cli(dir, op === 'scan' ? scan : ['inspect', '-m', 'ui.json']);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/utilities.*property|property.*utilities/s);
    expect(result.stdout).toBe('');
    expect(files()).toEqual(before);
  },
  20_000,
);

it.each([' theme.json', '\u00a0theme.json', 'theme.json '])(
  'preserves the exact catalog path %j',
  (source) => {
    expect(manifestSchema.parse({ ...config, tokens: { source } }).tokens?.source).toBe(source);
  },
);
it('rejects a blank-only path', () => {
  expect(manifestSchema.safeParse({ ...config, tokens: { source: '   ' } }).success).toBe(false);
});

it('opens the intended catalog when a trimmed neighbor would match an extra token', () => {
  const dir = trial(
    JSON.stringify({
      ...utility('p-sm'),
      tokens: { ...utility('p-sm').tokens, source: ' theme.json' },
    }),
  );
  writeFileSync(join(dir, 'app.tsx'), 'const view=<div className="p-sm bg-[#ff0000]"/>');
  writeFileSync(join(dir, ' theme.json'), '{"space":{"other":"12px"}}');
  writeFileSync(join(dir, 'theme.json'), '{"space":{"sm":"8px"}}');
  const result = cli(dir, scan);
  expect(result.status, result.stderr).toBe(0);
  const report = JSON.parse(readFileSync(join(dir, 'old.json'), 'utf8'));
  expect(report.tokens.totals).toMatchObject({
    tokenized: 0,
    hardcoded: 1,
    ghosts: 1,
    tokenUsage: { value: 0 },
  });
}, 20_000);
