import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { runNode } from './cli-process.js';

const cli = resolve('dist/cli.js'),
  mapping = resolve('fixtures/acme.json');
const folders: string[] = [];
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
function trial(code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'private sites '));
  folders.push(dir);
  mkdirSync(join(dir, 'app'));
  const put = (file: string, contents: string) => writeFileSync(join(dir, file), contents);
  put('app/View.tsx', code);
  const read = (file: string) => readFileSync(join(dir, file), 'utf8');
  const json = (file: string) => JSON.parse(read(file));
  function run(...args: string[]) {
    return runNode([cli, ...args], dir);
  }
  function scan(...args: string[]) {
    const result = run(
      'scan',
      'app',
      '-m',
      mapping,
      '--limit',
      '0',
      '-o',
      'usage.json',
      '--review',
      'review.html',
      ...args,
    );
    expect(result.status, result.stderr).toBe(0);
    return { stdout: result.stdout, report: read('usage.json'), html: read('review.html') };
  }
  return { dir, put, read, json, run, scan };
}
afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('distinguishes swapped unflagged system sites when counts, findings and review keys are identical', () => {
  const source = (first: string, second: string) =>
    [
      "import {Button} from '@acme/ds';",
      "import {Button as Other} from '@elsewhere/ui';",
      'const anchor=<><Button/><Other/></>;',
      'const save=<' + first + '/>;',
      'const publish=<' + second + '/>;',
      'const fixed=<button/>;',
    ].join('\n');
  const t = trial(source('Button', 'Other'));
  const plain = t.scan();
  expect(readdirSync(t.dir).sort()).toEqual(['app', 'review.html', 'usage.json']);
  const first = t.scan('--sites', 'first.json');
  expect(first.stdout).toEqual(plain.stdout);
  expect(first.report).toEqual(plain.report);
  expect(first.html).toEqual(plain.html);
  t.put('app/View.tsx', source('Other', 'Button'));
  const next = t.scan('--sites', 'next.json');
  expect(next.report).toEqual(first.report);
  expect(next.html).toEqual(first.html);
  const a = t.json('first.json'),
    b = t.json('next.json');
  expect(a.reportSha256).toBe(sha(plain.report));
  expect(a.reportSha256).toBe(b.reportSha256);
  expect(a.parsedSourceSha256).not.toBe(b.parsedSourceSha256);
  const ds = (line: number, column: number) => ({
    file: 'View.tsx',
    line,
    column,
    component: 'Button',
    kind: 'ds',
    findingNumber: null,
  });
  const fixed = { ...ds(6, 13), kind: 'raw', findingNumber: 1 };
  expect(a.sites).toEqual([ds(3, 16), ds(4, 12), fixed]);
  expect(b.sites).toEqual([ds(3, 16), ds(5, 15), fixed]);
}, 20_000);

