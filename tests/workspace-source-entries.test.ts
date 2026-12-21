import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readManifest } from '../src/core/manifest.js';
import { inspect, renderInventory } from '../src/inspect.js';
import { scanWithScope } from '../src/scan.js';

const temporary: string[] = [];
const entry = {
  entry: '@team/ui',
  source: 'packages/ui/src/index.ts',
  output: 'packages/ui/lib/index.js',
};
const mapping = {
  version: '1',
  packages: ['@team/ui'],
  overrideProps: ['style'],
  components: [
    { name: 'Button', export: 'Button', replaces: ['button'], namedSubpaths: ['@team/ui/forms'] },
  ],
};
const metadata = {
  name: '@team/ui',
  exports: { '.': './lib/index.js', './forms': './lib/forms.js' },
};
function fixture({
  entries = [entry],
  specifier = '@team/ui',
  target = '../../packages/ui/src/index.ts',
  packageData = metadata,
  linked = true,
  extra = {},
  customConditions = [],
}: {
  entries?: readonly unknown[] | null;
  specifier?: string;
  target?: string;
  packageData?: object;
  linked?: boolean;
  extra?: Record<string, string | object>;
  customConditions?: readonly string[];
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsconsume-owner-entry-'));
  temporary.push(root);
  const files = {
    'manifest.json': {
      ...mapping,
      ...(entries === null ? {} : { workspaceSourceEntries: entries }),
    },
    'package.json': { workspaces: linked ? ['apps/*', 'packages/*'] : ['apps/*'] },
    'apps/shop/package.json': { name: 'shop' },
    'apps/shop/tsconfig.json': {
      compilerOptions: { paths: { [specifier]: [target] }, customConditions },
    },
    'apps/shop/page.tsx': `import {Button} from '${specifier}'; const view=<><Button style={{padding:7}}/><button/></>;`,
    'packages/ui/package.json': packageData,
    'packages/ui/src/index.ts': 'export const Button = () => null;',
    'packages/ui/src/forms.ts': 'export const Button = () => null;',
    'packages/ui/src/shadow.ts': 'export const Button = () => null;',
    'packages/ui/tsconfig.json': { compilerOptions: { noEmit: true } },
    ...extra,
  };
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function verify(root: string, expected: number, explicit = true) {
  const manifest = readManifest(join(root, 'manifest.json'));
  const data = inspect(root, manifest);
  const result = scanWithScope(root, manifest);
  expect(data.system.reduce((n, row) => n + row.count, 0)).toBe(expected);
  expect(data.raw).toMatchObject([{ label: 'Button', count: 1 }]);
  expect(result.report.totals).toMatchObject({
    dsInstances: expected,
    rawEquivalents: 1,
    meaningfulOverrides: expected,
  });
  if (explicit) {
    expect(renderInventory(data, 10)).toContain('Owner-declared workspace source');
    expect(result.scope.messages.join('\n')).toContain('Owner-declared workspace source');
  }
}

describe('owner-declared workspace runtime source correspondence', () => {
  it.each([false, true])('advice does not record or mask a real workspace use (%s)', (written) => {
    const root = fixture({
      extra: {
        'apps/shop/a.tsx': 'const save=<button/>',
        'apps/shop/page.tsx': written
          ? "import {Button} from '@team/ui';const cancel=<Button/>;"
          : 'const cancel=<span/>;',
      },
    });
    const manifest = readManifest(join(root, 'manifest.json'));
    const mixed = scanWithScope(root, manifest);
    const rootMapping = structuredClone(manifest);
    delete rootMapping.components[0]!.namedSubpaths;
    const rootOnly = scanWithScope(root, rootMapping);
    for (const { report, scope } of [mixed, rootOnly]) {
      expect(report.totals).toMatchObject({ dsInstances: written ? 1 : 0, rawEquivalents: 1 });
      expect(report.findings[0]!.suggestion).not.toContain('project paths');
      expect(scope.messages.join('\n')).toContain(
        written ? 'matched during module resolution' : 'no matching source entry observed',
      );
    }
    expect(mixed.report.findings[0]!.suggestion).toContain('Check the import from @team/ui.');
    expect(mixed.scope.skipPackageHint).toEqual([0]);
    expect(rootOnly.report.findings[0]!.suggestion).not.toContain('A subpath can work');
    expect(rootOnly.scope.skipPackageHint).toBeUndefined();
  });
  it.each([
    ['canonical', {}, 1],
    ['alias', { specifier: '@alias/ui' }, 1],
    ['default', { entries: null }, 0],
    ['unrelated', { target: '../../packages/ui/src/shadow.ts' }, 0],
    ['unlinked', { linked: false }, 0],
    ['missing selected target', { target: '../../packages/ui/src/missing.ts' }, 0],
    ['other canonical entry', { specifier: '@team/ui/forms' }, 0],
    [
      'ambiguous alias',
      {
        specifier: '@alias/ui',
        entries: [entry, { ...entry, entry: '@team/ui/forms', output: 'packages/ui/lib/forms.js' }],
      },
      0,
    ],
    [
      'canonical among shared source entries',
      {
        entries: [entry, { ...entry, entry: '@team/ui/forms', output: 'packages/ui/lib/forms.js' }],
      },
      1,
    ],
    [
      'foreign declared local package',
      {
        extra: {
          'apps/shop/package.json': {
            name: 'shop',
            dependencies: { '@team/ui': 'file:../foreign' },
          },
          'apps/foreign/package.json': { name: 'foreign' },
        },
      },
      0,
    ],
    [
      'subpath',
      {
        specifier: '@team/ui/forms',
        target: '../../packages/ui/src/forms.ts',
        entries: [
          {
            ...entry,
            entry: '@team/ui/forms',
            source: 'packages/ui/src/forms.ts',
            output: 'packages/ui/lib/forms.js',
          },
        ],
      },
      1,
    ],
    [
      'ignored local redirect',
      {
        target: './replacement.tsx',
        extra: {
          'apps/shop/replacement.tsx': 'export const Button=()=>null;',
          '.dsconsumeignore': 'apps/shop/replacement.tsx\n',
        },
      },
      0,
    ],
    [
      'failed local redirect',
      {
        target: './replacement.tsx',
        extra: { 'apps/shop/replacement.tsx': 'export const Button = <;' },
      },
      0,
    ],
    [
      'conditional entry',
      {
        packageData: {
          name: '@team/ui',
          exports: { '.': { development: './lib/index.js', default: './lib/production.js' } },
        },
        customConditions: ['development'],
      },
      1,
    ],
  ] as const)('%s', (_name, options, expected) =>
    verify(fixture(options), expected, !('entries' in options && options.entries === null)),
  );
  it.each([
    ['unlisted', { entries: [{ ...entry, entry: '@team/ui/other' }] }],
    ['duplicate', { entries: [entry, entry] }],
    ['wrong output', { entries: [{ ...entry, output: 'packages/ui/lib/other.js' }] }],
    ['missing source', { entries: [{ ...entry, source: 'packages/ui/src/missing.ts' }] }],
    [
      'foreign source',
      {
        entries: [{ ...entry, source: 'apps/shop/local.ts' }],
        extra: { 'apps/shop/local.ts': 'export const Button=()=>null;' },
      },
    ],
    ['traversal', { entries: [{ ...entry, source: 'packages/ui/src/../src/index.ts' }] }],
    ['absolute', { entries: [{ ...entry, source: '/packages/ui/src/index.ts' }] }],
    ['backslash', { entries: [{ ...entry, source: 'packages\\ui/src/index.ts' }] }],
    ['wildcard', { entries: [{ ...entry, source: 'packages/ui/src/*.ts' }] }],
    [
      'nested foreign output owner',
      { extra: { 'packages/ui/lib/package.json': { name: 'other' } } },
    ],
    [
      'inactive conditional entry',
      {
        packageData: {
          name: '@team/ui',
          exports: { '.': { development: './lib/index.js', default: './lib/production.js' } },
        },
      },
    ],
    [
      'blocked entry',
      { packageData: { name: '@team/ui', exports: { '.': null }, main: 'lib/index.js' } },
    ],
  ] as const)('rejects %s before reporting', (_name, options) => {
    const root = fixture(options);
    const run =
      (operation: (root: string, manifest: ReturnType<typeof readManifest>) => unknown) => () =>
        operation(root, readManifest(join(root, 'manifest.json')));
    expect(run(inspect)).toThrow(/workspace|manifest/i);
    expect(run(scanWithScope)).toThrow(/workspace|manifest/i);
  });
  it('refuses the correspondence in a consumer selecting a different condition', () => {
    const root = fixture({
      packageData: {
        name: '@team/ui',
        exports: { '.': { development: './lib/index.js', default: './lib/production.js' } },
      },
      customConditions: ['development'],
      extra: {
        'apps/other/package.json': { name: 'other' },
        'apps/other/tsconfig.json': {
          compilerOptions: { paths: { '@team/ui': ['../../packages/ui/src/index.ts'] } },
        },
        'apps/other/page.tsx': "import {Button} from '@team/ui'; const view=<Button/>;",
      },
    });
    verify(root, 1);
  });
  it.each(['source', 'output'] as const)(
    'rejects nested %s package metadata linking outside the root',
    (kind) => {
      const root = fixture();
      const foreign = mkdtempSync(join(tmpdir(), 'dsconsume-foreign-owner-'));
      temporary.push(foreign);
      writeFileSync(join(foreign, 'package.json'), JSON.stringify({ name: 'foreign' }));
      const owner = join(root, 'packages/ui', kind === 'source' ? 'src' : 'lib');
      mkdirSync(owner, { recursive: true });
      symlinkSync(join(foreign, 'package.json'), join(owner, 'package.json'));
      const manifest = readManifest(join(root, 'manifest.json'));
      expect.soft(() => inspect(root, manifest)).toThrow(/workspace/);
      expect.soft(() => scanWithScope(root, manifest)).toThrow(/workspace/);
    },
  );
  it.each(['source', 'output'] as const)('rejects a linked %s path', (kind) => {
    const root = fixture({
      entries: [
        {
          ...entry,
          [kind]: kind === 'source' ? 'packages/ui/src/link.ts' : 'packages/ui/lib/index.js',
        },
      ],
    });
    if (kind === 'source') symlinkSync('index.ts', join(root, 'packages/ui/src/link.ts'));
    else symlinkSync('src', join(root, 'packages/ui/lib'));
    const manifest = () => readManifest(join(root, 'manifest.json'));
    expect(() => inspect(root, manifest())).toThrow(/workspace|manifest/i);
    expect(() => scanWithScope(root, manifest())).toThrow(/workspace|manifest/i);
  });
});
