import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { readManifest } from '../src/core/manifest.js';
import { inspect } from '../src/inspect.js';
import { scan, scanWithScope } from '../src/scan.js';

const manifest = readManifest('fixtures/acme.json');

function emit(source: string) {
  const result = ts.transpileModule(source, {
    fileName: 'App.tsx',
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.React,
    },
  });
  expect(result.diagnostics).toEqual([]);
  return result.outputText;
}

function check(source: string, ds: number, overrides: number, barrel?: string) {
  const root = mkdtempSync(join(tmpdir(), 'dsconsume-types-'));
  try {
    writeFileSync(join(root, 'App.tsx'), source);
    if (barrel) writeFileSync(join(root, 'barrel.ts'), barrel);
    const inventory = inspect(root, manifest);
    const report = scan(root, manifest);
    const files = barrel ? 2 : 1;
    expect(report.coverage).toMatchObject({ parsedFiles: files, eligibleFiles: files });
    expect(inventory.coverage).toEqual(report.coverage);
    expect
      .soft(inventory.system.map(({ label, count }) => [label, count]))
      .toEqual(ds ? [['Button', ds]] : []);
    expect.soft(report.totals).toMatchObject({
      dsInstances: ds,
      rawEquivalents: 1,
      meaningfulOverrides: overrides,
      adoption: { value: ds / (ds + 1) },
      overrideRate: { value: ds ? (ds - overrides) / ds : null },
    });
    expect(report.findings.map((f) => f.kind)).toEqual(overrides ? ['override', 'raw'] : ['raw']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const imports = "import {Button} from '@acme/ds'; import * as Kit from '@acme/ds';";
function page(setup: string, tag: string, style: string) {
  return imports + setup + ';export const page=<><' + tag + ' style={' + style + '}/><button/></>;';
}

describe('erased TypeScript syntax', () => {
  it.each([
    ['registry', 'const UI={Button}', 'type Name=keyof typeof UI', 'UI.Button', '{padding:12}', 1],
    ['qualified type', 'const UI={Button}', 'type Control=typeof UI.Button', 'UI.Button', '{}', 0],
    ['empty object', 'const style={}', 'type Style=typeof style', 'Button', 'style', 0],
    ['empty array', 'const style:unknown[]=[]', 'type Style=typeof style', 'Button', 'style', 0],
    ['nonempty style', 'const style={padding:12}', 'type Style=typeof style', 'Button', 'style', 1],
  ] as const)('preserves %s through a type query', (_, setup, query, tag, style, expected) => {
    const plain = page(setup, tag, style);
    const typed = page(setup + ';' + query, tag, style);
    expect(emit(typed)).toEqual(emit(plain));
    check(plain, 1, expected);
    check(typed, 1, expected);
  });
  it.each(['Button', 'Kit.Button'])('preserves an instantiation of %s without a call', (ref) => {
    const plain = page('const CTA=(' + ref + ')', 'CTA', '{padding:12}');
    const typed = page('const CTA=' + ref + "<'a'>", 'CTA', '{padding:12}');
    expect(emit(typed)).toEqual(emit(plain));
    check(plain, 1, 1);
    check(typed, 1, 1);
  });
  it.each([
    'const UI={Button}; type Name=keyof typeof UI; UI.Button=()=>null',
    'const UI={Button}; type T=typeof UI; function change(u:T){u.Button=()=>null} change(UI)',
    "const UI={Button}; if(typeof UI.Button==='function') UI.Button=()=>null",
  ])('rejects runtime changes to a registry (%s)', (setup) => {
    check(page(setup, 'UI.Button', '{padding:12}'), 0, 0);
  });
  it.each([
    'const make=<T,>()=>()=>null; const CTA=make<typeof Button>()',
    'const Local=<T,>()=>null; const CTA=Local<typeof Button>',
    "import type {Button as Other} from '@acme/ds'; const CTA=Other<'a'>",
  ])('rejects unrelated, called and type-only targets (%s)', (setup) => {
    check(page(setup, 'CTA', '{padding:12}'), 0, 0);
  });
  it.each(['style.padding=4', 'Object.assign(style,{padding:4})'])(
    'keeps a real style change (%s)',
    (mutation) => {
      check(
        page(
          'const style:Record<string,number>={}; type T=typeof style;' + mutation,
          'Button',
          'style',
        ),
        1,
        1,
      );
    },
  );
});

const objects = imports + 'const UI={Button}; const style:Record<string,number>={};';
const render = 'export const view=<><UI.Button/><Button style={style}/><button/></>;';

describe('type declarations sharing a name with a runtime value', () => {
  const baseline = imports + 'const UI={Button}; const style={};';
  const use =
    'const CTA=(UI as typeof UI).Button; export const view=<><UI.Button/><CTA style={style}/><button/></>;';
  const types = 'type UI=typeof UI; type style=typeof style;';
  it.each([
    'type style=typeof style;',
    'interface style { width?:number }',
    'type style=typeof style; class Empty implements style {}',
  ])('keeps an empty style on a direct component through %s', (statement) => {
    check(page('const style={};' + statement, 'Button', 'style'), 1, 0);
  });
  it.each([
    'class Child extends ((style as any).width=10,class {}) {}',
    'function id<T>(x:T){return x} const target=(((style as any).width=10,id)<string>);',
    'const copy:style=style; Object.assign(copy,{width:10});',
  ])('keeps runtime writes on a direct component through %s', (statement) => {
    check(page('const style={}; type style=typeof style;' + statement, 'Button', 'style'), 1, 1);
  });
  it.each([
    types,
    'interface UI { Button:typeof Button } interface style { width?:number }',
    "import type {Controls as UI, Spacing as style} from './types';",
    types + 'type Names=keyof UI; interface Props { padding:style }',
    types + 'export type {UI,style};',
  ])('preserves an alias and a clean style through %s', (statement) => {
    const source = baseline + statement + use;
    expect(emit(source)).toBe(emit(baseline + use));
    check(source, 2, 0);
  });
  it('ignores merged types used in parameter and implements positions', () => {
    check(baseline + types + 'function takes(x:UI){} class Empty implements style {}' + use, 2, 0);
  });
  it.each([
    ['export {UI,type style};', 0, 0],
    ['export {type UI,style};', 2, 1],
    ['const ref:UI=UI; ref.Button=()=>null;', 0, 0],
    ['class Child extends (UI.Button=()=>null,class {}) {}', 0, 0],
    ['class Child extends ((style as any).width=10,class {}) {}', 2, 1],
    ['function id<T>(x:T){return x} const target=(((style as any).width=10,id)<string>);', 2, 1],
    ['const copy:style=style; Object.assign(copy,{width:10});', 2, 1],
  ] as const)('retains runtime evidence beside matching type names (%s)', (statement, ds, n) => {
    check(baseline + types + statement + use, ds, n);
  });
});

describe('registry and empty style references', () => {
  it.each([
    'export type {UI,style};',
    'export {type UI,type style};',
    'export type {UI as Controls,style as Decoration};',
  ])('ignores an erased export (%s)', (statement) => {
    const source = objects + statement + render;
    expect(emit(source)).toBe(emit(objects + render));
    check(source, 2, 0);
  });

  it.each([
    ['export {UI,type style};', 1, 0],
    ['export {type UI,style};', 2, 1],
    ['export {UI,style};', 1, 1],
    ['export type {UI,style}; UI.Button=()=>null; style.padding=4;', 1, 1],
  ] as const)('retains runtime escapes and writes (%s)', (statement, ds, overrides) => {
    check(objects + statement + render, ds, overrides);
  });

  const element =
    'const Host=(_:any)=>null; const item=<Host controls={UI} decoration={style} other={{Button}}/>;';
  it.each([
    ['item.props.controls.Button=()=>null;', 1, 0],
    ["item['props']['decoration'].padding=12;", 2, 1],
    ['item.props.controls.Button=()=>null; item.props.decoration.padding=12;', 1, 1],
    ['Object.assign(item.props.decoration,{padding:12});', 2, 1],
    ['delete item.props.controls.Button;', 1, 0],
    ['item.props.decoration.padding++;', 2, 1],
    ['++item.props.decoration.padding;', 2, 1],
    ['const selected=item.props.controls; selected.Button=()=>null;', 1, 0],
    ['', 2, 0],
    ['const key=item.key;', 2, 0],
    ['item.props.other.Button=()=>null;', 2, 0],
    ['item.props.controls={Button:()=>null};', 2, 0],
    ['const read=item.props.controls.Button;', 2, 0],
    ['const {Button:read}=item.props.controls; const {padding}=item.props.decoration;', 2, 0],
    ['const read=!!item.props.controls.Button;', 2, 0],
    ['const copy={...item.props.decoration}; copy.padding=12;', 2, 0],
    ['function edit(item:any){item.props.controls.Button=()=>null}', 2, 0],
  ] as const)('checks the selected JSX prop by binding (%s)', (statement, ds, overrides) => {
    check(objects + element + statement + render, ds, overrides);
  });

  it('keeps a style added by a method on an array prop', () => {
    const setup =
      'const style:unknown[]=[]; const Host=(_:any)=>null; const item=<Host values={style}></Host>;' +
      'item.props.values.push({padding:12})';
    check(page(setup, 'Button', 'style'), 1, 1);
  });

  it.each([
    ['{controls:{Button}, decoration:{}}', 2, 0],
    ['{other:{}}', 1, 1],
    ['{controls:{Button}}', 2, 1],
    ['{decoration:{}}', 1, 0],
  ] as const)('checks which references survive a later spread (%s)', (spread, ds, overrides) => {
    const source =
      'const Host=(_:any)=>null; const item=<Host controls={UI} decoration={style} {...' +
      spread +
      '}/>;' +
      'item.props.controls.Button=()=>null; item.props.decoration.padding=12;';
    check(objects + source + render, ds, overrides);
  });
});

describe('grouping and erased syntax in JSX props', () => {
  const host = 'const Host=(_:any)=>null; const Local=()=>null;';
  const registry = objects + host;
  function probe(controls: string, decoration: string, write = '') {
    return (
      registry +
      'const item=<Host controls={' +
      controls +
      '} decoration={' +
      decoration +
      '} other={{Button}}/>;' +
      write +
      'export const view=<><UI.Button/><Button style={' +
      decoration +
      '}/><button/></>;'
    );
  }

  it.each([
    ['type assertion', 'UI as typeof UI', 'style as typeof style'],
    ['satisfies', 'UI satisfies typeof UI', 'style satisfies typeof style'],
    ['non-null assertion', 'UI!', 'style!'],
    ['nested', '(UI as typeof UI)!', '(style satisfies typeof style)!'],
  ])('preserves a direct registry and empty style read with %s', (_, controls, style) => {
    const source = probe(controls, style);
    const plain = probe('UI', 'style');
    expect(emit(source)).toBe(emit(plain));
    check(plain, 2, 0);
    check(source, 2, 0);
  });

  // The emitter can retain redundant parentheses. Check the reads directly.
  it('preserves grouped registry and style values', () => {
    check(probe('(UI)', '(style)'), 2, 0);
  });

  it('preserves the selected member of a grouped receiver', () => {
    const setup = 'const bag={empty:{},full:{padding:8}}';
    const typed = page(setup, 'Button', '((bag)!).empty!');
    expect(emit(typed)).toBe(emit(page(setup, 'Button', '((bag)).empty')));
    check(typed, 1, 0);
  });

  it.each([
    ['bag.empty as typeof bag.empty', 0],
    ['(bag as typeof bag).empty', 0],
    ['(bag as typeof bag).full', 1],
  ] as const)('follows the selected style through %s', (style, expected) => {
    const source = page('const bag={empty:{},full:{padding:8}}', 'Button', style);
    expect(emit(source)).toBe(
      emit(
        page(
          'const bag={empty:{},full:{padding:8}}',
          'Button',
          expected ? 'bag.full' : 'bag.empty',
        ),
      ),
    );
    check(source, 1, expected);
  });

  it.each([
    ['item.props.other.Button=Local;', 2, 0],
    ['item.props.controls.Button=Local;', 1, 0],
    ['item.props.decoration.padding=8;', 2, 1],
    ['const props=item.props; props.controls.Button=Local; props.decoration.padding=8;', 1, 1],
    ['const {decoration}=item.props; Object.assign(decoration,{padding:8});', 2, 1],
    ['const props=item.props; props.other.Button=Local;', 2, 0],
    ['(UI as typeof UI).Button=Local; (style!).padding=8;', 1, 1],
    ['function change(u:any){u.Button=Local} change(UI as typeof UI);', 1, 0],
    ['function change(s:any){s.padding=8} change(style!);', 2, 1],
  ] as const)('checks runtime uses separately from type wrappers (%s)', (write, ds, overrides) => {
    const plain = probe('UI', 'style', write);
    const typed = probe('UI as typeof UI', 'style!', write);
    expect(emit(typed)).toBe(emit(plain));
    check(plain, ds, overrides);
    check(typed, ds, overrides);
  });
});

describe('TypeScript namespaces beside runtime bindings', () => {
  const setup =
    imports + 'const UI={Button};const Btn=Button;const style:Record<string,number>={};';
  const jsx =
    'export const view=<><Button/><Kit.Button/><UI.Button style={style}/><Btn/><button/></>;';
  it.each([
    'namespace Button {export type Props=string}',
    'namespace Btn {export interface Props {}}',
    'namespace UI {export namespace Nested {export interface Props {}}}',
    'namespace style {}',
    'namespace style {export interface Props {}}',
  ])('leaves types out of adoption and overrides for %s', (types) => {
    const source = setup + types + jsx;
    expect(emit(source)).toBe(emit(setup + jsx));
    check(source, 4, 0);
  });

  it.each([
    ['namespace Writes {UI.Button=()=>null}', 3, 0],
    ['namespace Writes {style.padding=8}', 4, 1],
    ['namespace Writes {export namespace Nested {style.padding=8}}', 4, 1],
  ] as const)('keeps live code in merged declarations for %s', (code, ds, overrides) => {
    const source = setup + 'namespace Writes {export type Name=string}' + code + jsx;
    expect(emit(source)).not.toBe(emit(setup + jsx));
    check(source, ds, overrides);
  });

  it.each([
    ["export {Button} from '@acme/ds';", 1],
    ["import {Button as B} from '@acme/ds';export const Button=B;", 1],
    ['export const Button=()=>null;', 0],
  ] as const)('follows only the value through a named re-export (%s)', (value, ds) => {
    const barrel = value + 'export namespace Button {export interface Props {}}';
    expect(emit(barrel)).toBe(emit(value));
    check(
      "import {Button} from './barrel'; export const view=<><Button/><button/></>;",
      ds,
      0,
      barrel,
    );
  });

  it.each([
    ['export namespace Button {export type Props=string}', 1],
    ['export const Button=()=>null;', 0],
    ['export namespace Button {export const value=1}', 0],
  ] as const)('distinguishes type and value exports before a star in JSX (%s)', (decl, ds) => {
    const root = mkdtempSync(join(tmpdir(), 'dsconsume-star-'));
    try {
      writeFileSync(
        join(root, 'View.jsx'),
        "import {Button} from './barrel';export const view=<Button/>;",
      );
      writeFileSync(join(root, 'barrel.ts'), decl + "export * from '@acme/ds';");
      expect.soft(inspect(root, manifest).system).toHaveLength(ds);
      expect(scan(root, manifest).totals.dsInstances).toBe(ds);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('retains an unlisted direct export as a mapping hint only', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsconsume-namespace-'));
    try {
      const source =
        "import {Extra} from '@acme/ds'; namespace Extra {export type Props=string} export const view=<Extra/>;";
      writeFileSync(join(root, 'View.tsx'), source);
      for (const input of [manifest, '@acme/ds']) {
        expect
          .soft(inspect(root, input).outside)
          .toMatchObject([{ label: '@acme/ds · Extra', count: 1 }]);
      }
      const { scope, report } = scanWithScope(root, manifest);
      expect.soft(scope.outsideSystemImports).toBe(1);
      expect(report.totals.dsInstances).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
