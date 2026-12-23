import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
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
import { afterEach, expect, it } from 'vitest';
import { runNode } from './cli-process.js';

const cli = resolve('dist/cli.js');
const fixtures: string[] = [];
const mapping = JSON.parse(readFileSync('fixtures/acme.json', 'utf8'));
function setup(source = 'import {Button} from "@acme/ds"; const view=<><Button/><button/></>;') {
  const cwd = mkdtempSync(join(tmpdir(), 'consumption check '));
  fixtures.push(cwd);
  const app = join(cwd, 'product');
  mkdirSync(app);
  const put = (file: string, contents: string) => writeFileSync(join(app, file), contents);
  put('App.tsx', source);
  put('mapping.json', JSON.stringify(mapping));
  const baseline = join(cwd, 'baseline.json');
  const invoke = (...args: string[]) => runNode([cli, ...args], app);
  const capture = (...args: string[]) =>
    invoke('baseline', '.', '-m', 'mapping.json', '-o', baseline, ...args);
  const check = (...args: string[]) =>
    invoke('check', '.', '-m', 'mapping.json', '--baseline', baseline, '--json', ...args);
  function result(...args: string[]) {
    const r = check(...args);
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout);
  }
  return { cwd, app, put, baseline, invoke, capture, check, result };
}
afterEach(() => {
  for (const cwd of fixtures.splice(0)) rmSync(cwd, { recursive: true, force: true });
});

it('reports added native and override findings without failing, and never replaces the baseline', () => {
  const f = setup();
  const initial = f.capture();
  expect(initial.status, initial.stderr).toBe(0);
  const saved = readFileSync(f.baseline);
  const original = f.result();
  expect(original.status).toBe('compared');
  expect(original.before.scannerVersion).toBe(original.after.scannerVersion);
  expect(original.before.manifest.sha256).toBe(original.after.manifest.sha256);
  expect(f.result()).toEqual(original);
  expect(original.changes.findings.added).toEqual([]);
  expect(original.changes.findings.removed).toEqual([]);
  expect(original.changes.sites.added).toEqual([]);
  f.put(
    'App.tsx',
    'import {Button} from "@acme/ds"; const view=<><Button style={{width:100}}/><button/><button title="new"/></>;',
  );
  const result = f.result();
  expect(result.status).toBe('compared');
  expect(result.before.totals).toMatchObject({
    dsInstances: 1,
    rawEquivalents: 1,
    meaningfulOverrides: 0,
  });
  expect(result.after.totals).toMatchObject({
    dsInstances: 1,
    rawEquivalents: 2,
    meaningfulOverrides: 1,
  });
  expect(result.changes.findings.added).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'raw', file: 'App.tsx' }),
      expect.objectContaining({ kind: 'override', file: 'App.tsx', severity: 'high' }),
    ]),
  );
  expect(result.changes.findings.added).toHaveLength(2);
  expect(result.changes.findings.removed).toEqual([]);
  expect(readFileSync(f.baseline)).toEqual(saved);
  const repeat = f.capture();
  expect(repeat.status).toBe(1);
  expect(readFileSync(f.baseline)).toEqual(saved);
  const text = f.invoke('check', '.', '-m', 'mapping.json', '--baseline', f.baseline);
  expect(text.status, text.stderr).toBe(0);
  expect(text.stdout).toContain('Report only');
  expect(text.stdout).toContain('App.tsx');
}, 30000);

it('uses finding multiplicity, tolerates line movement, and exposes same-score site swaps', () => {
  const f = setup(
    'import {Button} from "@acme/ds";\nconst view=<>\n<Button/>\n<button/>\n<button/>\n</>;',
  );
  expect(f.capture().status).toBe(0);
  f.put(
    'App.tsx',
    'import {Button} from "@acme/ds";\n// inserted line\nconst view=<>\n<Button/>\n<button/>\n<button/>\n</>;',
  );
  const moved = f.result();
  expect(moved.changes.findings).toMatchObject({ added: [], removed: [], relocated: 1 });
  // A duplicate at an unchanged coordinate is matched before the other one.
  expect(moved.changes.sites.added.length).toBeGreaterThan(0);
  f.put(
    'App.tsx',
    'import {Button} from "@acme/ds";\nconst view=<>\n<button/>\n<Button/>\n<button/>\n</>;',
  );
  const swapped = f.result();
  expect(swapped.before.totals).toEqual(swapped.after.totals);
  expect(swapped.changes.findings.added).toEqual([]);
  expect(swapped.changes.findings.removed).toEqual([]);
  expect(swapped.changes.sites.added).toHaveLength(2);
  expect(swapped.changes.sites.removed).toHaveLength(2);
  f.put(
    'App.tsx',
    'import {Button} from "@acme/ds";\nconst view=<>\n<Button/>\n<button/>\n<button/>\n<button/>\n</>;',
  );
  expect(f.result().changes.findings.added).toHaveLength(1);
}, 30000);

