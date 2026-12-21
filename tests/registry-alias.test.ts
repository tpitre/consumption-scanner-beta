import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readManifest } from '../src/core/manifest.js';
import { inspect } from '../src/inspect.js';
import { scanWithScope } from '../src/scan.js';

const manifest = readManifest('fixtures/acme.json');
const imports = "import {Button} from '@acme/ds'; const Local = ()=>null;";
function check(setup: string, tags: string[], expected: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'dsconsume-alias-'));
  try {
    const view = tags.map((name) => '<' + name + ' style={{padding:12}}/>').join('\n');
    writeFileSync(join(root, 'ui.ts'), "export {Button as Primary} from '@acme/ds'");
    writeFileSync(
      join(root, 'View.tsx'),
      [imports, setup, 'export const view=<>', view, '<button/></>;'].join('\n'),
    );
    const inventory = inspect(root, manifest);
    const { report, inventory: sites } = scanWithScope(root, manifest, 1, root, true);
    expect(report.coverage).toMatchObject({ parsedFiles: 2, eligibleFiles: 2, failures: [] });
    expect(inventory.coverage).toEqual(report.coverage);
    expect
      .soft(inventory.system.map((r) => [r.label, r.count]))
      .toEqual(expected.length ? [['Button', expected.length]] : []);
    expect.soft(report.totals).toMatchObject({
      dsInstances: expected.length,
      meaningfulOverrides: expected.length,
      rawEquivalents: 1,
      adoption: { value: expected.length / (expected.length + 1) },
    });
    expect.soft(report.findings.map((f) => f.tag)).toEqual([...expected, 'button']);
    expect
      .soft(sites?.sites.map((s) => [s.kind, s.line, s.column]))
      .toEqual([
        ...expected.map((t) => ['ds', 4 + tags.indexOf(t), 1]),
        ['raw', 4 + tags.length, 1],
      ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const registry = 'const UI={Button}; ';
const both = ['UI.Button', 'CTA'];
describe('direct component aliases of a local JSX registry', () => {
  it('preserves the original tag through an unused alias', () => {
    check(registry, ['UI.Button'], ['UI.Button']);
    check(registry + 'const CTA=UI.Button;', ['UI.Button'], ['UI.Button']);
  });
  it.each([
    registry + 'const CTA=UI.Button;',
    registry + 'const CTA=UI["Button"];',
    registry + 'const CTA=UI[`Button`];',
    registry + 'const CTA=UI["Button" as const];',
    registry + 'const CTA=(UI as typeof UI)["Button"];',
    registry + 'const {["Button"]:CTA}=UI;',
    registry + 'const CTA=(UI.Button as typeof Button);',
    registry + 'const {Button:CTA}=UI;',
    'const UI={Button} as const; const CTA=UI.Button;',
    "import * as Group from './ui'; const UI={Button:Group.Primary}; const CTA=UI.Button;",
    "const UI={'Button':Button}; const {'Button':CTA}=UI;",
  ])('credits exact member aliases (%s)', (setup) => check(setup, both, both));
  it.each([
    '(UI).Button',
    '(UI as typeof UI).Button',
    '(UI satisfies typeof UI).Button',
    'UI!.Button',
    '((UI as typeof UI)!)?.Button',
  ])('keeps the original tag and a used or unused alias of %s', (member) => {
    const setup = registry + 'const CTA=' + member + ';';
    check(setup, ['UI.Button'], ['UI.Button']);
    check(setup, both, both);
  });
  it.each(['(Group as typeof Group).Primary', 'Group!["Primary"]'])(
    'resolves a field initialized from %s',
    (field) => {
      check(
        "import * as Group from './ui'; const UI={Button:" + field + '}; const CTA=UI.Button;',
        both,
        both,
      );
    },
  );
  it('keeps a shadowed local selection separate from the outer registry', () => {
    check(
      registry + '{const UI={Button:Local}; (UI).Button=Local;} const CTA=(UI).Button;',
      both,
      both,
    );
  });
  it.each([
    'const UI={Button:Local};',
    'const UI={get Button(){return Button;}};',
    'export const UI={Button};',
    registry + 'const alias=UI; alias.Button=Local;',
    registry + '(UI as typeof UI).Button=Local;',
    registry + 'Object.assign(UI,{Button:Local});',
    registry + 'const nested=(UI).Button.name;',
    registry + 'const key="Button"; const unknown=(UI)[key];',
    registry + 'const Host=()=>null; const item=<Host kit={UI}/>; item.props.kit.Button=Local;',
  ])('still rejects a wrapped read of an uncertain or local member (%s)', (setup) => {
    check(setup + ' const CTA=(UI).Button;', both, []);
  });
  it.each([
    ['tag', '{Button,get Change(){this.Button=Local;return Local}}', '<UI.Change/>', false],
    ['prop', '{Button,get change(){this.Button=Local;return 1}}', '<Host x={UI.change}/>', false],
    [
      'chained prop',
      '{get change(){this.Button=Local;return {x:1}},Button}',
      '<Host x={(UI as typeof UI).change.x}/>',
      false,
    ],
    [
      'literal getter',
      "{get ['change'](){this.Button=Local;return 1},Button}",
      '<Host x={UI.change}/>',
      false,
    ],
    [
      'dynamic getter',
      '{get [key](){this.Button=Local;return 1},Button}',
      '<Host x={UI.change}/>',
      false,
    ],
    [
      'retained getter',
      '{Button,get self(){return this}}',
      '<Host kit={UI.self}/>; el.props.kit.Button=Local',
      false,
    ],
    ['prototype', '{__proto__:Parent,Button}', '<UI.Change/>', false],
    ['quoted prototype', "{'__proto__':Parent,Button}", '<UI.Change/>', false],
    ['own data', '{__proto__:Parent,Button,Change:Local}', '<UI.Change/>', true],
    ['ordinary data key', "{['__proto__']:Parent,Button}", '<Host x={(UI as any).Change}/>', true],
    [
      'unused getter',
      '{Button,get change(){this.Button=Local;return 1},other:1}',
      '<Host x={UI.other}/>',
      true,
    ],
    [
      'unrelated receiver',
      '{Button,get Change(){this.Button=Local;return Local}}',
      '<Parent.Change/>',
      true,
    ],
    ['method reference', '{Button,change(){this.Button=Local}}', '<Host x={UI.change}/>', true],
    [
      'pure getter remains uncertain',
      '{Button,get change(){return 1}}',
      '<Host x={UI.change}/>',
      false,
    ],
  ] as const)('checks JSX registry reads for %s', (_, object, read, count) => {
    const setup =
      "const key='change'; const Host=(_:any)=>null; const Parent={get Change(){(this as any).Button=Local;return Local}}; const UI=" +
      object +
      '; const el=' +
      read +
      ';';
    check(setup, ['UI.Button'], count ? ['UI.Button'] : []);
  });
  it.each([
    ['carrier.props.kit.Change', false],
    ['(carrier.props.kit as any).Change', false],
    ['carrier.props.kit["Change"]', false],
    ['held.Change', false],
    ['rest.kit.Change', false],
    ['carrier.props.other.Change', true],
    ['carrier.props.kit.Other', true],
    ['held.Button', true],
  ] as const)('checks getters through retained props at %s', (read, count) => {
    check(
      [
        'const Host=(_:any)=>null; const UI={Button,get Change(){this.Button=Local;return Local},Other:Local};',
        'const carrier=<Host kit={UI} other={{Change:Local}}/>;',
        'const p=carrier.props; const {kit:held}=p; const {...rest}=p;',
        'const el=<Host action={' + read + '}/>;',
      ].join(' '),
      ['UI.Button'],
      count ? ['UI.Button'] : [],
    );
  });
  it.each([
    ['const {Prime}=carrier.props.kit;', false],
    ['const {Prime:change}=carrier.props.kit;', false],
    ['const {Other}=carrier.props.kit;', true],
    ['const {Prime}=carrier.props.unrelated;', true],
    ['const {Prime}=held;', false],
    ['const {kit:{Prime}}=carrier.props;', false],
    ['const {props:{kit:{Prime}}}=carrier;', false],
    ['const {meta:{kit:{Prime}}={kit:{Prime:Local}}}=carrier;', true],
    ['const {props:{kit:{Prime}}={kit:{Prime:Local}}}=carrier;', false],
    ['const {props:{kit:{Other}}}=carrier;', true],
    ['const {["Prime" as const]:change}=held;', false],
    ['const {["Other"]:Prime}=held;', true],
    ['const key="Other"; const {[key]:change}=held;', false],
    ['const copy={...carrier.props.kit};', false],
    ['const copy={...carrier.props};', true],
    ['const {...copy}=carrier.props.kit;', false],
    ['const {Other,...copy}=held;', false],
    ['const {kit,...copy}=p;', true],
    ['const el=<Host x={1} {...held}/>;', false],
    ['const {}=held;', true],
    ['let Prime:any; ({Prime}=held);', false],
    ['let next:any; ({Prime:next=Local}=p.kit);', false],
    ['let next:any; ({kit:{Prime:next}}=p);', false],
    ['let next:any; ({Other:next}=carrier.props.kit);', true],
    ['let next:any; const saved=({Other:next}=carrier.props.kit); saved.Button=Local;', false],
    ['let backup:any; ({...backup}=held);', false],
    ['({...p.kit}={Button:Local});', true],
    ['Object.assign({},{},held);', false],
    ['Object.values(held);', false],
    ['Object.entries(p.kit);', false],
    ['Object.keys(held);', true],
    ['Object.getOwnPropertyDescriptors(held);', true],
    ['function call(Object:any){Object.values(held)} call({values(){}});', true],
    ['function call(held:any){const {Prime}=held} call({Prime:Local});', true],
  ] as const)('checks implicit getter reads in %s', (code, count) => {
    check(
      [
        'const Host=(_:any)=>null; const UI={Button,Other:Local,get Prime(){this.Button=Local;return Local}};',
        'const carrier=<Host kit={UI} unrelated={{Prime:Local}}/>;',
        'const p=carrier.props; const {kit:held}=p;',
        code,
      ].join(' '),
      ['UI.Button'],
      count ? ['UI.Button'] : [],
    );
  });
  it.each([
    ['const {Prime}=held;', false],
    ['const copy={...held};', true],
    ['const {Button:other,...rest}=held;', true],
    ['Object.entries(held);', true],
  ] as const)('checks implicit inherited getter reads in %s', (code, count) => {
    check(
      [
        'const Host=(_:any)=>null; const parent={get Prime(){(this as any).Button=Local;return Local}};',
        'const UI={__proto__:parent,Button}; const carrier=<Host kit={UI}/>; const {kit:held}=carrier.props;',
        code,
      ].join(' '),
      ['UI.Button'],
      count ? ['UI.Button'] : [],
    );
  });
  it.each([
    ['for (const {Prime} of [carrier.props.kit]) {}', false],
    ['for (const {Prime} of [carrier.props.other]) {}', true],
    ['for (const {Other} of [held]) {}', true],
    ['for (const item of [held]) {}', true],
    ['for (const key in [held]) {}', true],
    ['let Prime:any; for ({Prime} of [held]) {}', false],
    ['let Prime:any; for ({Prime} of [p.other]) {}', true],
    ['for (const {Prime} of [p.other,held]) {}', false],
    ['for (const [{Prime}] of [[held]]) {}', false],
    ['for (const {kit:{Prime}} of [p]) {}', false],
    ['for (const {Prime} of ([held] as const)) {}', false],
    ['const [{Prime}]=[carrier.props.kit];', false],
    ['const [{Other}]=[held];', true],
    ['const [,{Prime}]=[p.other,held];', false],
    ['const [,{Prime}]=[held,p.other];', true],
    ['const [{Prime}]=[p.other,held];', true],
    ['const [...list]=[held];', true],
    ['const [value]=[held];', true],
    ['const [{kit:{Prime}}]=[p];', false],
    ['const [[{Prime}]]=[[held]];', false],
    ['let Prime:any; ([{Prime}]=[held]);', false],
    ['let Prime:any; ([{Prime}]=[p.other]);', true],
    ['let Prime:any; ([{Prime}={Prime:Local}]=[held]);', false],
    ['const [{Prime}]=([held] as const);', false],
    ['const [{...copy}]=[held];', false],
    ['const [{Prime}]=[held,...[p.other]];', false],
    ['JSON.stringify(held);', false],
    ['JSON["stringify"](held);', false],
    ['JSON.stringify(p.kit);', false],
    ['JSON.stringify(p.other);', true],
    ['JSON.stringify(held,["Other"]);', true],
    ['JSON.stringify(held,[]);', true],
    ['JSON.stringify(held,["Prime"]);', false],
    ['JSON.stringify(held,null,2);', false],
    ['function call(JSON:any){JSON.stringify(held)} call({stringify(){}});', true],
    ['JSON.stringify(p.other,null,held);', true],
    ['const x={stringify(a:any){}}; x.stringify(held);', true],
    ['JSON.stringify(held,[]);', false, 'get toJSON(){this.Button=Local;return Local}'],
    [
      'JSON.stringify(held,["Prime"]);',
      false,
      '__proto__:{get Prime(){(this as any).Button=Local;return Local}}',
    ],
    [
      'const [{Prime}]=[held];',
      false,
      '__proto__:{get Prime(){(this as any).Button=Local;return Local}}',
    ],
    ['JSON.stringify(held);', false, 'toJSON(){this.Button=Local;return 1}'],
    ['JSON.stringify(held);', true, 'toString(){this.Button=Local;return 1}'],
    ['JSON.stringify(held);', true, 'Prime:Local'],
    ['const [{Prime}]=[held];', true, 'Prime:Local'],
    ['for (const {Prime} of [held]) {}', true, 'Prime:Local'],
  ] as const)(
    'checks array and serialization reads in %s',
    (code, count, field: string = 'get Prime(){this.Button=Local;return Local}') => {
      check(
        [
          'const Host=(_:any)=>null; const UI={Button,Other:Local,' + field + '};',
          'const carrier=<Host kit={UI} other={{Prime:Local}}/>;',
          'const p=carrier.props; const {kit:held}=p;',
          code,
        ].join(' '),
        ['UI.Button'],
        count ? ['UI.Button'] : [],
      );
    },
  );
  it('keeps unrelated direct reads separate', () => {
    check('const UI={Button, Local}; const CTA=UI.Local;', both, ['UI.Button']);
  });
  it.each([
    'const UI={Button:Local}; const CTA=UI.Button;',
    registry + 'UI.Button=Local; const CTA=UI.Button;',
    registry + 'const CTA=UI.Button; UI.Button=Local;',
    registry + 'const replace=UI; replace.Button=Local; const CTA=UI.Button;',
    registry +
      'const CTA=UI.Button; const Host=(_:any)=>null; const el=<Host arg={UI}/>; el.props.arg.Button=Local;',
    registry + 'export {UI}; const CTA=UI.Button;',
    registry + 'function mutate(x:typeof UI){x.Button=Local} mutate(UI); const CTA=UI.Button;',
    registry + 'const holder={UI}; holder.UI.Button=Local; const CTA=UI.Button;',
    registry + 'const {Button:CTA,...rest}=UI;',
    registry + 'const {Button:CTA=Local}=UI;',
    registry + 'const key="Button"; const CTA=UI[key];',
    registry + 'const CTA=UI["But"+"ton"];',
    registry + 'UI.Button=Local; const CTA=UI["Button"];',
    registry + 'UI["Button"]=Local; const CTA=UI.Button;',
    registry + 'const copy=UI; copy.Button=Local; const CTA=UI["Button"];',
    registry + 'const {["Button"]:CTA=Local}=UI;',
    registry + 'let CTA=UI["Button"];',
    'const UI={get Button(){return Button}}; const CTA=UI["Button"];',
    'const UI={Button:Local}; const CTA=UI["Button"];',
    registry + 'let CTA=UI.Button;',
    'const UI={Button:CTA}; const CTA=UI.Button;',
    'const UI={Button,get self(){return this}}; const alias=UI.self; alias.Button=Local; const CTA=UI.Button;',
    'const UI={Button,get self(){this.Button=Local; return this}}; const {self}=UI; const CTA=UI.Button;',
    'const UI={Button,change(){this.Button=Local}}; UI.change(); const CTA=UI.Button;',
    'const UI={Button,other:{}}; const CTA=UI.Button;',
    'const UI={Button,["other"]:Local}; const CTA=UI.Button;',
    'const UI={...{other:Local},Button}; const CTA=UI.Button;',
    'const UI={Button:Local,Button}; const CTA=UI.Button;',
    'const UI={__proto__:Local,Button}; const CTA=UI.Button;',
  ])('avoids uncertain or changed selections (%s)', (setup) => check(setup, both, []));
  it('keeps a tag visible beside an unused literal lookup', () => {
    check(registry + 'const unused=UI["Button"];', ['UI.Button'], ['UI.Button']);
  });
  it.each([
    ['const {["kit"]: held}=carrier.props; held.Button=Local;', false],
    ['const {["kit" as const]: held}=carrier.props; held.Button=Local;', false],
    ['const {[`props`]: p}=carrier; p.kit.Button=Local;', false],
    ['const {["other"]: other,...rest}=carrier.props; rest.kit.Button=Local;', false],
    ['const {["kit"]: held}=carrier.props; const value=held.Button;', true],
    ['const {["other"]: held}=carrier.props; held.Button=Local;', true],
    [
      'const {["kit"]: held,...rest}=carrier.props; rest.kit={Button:Local}; rest.kit.Button=Local;',
      true,
    ],
  ] as const)('checks writes through literal-key prop aliases (%s)', (write, counted) => {
    check(
      "import * as Kit from '@acme/ds'; const UI={Button:Kit['Button']}; const Host=()=>null; const carrier=<Host kit={UI} other={{Button}}/>; " +
        write,
      ['UI.Button'],
      counted ? ['UI.Button'] : [],
    );
  });
  it('does not give a sibling local tag credit', () => {
    check('const UI={Button, Local}; const CTA=UI["Local"];', both, ['UI.Button']);
  });
  it.each([
    'const CTA=Kit["Button"];',
    'const CTA=Kit[`Button`];',
    'const CTA=Kit[("Button" as const)];',
    'const CTA=Kit?.["Button"];',
    'const {["Button" as const]:CTA}=Kit;',
    "import * as Group from './ui'; const CTA=Group['Primary'];",
    "const UI={Save:Kit['Button']}; const CTA=UI.Save;",
  ])('resolves constant namespace selections through mapped exports (%s)', (setup) => {
    check("import * as Kit from '@acme/ds'; " + setup, ['CTA'], ['CTA']);
  });
  it.each([
    "import * as Kit from '@unrelated/ui'; const CTA=Kit['Button'];",
    "import * as Kit from '@acme/ds/other'; const CTA=Kit['Button'];",
    "import * as Kit from '@acme/ds'; const CTA=Kit['Other'];",
    "import type * as Kit from '@acme/ds'; const CTA=Kit['Button'];",
    "import * as Kit from '@acme/ds'; const CTA=Kit['Button']['Child'];",
    "import * as Kit from '@acme/ds'; const key='Button'; const CTA=Kit[key];",
    "import * as Kit from '@acme/ds'; const key='Button'; const {[key]:CTA}=Kit;",
    "import * as Kit from '@acme/ds'; const CTA=Kit[`But${'ton'}`];",
    "import * as Kit from '@acme/ds'; const {['Button']:CTA=Local}=Kit;",
    "import * as Kit from '@acme/ds'; const CTA=Kit['default'];",
  ])('preserves namespace and selection boundaries (%s)', (setup) => {
    check(setup, ['CTA'], []);
  });
  it.each([
    {
      name: 'retained-object',
      setup: 'const carrier=<Host kit={UI}/>; const props=carrier.props; props.kit.Button=Local;',
      expected: [],
    },
    {
      name: 'retained-destructure',
      setup:
        'const carrier=<Host kit={UI}/>; const {kit:escaped}=carrier.props; escaped.Button=Local;',
      expected: [],
    },
    {
      name: 'retained-child-alias',
      setup: 'const carrier=<Host kit={UI}/>; const twin=carrier; twin.props.kit.Button=Local;',
      expected: [],
    },
    {
      name: 'retained-rest',
      setup:
        'const carrier=<Host kit={UI}/>; const {...copy}=carrier.props; copy.kit.Button=Local;',
      expected: [],
    },
    {
      name: 'retained-wrapper',
      setup:
        'const carrier=<Host kit={(UI as typeof UI)}/>; const props=carrier.props; props.kit.Button=Local;',
      expected: [],
    },
    {
      name: 'retained-control',
      setup: 'const carrier=<Host kit={UI}/>; carrier.props.kit.Button=Local;',
      expected: [],
    },
    {
      name: 'unrelated-control',
      setup:
        'const carrier=<Host kit={{Button}}/>; const props=carrier.props; props.kit.Button=Local;',
      expected: both,
    },
    { name: 'field-read-control', setup: 'const carrier=<Host kit={UI.Button}/>;', expected: both },
  ])('checks whether JSX can retain the whole registry ($name)', ({ setup, expected }) => {
    check(
      registry + 'const Host=(_:any)=>null; ' + setup + ' const CTA=UI.Button;',
      both,
      expected,
    );
  });
  it.each([
    ['accessor read', 'const a=<Host x={styles.change}/>;', 'styles.empty', 1],
    ['unused accessor', 'const a=<Host x={styles.other}/>;', 'styles.empty', 0],
    ['retained write', '[carrier.props.item.padding]=[4];', 'empty', 1],
    ['sibling write', '[carrier.props.other.padding]=[4];', 'empty', 0],
    [
      'implicit getter',
      'const box=<Host item={styles}/>; const {change}=box.props.item;',
      'styles.empty',
      1,
    ],
    [
      'implicit copy',
      'const box=<Host item={styles}/>; const copy={...box.props.item};',
      'styles.empty',
      1,
    ],
    [
      'implicit sibling',
      'const box=<Host item={styles}/>; const {other}=box.props.item;',
      'styles.empty',
      0,
    ],
  ] as const)('checks empty styles for %s', (_, setup, style, overrides) => {
    const root = mkdtempSync(join(tmpdir(), 'dsconsume-empty-'));
    try {
      writeFileSync(
        join(root, 'View.tsx'),
        [
          imports,
          'const Host=(_:any)=>null; const empty={}; const carrier=<Host item={empty} other={{}}/>;',
          'const styles={empty:{},other:1,get change(){Object.assign(this.empty,{padding:4});return 1}};',
          setup,
          'export const view=<Button style={' + style + '}/>;',
        ].join('\n'),
      );
      const { report } = scanWithScope(root, manifest);
      expect(report.totals).toMatchObject({ dsInstances: 1, meaningfulOverrides: overrides });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('keeps the conservative check on a mutated style object', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsconsume-style-alias-'));
    try {
      writeFileSync(
        join(root, 'View.tsx'),
        imports +
          ' const styles={empty:{}}; const chosen=styles.empty; chosen.padding=12; export const v=<Button style={styles.empty}/>;',
      );
      const { report } = scanWithScope(root, manifest);
      expect(report.totals).toMatchObject({ dsInstances: 1, meaningfulOverrides: 1 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
