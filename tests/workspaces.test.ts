import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { createProgram, createResolver } from '../src/adapters/react/resolve.js';
import type { Manifest } from '../src/core/manifest.js';

const manifest: Manifest = {
  version: '1',
  packages: ['@team/ui'],
  overrideProps: ['style'],
  components: [{ name: 'Button', export: 'Button', replaces: ['button'] }],
};
const root = resolve('virtual-workspace');

// Keep the package tree in memory. No installed packages or generated output.
function scan(files: Record<string, string | object>) {
  const sources = new Map<string, ts.SourceFile>();
  const metadata = new Map<string, string>();
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, path);
    if (typeof content === 'string')
      sources.set(file, ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true));
    else metadata.set(file, JSON.stringify(content));
  }
  const exists = vi.spyOn(ts.sys, 'fileExists').mockImplementation((file) => metadata.has(file));
  const read = vi.spyOn(ts.sys, 'readFile').mockImplementation((file) => metadata.get(file));
  try {
    const resolveTag = createResolver(root, sources, manifest, createProgram(root, sources));
    const actual: Record<string, string | null> = {};
    function visit(node: ts.Node) {
      if (ts.isJsxSelfClosingElement(node))
        actual[node.tagName.getText()] = resolveTag(node.tagName) ?? null;
      ts.forEachChild(node, visit);
    }
    sources.forEach(visit);
    for (const [file] of [...read.mock.calls, ...exists.mock.calls]) {
      expect(file.startsWith(root)).toBe(true);
      expect(file).not.toContain('node_modules');
    }
    return actual;
  } finally {
    vi.restoreAllMocks();
  }
}

