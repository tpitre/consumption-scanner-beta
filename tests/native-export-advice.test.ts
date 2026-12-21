import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { manifestSchema } from '../src/core/manifest.js';
import { renderTerminal } from '../src/reporters/terminal.js';
import { scanWithScope } from '../src/scan.js';

const target = 'the Button export from @team/ui';
const advice = 'Check type, disabled behavior, focus and handlers before switching controls.';
const named = { name: 'Button', export: 'Button', replaces: ['button'] };
const alias = "import { Button as Back } from '@team/ui';";

function review(source: string, entry: object = named, packages = ['@team/ui'], metadata = {}) {
  const root = mkdtempSync(join(tmpdir(), 'native-export-'));
  try {
    writeFileSync(join(root, 'Page.tsx'), source);
    writeFileSync(join(root, 'package.json'), JSON.stringify(metadata));
    const manifest = manifestSchema.parse({
      version: '1',
      packages,
      overrideProps: ['style'],
      components: [entry],
    });
    const { report, scope } = scanWithScope(root, manifest);
    return { report, scope, output: renderTerminal(report, 50, scope) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it.each([
  ['imported under another name', alias, 'Back'],
  ['unrelated local', alias + 'function Button(){return null}', 'Back'],
  ['unrelated import', alias + "import {Button} from '@old/ui';", 'Back'],
  ['type-only name', alias + 'type Button=string;', 'Back'],
  ['namespace', "import * as UI from '@team/ui';", 'UI.Button'],
  ['direct', "import { Button } from '@team/ui';", 'Button'],
])('names the export without guessing a JSX identifier for %s', (_case, source, tag) => {
  const { report, output } = review(source + 'const view=<><' + tag + '/><button/></>');
  expect(report.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 1 });
  expect(report.findings).toHaveLength(1);
  expect(report.findings[0]!.suggestion).toBe('Consider ' + target + ' for <button>. ' + advice);
  expect(output).toContain(
    'Check the mapped export from @team/ui. Use an alias if the name is taken.',
  );
});

it('keeps the role and state tests even if a parameter shadows an import', () => {
  const { report } = review(
    "import {Button} from '@team/ui';const view=<Button/>;function Page(Button){return <button role='tab' aria-selected={active}/>}",
  );
  expect(report.findings[0]!.suggestion).toBe(
    'This <button> has role="tab". Keep its keyboard, focus and ARIA behavior. ' +
      'Check the effective aria-selected value. Preserve selection state and feedback where applicable. ' +
      'Only consider ' +
      target +
      ' if it supports that role and preserves the accessible name and state behavior.',
  );
});

it('leaves matched override advice alone', () => {
  const { report } = review(alias + 'const view=<Back style={row}/>');
  expect(report.findings[0]!.suggestion).toBe(
    'Check the Button API for a variant or layout prop that can replace style.',
  );
});

it('respects a single package constraint even if the visible Button belongs to another package', () => {
  const { report } = review(
    alias + "import {Button} from '@old/ui'; const view=<><Button/><button/></>",
    { ...named, package: '@team/ui' },
    ['@old/ui', '@team/ui'],
  );
  expect(report.totals).toMatchObject({ dsInstances: 0, rawEquivalents: 1 });
  expect(report.findings[0]!.suggestion).toBe('Consider ' + target + ' for <button>. ' + advice);
});

it('never selects a specific package for a pooled map', () => {
  const { report, output } = review('const view=<button/>', named, ['@old/ui', '@team/ui']);
  expect(report.findings[0]!.suggestion).toBe(
    'Consider the mapped Button export for <button>. ' + advice,
  );
  expect(output).toContain(
    'Verify the mapped export in @old/ui or @team/ui. Use an alias if the name is taken.',
  );
});

it('keeps mixed root and subpath advice without prescribing either import', () => {
  const { report, scope } = review('const view=<button/>', {
    ...named,
    subpaths: ['@team/ui/Button'],
  });
  const line = report.findings[0]!.suggestion;
  expect(line).toContain('the mapped component (reported as Button)');
  expect(line).toContain('A subpath can work even when the package root lacks this export.');
  expect(line).not.toContain('<Button>');
  expect(scope.skipPackageHint).toEqual([0]);
});

it('keeps uncertain paths neutral', () => {
  const { report, scope } = review('const view=<button/>', named, ['@team/ui'], {
    dependencies: { team: 'npm:@team/ui@1' },
  });
  const line = report.findings[0]!.suggestion;
  expect(line).toContain('npm aliases');
  expect(line).toContain('the mapped component (reported as Button)');
  expect(line).not.toMatch(/@team|<Button>/);
  expect(scope.skipPackageHint).toEqual([0]);
});
