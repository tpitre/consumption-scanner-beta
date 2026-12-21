import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { createProgram, createResolver } from '../src/adapters/react/resolve.js';
import type { Manifest } from '../src/core/manifest.js';

const manifest: Manifest = {
  version: '1',
  packages: ['@team/ui', '@team/icons'],
  overrideProps: ['style'],
  components: [
    {
      name: 'Action',
      export: 'Button',
      package: '@team/ui',
      subpaths: ['@team/ui/Button'],
      replaces: ['button'],
    },
    { name: 'Icon', export: 'Icon', package: '@team/icons', replaces: [] },
  ],
};

const root = resolve('virtual-app');
function tags(files: Record<string, string>) {
  const sources = new Map<string, ts.SourceFile>();
  for (const [path, text] of Object.entries(files)) {
    const file = join(root, path);
    sources.set(file, ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  }
  const program = createProgram(root, sources);
  for (const [path, file] of sources) {
    if (program.getSyntacticDiagnostics(file).length) sources.delete(path);
  }
  const identify = createResolver(root, sources, manifest, program);
  const result: (string | undefined)[] = [];
  function walk(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
      result.push(identify(node.tagName));
    ts.forEachChild(node, walk);
  }
  sources.forEach(walk);
  return result;
}

describe('React JSX binding resolution', () => {
  it('follows internal TypeScript aliases through namespace imports and other aliases', () => {
    expect(
      tags({
        'view.tsx': `
          import * as UI from '@team/ui';
          import Action = UI.Button;
          import Controls = UI;
          import Again = Controls.Button;
          const Next = Again;
          function shadow(Action: any) { return <Action/>; }
          const page = <><Action/><Controls.Button/><Again/><Next/><Controls.Icon/></>;
        `,
      }),
    ).toEqual([undefined, 'Action', 'Action', 'Action', 'Action', undefined]);
  });

  it('follows namespace exports and public internal aliases through a local barrel', () => {
    expect(
      tags({
        'public.ts': "export * as Kit from '@team/ui';",
        'index.ts': "import {Kit} from './public'; export import Save = Kit.Button;",
        'view.tsx': `
          import * as Public from './public';
          import Action = Public.Kit.Button;
          import {Save} from './index';
          const page = <><Action/><Save/></>;
        `,
      }),
    ).toEqual(['Action', 'Action']);
  });

  it('keeps type-only names, CommonJS and unrelated aliases outside the score', () => {
    expect(
      tags({
        'local.ts': 'export const Button = () => null;',
        'view.tsx': `
          import type * as Types from '@team/ui';
          import * as Local from './local';
          import Require = require('@team/ui');
          import Hidden = Types.Button;
          import Other = Local.Button;
          import A = B;
          import B = A;
          const page = <><Hidden/><Other/><Require.Button/><A/></>;
        `,
      }),
    ).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('keeps distinct public captures ambiguous across competing star exports', () => {
    const source = "import * as UI from '@team/ui'; export import Save = UI.Button;";
    expect(
      tags({
        'a.ts': source,
        'b.ts': source,
        'index.ts': "export * from './a'; export * from './b';",
        'view.tsx': "import {Save} from './index'; const page = <Save/>;",
      }),
    ).toEqual([undefined]);
  });

  it('resolves named, aliased, namespace and mapped default imports to the canonical manifest name', () => {
    expect(
      tags({
        'view.jsx': `
          import {Button, Button as Link} from '@team/ui';
          import * as ui from '@team/ui';
          import Primary from '@team/ui/Button';
          import {Icon} from '@team/icons';
          export default () => <><Button></Button><Link/><ui.Button/><Primary/><Icon/></>;
        `,
      }),
    ).toEqual(['Action', 'Action', 'Action', 'Action', 'Icon']);
  });

  it('does not infer by spelling, package prefix, shadowed binding, or a type-only declaration', () => {
    expect(
      tags({
        'view.tsx': `
          import {Button, Icon} from '@team/ui';
          import {Button as Other} from '@team/icons';
          import {Button as Similar} from '@team/ui-extra';
          import Unlisted from '@team/ui/Other';
          import Guess from '@team/ui';
          import type * as Types from '@team/ui';
          import type { Button as Type } from '@team/ui';
          import {type Button as AnotherType} from '@team/ui';
          const Local = Button;
          function view(Button: any) {return <Button/>}
          const rest = <><Button/><Icon/><Other/><Similar/><Unlisted/><Guess/><Types.Button/><Type/><AnotherType/><Local/><Button.Other/></>;
        `,
      }),
    ).toEqual([undefined, 'Action', ...Array(8).fill(undefined), 'Action', undefined]);
  });

  it('follows exact bindings through const, namespace destructuring and type wrappers', () => {
    expect(
      tags({
        'bridge.ts':
          "import * as UI from '@team/ui'; export const Buy=UI.Button; export default (UI.Button as typeof UI.Button);",
        'view.tsx': `
        import {Button} from '@team/ui';
        import * as Kit from '@team/ui';
        import Default, {Buy} from './bridge';
        type Button = {name:string};
        const First=Button, Second=(First as typeof Button);
        const {Button:Action}=Kit;
        const Nodes={Button, CTA: Kit.Button};
        const view=<><Button/><First/><Second/><Default/><Buy/><Action/><Nodes.Button/><Nodes.CTA/></>
      `,
      }),
    ).toEqual(Array(8).fill('Action'));
  });

  it('does not follow mutable registries, arbitrary wrappers, fallback bindings or cycles', () => {
    expect(
      tags({
        'view.tsx': `
      import {Button} from '@team/ui';
      import * as Kit from '@team/ui';
      let Mutable=Button;
      const Escape={Button}, Changed={Button}, Later={Button, ...rest};
      use( Escape ); Changed.Button=Other;
      const Wrapped=memo(Button), Dynamic=flag?Button:Other;
      const {Button:Fallback=Other}=Kit;
      const Cycle=Again, Again=Cycle;
      const view=<><Mutable/><Escape.Button/><Changed.Button/><Later.Button/><Wrapped/><Dynamic/><Fallback/><Cycle/></>
    `,
      }),
    ).toEqual(Array(8).fill(undefined));
  });

  it('traces export lists, default identifiers, export stars and nested namespaces through barrels', () => {
    expect(
      tags({
        'ui/direct.ts': "import * as ds from '@team/ui'; export default ds.Button;",
        'ui/base.ts': `
          import {Button as B} from '@team/ui';
          export {B as Alias};
          export default B;
          export * as controls from '@team/ui';
          export * from '@team/icons';
        `,
        'ui/index.ts': `
          export { default as Main } from './base.js';
          export {default as Direct} from '@team/ui/Button';
          export {default as Namespace} from './direct';
          export * from './base';
        `,
        'view.tsx': `
          import * as ui from './ui';
          import Guess, {Main, Alias} from './ui';
          const view = <><Main/><Alias/><ui.Direct/><ui.Namespace/><ui.controls.Button/><ui.Icon/><Guess/></>;
        `,
      }),
    ).toEqual(['Action', 'Action', 'Action', 'Action', 'Action', 'Icon', undefined]);
  });

  it('stops at local exports, ambiguous star exports, type-only exports, cycles, and failed parses', () => {
    expect(
      tags({
        'local.ts': 'export const Button = () => null;',
        'ambiguous.ts': "export * from './local'; export * from '@team/ui';",
        'shadowed.ts': "export * from '@team/ui'; export const Button = () => null;",
        'types.ts': "export type { Button } from '@team/ui';",
        'one.ts': "export * from './two';",
        'two.ts': "export * from './one';",
        'bad.ts': "export * from '@team/ui'; const = ;",
        'view.tsx': `
          import {Button as A} from './ambiguous';
          import {Button as B} from './shadowed';
          import {Button as C} from './types';
          import {Button as D} from './one';
          import {Button as E} from './bad';
          const view = <><A/><B/><C/><D/><E/></>;
        `,
      }),
    ).toEqual(Array(5).fill(undefined));
  });

  it('rejects conflicting named re-exports even if the other library is unavailable', () => {
    expect(
      tags({
        'third-party.ts': "export {Button} from 'other-ui';",
        'barrel.ts': "export * from './third-party'; export * from '@team/ui';",
        'types.ts': "export type {Button} from 'other-ui';",
        'values.ts': "export * from './types'; export * from '@team/ui';",
        'view.tsx':
          "import {Button} from './barrel'; import {Button as Value} from './values'; const view = <><Button/><Value/></>;",
      }),
    ).toEqual([undefined, 'Action']);
  });

  it('uses the nearest workspace config for paths without installing or loading any dependencies', () => {
    const path = join(root, 'web', 'tsconfig.json');
    const configs = new Map([
      [path, '{"extends": "../aliases.json"}'],
      [
        join(root, 'aliases.json'),
        '{"compilerOptions":{"paths":{"~/*":["./web/src/*"],"bad/*":null}}}',
      ],
    ]);
    vi.spyOn(ts.sys, 'fileExists').mockImplementation((file) => configs.has(file));
    vi.spyOn(ts.sys, 'readFile').mockImplementation((file) => configs.get(file));
    try {
      const view = `
        import {Button} from '~/ui';
        import {Button as Bad} from 'bad/alias';
        export const view = <><Button/><Bad/></>;
      `;
      expect(
        tags({
          'web/src/ui.ts': "export * from '@team/ui';",
          'web/src/cart/index.tsx': view,
          'other/index.tsx': view,
        }),
      ).toEqual(['Action', undefined, undefined, undefined]);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
