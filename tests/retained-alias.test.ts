import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readManifest } from '../src/core/manifest.js';
import { inspect } from '../src/inspect.js';
import { scanWithScope } from '../src/scan.js';

const manifest = readManifest('fixtures/acme.json');
const carrier = 'const carrier=<Host kit={UI} other={{ Button }}/>; ';
describe('registry mutations through aliases of retained JSX objects', () => {
  it.each([
    [
      'retained-object',
      'const carrier=<Host kit={UI}/>; const props=carrier.props; props.kit.Button=Local;',
      0,
    ],
    [
      'retained-destructure',
      'const carrier=<Host kit={UI}/>; const {kit:escaped}=carrier.props; escaped.Button=Local;',
      0,
    ],
    [
      'retained-child-alias',
      'const carrier=<Host kit={UI}/>; const twin=carrier; twin.props.kit.Button=Local;',
      0,
    ],
    [
      'retained-rest',
      'const carrier=<Host kit={UI}/>; const {...copy}=carrier.props; copy.kit.Button=Local;',
      0,
    ],
    [
      'retained-wrapper',
      'const carrier=<Host kit={(UI as typeof UI)}/>; const props=carrier.props; props.kit.Button=Local;',
      0,
    ],
    ['retained-control', 'const carrier=<Host kit={UI}/>; carrier.props.kit.Button=Local;', 0],
    [
      'unrelated-control',
      'const carrier=<Host kit={{Button}}/>; const props=carrier.props; props.kit.Button=Local;',
      1,
    ],
    ['field-read-control', 'const carrier=<Host kit={UI.Button}/>;', 1],
    ['direct-ordinary', '', 1],
    ['direct-change', 'UI.Button=Local;', 0],
    ['object destination', carrier + '({f:carrier.props.kit.Button}={f:Local});', 0],
    [
      'nested destination',
      carrier + 'const {kit}=carrier.props; ({f:[kit.Button]}={f:[Local]});',
      0,
    ],
    ['array destination', carrier + '[carrier.props.kit.Button]=[Local];', 0],
    ['rest destination', carrier + 'const p=carrier.props; [...p.kit.Button]=[Local];', 0],
    ['loop destination', carrier + 'for (carrier.props.kit.Button of [Local]) {}', 0],
    ['loop key destination', carrier + 'for (carrier.props.kit.Button in {key:1}) {}', 0],
    [
      'loop nested destination',
      carrier + 'const {kit}=carrier.props; for ({f:kit.Button} of [{f:Local}]) {}',
      0,
    ],
    ['loop source', carrier + 'for (const x of [carrier.props.kit.Button]) {}', 1],
    ['loop sibling', carrier + 'for (carrier.props.other.Button of [Local]) {}', 1],
    ['default read', carrier + 'let f:any; ({f=carrier.props.kit.Button}={} as any);', 1],
    [
      'computed key read',
      carrier + 'let f:any; ({[String(carrier.props.kit.Button)]:f}={} as any);',
      1,
    ],
    ['replacement only', carrier + '[carrier.props.kit]=[{Button:Local}];', 1],
    ['bare-alias-write', carrier + 'const {kit}=carrier.props; kit.Button=Local;', 0],
    ['destructure-props', carrier + 'const {props}=carrier; props.kit.Button=Local;', 0],
    [
      'explicit-props',
      carrier + 'const {props: decoration}=carrier; decoration.kit.Button=Local;',
      0,
    ],
    ['props-spread', carrier + 'const copy={...carrier.props}; copy.kit.Button=Local;', 0],
    ['rest-surviving', carrier + 'const {other, ...copy}=carrier.props; copy.kit.Button=Local;', 0],
    [
      'typed-destructured',
      carrier + 'const {kit: controls}=carrier.props as any; controls.Button=Local;',
      0,
    ],
    [
      'static-string',
      carrier + 'const { "kit": controls }=carrier["props"]; controls.Button=Local;',
      0,
    ],
    [
      'chain',
      carrier +
        'const twin=carrier; const p=twin.props; const {kit:controls}=p; controls.Button=Local;',
      0,
    ],
    [
      'argument',
      carrier + 'const twin=carrier; const p=twin.props; Object.assign(p.kit,{Button:Local});',
      0,
    ],
    [
      'delete',
      carrier + 'const twin=carrier; const p=twin.props; delete p.kit.Button; p.kit.Button=Local;',
      0,
    ],
    [
      'copied-element',
      carrier + 'const twin={...carrier}; const p=twin.props; p.kit.Button=Local;',
      0,
    ],
    [
      'copied-props-reassigned-item',
      carrier + 'const twin=carrier; const p={...twin.props}; const ref=p.kit; ref.Button=Local;',
      0,
    ],
    ['bare-alias-read', carrier + 'const {kit}=carrier.props; const read=kit.Button;', 1],
    ['destructure-props-read', carrier + 'const {props}=carrier; const read=props.kit.Button;', 1],
    [
      'explicit-props-read',
      carrier + 'const {props: decoration}=carrier; const read=decoration.kit.Button;',
      1,
    ],
    [
      'props-spread-replace',
      carrier + 'const copy={...carrier.props}; copy.kit={Button:Local};',
      1,
    ],
    [
      'props-spread-deep-copy',
      carrier + 'const copy={...carrier.props.kit}; copy.Button=Local;',
      1,
    ],
    ['rest-omitted', carrier + 'const {kit,...copy}=carrier.props; copy.other.Button=Local;', 1],
    [
      'rest-omitted-replaced',
      carrier + 'const {kit,...copy}=carrier.props; copy.kit={Button}; copy.kit.Button=Local;',
      1,
    ],
    [
      'typed-destructured-other',
      carrier + 'const {other:controls}=carrier.props as any; controls.Button=Local;',
      1,
    ],
    [
      'static-string-read',
      carrier + 'const { "kit":controls }=carrier["props"]; const read=controls.Button;',
      1,
    ],
    [
      'chain-other',
      carrier +
        'const twin=carrier; const p=twin.props; const {other:controls}=p; controls.Button=Local;',
      1,
    ],
    [
      'argument-other',
      carrier + 'const twin=carrier; const p=twin.props; Object.assign(p.other,{Button:Local});',
      1,
    ],
    [
      'shadowed',
      carrier +
        'const twin=carrier; function f(twin:any){twin.props.kit.Button=Local;} f({props:{kit:{Button}}});',
      1,
    ],
    [
      'copied-element-read',
      carrier + 'const twin={...carrier}; const p=twin.props; const read=p.kit.Button;',
      1,
    ],
    [
      'props-replaced',
      carrier + 'const copy={...carrier.props, kit:{Button}}; copy.kit.Button=Local;',
      1,
    ],
    [
      'direct-props-copy',
      carrier + 'const copy={...carrier.props.kit}; Object.assign(copy,{Button:Local});',
      1,
    ],
    [
      'object-keys',
      'const carrier=<Host kit={UI}/>; const {kit}=carrier.props; Object.keys(kit);',
      1,
    ],
    [
      'object-entries',
      'const carrier=<Host kit={UI}/>; const props=carrier.props; Object.entries(props.kit);',
      1,
    ],
    [
      'object-assign-source',
      'const carrier=<Host kit={UI}/>; const props=carrier.props; Object.assign({}, props.kit);',
      1,
    ],
    [
      'plain-ref',
      'const carrier=<Host kit={UI}/>; const props=carrier.props; const kit=props.kit; const read=kit.Button;',
      1,
    ],
    [
      'pure-bind',
      'const carrier=<Host kit={UI}/>; const props=carrier.props; const {kit}=props; const read=kit.Button;',
      1,
    ],
    [
      'copy-ref',
      'const carrier=<Host kit={UI}/>; const props=carrier.props; const kit={...props.kit}; kit.Button=Local;',
      1,
    ],
    [
      'unrelated-operation',
      'const carrier=<Host kit={UI}/>; const props=carrier.props; const kit=props.kit; const x=Object.keys({kit});',
      1,
    ],
    [
      'unknown-pure-fn',
      'const carrier=<Host kit={UI}/>; function keys(o:any){return Object.keys(o)}; const p=carrier.props; keys(p.kit);',
      1,
    ],
    [
      'aliased-object-write',
      'const carrier=<Host kit={UI}/>; const props=carrier.props; const kit=props.kit; kit.Button=Local;',
      0,
    ],
    [
      'aliased-destructured-write',
      'const carrier=<Host kit={UI}/>; const {kit}=carrier.props; Object.assign(kit,{Button:Local});',
      0,
    ],
    [
      'aliased-delete',
      'const carrier=<Host kit={UI}/>; const props=carrier.props; delete props.kit.Button;',
      0,
    ],
    [
      'aliased-method',
      'const carrier=<Host kit={UI}/>; const props=carrier.props; Object.defineProperty(props.kit,"Button",{value:Local});',
      0,
    ],
    [
      'aliased-explicit-prop-write',
      'const carrier=<Host kit={UI}/>; const props=carrier.props; Reflect.set(props.kit,"Button",Local);',
      0,
    ],
    [
      'shadow-Object',
      'const carrier=<Host kit={UI}/>; const props=carrier.props; const Object={assign(...a:any[]){}}; Object.assign(props.kit,"Button",Local);',
      1,
    ],
    [
      'shadow-Reflect',
      'const carrier=<Host kit={UI}/>; const props=carrier.props; const Reflect={set(...a:any[]){}}; Reflect.set(props.kit,"Button",Local);',
      1,
    ],
    ['cycle', carrier + 'const one=two; const two=one; two.props.kit.Button=Local;', 1],
  ] as const)('checks %s', (_name, setup, count) => {
    const root = mkdtempSync(join(tmpdir(), 'dsconsume-retained-'));
    try {
      writeFileSync(
        join(root, 'View.tsx'),
        [
          "import {Button} from '@acme/ds';",
          'const Local=()=>null; const Host=(_:any)=>null; const UI={Button};',
          setup,
          'export const nodes=[<UI.Button style={{padding:12}}/>,<button/>];',
        ].join('\n'),
      );
      const inv = inspect(root, manifest);
      const { report, inventory } = scanWithScope(root, manifest, 2, root, true);
      expect(inv.coverage).toEqual(report.coverage);
      expect(report.coverage).toMatchObject({ eligibleFiles: 1, parsedFiles: 1, failures: [] });
      expect.soft(inv.system.map((r) => [r.label, r.count])).toEqual(count ? [['Button', 1]] : []);
      expect.soft(report.totals).toMatchObject({
        dsInstances: count,
        meaningfulOverrides: count,
        rawEquivalents: 1,
        adoption: { value: count / 2 },
      });
      expect.soft(inventory?.sites.map((s) => s.kind)).toEqual(count ? ['ds', 'raw'] : ['raw']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
