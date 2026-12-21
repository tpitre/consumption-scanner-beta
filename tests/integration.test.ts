import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { afterEach, describe, expect, it } from 'vitest';
import { runNode, successfulNode } from './cli-process.js';
import { manifestSchema, readManifest } from '../src/core/manifest.js';
import { reportSchema } from '../src/core/report.js';
import { scan } from '../src/scan.js';
import { renderTerminal } from '../src/reporters/terminal.js';

const config = readManifest('fixtures/acme.json');
const temporary: string[] = [];

function project(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'dsconsume-'));
  temporary.push(dir);
  for (const [relative, text] of Object.entries(files)) {
    const file = join(dir, relative);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return dir;
}

afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('end-to-end measurement', () => {
  it('counts actual JSX sites, aggregates by component and directory, and preserves evidence', () => {
    const report = scan('fixtures/shop', config);
    expect(report.coverage).toMatchObject({
      eligibleFiles: 4,
      parsedFiles: 4,
      parseRate: { value: 1 },
      failures: [],
    });
    expect(report.totals).toEqual({
      dsInstances: 4,
      rawEquivalents: 2,
      meaningfulOverrides: 2,
      lowOnlyOverrides: 1,
      adoption: { value: 4 / 6, reason: null },
      overrideRate: { value: 0.5, reason: null },
    });
    expect(report.components).toMatchObject([
      {
        component: 'Button',
        dsInstances: 3,
        rawEquivalents: 1,
        meaningfulOverrides: 2,
        lowOnlyOverrides: 0,
      },
      {
        component: 'Checkbox',
        dsInstances: 1,
        rawEquivalents: 1,
        meaningfulOverrides: 0,
        lowOnlyOverrides: 1,
      },
    ]);
    expect(report.directories).toMatchObject([
      { directory: 'src', dsInstances: 1, rawEquivalents: 1 },
      { directory: 'src/cart', dsInstances: 3, rawEquivalents: 1 },
      { directory: 'src/ui', dsInstances: 0, rawEquivalents: 0, adoption: { value: null } },
    ]);
    expect(report.findings).toHaveLength(5);
    for (const f of report.findings) {
      const line = readFileSync(join('fixtures/shop', f.file), 'utf8').split('\n')[f.line - 1]!;
      expect(line.slice(f.column - 1)).toMatch(/^</);
      expect(f.snippet.startsWith('<' + f.tag)).toBe(true);
      expect(f.suggestion).toContain(f.component);
    }
    expect(
      report.findings.filter((f) => f.kind === 'override' && f.severity === 'high'),
    ).toMatchObject([
      {
        tag: 'Action',
        overrides: [
          { prop: 'style', severity: 'high' },
          { prop: 'className', severity: 'low' },
        ],
      },
    ]);
    expect(scan('fixtures/shop', config, 1).directories).toEqual([
      { directory: 'src', ...report.totals },
    ]);
  });

  it('retains usage counts with one import and 40 occurrences, and ignores an unused import', () => {
    const dir = project({
      'file.jsx':
        "import { Button, Checkbox } from '@acme/ds'; const view = <>" +
        '<Button/>'.repeat(40) +
        '<button/></>',
    });
    const report = scan(dir, config);
    expect(report.totals).toMatchObject({
      dsInstances: 40,
      rawEquivalents: 1,
      adoption: { value: 40 / 41 },
    });
    expect(report.components[1]?.adoption.value).toBeNull();
  });

  it('separates valid zeroes from absent denominators and reports parse failures', () => {
    const dir = project({ 'bad.tsx': 'const x = <button>', 'raw.js': 'const x = <button/>;' });
    const report = scan(dir, config);
    expect(report.coverage).toMatchObject({
      eligibleFiles: 2,
      parsedFiles: 1,
      parseRate: { value: 0.5 },
      failures: [{ file: 'bad.tsx' }],
    });
    expect(report.totals).toMatchObject({
      rawEquivalents: 1,
      adoption: { value: 0 },
      overrideRate: { value: null, reason: 'No DS instances' },
    });
    expect(renderTerminal(report, 0)).toContain('Not computed (No DS instances)');
    expect(renderTerminal(report, 0)).toContain('bad.tsx:');
    const empty = scan(project({}), config);
    expect(empty.coverage.parseRate).toEqual({ value: null, reason: 'No eligible source files' });
    expect(empty.totals.adoption.value).toBeNull();
    expect(empty.totals.overrideRate.value).toBeNull();
    expect(renderTerminal(empty, 20)).not.toContain('%');
  });

  it('excludes DS workspaces, generated output, tests, stories, fixtures, dependencies and explicit ignores', () => {
    const raw = 'export const x = <button/>';
    const dir = project({
      'packages/ui/package.json': '{"name":"@acme/ds"}',
      'packages/ui/Button.tsx': raw,
      'src/lib.js': raw,
      'src/App.test.tsx': raw,
      'src/App.spec.jsx': raw,
      'src/App.stories.tsx': raw,
      'src/__fixtures__/app.tsx': raw,
      'dist/foo.js': raw,
      'generated/app.jsx': raw,
      'lib/app.generated.tsx': raw,
      'out/foo.jsx': raw,
      'node_modules/lib/button.tsx': raw,
      'src/global.d.ts': 'declare const name:string;',
      '.dsconsumeignore': 'legacy/\n*.old.jsx\n',
      'legacy/X.tsx': raw,
      'src/Nav.old.jsx': raw,
    });
    const report = scan(dir, config);
    expect(report.coverage.eligibleFiles).toBe(1);
    expect(report.findings).toMatchObject([{ file: 'src/lib.js' }]);
  });

  it('does not execute scanned files or treat commented markup, HTML strings and imports as usage', () => {
    const dir = project({
      'app.jsx':
        "import {Button} from '@acme/ds'; throw new Error('never run'); const html = '<button/>'; /* <Button/> */ const view=<div><span/></div>",
    });
    const report = scan(dir, config);
    expect(report.coverage.parsedFiles).toBe(1);
    expect(report.totals.adoption).toEqual({
      value: null,
      reason: 'No DS instances or raw equivalents',
    });
    expect(report.findings).toEqual([]);
  });
});

