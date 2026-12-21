import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Manifest } from '../src/core/manifest.js';
import { inspect } from '../src/inspect.js';
import { scanWithScope } from '../src/scan.js';

const packageName = '@team/ui';
const subpath = packageName + '/forms';
const consumer = 'apps/shop/view.tsx';
const canonical = '../../vendor/system';
const foreign = '../../vendor/replacement';
const mapping: Manifest = {
  version: '1',
  packages: [packageName],
  overrideProps: ['style'],
  components: [
    { name: 'Button', export: 'Button', replaces: ['button'], namedSubpaths: [subpath] },
  ],
};
const exports = { '.': './index.ts', './forms': './forms.ts' };
const raw = 'export const Button = () => null;';
const temporary: string[] = [];

afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(
  declarations: Record<string, object>,
  importLine = "import {Button} from '@team/ui';",
  tag = 'Button',
  extra: Record<string, string | object> = {},
) {
  const temporaryRoot = mkdtempSync(join(tmpdir(), 'dsconsume-local-dependency-'));
  temporary.push(temporaryRoot);
  const root = join(temporaryRoot, 'product');
  const files = {
    'product/package.json': { private: true, workspaces: ['apps/*', 'packages/*'] },
    'product/apps/shop/package.json': { name: 'shop', ...declarations },
    ['product/' + consumer]: [
      importLine,
      'const sample = <' + tag + ' style={{padding:12}}/>;',
      'const native = <button/>;',
    ].join('\n'),
    'product/vendor/system/package.json': { name: packageName, exports },
    'product/vendor/system/index.ts': raw,
    'product/vendor/system/forms.ts': raw,
    'product/vendor/replacement/package.json': { name: '@shop/replacement', exports },
    'product/vendor/replacement/index.ts': raw,
    'product/vendor/replacement/forms.ts': raw,
    ...extra,
  };
  for (const [file, content] of Object.entries(files)) {
    const path = join(temporaryRoot, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}

function dependency(spec: string, name = packageName) {
  return { dependencies: { [name]: spec } };
}

function verify(root: string, tag?: string, failures: string[] = []) {
  const inventory = inspect(root, mapping);
  const { report, inventory: counted } = scanWithScope(root, mapping, 1, root, true);
  const mapped = tag ? 1 : 0;
  expect
    .soft(inventory.system.map(({ label, count }) => [label, count]))
    .toEqual(tag ? [['Button', 1]] : []);
  expect.soft(inventory.raw).toMatchObject([{ label: 'Button', count: 1 }]);
  expect.soft(inventory.coverage).toEqual(report.coverage);
  expect.soft(report.coverage.failures.map(({ file }) => file)).toEqual(failures);
  expect.soft(report.totals).toMatchObject({
    dsInstances: mapped,
    rawEquivalents: 1,
    meaningfulOverrides: mapped,
    adoption: { value: mapped / (mapped + 1) },
  });
  expect
    .soft(
      report.findings
        .filter(({ kind }) => kind === 'override')
        .map(({ tag, file, line }) => [tag, file, line]),
    )
    .toEqual(tag ? [[tag, consumer, 2]] : []);
  expect.soft(counted?.sites.map(({ component, file, line }) => [component, file, line])).toEqual(
    tag
      ? [
          ['Button', consumer, 2],
          ['Button', consumer, 3],
        ]
      : [['Button', consumer, 3]],
  );
}

describe('local file/link dependency ownership', () => {
  it.each(['file:', 'link:'])(
    'refuses a scoped %s declaration to a verified foreign package',
    (protocol) => {
      verify(fixture(dependency(protocol + foreign)));
    },
  );

  it('keeps a confirmed replacement out of both direct-package inventories', () => {
    const root = fixture(dependency('file:' + foreign));
    const mapped = inspect(root, mapping);
    const draft = inspect(root, packageName);
    const { scope } = scanWithScope(root, mapping, 1, root, true);
    expect.soft(mapped.outside).toEqual([]);
    expect
      .soft(mapped.redirects.map(({ label, count }) => [label, count]))
      .toEqual([['@team/ui · Button', 1]]);
    expect.soft(draft.outside).toEqual([]);
    expect.soft(scope.redirectedImports).toBe(1);
    expect.soft(scope.outsideSystemImports).toBe(0);

    const registry = fixture(dependency('^1.0.0'));
    expect.soft(inspect(registry, packageName).outside).toMatchObject([{ count: 1 }]);
  });

  it.each([
    ['namespace', "import * as UI from '@team/ui';", 'UI.Button', {}],
    ['named subpath', "import {Button} from '@team/ui/forms';", 'Button', {}],
    [
      'consumer barrel',
      "import {Save} from './ui';",
      'Save',
      { 'product/apps/shop/ui.ts': "export {Button as Save} from '@team/ui/forms';" },
    ],
  ] as const)(
    'refuses a verified foreign package through a %s import',
    (_, statement, tag, files) => {
      verify(fixture(dependency('file:' + foreign), statement, tag, files));
    },
  );

  it.each(['file:', 'link:'])(
    'keeps a canonical %s package and its exact listed named subpath',
    (protocol) => {
      verify(
        fixture(dependency(protocol + canonical), "import {Button} from '@team/ui/forms';"),
        'Button',
      );
    },
  );

  it('applies a stronger TypeScript path to a real listed entry before the foreign declaration', () => {
    verify(
      fixture(dependency('file:' + foreign), "import {Button} from '@team/ui/forms';", 'Button', {
        'product/tsconfig.json': {
          compilerOptions: { paths: { [subpath]: ['./vendor/system/forms.ts'] } },
        },
      }),
      'Button',
    );
  });

  it('refuses an unrelated TypeScript path even with a canonical declaration', () => {
    verify(
      fixture(dependency('file:' + canonical), "import {Button} from '@team/ui/forms';", 'Button', {
        'product/tsconfig.json': {
          compilerOptions: { paths: { [subpath]: ['./vendor/replacement/forms.ts'] } },
        },
      }),
    );
  });

  it('requires the actual TypeScript redirect before crediting a second listed owner', () => {
    const alternate = '@team/alternate';
    const both = {
      ...mapping,
      packages: [...mapping.packages, alternate],
      components: [
        { ...mapping.components[0]!, package: packageName },
        { name: 'AlternateButton', export: 'Button', package: alternate, replaces: [] },
      ],
    };
    const implementation = {
      'product/packages/alternate/package.json': { name: alternate, exports },
      'product/packages/alternate/index.ts': raw,
    };
    const declaration = dependency('file:../../packages/alternate');
    const scenarios = [
      [{}, []],
      [{ unrelated: ['./elsewhere.ts'] }, []],
      [{ [packageName]: ['./packages/alternate/index.ts'] }, ['AlternateButton']],
    ] as const;
    for (const [paths, expected] of scenarios) {
      const root = fixture(declaration, undefined, 'Button', {
        ...implementation,
        ...(Object.keys(paths).length
          ? { 'product/tsconfig.json': { compilerOptions: { paths } } }
          : {}),
      });
      const scan = scanWithScope(root, both, 1, root, true);
      expect.soft(inspect(root, both).system.map(({ label }) => label)).toEqual(expected);
      expect
        .soft(
          scan.inventory?.sites.filter(({ kind }) => kind === 'ds').map((site) => site.component),
        )
        .toEqual(expected);
    }
  });

  it('follows the verified foreign facade only when its actual export resolves to a listed implementation', () => {
    const facade = {
      'product/adapter/package.json': { name: '@shop/adapter', exports },
      'product/adapter/index.ts': raw,
      'product/adapter/forms.ts': "export {Button} from '@team/ui/forms';",
    };
    const declaration = dependency('link:../../adapter');
    verify(
      fixture(declaration, "import {Button} from '@team/ui/forms';", 'Button', facade),
      'Button',
    );
    verify(fixture(declaration, "import {Button} from '@team/ui';", 'Button', facade));
  });

  it('does not infer a same-name workspace over an explicit verified foreign target', () => {
    const alias = '@legacy/widgets';
    const extras = {
      'product/packages/widgets/package.json': { name: alias, exports },
      'product/packages/widgets/forms.ts': "export {Button} from '@team/ui/forms';",
    };
    const statement = "import {Button} from '@legacy/widgets/forms';";
    verify(fixture(dependency('file:' + foreign, alias), statement, 'Button', extras));
    verify(fixture(dependency('^1.0.0', alias), statement, 'Button', extras), 'Button');
  });

  it.each(['file:', 'link:'])(
    'uses the explicit %s directory before a different inferred workspace of the same name',
    (protocol) => {
      const alias = '@legacy/widgets';
      const statement = "import {Button} from '@legacy/widgets/forms';";
      const files = {
        'product/packages/widgets/package.json': { name: alias, exports },
        'product/packages/widgets/forms.ts': "export {Button} from '@team/ui/forms';",
        'product/vendor/selected/package.json': { name: alias, exports },
        'product/vendor/selected/forms.ts': raw,
      };
      verify(
        fixture(dependency(protocol + '../../vendor/selected', alias), statement, 'Button', files),
      );
      verify(fixture(dependency('^1.0.0', alias), statement, 'Button', files), 'Button');
    },
  );

  it('follows the selected same-name facade even outside declared workspace membership', () => {
    const alias = '@legacy/widgets';
    const statement = "import {Button} from '@legacy/widgets/forms';";
    const files = {
      'product/packages/widgets/package.json': { name: alias, exports },
      'product/packages/widgets/forms.ts': raw,
      'product/adapter/package.json': { name: alias, exports },
      'product/adapter/forms.ts': "export {Button} from '@team/ui/forms';",
    };
    verify(fixture(dependency('file:../../adapter', alias), statement, 'Button', files), 'Button');
    verify(
      fixture(dependency('link:../../adapter', alias), statement, 'Button', {
        ...files,
        'product/package.json': { private: true },
      }),
      'Button',
    );
  });

  it('respects an explicitly null mapped subpath with an allowed neighboring export', () => {
    const files = {
      'product/vendor/system/package.json': {
        name: packageName,
        exports: { ...exports, './forms': null, './widgets/*': './widgets/*.ts' },
      },
    };
    verify(
      fixture(
        dependency('file:' + canonical),
        "import {Button} from '@team/ui/forms';",
        'Button',
        files,
      ),
    );
    verify(fixture(dependency('file:' + canonical), undefined, 'Button', files), 'Button');
    verify(
      fixture(dependency('file:' + canonical), "import {Button} from '@team/ui/forms';", 'Button', {
        ...files,
        'product/tsconfig.json': {
          compilerOptions: { paths: { [subpath]: ['./vendor/other-system/forms.ts'] } },
        },
        'product/vendor/other-system/package.json': { name: packageName, exports },
        'product/vendor/other-system/forms.ts': raw,
      }),
      'Button',
    );
  });

  it('does not open a nonregular local dependency manifest during draft inventory', () => {
    const root = fixture(dependency('file:' + foreign));
    const metadata = join(root, 'vendor/replacement/package.json');
    rmSync(metadata);
    mkdirSync(metadata);
    const read = vi.spyOn(ts.sys, 'readFile');
    try {
      expect.soft(inspect(root, packageName).outside).toMatchObject([{ count: 1 }]);
      expect.soft(read.mock.calls.some(([file]) => file === metadata)).toBe(false);
      expect.soft(inspect(fixture(dependency('file:' + foreign)), packageName).outside).toEqual([]);
    } finally {
      read.mockRestore();
    }
  });

  it('refuses contradictory known owners across dependency fields', () => {
    const dependencies = dependency('file:' + foreign);
    verify(fixture({ ...dependencies, peerDependencies: { [packageName]: 'link:' + canonical } }));
    verify(
      fixture({
        ...dependency('file:' + canonical),
        peerDependencies: { [packageName]: 'link:' + canonical },
      }),
      'Button',
    );
  });

  it('keeps the mapped fallback when a declared local owner is out of scope or missing', () => {
    verify(
      fixture(dependency('file:../../../outside'), undefined, 'Button', {
        'outside/package.json': { name: '@shop/outside', exports },
        'outside/index.ts': raw,
      }),
      'Button',
    );
    verify(fixture(dependency('link:../../missing')), 'Button');
  });

  it('keeps the unverified fallback for invalid local package names', () => {
    for (const name of ['.', '@../vendor']) {
      verify(
        fixture(dependency('file:' + foreign), undefined, 'Button', {
          'product/vendor/replacement/package.json': { name, exports },
        }),
        'Button',
      );
    }
  });

  it('does not read local ownership through a directory link that escapes the scan root', () => {
    const root = fixture(dependency('link:../../linked'), undefined, 'Button', {
      'outside/package.json': { name: '@shop/outside', exports },
      'outside/index.ts': raw,
    });
    symlinkSync('../outside', join(root, 'linked'), 'dir');
    verify(root, 'Button');
  });

  it('does not credit a skipped or parse-failed foreign facade from its written package name', () => {
    const extras = {
      'product/adapter/package.json': { name: '@shop/adapter', exports },
      'product/adapter/index.ts': "export {Button} from '@team/ui/forms';",
    };
    const declaration = dependency('file:../../adapter');
    verify(
      fixture(declaration, undefined, 'Button', {
        ...extras,
        'product/.dsconsumeignore': 'adapter/',
      }),
    );
    verify(
      fixture(declaration, undefined, 'Button', {
        ...extras,
        'product/adapter/index.ts': extras['product/adapter/index.ts'] + '\nconst = ;',
      }),
      undefined,
      ['adapter/index.ts'],
    );
    verify(fixture(declaration, undefined, 'Button', extras), 'Button');
  });
});

describe('closed export maps on a mapped local dependency', () => {
  const named = "import {Button} from '@team/ui/forms';";
  const details = (entries: unknown) => ({
    'product/vendor/system/package.json': { name: packageName, exports: entries },
  });
  const deps = dependency('file:' + canonical);
  it.each([
    ['root only', { '.': './index.js' }, true, false],
    ['subpath only', { './forms': './forms.js' }, false, true],
    ['empty', {}, false, false],
    ['main string', './index.js', true, false],
    ['main array', ['./index.js'], true, false],
    ['conditional main', { import: './index.js' }, true, false],
    ['empty main array', [], false, false],
    ['all-null main conditions', { import: null, default: null }, false, false],
    ['all-null root', { '.': { default: null }, './forms': './forms.js' }, false, true],
    ['empty nested choices', { '.': [{}, [], [null]], './forms': {} }, false, false],
    ['blocked pattern', { './*': { default: [null] } }, false, false],
    ['closed exact over open pattern', { './*': './*.js', './forms': [null, []] }, false, false],
    [
      'open exact over closed pattern',
      { './*': { default: [] }, './forms': './forms.js' },
      false,
      true,
    ],
    ['array with a fallback', [null, [null, './index.js']], true, false],
    ['custom condition only', { other: './index.js', default: null }, true, false],
    [
      'one conditional block',
      {
        '.': { browser: null, default: './index.js' },
        './forms': { browser: './forms.js', default: null },
      },
      true,
      true,
    ],
    ['malformed target stays uncertain', { '.': false, './forms': { default: 42 } }, true, true],
    ['missing field', undefined, true, true],
    ['null field', null, true, true],
    ['mixed keys retain an exact null', { default: './index.js', './forms': null }, true, false],
    ['pattern only', { './*': './*.js' }, false, true],
    ['exact over block', { './*': null, './forms': './forms.js' }, false, true],
    ['specific block', { './f*': null, './*': './*.js' }, false, false],
    ['specific allow', { './*': null, './f*': './*.js' }, false, true],
    ['longer suffix', { './f*ms': null, './f*': './*.js' }, false, false],
    ['longer prefix', { './*ms': null, './fo*': './*.js' }, false, true],
    ['empty capture', { './forms*': './*.js' }, false, false],
  ] as const)('%s', (_, entries, root, forms) => {
    const files = details(entries);
    verify(fixture(deps, undefined, 'Button', files), root ? 'Button' : undefined);
    verify(fixture(deps, named, 'Button', files), forms ? 'Button' : undefined);
  });

  it('retains the exclusion beside a peer range but still honors a real project redirect', () => {
    const peer = { ...deps, peerDependencies: { [packageName]: '^1' } };
    const files = details({ '.': './index.js' });
    verify(fixture(peer, named, 'Button', files));
    verify(
      fixture(peer, named, 'Button', {
        ...files,
        'product/tsconfig.json': {
          compilerOptions: { paths: { [subpath]: ['./vendor/second/forms.ts'] } },
        },
        'product/vendor/second/package.json': { name: packageName, exports },
        'product/vendor/second/forms.ts': raw,
      }),
      'Button',
    );
  });
});

describe('exact local export exclusions across dependency declarations', () => {
  const local = 'file:' + canonical;
  const declared = { [packageName]: local };
  const peer = { devDependencies: declared, peerDependencies: { [packageName]: '^1' } };
  const block = (path: string) => ({
    'product/vendor/system/package.json': {
      name: packageName,
      version: '1.0.0',
      exports: { ...exports, [path]: null },
    },
  });
  const named = "import {Button} from '@team/ui/forms';";

  describe.each([
    ['peer range', peer],
    ['optional range', { dependencies: declared, optionalDependencies: { [packageName]: '1' } }],
    ['two spellings', { ...dependency(local + '/'), devDependencies: declared }],
    ['two protocols', { ...dependency('link:' + canonical + '/'), devDependencies: declared }],
  ] as const)('%s', (_, deps) => {
    it.each([
      ['.', undefined, named],
      ['./forms', named, undefined],
    ] as const)('withholds fallback for %s and keeps its neighbor', (path, blocked, allowed) => {
      verify(fixture(deps, blocked, 'Button', block(path)));
      verify(fixture(deps, allowed, 'Button', block(path)), 'Button');
    });
  });

  it('does not choose between competing directories when only one permits the entry', () => {
    const other = '../../vendor/other';
    const files = {
      ...block('.'),
      'product/vendor/other/package.json': { name: packageName, exports },
    };
    for (const [a, b] of [
      [canonical, other],
      [other, canonical],
    ]) {
      const deps = { ...dependency('file:' + a), devDependencies: { [packageName]: 'link:' + b } };
      verify(fixture(deps, undefined, 'Button', files));
      verify(fixture(deps, named, 'Button', files), 'Button');
    }
  });

  it('still follows a verified project redirect before considering the blocked fallback', () => {
    verify(
      fixture(peer, named, 'Button', {
        ...block('./forms'),
        'product/tsconfig.json': {
          compilerOptions: { paths: { [subpath]: ['./vendor/second/forms.ts'] } },
        },
        'product/vendor/second/package.json': { name: packageName, exports },
        'product/vendor/second/forms.ts': raw,
      }),
      'Button',
    );
  });
});