it('reports changed eligible files and excluded direct uses even when adoption is unchanged', () => {
  const f = setup();
  expect(f.capture().status).toBe(0);
  f.put('Extra.tsx', 'import {Unmapped} from "@acme/ds"; const app=<Unmapped/>;');
  const result = f.result();
  expect(result.before.totals).toEqual(result.after.totals);
  expect(result.changes.files.source.added).toEqual(['Extra.tsx']);
  expect(result.before.scope.outsideSystemImports).toBe(0);
  expect(result.after.scope.outsideSystemImports).toBe(1);
  expect(result.changes.findings.added).toEqual([]);
});

it('withholds comparisons for incompatible mapping, exclusion policy, depth and incomplete parsing', () => {
  const f = setup();
  expect(f.capture().status).toBe(0);
  f.put('mapping.json', JSON.stringify({ ...mapping, version: 'different' }));
  let result = f.result();
  expect(result.status).toBe('incompatible');
  expect(result.changes).toBeNull();
  f.put('mapping.json', JSON.stringify(mapping));
  f.put('.dsconsumeignore', 'Other.tsx\n');
  result = f.result();
  expect(result.status).toBe('incompatible');
  expect(result.reasons.join(' ')).toMatch(/ignore/i);
  rmSync(join(f.app, '.dsconsumeignore'));
  expect(f.result('--depth', '1').status).toBe('incompatible');
  f.put('Broken.tsx', 'const x = <>');
  result = f.result();
  expect(result.status).toBe('incomplete');
  expect(result.changes).toBeNull();
  expect(result.after.coverage).toMatchObject({ eligibleFiles: 2, parsedFiles: 1 });
  const incomplete = f.invoke(
    'baseline',
    '.',
    '-m',
    'mapping.json',
    '-o',
    join(f.cwd, 'incomplete.json'),
  );
  expect(incomplete.status).toBe(1);
  expect(existsSync(join(f.cwd, 'incomplete.json'))).toBe(false);
}, 30000);

it('compares token findings separately and refuses a changed catalog', () => {
  const f = setup('const x=<button style={{padding:8}}/>;');
  copyFileSync('fixtures/shop.tokens.json', join(f.app, 'catalog.json'));
  f.put('mapping.json', JSON.stringify({ ...mapping, tokens: { source: 'catalog.json' } }));
  expect(f.capture().status).toBe(0);
  f.put('App.tsx', 'const x=<button style={{padding:16}}/>;');
  const result = f.result();
  expect(result.status).toBe('compared');
  expect(result.changes.tokens.added.length).toBeGreaterThan(0);
  expect(result.before.tokens).toBeTruthy();
  const catalog = JSON.parse(readFileSync(join(f.app, 'catalog.json'), 'utf8'));
  catalog['--ds-gap'].$value.value = 16;
  f.put('catalog.json', JSON.stringify(catalog));
  expect(f.result().status).toBe('incompatible');
});

it('rejects malformed or inconsistent baseline data, and never overwrites a link', () => {
  const f = setup();
  expect(f.capture().status).toBe(0);
  const baseline = JSON.parse(readFileSync(f.baseline, 'utf8'));
  baseline.inventory.sites.pop();
  writeFileSync(f.baseline, JSON.stringify(baseline));
  expect(f.check().status).toBe(1);
  writeFileSync(f.baseline, '{');
  expect(f.check().status).toBe(1);
  expect(f.capture().status).toBe(1);
  expect(readFileSync(f.baseline, 'utf8')).toBe('{');
  if (process.platform !== 'win32') {
    const linked = join(f.cwd, 'link.json');
    symlinkSync(f.baseline, linked);
    expect(f.invoke('baseline', '.', '-m', 'mapping.json', '-o', linked).status).toBe(1);
    expect(readFileSync(f.baseline, 'utf8')).toBe('{');
  }
});

