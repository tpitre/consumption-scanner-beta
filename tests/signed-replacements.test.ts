import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { detect } from '../src/adapters/react/detect.js';
import { manifestSchema } from '../src/core/manifest.js';
import { inspect } from '../src/inspect.js';
import { scanWithScope } from '../src/scan.js';

const policy = manifestSchema.parse({
  version: '1',
  packages: ['@acme/ds'],
  overrideProps: [],
  components: [
    { name: 'Button', export: 'Button', replaces: ['button'] },
    { name: 'RovingButton', export: 'RovingButton', replaces: ['button[tabIndex=-1]'] },
    { name: 'Tab', export: 'Tab', replaces: ['button[role=tab]'] },
  ],
});

it.each([
  ['-0', '0'],
  ['+1', '1'],
  ['-0.50', '-0.5'],
  ['-1_024', '-1024'],
  ['-1e3', '-1000'],
  ['+1e-7', '1e-7'],
  ['-0x10', '-16'],
  ['+0b101', '5'],
  ['-0o10', '-8'],
  ['-(1 as number)', '-1'],
  ['(-1 as const)', '-1'],
])('matches numeric min={%s} against the scalar %s', (expression, scalar) => {
  const mapping = manifestSchema.parse({
    ...policy,
    components: [
      { name: 'Range', export: 'Range', replaces: ['input[type=number][min=' + scalar + ']'] },
    ],
  });
  const source = ts.createSourceFile(
    'Inputs.tsx',
    '<input type="number" min={' + expression + '} />',
    ts.ScriptTarget.Latest,
    true,
  );
  expect(detect(source, mapping, () => undefined)).toMatchObject([
    { kind: 'raw', component: 'Range' },
  ]);
});

it.each(['-index', '0-1', '-"1"', '+true', '-1n', '-(-1)', '~0', '!0'])(
  'keeps an unsupported discriminator %s outside both the specific and fallback rules',
  (expression) => {
    const source = ts.createSourceFile(
      'Button.tsx',
      '<button tabIndex={' + expression + '} />',
      ts.ScriptTarget.Latest,
      true,
    );
    expect(detect(source, policy, () => undefined)).toEqual([]);
  },
);

it('agrees on signed literals, ties, spread order and fallback buttons in inspect and scan', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsconsume-signed-'));
  try {
    writeFileSync(
      join(root, 'Actions.tsx'),
      [
        "import {Button} from '@acme/ds';",
        'const view = <><Button/>',
        '<button tabIndex={-1}/>',
        '<button tabIndex="-1"/>',
        '<button tabIndex={-2}/>',
        '<button tabIndex="-2"/>',
        '<button tabIndex={-1} role="tab"/>',
        '<button tabIndex={-2} role="tab"/>',
        '<button tabIndex={-1} {...props}/>',
        '<button {...props} tabIndex={-1} role="button"/>',
        '<button tabIndex={-1} {...{name: "ok"}}/>',
        '<button tabIndex={-index}/>',
        '</>;',
      ].join('\n'),
    );
    const mapped = inspect(root, policy);
    const { report, scope } = scanWithScope(root, policy);
    expect(mapped.coverage.parsedFiles).toBe(1);
    expect.soft(mapped.raw.map(({ label, count }) => [label, count])).toEqual([
      ['RovingButton', 4],
      ['Button', 2],
      ['Tab', 1],
    ]);
    expect.soft(report.findings.map(({ line, component }) => [line, component])).toEqual([
      [3, 'RovingButton'],
      [4, 'RovingButton'],
      [5, 'Button'],
      [6, 'Button'],
      [8, 'Tab'],
      [10, 'RovingButton'],
      [11, 'RovingButton'],
    ]);
    expect.soft(scope.ambiguous).toBe(3);
    expect(report.totals).toMatchObject({
      dsInstances: 1,
      rawEquivalents: 7,
      adoption: { value: 1 / 8 },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
