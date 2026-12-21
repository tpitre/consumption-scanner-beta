import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readManifest } from '../src/core/manifest.js';
import { inspect } from '../src/inspect.js';
import { scan } from '../src/scan.js';

const manifest = readManifest('fixtures/acme.json');
const temporary: string[] = [];
const view = "import {Button} from '@acme/ds'; export const View = () => <><Button/><button/></>;";
const mock = "throw new Error('do not execute'); export const Button = () => null;";
const paths = (file: string) => ({ paths: { '@acme/ds': [file] } });

function project(files: Record<string, string | object>) {
  const root = mkdtempSync(join(tmpdir(), 'dsconsume-workspace-'));
  temporary.push(root);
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

describe('design system workspace entry points', () => {
  const mapping = {
    version: '1',
    packages: ['@team/ui'],
    overrideProps: ['style'],
    components: [
      {
        name: 'Button',
        export: 'Button',
        replaces: ['button'],
        namedSubpaths: ['@team/ui/forms'],
        subpaths: ['@team/ui/Button'],
      },
    ],
  };
  function fixture(
    aliases: Record<string, string[]>,
    source: string,
    extra: Record<string, string | object> = {},
  ) {
    return project({
      'package.json': { private: true, workspaces: ['packages/*', 'apps/*'] },
      'apps/shop/package.json': { name: 'shop', dependencies: { '@team/ui': 'workspace:*' } },
      'tsconfig.json': { compilerOptions: { paths: aliases } },
      'packages/ui/package.json': {
        name: '@team/ui',
        exports: {
          '.': './src/index.ts',
          './forms': './src/forms.ts',
          './Button': './src/Button.tsx',
          './other': './src/shadow.tsx',
        },
      },
      'packages/ui/src/index.ts': "export {default as Button} from './Button';",
      'packages/ui/src/forms.ts': "export {default as Button} from './Button';",
      'packages/ui/src/Button.tsx': 'export default function Button() { return <button/> }',
      'packages/ui/src/shadow.tsx': 'export const Button=()=>null;',
      'apps/shop/view.tsx': source + '\nconst reference=<button/>;',
      ...extra,
    });
  }
  const page = (path: string) =>
    "import {Button} from '" + path + "'; const wired=<Button style={{padding:12}}/>;";
  function verify(root: string, tags: string[]) {
    const result = scan(root, mapping);
    const inventory = inspect(root, mapping);
    expect
      .soft(inventory.system.map(({ label, count }) => [label, count]))
      .toEqual(tags.length ? [['Button', tags.length]] : []);
    expect(inventory.raw).toMatchObject([{ label: 'Button', count: 1 }]);
    expect.soft(result.totals).toMatchObject({
      dsInstances: tags.length,
      rawEquivalents: 1,
      meaningfulOverrides: tags.length,
      adoption: { value: tags.length / (tags.length + 1) },
    });
    expect(result.findings.filter((f) => f.kind === 'override').map((f) => f.tag)).toEqual(tags);
    expect(result.coverage).toEqual(inventory.coverage);
    expect(result.coverage.failures).toEqual([]);
  }
  it('credits an alias to an exact listed named export without scanning the package', () => {
    const root = fixture(
      { '@shared/forms': ['./packages/ui/src/forms.ts'] },
      page('@shared/forms'),
    );
    expect(scan(root, mapping).coverage.eligibleFiles).toBe(1);
    verify(root, ['Button']);
  });
  it('refuses a canonical path redirected to another entry in the same package', () => {
    verify(
      fixture({ '@team/ui/forms': ['./packages/ui/src/shadow.tsx'] }, page('@team/ui/forms')),
      [],
    );
  });
  it('handles root, default, named, namespace and barrel aliases and keeps wrong imports and shadows out', () => {
    const root = fixture(
      {
        '@shared': ['./packages/ui/src/index.ts'],
        '@shared/*': ['./packages/ui/src/*'],
        '@team/ui/forms': ['./packages/ui/src/forms.ts'],
        '@team/ui/Button': ['./packages/ui/src/Button.tsx'],
        '@team/ui': ['./packages/ui/src/index.ts'],
      },
      [
        "import {Button as Root} from '@team/ui';",
        "import {Button as Forms} from '@team/ui/forms';",
        "import Default from '@team/ui/Button';",
        "import {Button as Alias} from '@shared';",
        "import {Button as Named} from '@shared/forms';",
        "import Wrapped from '@shared/Button';",
        "import {Button as Mock} from '@shared/shadow';",
        "import {Button as Wrong} from '@shared/Button';",
        "import * as NS from '@shared/forms';",
        "import {FromAlias} from './barrel';",
        'function shadow(Alias:any){ return <Alias style={{padding:12}}/> }',
        'const page=<> ' +
          [
            'Root',
            'Forms',
            'Default',
            'Alias',
            'Named',
            'Wrapped',
            'Mock',
            'Wrong',
            'FromAlias',
            'NS.Button',
          ]
            .map((n) => '<' + n + ' style={{padding:12}}/>')
            .join('') +
          '</>',
      ].join('\n'),
      { 'apps/shop/barrel.ts': "export {Button as FromAlias} from '@shared/forms';" },
    );
    verify(root, [
      'Root',
      'Forms',
      'Default',
      'Alias',
      'Named',
      'Wrapped',
      'FromAlias',
      'NS.Button',
    ]);
  });
  it('honors package export patterns and the active runtime condition, excluding unlisted entries', () => {
    const root = fixture(
      { '@alias/*': ['./packages/ui/src/*'] },
      [
        "import {Button as Good} from '@alias/forms';",
        "import {Button as Other} from '@alias/shadow';",
        "import {Button as Wrong} from '@alias/fallback';",
        'const page=<><Good style={{padding:12}}/><Other style={{padding:12}}/><Wrong style={{padding:12}}/></>;',
      ].join('\n'),
      {
        'packages/ui/package.json': {
          name: '@team/ui',
          exports: {
            './*': {
              types: './src/shadow.tsx',
              import: './src/*.js',
              default: './src/fallback.ts',
            },
          },
        },
        'packages/ui/src/fallback.ts': mock,
      },
    );
    verify(root, ['Good']);
  });
  it('refuses a private file even with an exact package name and no exports field', () => {
    verify(
      fixture({ '@team/ui': ['./packages/ui/src/shadow.tsx'] }, page('@team/ui'), {
        'packages/ui/package.json': { name: '@team/ui' },
      }),
      [],
    );
  });
  it('credits an alias to the workspace directory via its runtime main', () => {
    verify(
      fixture({ '@shared': ['./packages/ui'] }, page('@shared'), {
        'packages/ui/package.json': { name: '@team/ui', main: './src/index.ts' },
      }),
      ['Button'],
    );
  });
  it.each(['mocks/ui', 'packages/ui/legacy'])(
    'rejects a directory replacement resolved through %s/package.json',
    (dir) => {
      verify(
        fixture({ '@team/ui/forms': ['./' + dir] }, page('@team/ui/forms'), {
          [dir + '/package.json']: { name: '@team/legacy', main: './src/dummy.ts' },
          [dir + '/src/dummy.ts']: mock,
        }),
        [],
      );
    },
  );
  it('requires a unique mapped entry for an alias to a shared file', () => {
    verify(
      fixture({ '@shared': ['./packages/ui/src/index.ts'] }, page('@shared'), {
        'packages/ui/package.json': {
          name: '@team/ui',
          exports: { '.': './src/index.ts', './forms': './src/index.ts' },
        },
      }),
      [],
    );
  });
  it('keeps a listed subpath blocked by a null export out of the score', () => {
    verify(
      fixture({ '@team/ui/forms': ['./packages/ui/src/forms.ts'] }, page('@team/ui/forms'), {
        'packages/ui/package.json': { name: '@team/ui', exports: { './forms': null } },
      }),
      [],
    );
  });

  const compiledPackage = {
    name: '@team/ui',
    main: 'lib/index.js',
    module: 'esm/index.js',
    exports: {
      '.': { import: './esm/index.js', require: './lib/index.js', types: './lib/index.d.ts' },
      './*': {
        import: './esm/*/index.js',
        require: './lib/*/index.js',
        types: './lib/*/index.d.ts',
      },
      './private': null,
    },
  };
  const packageProject = {
    compilerOptions: { rootDir: './src', outDir: './lib', declaration: true, jsx: 'react-jsx' },
    include: ['src/**/*'],
  };

  function compiledFixture(
    aliases: Record<string, string[]>,
    source: string,
    extra: Record<string, string | object> = {},
  ) {
    return fixture(aliases, source, {
      'tsconfig.json': {
        compilerOptions: { module: 'esnext', moduleResolution: 'bundler', paths: aliases },
      },
      'packages/ui/package.json': compiledPackage,
      'packages/ui/tsconfig.json': packageProject,
      'packages/ui/src/forms/index.ts': 'export const Button = () => null;',
      'packages/ui/src/Button/index.tsx': 'export default function Button() { return null; }',
      'packages/ui/src/private/index.ts': 'export const Button = () => null;',
      ...extra,
    });
  }

  it.each([false, true])(
    'credits verified source entry projections with build output present: %s',
    (built) => {
      const root = compiledFixture(
        {
          '@team/ui': ['./packages/ui/src/index.ts'],
          '@team/ui/*': ['./packages/ui/src/*/index'],
          '@shared/*': ['./packages/ui/src/*/index'],
        },
        [
          "import {Button as Root} from '@team/ui';",
          "import {Button as Forms} from '@team/ui/forms';",
          "import Default from '@team/ui/Button';",
          "import {Button as Alias} from '@shared/forms';",
          "import {Button as Private} from '@team/ui/private';",
          'const page=<><Root style={{padding:12}}/><Forms style={{padding:12}}/><Default style={{padding:12}}/><Alias style={{padding:12}}/><Private style={{padding:12}}/></>;',
        ].join('\n'),
        built
          ? {
              'packages/ui/esm/index.js': mock,
              'packages/ui/esm/forms/index.js': mock,
              'packages/ui/esm/Button/index.js': mock,
            }
          : {},
      );
      verify(root, ['Root', 'Forms', 'Default', 'Alias']);
    },
  );

  it.each([
    ['unrelated local replacement in the same package', './packages/ui/src/shadow.tsx', {}],
    ['another public source entry', './packages/ui/src/index.ts', {}],
    [
      'blocked export',
      './packages/ui/src/forms/index.ts',
      {
        'packages/ui/package.json': { ...compiledPackage, exports: { './forms': null } },
      },
    ],
    [
      'different selected runtime target despite matching types',
      './packages/ui/src/forms/index.ts',
      {
        'packages/ui/package.json': {
          ...compiledPackage,
          exports: {
            './forms': {
              import: './esm/shadow.js',
              require: './lib/forms/index.js',
              types: './lib/forms/index.d.ts',
            },
          },
        },
      },
    ],
    [
      'project excludes the source entry',
      './packages/ui/src/forms/index.ts',
      {
        'packages/ui/tsconfig.json': { ...packageProject, exclude: ['src/forms'] },
      },
    ],
    [
      'project does not emit',
      './packages/ui/src/forms/index.ts',
      {
        'packages/ui/tsconfig.json': {
          ...packageProject,
          compilerOptions: { ...packageProject.compilerOptions, noEmit: true },
        },
      },
    ],
    [
      'project has no declared output directory',
      './packages/ui/src/forms/index.ts',
      {
        'packages/ui/tsconfig.json': { compilerOptions: { rootDir: './src' } },
      },
    ],
    [
      'package has no declared export for the subpath',
      './packages/ui/src/forms/index.ts',
      {
        'packages/ui/package.json': { name: '@team/ui', main: 'lib/index.js' },
      },
    ],
  ] as const)('still refuses %s', (_, target, extra) => {
    verify(compiledFixture({ '@team/ui/forms': [target] }, page('@team/ui/forms'), extra), []);
  });

  it('does not select a noncanonical alias shared by multiple emitted entries', () => {
    verify(
      compiledFixture({ '@shared': ['./packages/ui/src/forms/index.ts'] }, page('@shared'), {
        'packages/ui/package.json': {
          ...compiledPackage,
          exports: { '.': './lib/forms/index.js', './forms': './lib/forms/index.js' },
        },
      }),
      [],
    );
  });

  it('keeps a selected source condition ahead of an emitted fallback', () => {
    verify(
      compiledFixture(
        { '@team/ui/forms': ['./packages/ui/src/forms/index.ts'] },
        page('@team/ui/forms'),
        {
          'tsconfig.json': {
            compilerOptions: {
              module: 'esnext',
              moduleResolution: 'bundler',
              customConditions: ['product-source'],
              paths: { '@team/ui/forms': ['./packages/ui/src/forms/index.ts'] },
            },
          },
          'packages/ui/package.json': {
            ...compiledPackage,
            exports: {
              ...compiledPackage.exports,
              './forms': {
                'product-source': './src/shadow.tsx',
                import: './esm/forms/index.js',
              },
            },
          },
        },
      ),
      [],
    );
  });

  it('does not assume the alternate module tree is emitted when root types disagree', () => {
    verify(
      compiledFixture(
        { '@team/ui/forms': ['./packages/ui/src/forms/index.ts'] },
        page('@team/ui/forms'),
        {
          'packages/ui/package.json': {
            ...compiledPackage,
            exports: {
              ...compiledPackage.exports,
              '.': { ...compiledPackage.exports['.'], types: './lib/shadow.d.ts' },
            },
          },
        },
      ),
      [],
    );
  });

  it('refuses a symlink reaching an unrelated implementation inside the package', () => {
    const root = compiledFixture(
      { '@team/ui/forms': ['./packages/ui/src/forms/index.ts'] },
      page('@team/ui/forms'),
    );
    const source = join(root, 'packages/ui/src/forms/index.ts');
    rmSync(source);
    symlinkSync('../shadow.tsx', source);
    verify(root, []);
  });

  it('requires a linked workspace for the source-to-output projection', () => {
    verify(
      compiledFixture(
        { '@team/ui/forms': ['./packages/ui/src/forms/index.ts'] },
        page('@team/ui/forms'),
        {
          'package.json': { name: 'product' },
          'apps/shop/package.json': { name: 'shop', dependencies: { '@team/ui': '^1.0.0' } },
        },
      ),
      [],
    );
  });

  it('credits the exact emitted path of a single-output source project', () => {
    verify(
      compiledFixture(
        { '@team/ui/forms': ['./packages/ui/src/forms/index.ts'] },
        page('@team/ui/forms'),
        {
          'packages/ui/package.json': {
            name: '@team/ui',
            exports: { './forms': './lib/forms/index.js' },
          },
        },
      ),
      ['Button'],
    );
  });
});

describe('local resolution precedence after exclusions', () => {
  const barrel = "export {Button} from '@acme/ds';";
  const ignored = { 'controls.ts': mock, '.dsconsumeignore': 'controls.ts\n' };
  const generated = { 'controls/generated/local.ts': mock };
  const main = { main: './generated/local.ts' };
  const workspace = { 'package.json': { workspaces: ['controls'] } };
  const local = { name: '@app/controls', ...main };
  const cases: [string, string, Record<string, string | object>, number, number, number][] = [
    // description, specifier, neighboring files, expected system sites, parsed, eligible
    ['absent file', './controls', {}, 1, 2, 2],
    ['visible replacement', './controls', { 'controls.ts': mock }, 0, 3, 3],
    ['ignored file', './controls', ignored, 0, 2, 2],
    ['unparseable file', './controls', { 'controls.ts': 'export const Button = ;' }, 0, 2, 3],
    ['explicit barrel', './controls/index', ignored, 1, 2, 2],
    ['extension substitution', './controls.js', { ...ignored, 'controls.js': barrel }, 0, 3, 3],
    [
      'first file forwards',
      './controls',
      { 'controls.ts': barrel, 'controls/index.ts': mock },
      1,
      3,
      3,
    ],
    ['skipped main', './controls', { 'controls/package.json': main, ...generated }, 0, 2, 2],
    ['missing main', './controls', { 'controls/package.json': main }, 1, 2, 2],
    [
      'linked main',
      '@app/controls',
      { ...workspace, 'controls/package.json': local, ...generated },
      0,
      2,
      2,
    ],
    [
      'linked missing main',
      '@app/controls',
      { ...workspace, 'controls/package.json': local },
      1,
      2,
      2,
    ],
    [
      'linked import before default',
      '@app/controls',
      {
        ...workspace,
        ...generated,
        'controls/package.json': {
          name: local.name,
          exports: { import: main.main, default: './index.ts' },
        },
      },
      0,
      2,
      2,
    ],
  ];
  it.each(cases)(
    'respects %s in both inventory and scan',
    (_, specifier, files, count, parsed, eligible) => {
      const root = project({
        'App.tsx':
          "import {Button} from '" +
          specifier +
          "'; const view = <><Button style={{padding:12}}/><button/></>;",
        'controls/index.ts': barrel,
        ...files,
      });
      const inventory = inspect(root, manifest);
      const report = scan(root, manifest);
      expect(report.coverage).toEqual(inventory.coverage);
      expect(report.coverage).toMatchObject({ parsedFiles: parsed, eligibleFiles: eligible });
      expect(report.coverage.failures.map((f) => f.file)).toEqual(
        parsed < eligible ? ['controls.ts'] : [],
      );
      expect
        .soft(inventory.system.map((r) => [r.label, r.count]))
        .toEqual(count ? [['Button', 1]] : []);
      expect(inventory.raw).toMatchObject([{ label: 'Button', count: 1 }]);
      expect.soft(report.totals).toMatchObject({
        dsInstances: count,
        rawEquivalents: 1,
        meaningfulOverrides: count,
        adoption: { value: count / (count + 1) },
        overrideRate: { value: count ? 0 : null },
      });
      expect(report.findings.map((f) => f.tag)).toEqual(count ? ['Button', 'button'] : ['button']);
    },
  );
});

describe('project imports after discovery and parsing', () => {
  it('does not fall back to the manifest when a paths target was skipped or failed parsing', () => {
    const root = project({
      'skipped/tsconfig.json': { compilerOptions: paths('./mock.ts') },
      'skipped/mock.ts': mock,
      'skipped/App.tsx': view,
      'broken/tsconfig.json': { compilerOptions: paths('./shim') },
      'broken/shim.ts': 'export const Button = ;',
      'broken/App.tsx': view,
      'absent/tsconfig.json': { compilerOptions: paths('./missing') },
      'absent/App.tsx': view,
    });
    const report = scan(root, manifest);
    expect(report.coverage).toMatchObject({
      eligibleFiles: 4,
      parsedFiles: 3,
      failures: [{ file: 'broken/shim.ts' }],
    });
    expect(report.directories).toMatchObject([
      { directory: 'absent', dsInstances: 1 },
      { directory: 'broken', dsInstances: 0 },
      { directory: 'skipped', dsInstances: 0 },
    ]);
  });

  it('retains direct imports into the design system workspace excluded by package name', () => {
    const root = project({
      'package.json': { workspaces: ['packages/*'] },
      'tsconfig.json': { compilerOptions: paths('./packages/system/src') },
      'packages/system/package.json': { name: '@acme/ds' },
      'packages/system/src/index.tsx': 'export const Button = () => <button/>;',
      'App.tsx': view,
    });
    const report = scan(root, manifest);
    expect(report.coverage.parsedFiles).toBe(1);
    expect(report.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 1 });
  });

  it.each(['mock.ts', 'shim.ts'])('respects a Vite app project redirect into %s', (target) => {
    const root = project({
      'tsconfig.json': { files: [], references: [{ path: './tsconfig.app.json' }] },
      'tsconfig.app.json': { compilerOptions: paths('./' + target), include: ['App.tsx', target] },
      [target]: mock,
      'App.tsx': view,
    });
    expect(scan(root, manifest).totals).toMatchObject({
      dsInstances: 0,
      rawEquivalents: 1,
      adoption: { value: 0 },
    });
  });

  it('follows a referenced path through a barrel without applying tooling paths to the app', () => {
    const root = project({
      'tsconfig.json': {
        files: [],
        references: [{ path: './tsconfig.node.json' }, { path: './tsconfig.app.json' }],
      },
      'tsconfig.app.json': {
        compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } },
        include: ['App.tsx', 'src'],
      },
      'tsconfig.node.json': {
        compilerOptions: { paths: { '@/*': ['./tools/*'] } },
        files: ['Tool.tsx'],
      },
      'src/ui.ts': "export {Button} from '@acme/ds';",
      'tools/ui.ts': mock,
      'App.tsx':
        "import {Button} from '@/ui'; export const View = () => <Button className='app'/>;",
      'Tool.tsx':
        "import {Button} from '@/ui'; export const Tool = () => <Button className='tool'/>;",
    });
    const report = scan(root, manifest);
    expect(report.totals.dsInstances).toBe(1);
    expect(report.findings.map(({ file }) => file)).toEqual(['App.tsx']);
  });

  it('does not read a referenced config outside the root, directly or through a symlink', () => {
    const root = project({
      'app/tsconfig.json': {
        files: [],
        references: [{ path: '../outside.json' }, { path: './link.json' }],
      },
      'outside.json': { files: ['app/App.tsx'], compilerOptions: paths('./app/shim.ts') },
      'linked.json': { files: ['App.tsx'], compilerOptions: paths('./shim.ts') },
      'app/App.tsx': view,
      'app/shim.ts': mock,
    });
    symlinkSync(join(root, 'linked.json'), join(root, 'app/link.json'));
    expect(scan(join(root, 'app'), manifest).totals.dsInstances).toBe(1);
  });
});
