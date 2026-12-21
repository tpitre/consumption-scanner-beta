import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { manifestSchema, type Manifest } from '../src/core/manifest.js';
import { inspect, renderInventory } from '../src/inspect.js';
import { renderTerminal } from '../src/reporters/terminal.js';
import { renderReview } from '../src/reporters/review.js';
import { scanWithScope } from '../src/scan.js';

const manifest: Manifest = {
  version: 'compound-policy',
  packages: ['@acme/ds', '@other/ui'],
  overrideProps: ['style', 'className'],
  components: [
    { name: 'Menu', export: 'Menu', package: '@acme/ds', replaces: [] },
    {
      name: 'MenuItem',
      export: 'Menu.Item',
      package: '@acme/ds',
      subpaths: ['@acme/ds/Menu'],
      namedSubpaths: ['@acme/ds/menu'],
      replaces: ['button[data-menu-item=yes]'],
    },
    { name: 'GroupHeading', export: 'Menu.Group.Heading', package: '@acme/ds', replaces: [] },
    { name: 'DefaultPart', export: 'default.Part', package: '@acme/ds', replaces: [] },
    { name: 'Button', export: 'Button', package: '@acme/ds', replaces: ['button'] },
  ],
};

function check(
  setup: string,
  tags: string[],
  expected: (string | undefined)[],
  files: Record<string, string> = {},
  input = manifest,
  controlModule = '@acme/ds',
) {
  expect(tags).toHaveLength(expected.length);
  const root = mkdtempSync(join(tmpdir(), 'dsconsume-compound-'));
  try {
    for (const [file, content] of Object.entries(files)) {
      const name = join(root, file);
      mkdirSync(dirname(name), { recursive: true });
      writeFileSync(name, content);
    }
    writeFileSync(
      join(root, 'View.tsx'),
      [
        "import {Button as Control} from '" + controlModule + "'; const Local=()=>null;",
        setup,
        'export const view=<>',
        ...tags.map((tag) => '<' + tag + ' style={{padding:12}}/>'),
        '<Control className="layout"/>',
        '<button/>',
        '</>;',
      ].join('\n'),
    );
    const { report, inventory } = scanWithScope(root, input, 1, root, true);
    const inspected = inspect(root, input);
    expect.soft(inspected.coverage).toEqual(report.coverage);
    expect.soft(report.coverage.failures).toEqual([]);
    const baseLine = setup.split('\n').length + 3;
    const positives = expected.flatMap((component, index) =>
      component
        ? [{ file: 'View.tsx', line: baseLine + index, column: 1, kind: 'ds', component }]
        : [],
    );
    const sites = [
      ...positives,
      {
        file: 'View.tsx',
        line: baseLine + tags.length,
        column: 1,
        kind: 'ds',
        component: 'Button',
      },
      {
        file: 'View.tsx',
        line: baseLine + tags.length + 1,
        column: 1,
        kind: 'raw',
        component: 'Button',
      },
    ];
    expect
      .soft(inventory?.sites.map(({ findingNumber: _findingNumber, ...site }) => site))
      .toEqual(sites);
    const tally = new Map<string, number>();
    for (const { component, kind } of sites) {
      if (kind === 'ds') tally.set(component, (tally.get(component) ?? 0) + 1);
    }
    expect
      .soft(Object.fromEntries(inspected.system.map(({ label, count }) => [label, count])))
      .toEqual(Object.fromEntries(tally));
    expect.soft(report.totals).toMatchObject({
      dsInstances: positives.length + 1,
      rawEquivalents: 1,
      meaningfulOverrides: positives.length,
      lowOnlyOverrides: 1,
    });
    expect
      .soft(
        report.findings.map((f) => [
          f.line,
          f.component,
          f.kind,
          'severity' in f ? f.severity : undefined,
        ]),
      )
      .toEqual([
        ...positives.map(({ line, component }) => [line, component, 'override', 'high']),
        [baseLine + tags.length, 'Button', 'override', 'low'],
        [baseLine + tags.length + 1, 'Button', 'raw', undefined],
      ]);
    return inspected;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('explicit compound component mappings', () => {
  it('counts immutable internal imports without tainting unrelated namespace exports', () => {
    check(
      "import * as UI from '@acme/ds'; import Action = UI.Button; import Menu = UI.Menu; import Item = Menu.Item;",
      ['Action', 'Menu', 'Menu.Item', 'Item', 'UI.Menu.Item'],
      ['Button', 'Menu', 'MenuItem', 'MenuItem', 'MenuItem'],
    );
  });

  it('withholds compound members changed through an internal alias', () => {
    check(
      "import * as UI from '@acme/ds'; import Choices = UI.Menu; Choices.Item = Local;",
      ['Choices', 'Choices.Item', 'UI.Menu.Item'],
      ['Menu', undefined, undefined],
    );
  });

  it('keeps the guard for unknown captures below a mapped compound root', () => {
    check(
      "import * as UI from '@acme/ds'; import Alias = UI.Menu.Unknown; change(Alias);",
      ['UI.Menu', 'UI.Menu.Item'],
      ['Menu', undefined],
    );
  });

  it('keeps sibling members usable when importing an unrelated namespace export', () => {
    check(
      "import * as UI from '@acme/ds'; import Other = UI.Other; change(Other);",
      ['UI.Menu.Item'],
      ['MenuItem'],
    );
  });

  it('accepts exact member paths while preserving identifier labels and duplicate path checks', () => {
    expect(manifestSchema.parse(manifest)).toEqual(manifest);
    for (const exported of [
      'Menu.',
      '.Item',
      'Menu..Item',
      'Menu.*',
      'Menu[Item]',
      'Menu. Item',
      'Menu.1',
    ]) {
      expect(
        manifestSchema.safeParse({
          ...manifest,
          components: [{ name: 'Item', export: exported, replaces: [] }],
        }).success,
      ).toBe(false);
    }
    for (const component of [
      { name: 'Menu.Item', export: 'Menu.Item', replaces: [] },
      { name: 'Duplicate', export: 'Menu.Item', package: '@acme/ds', replaces: [] },
      {
        name: 'DuplicateDefault',
        export: 'Another.Item',
        package: '@acme/ds',
        subpaths: ['@acme/ds/Menu'],
        replaces: [],
      },
      {
        name: 'WrongDefault',
        export: 'default.Part',
        package: '@other/ui',
        namedSubpaths: ['@other/ui/compound'],
        replaces: [],
      },
    ]) {
      expect(
        manifestSchema.safeParse({ ...manifest, components: [...manifest.components, component] })
          .success,
      ).toBe(false);
    }
  });
  it('counts only explicitly mapped member paths and separate roots', () => {
    const result = check(
      "import {Menu as M} from '@acme/ds'; import * as Kit from '@acme/ds'; import {Menu as Wrong} from '@other/ui'; import {Menu as Similar} from '@acme/ds-other';",
      [
        'M',
        'M.Item',
        'Kit.Menu.Item',
        'M.Group.Heading',
        'M.Other',
        'M.Group',
        'Wrong.Item',
        'Similar.Item',
      ],
      ['Menu', 'MenuItem', 'MenuItem', 'GroupHeading', undefined, undefined, undefined, undefined],
    );
    expect(result.outside.map((row) => row.label)).toEqual(
      expect.arrayContaining(['@acme/ds · Menu.Other', '@acme/ds · Menu.Group']),
    );
  });
  it('does not infer compound members from a root-only manifest', () => {
    check(
      "import {Menu} from '@acme/ds';",
      ['Menu', 'Menu.Item'],
      ['Menu', undefined],
      {},
      {
        ...manifest,
        components: manifest.components.filter((entry) => !entry.export.includes('.')),
      },
    );
  });
  it('honors default and named subpath mappings and does not guess an unlisted path', () => {
    check(
      "import Default from '@acme/ds'; import M from '@acme/ds/Menu'; import {Menu as Named} from '@acme/ds/menu'; import * as NS from '@acme/ds/Menu'; import {Menu as Unlisted} from '@acme/ds/unknown';",
      ['Default.Part', 'Default', 'M.Item', 'M', 'Named.Item', 'NS.default.Item', 'Unlisted.Item'],
      ['DefaultPart', undefined, 'MenuItem', undefined, 'MenuItem', 'MenuItem', undefined],
    );
  });
  it('suggests a verifiable named subpath for an explicitly mapped compound member', () => {
    const result = check("import {Menu} from '@acme/ds/unlisted';", ['Menu.Item'], [undefined]);
    expect(result.namedSubpaths.map((row) => row.label)).toEqual([
      '@acme/ds/unlisted · Menu.Item → MenuItem',
    ]);
  });
  it('allows a default subpath root and its separately declared member', () => {
    check(
      "import M from '@acme/ds/Menu';",
      ['M', 'M.Item'],
      ['Menu', 'MenuItem'],
      {},
      {
        ...manifest,
        components: manifest.components.map((c) =>
          c.name === 'Menu' ? { ...c, subpaths: ['@acme/ds/Menu'] } : c,
        ),
      },
    );
  });
  it('resolves explicit package aliases and private imports with unrelated and blocked controls', () => {
    check(
      "import {Menu as Alias} from 'kit'; import {Menu as Private} from '#menu'; import {Menu as Facade} from '#forward'; import {Menu as Blocked} from '#blocked'; import {Menu as LocalMenu} from '#local';",
      ['Alias.Item', 'Private.Item', 'Facade.Item', 'Blocked.Item', 'LocalMenu.Item'],
      ['MenuItem', 'MenuItem', 'MenuItem', undefined, undefined],
      {
        'package.json': JSON.stringify({
          name: 'product',
          type: 'module',
          dependencies: { kit: 'npm:@acme/ds@1.0.0' },
          imports: {
            '#menu': '@acme/ds',
            '#forward': './forward.ts',
            '#blocked': null,
            '#local': './mock.ts',
          },
        }),
        'forward.ts': "export {Menu} from '@acme/ds';",
        'mock.ts': 'export const Menu={Item:()=>null};',
      },
    );
  });
  it('detects a compound mutation through an explicitly declared npm alias in another file', () => {
    check("import {Menu} from '@acme/ds';", ['Menu', 'Menu.Item'], ['Menu', undefined], {
      'package.json': '{"name":"product","dependencies":{"kit":"npm:@acme/ds@1.0.0"}}',
      'mutation.ts': "import {Menu as Other} from 'kit'; Other.Item=()=>null;",
    });
  });
  it('credits workspace entry points and refuses an unrelated file in the same system package', () => {
    check(
      "import {Menu as Public} from '~root'; import {Menu as Named} from '~menu'; import {Menu as Unrelated} from '~wrong';",
      ['Public.Item', 'Named.Item', 'Unrelated.Item'],
      ['MenuItem', 'MenuItem', undefined],
      {
        'package.json': '{"name":"product","workspaces":["packages/*"]}',
        'tsconfig.json':
          '{"compilerOptions":{"paths":{"~root":["./packages/ds/src/index.ts"],"~menu":["./packages/ds/src/menu.ts"],"~wrong":["./packages/ds/src/other.ts"]}}}',
        'packages/ds/package.json':
          '{"name":"@acme/ds","exports":{".":"./src/index.ts","./menu":"./src/menu.ts"}}',
        'packages/ds/src/index.ts':
          'export const Menu={Item:()=>null}; export const Button=()=>null;',
        'packages/ds/src/menu.ts': 'export const Menu={Item:()=>null};',
        'packages/ds/src/other.ts': 'export const Menu={Item:()=>null};',
      },
    );
  });
  it('follows exact const captures, namespace aliases, static keys and destructuring', () => {
    check(
      "import {Menu as M} from '@acme/ds'; import * as Kit from '@acme/ds'; const Alias=M; const UI=Kit; const Item=Alias.Item; const {Item:Destruct}=M; const Key=UI.Menu['Item']; const Nested=Kit.Menu.Group.Heading; const Registry={M};",
      ['Alias.Item', 'UI.Menu.Item', 'Item', 'Destruct', 'Key', 'Nested', 'Registry.M.Item'],
      ['MenuItem', 'MenuItem', 'MenuItem', 'MenuItem', 'MenuItem', 'GroupHeading', 'MenuItem'],
    );
  });
  it('traces local named, default, star and namespace barrels', () => {
    check(
      "import {Menu as Alias, Direct, Kit} from './bridge'; import Default from './bridge'; import * as LocalNS from './bridge';",
      [
        'Alias.Item',
        'Direct.Item',
        'Kit.Menu.Item',
        'Default.Item',
        'LocalNS.Kit.Menu.Group.Heading',
      ],
      ['MenuItem', 'MenuItem', 'MenuItem', 'MenuItem', 'GroupHeading'],
      {
        'bridge.ts':
          "export * from '@acme/ds'; export {Menu as Direct, Menu as default} from '@acme/ds'; export * as Kit from '@acme/ds';",
      },
    );
  });
  it('keeps erased types and known static metadata reads separate from component identity', () => {
    check(
      "import {Menu} from '@acme/ds'; type Menu = {key:string}; type Shape = typeof Menu; const id=`item-${Menu.testIds.menuButton}`; const same=typeof Menu; const LocalMenu={Item:Local};",
      ['Menu.Item', 'LocalMenu.Item'],
      ['MenuItem', undefined],
    );
  });
  it.each([
    'skin`theme ${Menu.Group}`;',
    'skin`theme ${Menu["Group"]}`;',
    'skin`theme ${(Menu.Group as any)!}`;',
    'skin`theme ${Kit.Menu}`;',
    'const label=`outer ${skin`inner ${Menu.Group}`}`;',
    'const target=skin`${Menu.Group}`; target.Heading=Local;',
  ])('withholds members when a template tag receives an object (%s)', (operation) => {
    check(
      "import {Menu} from '@acme/ds'; import * as Kit from '@acme/ds'; " + operation,
      ['Menu', 'Menu.Item', 'Menu.Group.Heading'],
      ['Menu', undefined, undefined],
    );
  });
  it.each([
    'const text=`group ${(Menu.Group as any)!}`;',
    'skin`label ${`group ${Menu.Group}`}`;',
    'skin`label ${typeof Menu.Group}`;',
    'const match=Menu.Item===Local;',
    'const distinct=Local!==Menu.Group.Heading;',
    'if (Menu.Item) { void 0; }',
    'const absent=!Menu.Group;',
    'const label=Menu.Item ? "item" : "fallback";',
  ])('keeps member credit for a read that does not pass on the object (%s)', (operation) => {
    check(
      "import {Menu} from '@acme/ds'; " + operation,
      ['Menu.Item', 'Menu.Group.Heading'],
      ['MenuItem', 'GroupHeading'],
    );
  });
  it.each([
    'instance.type.Item=Local;',
    'const Root=instance.type; Root.Item=Local;',
    'const {type:Root}=instance; Root.Item=Local;',
    'const el=(instance as any)!; update(el["type"]);',
    'const key="type"; update(instance[key]);',
    'let {type:Root}=instance; Root.Item=Local;',
    'const {type:Root=Local}=instance; Root.Item=Local;',
    'const {type:{Group}}=instance; Group.Heading=Local;',
    'const {key,...copy}=instance; copy.type.Item=Local;',
    'const copy={...instance}; copy.type.Item=Local;',
    'let Root; ({type:Root}=instance); Root.Item=Local;',
    'skin`theme ${instance.type}`;',
    'if (instance.type!==Local) update(instance.type);',
    'const target=active ? instance.type : Local; update(target);',
    'const target=instance.type || Local; update(target);',
  ])('tracks an exposed React element type through a reexport (%s)', (operation) => {
    check(
      "import {Menu} from '@acme/ds'; import {element as instance} from './barrel'; " + operation,
      ['Menu.Item', 'Menu.Group.Heading'],
      [undefined, undefined],
      {
        'element.tsx': "import * as UI from '@acme/ds'; export const element=<UI.Menu/>;",
        'barrel.ts': "export {element} from './element';",
      },
      { ...manifest, components: manifest.components.filter((c) => c.name !== 'Menu') },
    );
  });
  it('uses retained element types only to detect escapes, never to infer extra credit', () => {
    check(
      "import {Menu} from '@acme/ds'; const el=<Menu></Menu>; const ViaType=el.type.Item; const same=el.type===Menu; const label=el.props.type;",
      ['Menu.Item', 'Menu.Group.Heading', 'ViaType'],
      ['MenuItem', 'GroupHeading', undefined],
      {},
      { ...manifest, components: manifest.components.filter((c) => c.name !== 'Menu') },
    );
  });
  it.each([
    'const {type:Root}=el; const same=Root===Menu;',
    'const {type:Root,...copy}=el; inspect(copy);',
    'const {props:{type:label}}=el;',
    'let label; ({props:label}=el);',
    'const kind=el.props.type;',
    'const menu=Menu; const other=<menu/>; use(other.type);',
  ])('distinguishes a retained component from an unrelated read (%s)', (operation) => {
    check(
      "import {Menu} from '@acme/ds'; const el=<Menu type='text'/>; " + operation,
      ['Menu.Item', 'Menu.Group.Heading'],
      ['MenuItem', 'GroupHeading'],
      {},
      { ...manifest, components: manifest.components.filter((c) => c.name !== 'Menu') },
    );
  });
  it.each([
    'function Row(active){ const Control=active ? Menu.Item : Menu; return <Control/>; }',
    'function Row(active){ const Control=(active ? Menu : Menu.Item); return <div><Control></Control></div>; }',
    'const Selected=active ? Menu["Item"] : Local; const Row=()=> <Selected/>;',
  ])(
    'keeps static sites when a local conditional only chooses a returned JSX tag (%s)',
    (setup) => {
      check(
        "import {Menu} from '@acme/ds'; " + setup,
        ['Menu.Item', 'Menu.Group.Heading'],
        ['MenuItem', 'GroupHeading'],
      );
    },
  );
  it.each([
    'const paint=()=> <Menu/>; update(paint().type);',
    'const paint=()=> <Tag/>; update(paint().type);',
    'function paint(){return <Tag/>;} paint().type.Item=Local;',
    'const paint=()=> <Tag/>; const el=paint?.(); update(el.type);',
    'function paint(){return <Tag/>;} const {type:Root}=paint(); Root.Item=Local;',
    'const paint=()=> <Tag/>; const alias=paint; update(alias().type);',
    'const paint=()=> <Tag/>; const next=()=>paint(); update(next().type);',
    'const paint=()=> <div><Tag/></div>; update(paint().props.children.type);',
    'const paint=()=> <><Tag/></>; update(paint().props.children.type);',
    'let paint=()=> <Local/>; paint=()=> <Tag/>; update(paint().type);',
    'let paint=()=> <Tag/>; paint=()=> <Local/>; update(paint().type);',
    'const paint=()=> <Tag/>; const el=paint(); const copy={...el}; update(copy.type);',
    'function paint(){ if (random) return <Tag/>; return <Local/>; } update(paint().type);',
  ])('checks possible element types returned from a local call (%s)', (operation) => {
    check(
      "import {Menu} from '@acme/ds'; const Tag=flag ? Local : Menu; " + operation,
      ['Menu.Item', 'Menu.Group.Heading'],
      [undefined, undefined],
      {},
      { ...manifest, components: manifest.components.filter((c) => c.name !== 'Menu') },
    );
  });
  it.each([
    'export const sample=paint();',
    'const equal=paint().type===Local;',
    'update(paint().props.type);',
    'function other(paint){update(paint().type);} other(()=> <Local/>);',
    'const unrelated=()=> <Local/>; update(unrelated().type);',
    'const cycle=()=>cycle(); if (flag) update(cycle().type);',
    'function build(){ return <Loop/>; } const Loop=build().type;',
    'function a(){return <B/>;} function b(){return <A/>;} const A=a().type; const B=b().type;',
    'function unused(){ const child=()=> <Tag/>; return <Local/>; } update(unused().type);',
  ])('keeps normal rendering and unrelated helper reads separate (%s)', (operation) => {
    check(
      "import {Menu} from '@acme/ds'; const Tag=flag ? Menu : Local; const paint=()=> <Tag type={Local}/>; " +
        operation,
      ['Menu.Item', 'Menu.Group.Heading'],
      ['MenuItem', 'GroupHeading'],
    );
  });
  it.each([
    'export const Choice=flag ? Menu : Local;',
    'const Choice=flag ? Menu : Local; export {Choice};',
    'const Choice=flag ? Menu : Local; const el=<Choice/>; el.type.Item=Local;',
    'const Choice=flag ? Menu : Local; use(Choice);',
    'const Choice=flag ? Menu : Local; Choice.Item=Local;',
    'const Choice=flag ? Menu : Local; const Alias=Choice; Alias.Item=Local;',
    'const Choice=flag ? Menu : Local; const Row=()=> <Holder value={Choice}/>;',
    'const Choice=flag ? Menu : Local; const Row=()=> <Holder><Choice/></Holder>;',
    'const Choice=flag ? Menu : Local; const Row=()=> inspect(<Choice/>);',
    'const Choice=flag ? Menu : Local; const Row=()=> <Choice.Item/>;',
    'const same=Menu.Item==Local;',
  ])('keeps possible escapes outside the static read rule (%s)', (operation) => {
    check(
      "import {Menu} from '@acme/ds'; " + operation,
      ['Menu.Item', 'Menu.Group.Heading'],
      [undefined, undefined],
    );
  });
  it('distinguishes a quoted export or single computed string from a dotted member path', () => {
    check(
      "import {'Menu.Item' as Quoted} from '@acme/ds'; import { Menu as Unrelated } from 'legacy-ui'; const Dot=Unrelated['Group.Heading'];",
      ['Quoted', 'Dot'],
      [undefined, undefined],
    );
  });
  it('blocks a computed property that contains a dot rather than combining it with segments', () => {
    check("import {Menu} from '@acme/ds'; const Dot=Menu['Group.Heading'];", ['Dot'], [undefined]);
  });
  it.each([
    'Menu.Item=Local;',
    'const Alias=Menu; Alias.Item=Local;',
    'const Group=Menu.Group; Group.Heading=Local;',
    'Object.assign(Menu,{Item:Local});',
    'Reflect.set(Menu,"Item",Local);',
    'delete Menu.Item;',
    'const key="Item"; Menu[key]=Local;',
    'unknown(Menu);',
    'const item=Menu.Item; unknown(item);',
    'const Registry={Menu}; Registry.Menu.Item=Local;',
    'const Holder=()=>null; const el=<Holder menu={Menu}/>; el.props.menu.Item=Local;',
    'let Alias=Menu; Alias.Item=Local;',
  ])('refuses uncertain compound credit after %s', (operation) => {
    check(
      "import {Menu} from '@acme/ds'; " + operation,
      ['Menu', 'Menu.Item', 'Menu.Group.Heading'],
      ['Menu', undefined, undefined],
    );
  });
  it.each([
    "import styled from 'styled-components'; const Wrapped=styled(Menu.Item)`color:red;`;",
    "import {styled as make} from 'styled-components'; const Wrapped=make(Menu.Item)`color:red;`;",
    "import styled from 'styled-components'; const Leaf=Menu.Item; const Wrapped=styled(Leaf)`color:red;`;",
    "import styled from 'styled-components'; const Wrapped=styled(Menu['Item'])`color:red;`;",
  ])(
    'preserves exact member credit when a local styled wrapper is only used as a JSX tag (%s)',
    (setup) => {
      check(
        "import {Menu} from '@acme/ds'; " + setup,
        ['Menu', 'Menu.Item', 'Menu.Group.Heading', 'Wrapped'],
        ['Menu', 'MenuItem', 'GroupHeading', undefined],
      );
    },
  );
  it('does not invalidate member credit across files for a confined styled wrapper', () => {
    check(
      "import {Menu} from '@acme/ds';",
      ['Menu.Item', 'Menu.Group.Heading'],
      ['MenuItem', 'GroupHeading'],
      {
        'styles.tsx':
          "import {Menu as Controls} from '@acme/ds'; import styled from 'styled-components'; const Wrapped=styled(Controls.Item)`color: red;`; export const Page=()=> <Wrapped/>;",
      },
    );
  });
  it.each([
    "import styled from 'styled-components'; const Wrapped=styled(Menu)`color:red;`;",
    "import styled from 'styled-components'; const Wrapped=styled(Menu.Group)`color:red;`;",
    "import styled from '@emotion/styled'; const Wrapped=styled(Menu.Item)`color:red;`;",
    "import styled from 'unrelated'; const Wrapped=styled(Menu.Item)`color:red;`;",
    "import styled from 'styled-components'; const Wrapped=styled(Menu.Item).attrs({})`color:red;`;",
    "import styled from 'styled-components'; const Wrapped=styled(Menu.Item);",
    "import styled from 'styled-components'; export const Wrapped=styled(Menu.Item)`color:red;`;",
    "import styled from 'styled-components'; const Wrapped=styled(Menu.Item)`color:red;`; export {Wrapped};",
    "import styled from 'styled-components'; const Wrapped=styled(Menu.Item)`color:red;`; unknown(Wrapped);",
    "import styled from 'styled-components'; const Wrapped=styled(Menu.Item)`color:red;`; const escape=<Local component={Wrapped}/>;",
    "import styled from 'styled-components'; const Wrapped=styled(Menu.Item)`color:red;`; const target=Wrapped.target;",
    "import styled from 'styled-components'; const Wrapped=styled(Menu.Item)`color:red;`; Menu.Item=Local;",
    "import styled from 'styled-components'; const Wrapped=styled(Menu.Item)`color:${unknown(Menu)};`;",
  ])(
    'still withholds compound credit for unverified or escaping styled constructions (%s)',
    (setup) => {
      check(
        "import {Menu} from '@acme/ds'; " + setup,
        ['Menu', 'Menu.Item', 'Menu.Group.Heading', 'Wrapped'],
        ['Menu', undefined, undefined, undefined],
      );
    },
  );
  it('does not trust a styled import redirected to local source', () => {
    check(
      "import {Menu} from '@acme/ds'; import styled from 'styled-components'; const Wrapped=styled(Menu.Item)`color:red;`;",
      ['Menu.Item', 'Menu.Group.Heading', 'Wrapped'],
      [undefined, undefined, undefined],
      {
        'tsconfig.json': JSON.stringify({
          compilerOptions: { paths: { 'styled-components': ['./local-styled.ts'] } },
        }),
        'local-styled.ts': 'export default function styled(target) { return () => target; }',
      },
    );
  });
  it('still treats a mapped intermediate member as a potentially exposed receiver', () => {
    const input = {
      ...manifest,
      components: [
        ...manifest.components,
        { name: 'ItemIcon', export: 'Menu.Item.Icon', package: '@acme/ds', replaces: [] },
      ],
    };
    check(
      "import {Menu} from '@acme/ds'; import styled from 'styled-components'; const Wrapped=styled(Menu.Item)`color:red;`;",
      ['Menu.Item', 'Menu.Item.Icon', 'Wrapped'],
      [undefined, undefined, undefined],
      {},
      input,
    );
  });
  it.each([
    "import {Menu as M} from '@acme/ds'; M.Item=()=>null;",
    "import * as Kit from '@acme/ds'; Kit.Menu.Item=()=>null;",
    "import {Alias} from './bridge'; Alias.Item=()=>null;",
    "import * as Bridge from './bridge'; unknown(Bridge);",
    "import * as Kit from '@acme/ds'; unknown(Kit);",
  ])('blocks same-root mutations and escapes in another eligible file (%s)', (mutation) => {
    check(
      "import {Menu} from '@acme/ds';",
      ['Menu', 'Menu.Item', 'Menu.Group.Heading'],
      ['Menu', undefined, undefined],
      { 'mutation.ts': mutation, 'bridge.ts': "export {Menu as Alias} from '@acme/ds';" },
    );
  });
  it('keeps separate package and shadowed receivers separate', () => {
    check(
      "import {Menu} from '@acme/ds'; import {Menu as Wrong} from '@other/ui'; Wrong.Item=Local; function mutate(Menu:any){Menu.Item=Local;} const LocalMenu={Item:Local};",
      ['Menu.Item', 'Wrong.Item', 'LocalMenu.Item'],
      ['MenuItem', undefined, undefined],
    );
  });
  it('does not treat a registry retained through a JSX prop as safe compound identity', () => {
    check(
      "import {Menu} from '@acme/ds'; const Hub={Menu}; const Host=()=>null; const el=<Host ui={Hub}/>; const retained=el.props.ui; retained.Menu.Item=Local;",
      ['Menu', 'Menu.Item'],
      ['Menu', undefined],
    );
  });
  it('does not confuse executable class inheritance with erased type syntax', () => {
    check(
      "import {Menu} from '@acme/ds'; class Derived extends Menu {} Object.getPrototypeOf(Derived).Item=Local;",
      ['Menu', 'Menu.Item'],
      ['Menu', undefined],
    );
  });
  it('refuses an unknown competing external star while keeping an explicit local barrel', () => {
    check(
      "import {Menu as Ambiguous} from './ambiguous'; import {Menu as Known} from './known';",
      ['Ambiguous.Item', 'Known.Item'],
      [undefined, 'MenuItem'],
      {
        'ambiguous.ts': "export * from '@acme/ds'; export * from 'unknown-external';",
        'known.ts': "export * from '@acme/ds'; export * from './empty';",
        'empty.ts': 'export const Other=()=>null;',
      },
    );
  });
  it('keeps the potential escape through an unresolved external star conservative', () => {
    check("import {Menu} from '@acme/ds';", ['Menu', 'Menu.Item'], ['Menu', undefined], {
      'ambiguous.ts': "export * from '@acme/ds'; export * from 'unknown-external';",
      'mutation.ts': "import {Menu} from './ambiguous'; Menu.Item=()=>null;",
    });
  });
  it('invalidates the known member group through an explicitly mapped default subpath', () => {
    check(
      "import {Menu} from '@acme/ds'; import M from '@acme/ds/Menu'; M.Item=Local;",
      ['Menu', 'Menu.Item', 'Menu.Group.Heading', 'M.Item'],
      ['Menu', undefined, undefined, undefined],
    );
  });
  it('identifies withheld explicit compound mappings without credit or a misleading replacement label', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsconsume-compound-diagnostics-'));
    try {
      writeFileSync(
        join(root, 'View.tsx'),
        'import {Menu, Button} from \'@acme/ds\'; Menu.Item=Button; const view=<><Menu/><Menu.Item/><button data-menu-item="yes"/></>;',
      );
      const result = scanWithScope(root, manifest);
      expect(result.report.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 1 });
      const advice = result.report.findings[0]?.suggestion;
      expect(advice).toContain('the mapped component (reported as MenuItem)');
      expect(advice).toContain('Check the import from @acme/ds.');
      expect(advice).not.toContain('the Menu.Item member from @acme/ds');
      expect(result.scope.skipPackageHint).toEqual([0]);
      const rootOnly = structuredClone(manifest);
      const menuItem = rootOnly.components.find((item) => item.name === 'MenuItem')!;
      delete menuItem.subpaths;
      delete menuItem.namedSubpaths;
      const control = scanWithScope(root, rootOnly);
      expect(control.report.totals).toEqual(result.report.totals);
      expect(control.report.findings[0]?.suggestion).toContain(
        'the Menu.Item member from @acme/ds',
      );
      expect(control.scope.skipPackageHint).toBeUndefined();
      const text = renderInventory(inspect(root, manifest), 100);
      expect(text).toContain('Mapped compound paths withheld  ·  1 site');
      expect(text).toContain('MenuItem');
      expect(text).toContain('View.tsx:1');
      const note =
        '1 mapped compound JSX site was excluded because its root may be changed or passed to other code.';
      expect(renderTerminal(result.report, 0, result.scope)).toContain(note);
      expect(renderReview(result.report, result.scope)).toContain(note);
      expect(JSON.stringify(result.report)).not.toContain(note);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('shows deduplicated cross-file root-reference examples only for affected withheld mappings', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsconsume-compound-reference-'));
    try {
      mkdirSync(join(root, 'src'));
      writeFileSync(
        join(root, 'View.tsx'),
        "import {Menu, Button} from '@acme/ds'; import D from '@acme/ds'; const view=<><Menu/><Menu.Item/><Menu.Group.Heading/><D.Part/><Button/><button/></>;",
      );
      const metadata = 'const note=<div className={M.classes.panel}/>;';
      writeFileSync(
        join(root, 'src', 'refs.tsx'),
        [
          "import M from '@acme/ds/Menu';",
          'M.Item=()=>null;',
          metadata,
          'unknown(M);',
          'const privateMarker="PRIVATE-COMPOUND-CODE";',
        ].join('\n'),
      );
      writeFileSync(
        join(root, 'unrelated.ts'),
        "import {Menu as M} from '@other/ui'; M.Item=()=>null;",
      );
      writeFileSync(
        join(root, 'src', 'other-route.ts'),
        "import {Menu} from '@acme/ds';\nunknown(Menu);",
      );
      const result = scanWithScope(root, manifest, 1, root, true);
      expect(result.report.totals).toMatchObject({ dsInstances: 3, rawEquivalents: 1 });
      expect(result.inventory?.sites.map((site) => site.component)).toEqual([
        'Menu',
        'DefaultPart',
        'Button',
        'Button',
      ]);
      const inspected = inspect(root, manifest);
      const texts = [
        renderInventory(inspected, 20),
        renderTerminal(result.report, 0, result.scope),
        renderReview(result.report, result.scope),
      ];
      const refs = [
        'src/other-route.ts:2:9 (GroupHeading, MenuItem)',
        'src/refs.tsx:2:1 (GroupHeading, MenuItem)',
        'src/refs.tsx:3:' + (metadata.indexOf('M.classes') + 1) + ' (GroupHeading, MenuItem)',
        'src/refs.tsx:4:9 (GroupHeading, MenuItem)',
      ];
      for (const text of texts) {
        expect.soft(text).toContain('Possible compound root references (examples)');
        for (const ref of refs) expect.soft(text.split(ref)).toHaveLength(2);
        expect.soft(text).not.toContain('unrelated.ts:1:');
        expect.soft(text).not.toContain('PRIVATE-COMPOUND-CODE');
        expect.soft(text).not.toContain(root);
      }
      expect(renderInventory(inspected, 0)).not.toContain('src/refs.tsx:2:1');
      expect(JSON.stringify(result.report)).not.toContain('src/refs.tsx');
      expect(JSON.stringify(result.inventory)).not.toContain('src/refs.tsx');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('bounds possible root references and never invents a cause for a competing binding', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsconsume-compound-reference-limit-'));
    try {
      writeFileSync(
        join(root, 'View.tsx'),
        "import {Menu as Ambiguous} from './ambiguous'; import {Menu} from '@acme/ds'; import D from '@acme/ds'; const view=<><Ambiguous.Item/><Menu.Item/><D.Part/></>;",
      );
      writeFileSync(
        join(root, 'ambiguous.ts'),
        "export * from '@acme/ds'; export * from 'unknown-external';",
      );
      writeFileSync(
        join(root, 'causes.ts'),
        ["import {Menu} from '@acme/ds';", ...Array(7).fill('unknown(Menu);')].join('\n'),
      );
      writeFileSync(join(root, '.dsconsumeignore'), 'ignored.ts\n');
      writeFileSync(join(root, 'ignored.ts'), "import {Menu} from '@acme/ds'; unknown(Menu);");
      writeFileSync(
        join(root, 'failed.ts'),
        "import {Menu} from '@acme/ds'; unknown(Menu); const =;",
      );
      const result = scanWithScope(root, manifest);
      const inspected = inspect(root, manifest);
      const text = renderInventory(inspected, 100);
      expect(result.report.totals.dsInstances).toBe(1);
      for (const line of [2, 3, 4, 5])
        expect.soft(text).toContain('causes.ts:' + line + ':9 (MenuItem)');
      for (const line of [6, 7, 8]) expect.soft(text).not.toContain('causes.ts:' + line + ':9');
      expect.soft(text).not.toContain('ignored.ts:1:9');
      expect.soft(text).not.toContain('failed.ts:1:9 (MenuItem)');
      expect
        .soft(renderTerminal(result.report, 0, result.scope))
        .toContain('Possible compound root references (examples)');
      writeFileSync(join(root, 'causes.ts'), "import {Menu} from '@acme/ds'; const alias=Menu;");
      const ambiguous = scanWithScope(root, manifest);
      expect(ambiguous.report.totals.dsInstances).toBe(2);
      expect(ambiguous.scope.messages.join(' ')).toContain('binding could not be confirmed');
      expect(ambiguous.scope.messages.join(' ')).not.toContain('Possible compound root references');
      expect(renderInventory(inspect(root, manifest), 20)).not.toContain(
        'Possible compound root references',
      );
      writeFileSync(join(root, 'View.tsx'), "import {Menu} from '@acme/ds'; const view=<Menu/>;");
      writeFileSync(join(root, 'causes.ts'), "import {Menu} from '@acme/ds'; unknown(Menu);");
      const noMember = scanWithScope(root, manifest);
      expect(noMember.report.totals.dsInstances).toBe(1);
      expect(noMember.scope.messages.join(' ')).not.toContain('Possible compound root references');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('bounds scan reference examples while allowing inspection to show more affected locations', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsconsume-compound-reference-display-'));
    try {
      writeFileSync(
        join(root, 'View.tsx'),
        "import {Menu} from '@acme/ds'; import D from '@acme/ds'; const view=<><Menu.Item/><D.Part/></>;",
      );
      writeFileSync(
        join(root, 'causes.ts'),
        [
          "import {Menu} from '@acme/ds'; import D from '@acme/ds';",
          ...Array(4).fill('unknown(Menu);'),
          ...Array(4).fill('unknown(D);'),
        ].join('\n'),
      );
      const result = scanWithScope(root, manifest);
      const inspected = inspect(root, manifest);
      const scan = renderTerminal(result.report, 0, result.scope);
      expect(result.report.totals.dsInstances).toBe(0);
      expect(inspected.compoundReferences).toEqual([
        ...[2, 3, 4, 5].map((line) => 'causes.ts:' + line + ':9 (MenuItem)'),
        ...[6, 7, 8, 9].map((line) => 'causes.ts:' + line + ':9 (DefaultPart)'),
      ]);
      expect(scan).toContain('causes.ts:7:9 (DefaultPart)');
      expect(scan).not.toContain('causes.ts:8:9 (DefaultPart)');
      expect(scan).toContain('Run inspect -m with a larger --limit');
      expect(renderInventory(inspected, 20)).toContain('causes.ts:9:9 (DefaultPart)');
      expect(renderInventory(inspected, 2)).toContain('6 more example locations');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('does not credit a type-only, shadowed or local blocked module as a compound member', () => {
    check(
      "import type {Menu as Type} from '@acme/ds'; import {Menu as LocalMenu} from './local'; import {Menu} from '@acme/ds';",
      ['Menu.Item', 'Type.Item', 'LocalMenu.Item'],
      ['MenuItem', undefined, undefined],
      { 'local.ts': 'export const Menu={Item:()=>null};' },
    );
    check(
      "import {Menu} from '@acme/ds';",
      ['Menu.Item'],
      [undefined],
      {
        'tsconfig.json': '{"compilerOptions":{"paths":{"@acme/ds":["./mock.ts"]}}}',
        'mock.ts': 'export const Menu={Item:()=>null};',
      },
      {
        ...manifest,
        components: manifest.components.map((c) =>
          c.name === 'Button' ? { ...c, package: '@other/ui' } : c,
        ),
      },
      '@other/ui',
    );
  });
});
