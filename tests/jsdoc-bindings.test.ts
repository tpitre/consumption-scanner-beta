import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readManifest } from '../src/core/manifest.js';
import { inspect } from '../src/inspect.js';
import { scanWithScope } from '../src/scan.js';

const manifest = readManifest('fixtures/acme.json');
const named = "import { Button } from '@acme/ds';";
const doc = '/** @typedef {string} Button */';
const star = "export * from '@acme/ds';";

function check(
  setup: string,
  expected: 'direct' | 'indirect' | 'unrelated',
  tag = 'Button',
  barrel?: string,
  file = 'App.jsx',
) {
  const dir = mkdtempSync(join(tmpdir(), 'dsconsume-jsdoc-'));
  try {
    const head = "import { Checkbox } from '@acme/ds';\n" + setup + '\n';
    const line = head.split('\n').length + 1;
    writeFileSync(
      join(dir, file),
      head +
        'export const view = [\n  <' +
        tag +
        ' style={{ minWidth: 112 }} />,\n  <Checkbox />,\n  <button />\n];\n',
    );
    if (barrel) writeFileSync(join(dir, file === 'App.tsx' ? 'barrel.ts' : 'barrel.js'), barrel);
    const direct = inspect(dir, '@acme/ds');
    const mapped = inspect(dir, manifest);
    const { report, inventory } = scanWithScope(dir, manifest, 2, dir, true);
    const included = expected !== 'unrelated';
    const files = barrel ? 2 : 1;
    expect(report.coverage).toMatchObject({ parsedFiles: files, eligibleFiles: files });
    expect(direct.coverage).toEqual(report.coverage);
    expect(mapped.coverage).toEqual(report.coverage);
    expect
      .soft(direct.outside.map((row) => row.label))
      .toEqual(
        expected === 'direct'
          ? ['@acme/ds · Button', '@acme/ds · Checkbox']
          : ['@acme/ds · Checkbox'],
      );
    expect
      .soft(mapped.system.map((row) => row.label))
      .toEqual(included ? ['Button', 'Checkbox'] : ['Checkbox']);
    expect.soft(report.totals).toMatchObject({
      dsInstances: included ? 2 : 1,
      rawEquivalents: 1,
      meaningfulOverrides: included ? 1 : 0,
      adoption: { value: included ? 2 / 3 : 1 / 2 },
      overrideRate: { value: included ? 1 / 2 : 1 },
    });
    expect
      .soft(
        inventory?.sites.map((s) => [
          s.file,
          s.line,
          s.column,
          s.kind,
          s.component,
          s.findingNumber,
        ]),
      )
      .toEqual([
        ...(included ? [[file, line, 3, 'ds', 'Button', 1]] : []),
        [file, line + 1, 3, 'ds', 'Checkbox', null],
        [file, line + 2, 3, 'raw', 'Button', included ? 2 : 1],
      ]);
    expect
      .soft(report.findings.map((f) => [f.line, f.kind, 'severity' in f ? f.severity : undefined]))
      .toEqual([...(included ? [[line, 'override', 'high']] : []), [line + 2, 'raw', undefined]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('JSDoc declarations beside JSX runtime bindings', () => {
  it.each([
    [named, 'Button'],
    [named + '\n' + doc, 'Button'],
    [named + '\n/** @callback Button\n * @returns {string}\n */', 'Button'],
    [named + "\n/** @typedef {import('@acme/ds').ButtonProps} Button */", 'Button'],
    ["import { Button as CTA } from '@acme/ds';\n/** @typedef {string} CTA */", 'CTA'],
    ["import * as UI from '@acme/ds';\n/** @typedef {string} UI */", 'UI.Button'],
    [named + '\n/** @typedef {string} Notice */', 'Button'],
  ])('retains the direct value import in %s', (setup, tag) => check(setup, 'direct', tag));

  it('checks JavaScript files with JSX too', () => {
    check(named + '\n' + doc, 'direct', 'Button', undefined, 'App.js');
  });
  it('resolves a local constant without listing it as a direct import', () => {
    check(named + '\nconst CTA = Button;\n/** @typedef {string} CTA */', 'indirect', 'CTA');
  });
  it.each([
    "import { Button } from '@other/ui';\n" + doc,
    'function Button() {}\n' + doc,
    'const Button = () => null;\n/** @callback Button */',
    "/** @typedef {import('@acme/ds').Button} Button */",
  ])('does not invent a library value in %s', (setup) => check(setup, 'unrelated'));
  it.each([
    [star, 'indirect'],
    [doc + '\n' + star, 'indirect'],
    [doc + '\n' + star + '\nexport const Button = () => null;', 'unrelated'],
    [star + '\n' + doc + "\nexport { Button } from '@other/ui';", 'unrelated'],
    [doc, 'unrelated'],
  ] as const)('checks runtime export precedence in %s', (barrel, expected) => {
    check("import { Button } from './barrel.js';", expected, 'Button', barrel);
  });
});

describe('JSDoc enum annotations on a JavaScript registry', () => {
  const enumeration = '/** @enum {Function} */';
  const registry = 'const UI = { Button };';
  it.each([
    ['plain', registry],
    ['annotated', enumeration + '\n' + registry],
    ['explicit key', enumeration + '\nconst UI = { Button: Button };'],
    ['merged type', '/** @typedef {object} UI */\n' + enumeration + '\n' + registry],
  ])('resolves the library registry member (%s)', (_, setup) => {
    check(named + '\n' + setup, 'indirect', 'UI.Button');
  });
  it.each([
    ['plain local', 'const UI = { Button: () => null };'],
    ['annotated local', enumeration + '\nconst UI = { Button: () => null };'],
    ['other package', "import { Button } from '@other/ui';\n" + enumeration + '\n' + registry],
    ['overwritten', named + '\n' + enumeration + '\n' + registry + '\nUI.Button = () => null;'],
    ['escaped', named + '\n' + enumeration + '\n' + registry + '\nchange(UI);'],
  ])('excludes the registry member (%s)', (_, setup) => {
    check(setup, 'unrelated', 'UI.Button');
  });
  it('does not skip a real local export under an enum comment', () => {
    check(
      "import { Button } from './barrel.js';",
      'unrelated',
      'Button',
      star + '\n' + enumeration + '\nexport const Button = { Local: () => null };',
    );
  });
  it('retains a TypeScript enum value that shadows a star export', () => {
    check(
      "import { Button } from './barrel';",
      'unrelated',
      'Button',
      star + '\nexport enum Button { Local }',
      'App.tsx',
    );
  });
});