it('keeps same-line occurrences distinct and excludes ignored, failed and unrelated sites from the list', () => {
  const code = [
    "import {Button as PrivateAlias} from '@acme/ds';",
    'const x=<><PrivateAlias title="SECRET"/><PrivateAlias style={{padding:8}} className="SECRET"/><PrivateAlias className="quiet"/>',
    '<button/><input type="checkbox"/><input type={choice}/><div/><Local/></>;',
  ].join('\n');
  const t = trial(code);
  t.put('app/ignored.tsx', 'const x=<button/>;');
  t.put('app/.dsconsumeignore', 'ignored.tsx\n');
  t.put('app/Bad.tsx', 'const x=<button/>; const broken=<');
  const args = ['--tokens', resolve('fixtures/shop.tokens.json')];
  const plain = t.scan(...args);
  const flagged = t.scan(...args, '--sites', 'private/sites.json');
  expect(flagged.stdout).toBe(plain.stdout);
  expect(flagged.report).toBe(plain.report);
  expect(flagged.html).toBe(plain.html);
  const file = 'private/sites.json',
    list = t.json(file),
    report = t.json('usage.json');
  expect(report.coverage).toMatchObject({ parsedFiles: 1, eligibleFiles: 2 });
  expect(report.totals).toMatchObject({
    dsInstances: 3,
    rawEquivalents: 2,
    lowOnlyOverrides: 1,
    meaningfulOverrides: 1,
  });
  expect(report.tokens.findings.length).toBeGreaterThan(0);
  const expected = [
    '<PrivateAlias title',
    '<PrivateAlias style',
    '<PrivateAlias className',
    '<button',
    '<input type="checkbox"',
  ].map((tag, i) => {
    const line = i < 3 ? 2 : 3;
    return {
      file: 'View.tsx',
      line,
      column: code.split('\n')[line - 1]!.indexOf(tag) + 1,
      kind: i < 3 ? 'ds' : 'raw',
      component: i === 4 ? 'Checkbox' : 'Button',
      findingNumber: i || null,
    };
  });
  expect(list).toEqual({
    format: 1,
    parsedSourceSha256: sha(JSON.stringify(['View.tsx', code]) + '\n'),
    reportSha256: sha(plain.report),
    sites: expected,
  });
  expect(t.read(file)).not.toMatch(
    /PrivateAlias|SECRET|Bad.tsx|ignored.tsx|snippet|className|padding|quiet|Local/,
  );
  expect(t.read(file)).not.toContain(t.dir);
  if (process.platform !== 'win32') expect(statSync(join(t.dir, file)).mode & 0o077).toBe(0);
  t.scan(...args, '--sites', 'repeat.json');
  expect(t.read('repeat.json')).toBe(t.read(file));
}, 20_000);

it('handles zero mapped sites and keeps all inventory data out of the default review', () => {
  const t = trial('const x=<div/>;');
  t.scan('--sites', 'none.json');
  expect(t.json('none.json').sites).toEqual([]);
  expect(t.read('review.html')).not.toContain('parsedSourceSha256');
  expect(t.read('usage.json')).not.toContain('parsedSourceSha256');
}, 20_000);