describe('input and output contracts', () => {
  it('rejects bad packages, ambiguous component exports and duplicate replacement rules', () => {
    expect(manifestSchema.safeParse(config).success).toBe(true);
    for (const component of [
      { name: 'Thing', export: 'Button', replaces: [] },
      { name: 'Thing', export: 'Thing', replaces: ['input[type="checkbox"]'] },
      { name: 'Thing', export: 'Thing', replaces: ['.primary'] },
      { name: 'Thing', export: 'Thing', replaces: [], package: '@unlisted/ui' },
      { name: 'Thing', export: 'Thing', replaces: [], subpaths: ['@acme/ds-other/Thing'] },
    ]) {
      expect(
        manifestSchema.safeParse({ ...config, components: [...config.components, component] })
          .success,
      ).toBe(false);
    }
  });
  it('keeps the published report schema in sync with runtime validation', () => {
    expect(JSON.parse(readFileSync('schema/report-v1.json', 'utf8'))).toEqual(
      z.toJSONSchema(reportSchema, { reused: 'ref' }),
    );
    expect(
      reportSchema.safeParse({ ...scan('fixtures/shop', config), schemaVersion: '2.0.0' }).success,
    ).toBe(false);
  });

  const cli = resolve('dist/cli.js');
  const manifest = resolve('fixtures/acme.json');
  it('runs as a report-only CLI, limits only the terminal, and repeats byte-for-byte', () => {
    const cwd = project({ 'broken.tsx': 'const = ;', 'ok.jsx': 'const x=<button/>;' });
    const args = [cli, 'scan', '--manifest', manifest, '--limit', '0'];
    const stdout = successfulNode(args, cwd);
    expect(stdout).toContain('Parsed 1/2');
    expect(stdout).toContain('showing 0');
    expect(stdout).not.toContain('Consider <Button>');
    const report = join(cwd, 'dsconsume-report.json');
    const first = readFileSync(report, 'utf8');
    expect(reportSchema.parse(JSON.parse(first)).findings).toHaveLength(1);
    successfulNode(args, cwd);
    expect(readFileSync(report, 'utf8')).toEqual(first);
  }, 20_000);
  it.each([
    ['--depth', '0'],
    ['--out', 'keep.json'],
    ['--limit', 'abc'],
  ])(
    'rejects invalid options and protects unrelated files (%s %s)',
    (...flags) => {
      const cwd = project({ 'keep.json': '{"existing":true}' });
      const result = runNode([cli, 'scan', '-m', manifest, ...flags], cwd);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('dsconsume:');
      expect(readFileSync(join(cwd, 'keep.json'), 'utf8')).toBe('{"existing":true}');
    },
    20_000,
  );
});