describe('monorepo package resolution', () => {
  it('follows workspace entry points, conditional subpaths, patterns and app-specific alias paths', () => {
    expect(
      scan({
        'package.json': {
          workspaces: { packages: ['apps/*', 'packages/*', '!packages/excluded'] },
        },
        'tsconfig.json': {
          compilerOptions: {
            customConditions: ['product-source'],
            paths: { '~/ui': ['./packages/controls/src/index.ts'] },
          },
        },
        'apps/shop/tsconfig.json': { extends: '../../tsconfig.json' },
        'apps/shop/package.json': { name: '@shop/application' },
        'packages/controls/package.json': {
          name: '@shop/controls',
          exports: {
            '.': {
              types: './dist/index.d.ts',
              import: './src/index.js',
              default: './src/fallback.ts',
            },
            './default': './src/button.ts',
            './widgets/*': './src/*.tsx',
            './custom': { 'product-source': './src/custom.ts', default: './src/fallback.ts' },
            './private': null,
          },
        },
        'packages/controls/src/index.ts': "export {Button as Action} from '@team/ui';",
        'packages/controls/src/button.ts': "export {Button as default} from '@team/ui';",
        'packages/controls/src/cta.tsx': "export {Button} from '@team/ui';",
        'packages/controls/src/custom.ts': "export * from '@team/ui';",
        'packages/controls/src/fallback.ts': 'export const Button = () => null;',
        'packages/controls/private.ts': "export * from '@team/ui';",
        'packages/legacy/package.json': { name: '@shop/legacy', main: './src/index.js' },
        'packages/legacy/src/index.ts': "export {Action as Button} from '@shop/controls';",
        'packages/excluded/package.json': { name: 'disabled', main: './index.ts' },
        'packages/excluded/index.ts': "export * from '@team/ui';",
        'apps/shop/Page.tsx': [
          "import {Action as ActionButton} from '@shop/controls';",
          "import * as Controls from '@shop/controls';",
          "import Confirm from '@shop/controls/default';",
          "import {Button as Cta} from '@shop/controls/widgets/cta';",
          "import {Button as Custom} from '@shop/controls/custom';",
          "import {Button as Indirect} from '@shop/legacy';",
          "import {Action as ThroughPaths} from '~/ui';",
          "import {Button as Private} from '@shop/controls/private';",
          "import {Button as Excluded} from 'disabled';",
          "import {Action as Shadow} from '@shop/controls';",
          'function Nested(Shadow: any) { return <Shadow/> }',
          'const view = <><ActionButton/><Controls.Action/><Confirm/><Cta/><Custom/><Indirect/><ThroughPaths/><Private/><Excluded/></>;',
        ].join('\n'),
      }),
    ).toEqual({
      ActionButton: 'Button',
      'Controls.Action': 'Button',
      Confirm: 'Button',
      Cta: 'Button',
      Custom: 'Button',
      Indirect: 'Button',
      ThroughPaths: 'Button',
      Private: null,
      Excluded: null,
      Shadow: null,
    });
  });

  it('requires workspace linkage and rejects duplicate package names and escaped entry points', () => {
    expect(
      scan({
        'client/package.json': {
          dependencies: {
            '@local/widgets': 'workspace:*',
            collision: 'workspace:*',
            outside: 'workspace:*',
          },
        },
        'lib/widgets/package.json': { name: '@local/widgets', exports: './src/index.ts' },
        'lib/widgets/src/index.ts': "export * from '@team/ui';",
        'lib/local/package.json': { name: 'local', main: './index.ts' },
        'lib/local/index.ts': "export * from '@team/ui';",
        'lib/one/package.json': { name: 'collision', exports: './index.ts' },
        'lib/one/index.ts': "export * from '@team/ui';",
        'lib/two/package.json': { name: 'collision', exports: './index.ts' },
        'lib/two/index.ts': 'export const Button = () => null;',
        'lib/outside/package.json': { name: 'outside', exports: '../one/index.ts' },
        'lib/outside/index.ts': "export * from '@team/ui';",
        'client/view.jsx': [
          "import {Button as Linked} from '@local/widgets';",
          "import {Button as Coincidence} from 'local';",
          "import {Button as Ambiguous} from 'collision';",
          "import {Button as Escape} from 'outside';",
          'const view = <><Linked/><Coincidence/><Ambiguous/><Escape/></>;',
        ].join('\n'),
      }),
    ).toEqual({ Linked: 'Button', Coincidence: null, Ambiguous: null, Escape: null });
  });

  it('ignores a conflicting types-only source at runtime', () => {
    expect(
      scan({
        'package.json': { workspaces: ['apps/*', 'lib/*'] },
        'apps/web/package.json': { name: 'web' },
        'lib/facade/package.json': {
          name: 'facade',
          exports: { types: './src/types.ts', import: './src/runtime.ts' },
        },
        'lib/facade/src/types.ts': "export {Button} from '@team/ui';",
        'lib/facade/src/runtime.ts': 'export const Button = () => null;',
        'apps/web/page.tsx': "import {Button} from 'facade'; const page = <Button/>;",
      }),
    ).toEqual({ Button: null });
  });

  it('keeps compiler metadata inside the scan root including symlink targets', () => {
    const outside = resolve('outside', 'tsconfig.json');
    const config = join(root, 'app/tsconfig.json');
    vi.spyOn(ts.sys, 'realpath').mockImplementation((file) => (file === config ? outside : file));
    expect(
      scan({
        'app/tsconfig.json': { compilerOptions: { paths: { '@team/ui': ['./mock.ts'] } } },
        'app/mock.ts': 'export const Button = () => null;',
        'app/view.tsx': "import {Button} from '@team/ui'; const page = <Button/>;",
        'consumer/tsconfig.json': { extends: '../../outside/tsconfig.json' },
        'consumer/view.tsx': "import {Button as Other} from '@team/ui'; const page = <Other/>;",
      }),
    ).toEqual({ Button: 'Button', Other: 'Button' });
  });

  it('does not credit a locally redirected manifest import', () => {
    expect(
      scan({
        'apps/local/tsconfig.json': { compilerOptions: { paths: { '@team/ui': ['./mock.ts'] } } },
        'apps/local/mock.ts': 'export const Button = () => null;',
        'apps/local/App.tsx': "import {Button as Mocked} from '@team/ui'; const view = <Mocked/>;",
        'apps/other/App.tsx':
          "import {Button as Genuine} from '@team/ui'; const view = <Genuine/>;",
      }),
    ).toEqual({ Mocked: null, Genuine: 'Button' });
  });

  it('limits the referenced config to matching sources, including inherited aliases and cycle guards', () => {
    const page = (name: string) =>
      'import {Button as ' + name + "} from '~/ui'; const view = <" + name + '/>;';
    expect(
      scan({
        'tsconfig.json': {
          files: [],
          references: [{ path: './tsconfig.app.json' }, { path: '../outside.json' }],
        },
        'tsconfig.app.json': {
          extends: './base.json',
          references: [{ path: './tsconfig.json' }],
          include: ['src/**/*.tsx', 'flat/*'],
          exclude: ['src/tools'],
        },
        'base.json': { compilerOptions: { paths: { '~/*': ['./src/*'] } } },
        'src/ui.ts': "export {Button} from '@team/ui';",
        'src/pages/home.tsx': page('Home'),
        'src/tools/build.tsx': page('Tools'),
        'flat/home.tsx': page('Flat'),
        'flat/nested/home.tsx': page('Nested'),
        'other/view.tsx': page('Other'),
      }),
    ).toEqual({ Home: 'Button', Tools: null, Other: null, Flat: 'Button', Nested: null });
  });

  it('does not pick one of two conflicting referenced projects by reference order', () => {
    expect(
      scan({
        'tsconfig.json': {
          files: [],
          references: [{ path: './one.json' }, { path: './two.json' }],
        },
        'one.json': { files: ['view.tsx'], compilerOptions: { paths: { '~/ui': ['./facade'] } } },
        'two.json': {
          files: ['view.tsx'],
          compilerOptions: { paths: { '~/ui': ['./local'], '@team/ui': ['./local'] } },
        },
        'facade.ts': "export * from '@team/ui';",
        'local.ts': 'export const Button = () => null;',
        'view.tsx':
          "import {Button} from '~/ui'; import {Button as Direct} from '@team/ui'; const view = <><Button/><Direct/></>;",
      }),
    ).toEqual({ Button: null, Direct: null });
  });

  it('reaches a concrete export through a dense mesh of star cycles', () => {
    const files: Record<string, string> = {};
    const names = Array.from({ length: 16 }, (_, index) => 'barrel' + index);
    for (const name of names) {
      files[name + '.ts'] = names
        .filter((other) => name !== other)
        .map((other) => "export * from './" + other + "';")
        .join('\n');
    }
    files['barrel15.ts'] += "export * from '@team/ui';";
    files['page.tsx'] = "import {Button} from './barrel0'; const child = <Button/>;";
    expect(scan(files)).toEqual({ Button: 'Button' });
  });

  it('does not cache a temporary miss across an export-star cycle', () => {
    expect(
      scan({
        'a.ts': "export * from './b';",
        'b.ts': "export * from './c'; export * from '@team/ui';",
        'c.ts': "export * from './a';",
        'view.tsx': [
          "import {Button as First} from './a';",
          "import {Button as Later} from './c';",
          'const view = <><First/><Later/></>;',
        ].join('\n'),
      }),
    ).toEqual({ First: 'Button', Later: 'Button' });
  });
});