it('rejects occupied or colliding paths before replacing reports, including prior site files', () => {
  const t = trial('const x=<button/>;');
  const before = t.scan('--sites', 'first.json');
  const saved = t.read('first.json');
  t.put('app/View.tsx', 'const x=<div/>;');
  t.put('other.json', 'unrelated');
  const refuse = (file: string) => {
    const result = t.run(
      'scan',
      'app',
      '-m',
      mapping,
      '-o',
      'usage.json',
      '--review',
      'review.html',
      '--sites',
      file,
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('--sites');
    expect(t.read('usage.json')).toBe(before.report);
    expect(t.read('review.html')).toBe(before.html);
  };
  for (const name of ['first.json', 'usage.json', 'other.json', 'bad.txt']) refuse(name);
  if (process.platform !== 'win32') {
    symlinkSync('other.json', join(t.dir, 'link.json'));
    refuse('link.json');
  }
  expect(t.read('other.json')).toBe('unrelated');
  expect(t.read('first.json')).toBe(saved);
  for (const name of ['out.json', 'sub/../out.json', 'OUT.json']) {
    const r = t.run('scan', 'app', '-m', mapping, '--sites', name, '-o', 'out.json');
    expect(r.status).toBe(1);
    expect(existsSync(join(t.dir, 'out.json'))).toBe(false);
  }
  const invalid = t.run('scan', 'app', '-m', mapping, '--sites', 'new.json', '-o', 'other.json');
  expect(invalid.status).toBe(1);
  expect(existsSync(join(t.dir, 'new.json'))).toBe(false);
}, 55_000);

it('only accepts the explicit sites option for a component scan', () => {
  const t = trial('const x=<div/>;');
  for (const args of [
    ['inspect', 'app', '-m', mapping],
    ['scan', 'app', '-m', resolve('validation/excalidraw.json')],
  ]) {
    const r = t.run(...args, '--sites', 'private.json');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('--sites');
  }
  expect(readdirSync(t.dir)).toEqual(['app']);
}, 20_000);
it('refuses nested outputs and aliases before creating a private list or changing a prior report', () => {
  const t = trial('const x=<button/>;');
  const before = t.scan();
  t.put('app/View.tsx', 'const x=<div/>;');
  if (process.platform !== 'win32') symlinkSync('.', join(t.dir, 'alias'));
  for (const [json, review, file] of [
    ['out.json', 'new.html', 'out.json/private.json'],
    ['usage.json', 'new.html', 'new.html/private.json'],
    ['private.json/out.json', 'new.html', 'private.json'],
    ['café.json', 'new.html', 'cafe\u0301.json'],
    ['usage.json', 'new.html', 'alias/new.html/private.json'],
  ] as const) {
    if (process.platform === 'win32' && file.startsWith('alias/')) continue;
    const listing = readdirSync(t.dir).sort();
    const r = t.run('scan', 'app', '-m', mapping, '-o', json, '--review', review, '--sites', file);
    expect(r.status).toBe(1);
    expect(readdirSync(t.dir).sort()).toEqual(listing);
    expect(t.read('usage.json')).toBe(before.report);
    expect(t.read('review.html')).toBe(before.html);
  }
}, 35_000);

it('protects inputs and prior results when creation fails or a write stops partway', () => {
  const t = trial('const x=<button/>;');
  const before = t.scan();
  t.put('app/View.tsx', 'const x=<div/>;');
  const manifest = readFileSync(mapping, 'utf8');
  t.put('mapping.json', manifest);
  t.put('occupied', 'prior');
  t.put(
    'fail.cjs',
    [
      "const fs=require('node:fs'), open=fs.openSync, write=fs.writeFileSync, names=new Map();",
      'fs.openSync=(file,...args)=>{const fd=open(file,...args);names.set(fd,file);return fd;};',
      'fs.writeFileSync=(file,text,...args)=>{',
      "const path=typeof file==='number'?names.get(file):file;",
      "if(require('node:path').basename(path).startsWith(process.env.FAIL_FILE)){",
      "write(file,'partial',...args);console.error('simulated partial write');throw Error('test interruption');}",
      'return write(file,text,...args);};',
      "require('node:module').syncBuiltinESMExports();",
    ].join('\n'),
  );
  const files = readdirSync(t.dir).sort();
  for (const [file, fail] of [
    ['mapping.json', ''],
    ['occupied/file.json', ''],
    ['private.json', 'private.json'],
    ['private.json', 'usage.json'],
    ['private.json', 'review.html'],
  ] as const) {
    const args = [
      'scan',
      'app',
      '-m',
      'mapping.json',
      '-o',
      'usage.json',
      '--review',
      'review.html',
      '--sites',
      file,
    ];
    const r = fail
      ? runNode(['--require', join(t.dir, 'fail.cjs'), cli, ...args], t.dir, {
          ...process.env,
          FAIL_FILE: fail,
        })
      : t.run(...args);
    expect(r.status).toBe(1);
    if (fail) expect(r.stderr).toContain('simulated partial write');
    expect(t.read('mapping.json')).toBe(manifest);
    expect(t.read('occupied')).toBe('prior');
    expect(t.read('usage.json')).toBe(before.report);
    expect(t.read('review.html')).toBe(before.html);
    expect(readdirSync(t.dir).sort()).toEqual(files);
  }
}, 35_000);

function commitTrial() {
  const t = trial('const x=<button/>;');
  const before = t.scan();
  t.put('app/View.tsx', 'const x=<div/>;');
  t.put(
    'interrupt.cjs',
    [
      "const fs=require('node:fs'),rename=fs.renameSync,link=fs.linkSync,mode=process.env.INTERRUPT;",
      'let failed=false;',
      'function inject(operation,a,b){',
      " if (mode==='unsupported' && operation===link) throw Error('no hard links');",
      " if(!failed && mode==='race' && b.endsWith('private.json')) fs.writeFileSync(b,'concurrent',{flag:'wx'});",
      " if(!failed && mode!=='race' && b.endsWith('review.html')){",
      '  failed=true;',
      "  if(mode==='edit') fs.writeFileSync('usage.json','other writer');",
      "  throw Error('review install failed');",
      ' }',
      " if(failed && b.endsWith('usage.json') && mode==='blocked') throw Error('restore blocked');",
      " if(failed && b.endsWith('usage.json') && mode==='late') fs.writeFileSync(b,'other writer',{flag:'wx'});",
      ' return operation(a,b);',
      '}',
      'fs.renameSync=(a,b)=>inject(rename,a,b);fs.linkSync=(a,b)=>inject(link,a,b);',
      "require('node:module').syncBuiltinESMExports();",
    ].join('\n'),
  );
  const interrupt = (phase: string) =>
    runNode(
      [
        '--require',
        join(t.dir, 'interrupt.cjs'),
        cli,
        'scan',
        'app',
        '-m',
        mapping,
        '-o',
        'usage.json',
        '--review',
        'review.html',
        '--sites',
        'private.json',
      ],
      t.dir,
      { ...process.env, INTERRUPT: phase },
    );
  return { ...t, before, interrupt };
}

it('restores both previous files byte for byte when the second install fails or the site path races', () => {
  const t = commitTrial();
  const listing = readdirSync(t.dir).sort();
  for (const phase of ['review', 'race']) {
    const result = t.interrupt(phase);
    expect(result.status).toBe(1);
    if (phase === 'review')
      expect(result.stderr).toContain('dsconsume: Error: review install failed');
    expect(t.read('review.html')).toBe(t.before.html);
    expect(t.read('usage.json')).toBe(t.before.report);
    if (phase === 'race') expect(t.read('private.json')).toBe('concurrent');
    expect(readdirSync(t.dir).sort()).toEqual(
      phase === 'race' ? [...listing, 'private.json'].sort() : listing,
    );
  }
}, 20_000);

it.each(['blocked', 'edit', 'late'])(
  'retains the prior bytes and reports recovery when rollback encounters %s',
  (phase) => {
    const t = commitTrial();
    const result = t.interrupt(phase);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('dsconsume: Error: review install failed');
    expect(result.stderr).toContain('Recovery required');
    expect(t.read('review.html')).toBe(t.before.html);
    expect(existsSync(join(t.dir, 'private.json'))).toBe(false);
    const backups = readdirSync(t.dir).filter((f) => f.startsWith('usage.json.recovery-'));
    expect(backups).toHaveLength(1);
    expect(result.stderr).toContain(backups[0]!);
    expect(t.read(join(backups[0]!, 'previous'))).toBe(t.before.report);
    if (phase === 'blocked') expect(result.stderr).toContain('restore blocked');
    else expect(t.read('usage.json')).toBe('other writer');
  },
  20_000,
);

it('replaces both prior reports on success without leaving backups', () => {
  const t = commitTrial();
  const old = readdirSync(t.dir);
  const next = t.scan('--sites', 'private.json');
  expect(next.report).not.toEqual(t.before.report);
  expect(next.html).not.toEqual(t.before.html);
  expect(t.json('private.json').reportSha256).toBe(sha(next.report));
  expect(readdirSync(t.dir).sort()).toEqual([...old, 'private.json'].sort());
}, 20_000);

it('refuses a filesystem without hard links before moving prior data', () => {
  const t = commitTrial();
  const files = readdirSync(t.dir).sort();
  const r = t.interrupt('unsupported');
  expect(r.status).toBe(1);
  expect(r.stderr).toContain('no hard links');
  expect(readdirSync(t.dir).sort()).toEqual(files);
  expect(t.read('usage.json')).toBe(t.before.report);
  expect(t.read('review.html')).toBe(t.before.html);
}, 20_000);