it('scans the Git index snapshot, including tracked mapping and staged additions, without modifying the index or worktree', () => {
  const f = setup();
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-C',
        f.app,
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=' + join(f.cwd, 'no-hooks'),
        ...args,
      ],
      { encoding: 'utf8' },
    );
  git('init', '-q', '--template=');
  git('add', 'App.tsx', 'mapping.json');
  git('commit', '-qm', 'baseline');
  const captured = f.capture('--staged');
  expect(captured.status, captured.stderr).toBe(0);
  f.put('App.tsx', 'import {Button} from "@acme/ds"; const v=<><Button/><button/><button/></>;');
  git('add', 'App.tsx');
  f.put('App.tsx', 'import {Button} from "@acme/ds"; const v=<Button/>;');
  f.put('mapping.json', '{');
  f.put('Untracked.tsx', 'const v=<button/>;');
  f.put('Intent.tsx', 'const v=<button/>;');
  git('add', '-N', 'Intent.tsx');
  const status = git('status', '--porcelain');
  const index = readFileSync(join(f.app, '.git/index'));
  const objects = git('count-objects', '-v');
  const result = f.result('--staged');
  expect(result.status).toBe('compared');
  expect(result.after.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 2 });
  expect(result.changes.findings.added).toHaveLength(1);
  expect(result.changes.files.source.added).toEqual([]);
  expect(result.selection.current.kind).toBe('git-index');
  expect(readFileSync(join(f.app, '.git/index'))).toEqual(index);
  expect(git('count-objects', '-v')).toBe(objects);
  expect(git('status', '--porcelain')).toBe(status);
  expect(readFileSync(join(f.app, 'mapping.json'), 'utf8')).toBe('{');
  expect(f.check().status).toBe(1);
}, 30000);

it('treats an empty or wrong-version measurement as unavailable and rejects duplicate baseline keys', () => {
  const f = setup();
  expect(f.capture().status).toBe(0);
  const original = readFileSync(f.baseline, 'utf8');
  const altered = JSON.parse(original);
  altered.report.scannerVersion = 'different';
  writeFileSync(f.baseline, JSON.stringify(altered));
  expect(f.result().status).toBe('incompatible');
  writeFileSync(
    f.baseline,
    original.replace('"format":', '"format":"dsconsume-baseline-1", "format":'),
  );
  expect(f.check().stderr).toMatch(/Duplicate key in baseline/);
  writeFileSync(f.baseline, original);
  rmSync(join(f.app, 'App.tsx'));
  const result = f.result();
  expect(result.status).toBe('incomplete');
  expect(result.changes).toBeNull();
});

it('uses a newly approved baseline rather than silently accepting changed exclusions, including token-only input', () => {
  const f = setup();
  rmSync(join(f.app, 'App.tsx'));
  f.put(
    'mapping.json',
    JSON.stringify({ ...mapping, components: [], tokens: { source: 'catalog.json' } }),
  );
  copyFileSync('fixtures/shop.tokens.json', join(f.app, 'catalog.json'));
  f.put('app.css', '.button{padding:8px}');
  expect(f.capture().status).toBe(0);
  f.put('app.css', '.button{padding:16px}');
  const parsed = f.result();
  expect(parsed.status).toBe('compared');
  expect(parsed.changes.tokens.added).toHaveLength(1);
  expect(parsed.changes.sites.added).toEqual([]);
  f.put('app.css', '.button{');
  expect(f.result().status).toBe('incomplete');
});

it('refuses a staged check against an outside mapping, tracked links, and an unmerged index', () => {
  const f = setup();
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-C',
        f.app,
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=' + join(f.cwd, 'no-hooks'),
        ...args,
      ],
      { encoding: 'utf8' },
    );
  git('init', '-q', '--template=');
  git('add', 'App.tsx', 'mapping.json');
  git('commit', '-qm', 'baseline');
  expect(f.capture('--staged').status).toBe(0);
  copyFileSync(join(f.app, 'mapping.json'), join(f.cwd, 'external.json'));
  const external = f.invoke(
    'check',
    '.',
    '-m',
    join(f.cwd, 'external.json'),
    '--baseline',
    f.baseline,
    '--staged',
  );
  expect(external.status).toBe(1);
  expect(external.stderr).toContain('inside the Git repository');
  if (process.platform !== 'win32') {
    symlinkSync('App.tsx', join(f.app, 'Link.tsx'));
    git('add', 'Link.tsx');
    const link = f.check('--staged');
    expect(link.status).toBe(1);
    expect(link.stderr).toContain('tracked links or submodules');
    git('reset', '-q', 'HEAD', 'Link.tsx');
    rmSync(join(f.app, 'Link.tsx'));
  }
  const oid = git('rev-parse', 'HEAD:App.tsx').trim();
  const conflict = spawnSync('git', ['-C', f.app, 'update-index', '--index-info'], {
    input:
      '0 ' +
      '0'.repeat(oid.length) +
      '\tApp.tsx\n100644 ' +
      oid +
      ' 1\tApp.tsx\n100644 ' +
      oid +
      ' 2\tApp.tsx\n',
    encoding: 'utf8',
  });
  expect(conflict.status, conflict.stderr).toBe(0);
  const unmerged = f.check('--staged');
  expect(unmerged.status).toBe(1);
  expect(unmerged.stderr).toContain('write-tree');
}, 30000);

it.skipIf(process.platform === 'win32')(
  'a real Git partial commit runs a voluntary report-only hook on its alternate index',
  () => {
    const f = setup();
    const hooks = join(f.cwd, 'organization-hooks');
    mkdirSync(hooks);
    const evidence = join(f.cwd, 'hook-report.json');
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-C',
          f.app,
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.invalid',
          '-c',
          'commit.gpgsign=false',
          '-c',
          'core.hooksPath=' + hooks,
          ...args,
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            SCANNER_CLI: cli,
            SCANNER_NODE: process.execPath,
            SCANNER_BASELINE: f.baseline,
            SCANNER_EVIDENCE: evidence,
          },
        },
      );
    git('init', '-q', '--template=');
    git('add', 'App.tsx', 'mapping.json');
    git('commit', '-qm', 'baseline');
    expect(f.capture('--staged').status).toBe(0);
    writeFileSync(
      join(hooks, 'pre-commit'),
      '#!/bin/sh\n"$SCANNER_NODE" "$SCANNER_CLI" check . -m mapping.json --baseline "$SCANNER_BASELINE" --staged --json > "$SCANNER_EVIDENCE" || printf "%s\\n" "Scanner check unavailable; continuing." >&2\n',
      { mode: 0o700 },
    );
    f.put('App.tsx', 'import {Button} from "@acme/ds"; const v=<><Button/><button/><button/></>;');
    f.put('Other.tsx', 'const v=<button/>;');
    git('add', 'Other.tsx');
    git('commit', '-qm', 'only App', '--only', 'App.tsx');
    const result = JSON.parse(readFileSync(evidence, 'utf8'));
    expect(result.status).toBe('compared');
    expect(result.after.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 2 });
    expect(result.selection.current.tree).toBe(git('rev-parse', 'HEAD^{tree}').trim());
    expect(git('diff', '--cached', '--name-only').trim()).toBe('Other.tsx');
    // An invalid local baseline is an operational error, and this opt-in hook
    // still leaves the organization in charge of whether the commit continues.
    writeFileSync(f.baseline, 'bad');
    git('commit', '-qm', 'other');
    expect(git('log', '-1', '--format=%s').trim()).toBe('other');
  },
  30000,
);

it.each(['failure', 'race'])(
  'a failed baseline installation (%s) preserves other data and cleans its staging file',
  (phase) => {
    const f = setup();
    const injection = join(f.cwd, 'failure.cjs');
    writeFileSync(
      injection,
      [
        "const fs=require('node:fs'),link=fs.linkSync;",
        "fs.linkSync=(a,b)=>{ if(b.endsWith('baseline.json')){if(process.env.TEST_PHASE==='race')fs.writeFileSync(b,'competitor',{flag:'wx'});throw Error('injected baseline failure');}return link(a,b);};",
        "require('node:module').syncBuiltinESMExports();",
      ].join('\n'),
    );
    const original = readFileSync(join(f.app, 'App.tsx'));
    const result = runNode(
      ['--require', injection, cli, 'baseline', '.', '-m', 'mapping.json', '-o', f.baseline],
      f.app,
      { ...process.env, TEST_PHASE: phase },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('injected baseline failure');
    expect(readFileSync(join(f.app, 'App.tsx'))).toEqual(original);
    expect(readdirSync(f.cwd).sort()).toEqual(
      phase === 'race' ? ['baseline.json', 'failure.cjs', 'product'] : ['failure.cjs', 'product'],
    );
    if (phase === 'race') expect(readFileSync(f.baseline, 'utf8')).toBe('competitor');
  },
);

it('refuses a split index without changing the approved baseline or real index bytes', () => {
  const f = setup();
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-C',
        f.app,
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=' + join(f.cwd, 'no-hooks'),
        ...args,
      ],
      { encoding: 'utf8' },
    );
  git('init', '-q', '--template=');
  git('add', 'App.tsx', 'mapping.json');
  git('commit', '-qm', 'baseline');
  expect(f.capture('--staged').status).toBe(0);
  git('update-index', '--split-index');
  const shared = git('rev-parse', '--shared-index-path').trim();
  expect(shared).toBeTruthy();
  const index = readFileSync(join(f.app, '.git/index'));
  const saved = readFileSync(f.baseline);
  const result = f.check('--staged');
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/split Git index/);
  expect(readFileSync(join(f.app, '.git/index'))).toEqual(index);
  expect(readFileSync(f.baseline)).toEqual(saved);
});
