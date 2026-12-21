import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, it, expect } from 'vitest';
import { runNode, successfulNode } from './cli-process.js';
import { inspect, renderInventory } from '../src/inspect.js';
import { readManifest, manifestSchema } from '../src/core/manifest.js';
import { scanWithScope } from '../src/scan.js';
import { renderTerminal } from '../src/reporters/terminal.js';
import { renderReview } from '../src/reporters/review.js';
import type { Manifest } from '../src/core/manifest.js';

const manifest = readManifest('fixtures/acme.json');
const cli = resolve('dist/cli.js');
const dirs: string[] = [];
function app(files: Record<string, string | object>) {
  const root = mkdtempSync(join(tmpdir(), 'dsconsume-mapping-'));
  dirs.push(root);
  for (const [file, value] of Object.entries(files)) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  }
  return root;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('inspects actual direct uses, separating unlisted exports, natives, barrels and type-only references', () => {
  const cwd = app({
    'barrel.ts': "export {Button as Save} from '@acme/ds';",
    'screen.tsx': [
      "import {Button as Buy, type List, Hidden, Unused} from '@acme/ds';",
      "import * as UI from '@acme/ds'; import Panel from '@acme/ds/Surface';",
      "import {Save} from './barrel';",
      'function local(Buy:any){return <Buy/>}',
      'const view=<><Buy/><UI.Button/><List/><Save/><Hidden/><UI.Modal.Header/><Panel/><button/><div/></>',
    ].join('\n'),
  });
  const direct = inspect(cwd, '@acme/ds');
  expect(direct.outside.map((r) => [r.label, r.count])).toEqual([
    ['@acme/ds · Button', 2],
    ['@acme/ds · Hidden', 1],
    ['@acme/ds · Modal.Header', 1],
    ['@acme/ds/Surface · default', 1],
  ]);
  const mapped = inspect(cwd, { ...manifest, tokens: { source: 'missing.json' } });
  expect(mapped.system).toMatchObject([
    { label: 'Button', count: 3, example: 'screen.tsx:5  <Buy>' },
  ]);
  expect(mapped.raw).toMatchObject([{ label: 'Button', count: 1 }]);
  expect(mapped.unseen).toEqual(['Checkbox']);
  expect(mapped.outside).toHaveLength(3);
  expect(mapped.native).toMatchObject([{ label: 'div', count: 1 }]);
});

it('uses explicit npm aliases only in the owning package, including subpath defaults and barrels', () => {
  const cwd = app({
    'package.json': { dependencies: { legacy: 'npm:@acme/ds@14.2.0' } },
    'src/bridge.ts': "export {Button} from 'legacy';",
    'src/main.tsx':
      "import {Button} from './bridge'; import Buy from 'legacy/Button'; const a=<><Button/><Buy className='cta'/></>",
    'other/package.json': { dependencies: { '@acme/ds': 'npm:another-kit@2.0.0' } },
    'other/main.tsx':
      "import {Button} from '@acme/ds'; import {Button as False} from 'legacy'; const v=<><Button/><False/></>",
    'local/package.json': { dependencies: { legacy: 'npm:@acme/ds@14.2.0' } },
    'local/tsconfig.json': { compilerOptions: { paths: { legacy: ['./shim.ts'] } } },
    'local/shim.ts': 'export const Button=()=>null',
    'local/main.tsx': "import {Button} from 'legacy'; const v=<Button/>",
  });
  const config = {
    ...manifest,
    components: [
      { name: 'Button', export: 'Button', subpaths: ['@acme/ds/Button'], replaces: ['button'] },
    ],
  };
  const { report, scope } = scanWithScope(cwd, config);
  expect(report.totals.dsInstances).toBe(2);
  expect(report.findings).toMatchObject([{ file: 'src/main.tsx', tag: 'Buy' }]);
  expect(scope.messages.join(' ')).toContain('legacy → npm:@acme/ds@14.2.0');
  expect(inspect(cwd, config).system).toMatchObject([{ label: 'Button', count: 2 }]);
});

const rootMetadataAdvice =
  'Package metadata above the scan root is outside this measurement. For a dependency declared higher up, choose an approved product root containing the declaration and narrow source discovery with .dsconsumeignore.';

it('guides a nested product scan to its owning package metadata without crediting unrelated paths', () => {
  const root = app({
    'package.json': { dependencies: { legacy: 'npm:@acme/ds@14.2.0' } },
    '.dsconsumeignore': '/*\n!/src/\n/src/*\n!/src/product/\n',
    'src/product/App.tsx': "import {Button} from 'legacy'; const view=<Button/>",
    'src/other/App.tsx': "import {Button} from 'legacy'; const view=<Button/>",
  });
  const nested = join(root, 'src/product');
  const draft = inspect(nested, '@acme/ds');
  expect(draft.outside).toEqual([]);
  expect.soft(renderInventory(draft, 20)).toContain(rootMetadataAdvice);
  const mapped = inspect(nested, manifest);
  expect(mapped.system).toEqual([]);
  expect.soft(renderInventory(mapped, 20)).toContain(rootMetadataAdvice);
  const narrowScan = scanWithScope(nested, manifest);
  expect(narrowScan.report.totals.dsInstances).toBe(0);
  expect(narrowScan.report.totals.adoption.value).toBeNull();
  expect.soft(narrowScan.scope.messages).toContain(rootMetadataAdvice);

  const recovered = inspect(root, manifest);
  expect(recovered.coverage.eligibleFiles).toBe(1);
  expect(recovered.system).toMatchObject([{ label: 'Button', count: 1 }]);
  expect(renderInventory(recovered, 20)).not.toContain(rootMetadataAdvice);
  const widerScan = scanWithScope(root, manifest);
  expect(widerScan.report.totals.dsInstances).toBe(1);
  expect(widerScan.scope.messages).not.toContain(rootMetadataAdvice);

  const aliasOnly = { ...manifest, packages: ['legacy'] };
  const writtenAlias = inspect(root, aliasOnly);
  expect(writtenAlias.system).toEqual([]);
  expect(renderInventory(writtenAlias, 20)).toContain(
    'The manifest lists an npm alias without its canonical target.',
  );
  expect(renderInventory(writtenAlias, 20)).not.toContain(rootMetadataAdvice);
  expect(scanWithScope(root, aliasOnly).scope.messages).not.toContain(rootMetadataAdvice);
  expect(scanWithScope(nested, aliasOnly).report.totals.dsInstances).toBe(1);
});

it('keeps the root metadata advice out of empty, direct and blocked controls', () => {
  const empty = app({ 'App.ts': 'const x=1;' });
  expect(renderInventory(inspect(empty, '@acme/ds'), 20)).not.toContain(rootMetadataAdvice);
  expect(scanWithScope(empty, manifest).scope.messages).not.toContain(rootMetadataAdvice);
  const direct = app({ 'App.tsx': "import {Button} from '@acme/ds'; const view=<Button/>" });
  expect(renderInventory(inspect(direct, '@acme/ds'), 20)).not.toContain(rootMetadataAdvice);
  expect(scanWithScope(direct, manifest).scope.messages).not.toContain(rootMetadataAdvice);
  const blocked = app({
    'tsconfig.json': { compilerOptions: { paths: { '@acme/ds': ['./local.ts'] } } },
    'local.ts': 'export const Button=()=>null',
    'App.tsx': "import {Button} from '@acme/ds'; const view=<Button/>",
  });
  expect(inspect(blocked, manifest).redirects).toHaveLength(1);
  expect(renderInventory(inspect(blocked, manifest), 20)).not.toContain(rootMetadataAdvice);
  expect(scanWithScope(blocked, manifest).scope.messages).not.toContain(rootMetadataAdvice);
});

it.each([
  ['targets the mapped package', 'npm:@acme/ds@2', 'local', 'Action'],
  ['targets an unrelated package', 'npm:plain-kit@2', '@acme/ds', undefined],
  ['changes the credited owner', 'npm:@other/ui@2', '@acme/ds', 'Other'],
  ['keeps the ordinary workspace', undefined, '@acme/ds', 'Action'],
  ['leaves a local workspace uncredited', undefined, 'local', undefined],
] as const)('handles a workspace name when the importing package %s', (_, alias, origin, owner) => {
  const cwd = app({
    'package.json': { workspaces: ['packages/*'] },
    'packages/ui/package.json': { name: '@old/ui', exports: { './buttons': './buttons.ts' } },
    'packages/ui/buttons.ts':
      origin === 'local' ? 'export const Button = () => null' : "export {Button} from '@acme/ds'",
    'packages/site/package.json': { name: 'site', dependencies: { '@old/ui': alias ?? '*' } },
    'packages/site/lib/bridge.ts': "export {Button as Save} from '@old/ui/buttons'",
    'packages/site/view.tsx': [
      "import {Save} from './lib/bridge'",
      "import * as UI from '@old/ui/buttons'",
      'const v = <><Save style={{width:12}}/><UI.Button/><button/></>',
    ].join('\n'),
  });
  const config = {
    ...manifest,
    packages: ['@acme/ds', '@other/ui'],
    components: ['@acme/ds', '@other/ui'].map((pkg, i) => ({
      name: i ? 'Other' : 'Action',
      package: pkg,
      export: 'Button',
      namedSubpaths: [pkg + '/buttons'],
      replaces: i ? [] : ['button'],
    })),
  };
  const inventory = inspect(cwd, config);
  const { report, inventory: counted } = scanWithScope(cwd, config, 1, cwd, true);
  expect.soft(inventory.system.map((s) => [s.label, s.count])).toEqual(owner ? [[owner, 2]] : []);
  expect.soft(report.totals).toMatchObject({
    dsInstances: owner ? 2 : 0,
    rawEquivalents: 1,
    meaningfulOverrides: owner ? 1 : 0,
  });
  expect(counted?.sites.map((s) => s.component)).toEqual(
    owner ? [owner, owner, 'Action'] : ['Action'],
  );
});

it('keeps package aliases local and respects explicit redirects before a workspace fallback', () => {
  const page = "import { Button } from 'legacy'; const view = <Button style={{width:12}}/>";
  const cwd = app({
    'package.json': { workspaces: ['packages/*'] },
    'packages/legacy/package.json': { name: 'legacy', main: 'index.ts' },
    'packages/legacy/index.ts': "export {Button} from '@acme/ds'",
    'packages/a/package.json': { optionalDependencies: { legacy: 'npm:plain-kit@1' } },
    'packages/a/view.tsx': page,
    'packages/b/package.json': { name: 'ordinary' },
    'packages/b/view.tsx': page,
    'packages/c/package.json': {
      devDependencies: { legacy: 'npm:@acme/ds@1' },
      peerDependencies: { legacy: 'npm:plain-kit@1' },
    },
    'packages/c/view.tsx': page,
    'packages/d/package.json': { dependencies: { legacy: 'npm:plain-kit@2' } },
    'packages/d/tsconfig.json': { compilerOptions: { paths: { legacy: ['./bridge.ts'] } } },
    'packages/d/bridge.ts': "export {Button} from '@acme/ds'",
    'packages/d/view.tsx': page,
    'packages/e/package.json': { dependencies: { legacy: 'npm:@acme/ds@2' } },
    'packages/e/tsconfig.json': { compilerOptions: { baseUrl: './lib' } },
    'packages/e/lib/legacy.ts': 'export const Button = () => null',
    'packages/e/view.tsx': page,
  });
  const inventory = inspect(cwd, manifest);
  const { report } = scanWithScope(cwd, manifest);
  expect.soft(inventory.system).toMatchObject([{ label: 'Button', count: 2 }]);
  expect.soft(inventory.aliases).toContain('legacy → invalid or conflicting targets, excluded');
  expect(report.findings.map((f) => f.file)).toEqual([
    'packages/b/view.tsx',
    'packages/d/view.tsx',
  ]);
});

it('keeps default and named exports independent through npm aliases, namespaces and barrels', () => {
  const cwd = app({
    'package.json': { dependencies: { old: 'npm:@acme/ds@2' } },
    'bridge.ts': "export {Button as Buy} from 'old/forms';",
    'page.tsx': [
      "import Default, {Button as Save, Checkbox, Other} from '@acme/ds/forms';",
      "import * as UI from 'old/forms'; import {Buy} from './bridge';",
      "import {Button as Nested} from '@acme/ds/forms/more';",
      "import {Button as Unrelated} from '@another/ds/forms';",
      'function local(Save:any){ return <Save/> }',
      'const view = <><Default/><Save className="buy"/><Checkbox/><Other/><UI.Button/><Buy/><Nested/><Unrelated/></>',
    ].join('\n'),
  });
  const path = '@acme/ds/forms';
  const defaults = { name: 'Forms', export: 'Forms', subpaths: [path], replaces: [] };
  const initial = { ...manifest, components: [...manifest.components, defaults] };
  expect(scanWithScope(cwd, initial).report.totals.dsInstances).toBe(1);
  const named = manifest.components.map((c) => ({ ...c, namedSubpaths: [path] }));
  expect(scanWithScope(cwd, { ...manifest, components: named }).report.totals.dsInstances).toBe(4);
  const both = manifestSchema.parse({ ...manifest, components: [...named, defaults] });
  const { report } = scanWithScope(cwd, both);
  expect(report.totals).toMatchObject({ dsInstances: 5, lowOnlyOverrides: 1 });
  expect(report.findings).toMatchObject([{ component: 'Button', tag: 'Save' }]);
  expect(inspect(cwd, both).system.map((r) => [r.label, r.count])).toEqual([
    ['Button', 3],
    ['Checkbox', 1],
    ['Forms', 1],
  ]);
  expect(inspect(cwd, both).namedSubpaths).toMatchObject([
    { label: '@acme/ds/forms/more · Button', count: 1 },
  ]);
});

it('surfaces uncounted matching named subpaths independently of the group limit and respects local shadows', () => {
  const cwd = app({
    'package.json': { dependencies: { old: 'npm:@acme/ds@2' } },
    'tsconfig.json': { compilerOptions: { paths: { '@acme/ds/mock': ['./mock.ts'] } } },
    'mock.ts': 'export const Button = () => null;',
    'screen.tsx': [
      "import {Button as Buy, Other, type Checkbox} from '@acme/ds/forms';",
      "import * as Legacy from 'old/forms';",
      "import {Button as Mock} from '@acme/ds/mock';",
      "import {Button as Already} from '@acme/ds/known';",
      "import {Button as Wrong} from '@other/ui/forms';",
      "import {Button as Similar} from '@acme/ds-extra/forms';",
      "import Default from '@acme/ds/forms';",
      'function shadow(Buy:any){ return <Buy/> }',
      'const view=<><Buy/><Legacy.Button/><Other/><Other/><Other/><Mock/><Already/><Wrong/><Similar/><Checkbox/><Default/><Buy.Icon/></>',
    ].join('\n'),
  });
  const component = {
    name: 'Action',
    export: 'Button',
    package: '@acme/ds',
    namedSubpaths: ['@acme/ds/known'],
    replaces: [],
  };
  const config = { ...manifest, packages: ['@acme/ds', '@other/ui'], components: [component] };
  const inventory = inspect(cwd, config);
  expect(inventory.namedSubpaths).toEqual([
    { label: '@acme/ds/forms · Button → Action', count: 2, example: 'screen.tsx:9  <Buy>' },
  ]);
  expect(inventory.system).toMatchObject([{ label: 'Action', count: 1 }]);
  const text = renderInventory(inventory, 1);
  expect(text).toContain('namedSubpaths');
  expect(text).toContain('2  @acme/ds/forms · Button → Action');
  expect(text).toContain('3  @acme/ds/forms · Other');
  expect(renderInventory(inspect(cwd, '@acme/ds'), 1)).not.toContain('namedSubpaths');
  const mapped = {
    ...config,
    components: [
      { ...component, namedSubpaths: ['@acme/ds/known', '@acme/ds/forms', '@acme/ds/mock'] },
    ],
  };
  expect(inspect(cwd, mapped).namedSubpaths).toEqual([]);
  expect(scanWithScope(cwd, mapped).report.totals.dsInstances).toBe(3);
});

it('validates exact named subpaths against the owning package and prevents duplicate export claims', () => {
  const component = { name: 'Action', export: 'Button', package: '@acme/ds', replaces: [] };
  const config = { ...manifest, packages: ['@acme/ds', '@other/ui'] };
  const path = '@acme/ds/forms';
  for (const namedSubpaths of [
    [path, path],
    ['@other/ui/forms'],
    ['@acme/ds-other/forms'],
    ['@acme/ds'],
    [path + '/'],
    [path + '/../a'],
    [path + '/./a'],
    [path + '//a'],
    [path + ' space'],
    [path + '/*'],
  ]) {
    expect(
      manifestSchema.safeParse({ ...config, components: [{ ...component, namedSubpaths }] })
        .success,
    ).toBe(false);
  }
  const duplicateDefault = {
    name: 'Default',
    export: 'default',
    namedSubpaths: [path],
    replaces: [],
  };
  expect(manifestSchema.safeParse({ ...config, components: [duplicateDefault] }).success).toBe(
    false,
  );
  expect(
    manifestSchema.safeParse({
      ...config,
      components: [{ ...component, subpaths: [path] }, duplicateDefault],
    }).success,
  ).toBe(false);
  expect(
    manifestSchema.safeParse({
      ...config,
      components: [
        { ...component, namedSubpaths: [path] },
        {
          ...component,
          name: 'OtherAction',
          package: '@other/ui',
          namedSubpaths: ['@other/ui/forms'],
        },
      ],
    }).success,
  ).toBe(true);
  expect(JSON.stringify(manifestSchema.parse(manifest))).toBe(JSON.stringify(manifest));
});

it('compares npm alias identities across dependency sections independently of ranges', () => {
  const cwd = app({
    'package.json': {
      dependencies: { legacy: 'npm:@acme/ds@1', '@acme/ds': 'npm:other-kit@1' },
      devDependencies: { legacy: 'npm:@acme/ds@^1', '@acme/ds': 'npm:other-kit@^1' },
    },
    'main.tsx':
      "import {Button} from 'legacy'; import {Button as Other} from '@acme/ds'; const view=<><Button className='ok'/><Other className='no'/></>",
    'conflict/package.json': {
      dependencies: { '@acme/ds': 'npm:other-kit@1', legacy: 'npm:@acme/ds@2' },
      peerDependencies: { '@acme/ds': '^1', legacy: 'npm:another-kit@1' },
    },
    'conflict/page.tsx':
      "import {Button} from '@acme/ds';import {Button as Old} from 'legacy';const view=<><Button/><Old/></>",
  });
  const { report, scope } = scanWithScope(cwd, manifest);
  expect(report.totals.dsInstances).toBe(1);
  expect(report.findings).toMatchObject([{ file: 'main.tsx', tag: 'Button' }]);
  expect(scope.messages.join(' ')).toContain('conflicting targets');
  expect(inspect(cwd, '@acme/ds').outside).toMatchObject([
    { label: '@acme/ds · Button', count: 1 },
  ]);
  expect(inspect(cwd, manifest).outside).toEqual([]);
});

it('ignores empty static style values while retaining other direct props and uncertain reads', () => {
  const cwd = app({
    'example.tsx': [
      "import {Button} from '@acme/ds';",
      'const on={style:{padding:4}}, quiet={style:undefined}, disabled=false;',
      'const later={style:null}; change(later);',
      'const v=<><Button {...on} style={quiet.style}/><Button style={undefined}/>',
      '<Button css={disabled} className="row"/><Button style={later.style}/>',
      '<Button style={{padding:4}} {...quiet}/><Button {...on}/></>;',
    ].join('\n'),
  });
  const { report, inventory } = scanWithScope(cwd, manifest, 1, cwd, true);
  expect(report.totals).toMatchObject({
    dsInstances: 6,
    meaningfulOverrides: 2,
    lowOnlyOverrides: 1,
  });
  expect(report.findings.map((f) => f.kind === 'override' && f.overrides)).toEqual([
    [{ prop: 'className', severity: 'low' }],
    [{ prop: 'style', severity: 'medium' }],
    [{ prop: 'style', severity: 'high' }],
  ]);
  expect(inventory?.sites.map((row) => row.findingNumber)).toEqual([null, null, 1, 2, 3, null]);
});

it('does not mistake mutation or shadowing for a guaranteed empty style', () => {
  const cwd = app({
    'example.tsx': [
      "import {Button} from '@acme/ds';",
      'const none={}, quiet={x:{}}, later={}, populated={};',
      "Object.assign(later,{width:10});populated.color='red';",
      'function Nested(none:any){ return <Button style={none}/>; }',
      'const v=<><Button style={none}/><Button sx={quiet.x}/><Button style={later}/><Button style={populated}/></>',
    ].join('\n'),
  });
  const { report } = scanWithScope(cwd, manifest);
  expect(report.totals).toMatchObject({ dsInstances: 5, meaningfulOverrides: 3 });
  expect(report.findings.map((f) => f.snippet)).toEqual([
    '<Button style={none}/>',
    '<Button style={later}/>',
    '<Button style={populated}/>',
  ]);
});

it('folds roles and control types, preserves custom values, and skips uncertain spreads', () => {
  const config = {
    ...manifest,
    components: [
      {
        name: 'Button',
        export: 'Button',
        replaces: ['a[role=button]', 'a[data-kind=cta]', 'input[type=button]'],
      },
    ],
  };
  const cwd = app({
    'example.tsx':
      'const v=<><a role="BuTTon"/><a data-kind="CTA"/><input type="BUTTON" {...{name:"x"}}/><a role="button" {...{role:"tab"}}/><input type="button" {...other}/></>',
  });
  expect(scanWithScope(cwd, config).report.totals.rawEquivalents).toBe(2);
  expect(
    manifestSchema.safeParse({
      ...config,
      components: [
        ...config.components,
        { name: 'Other', export: 'Other', replaces: ['a[role=BUTTON]'] },
      ],
    }).success,
  ).toBe(false);
});

it('shows uncounted export names before scoring, using bindings rather than local names or labels', () => {
  const cwd = app({
    'screen.tsx': [
      "import {Button as Save} from '@acme/ds';",
      "import {Button as Old, Other as Button, Action, type Checkbox} from '@prior/ui';",
      "import * as Kit from '@prior/ui';",
      "import {Button as Here} from './local'; import Default from '@prior/Button';",
      "import {Button as Sub} from '@acme/ds/extra';",
      'function render(Old: any){return <Old/>}',
      'const v=<><Save/><Old/><Kit.Button/><Old/><Button/><Action/><Checkbox/>',
      '<Kit.Button.Icon/><Here/><Sub/><Default/><button/></>',
    ].join('\n'),
    'local.ts': 'export const Button = () => null;',
  });
  const mapping = {
    ...manifest,
    components: manifest.components.map((c) =>
      c.export === 'Button' ? { ...c, name: 'Action' } : c,
    ),
  };
  const before = inspect(cwd, mapping);
  const { scope, report } = scanWithScope(cwd, mapping);
  expect(report.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 1 });
  expect(before.outside).toMatchObject([{ label: '@acme/ds/extra · Button', count: 1 }]);
  expect(scope.otherExports).toEqual([
    { module: '@prior/ui', name: 'Button', count: 3, file: 'screen.tsx', line: 7 },
  ]);
  expect(before.otherExports).toEqual([
    { label: '@prior/ui · Button', count: 3, example: 'screen.tsx:7  <Old>' },
  ]);
  expect(renderInventory(inspect(cwd, '@acme/ds'), 100)).not.toContain('@prior/ui');
});

it('keeps other export groups separate across aliases and drops approved or conflicting imports', () => {
  const cwd = app({
    'package.json': {
      dependencies: { old: 'npm:@prior/ui@2', ok: 'npm:@acme/ds@1', conflict: 'npm:@other/ui@1' },
      devDependencies: { conflict: 'npm:@prior/ui@1' },
    },
    'a.tsx': [
      "import {Button as One} from 'old'; import {Button as Two} from '@prior/ui';",
      "import {Button as Ok} from 'ok'; import {Button as Unknown} from 'conflict';",
      "import {Button as Local} from '@/controls'; import {Checkbox} from '@prior/ui';",
      'const view=<><One/><Two/><Ok/><Unknown/><Local/><Checkbox/></>',
    ].join('\n'),
  });
  const inventory = inspect(cwd, manifest);
  expect(inventory.system).toMatchObject([{ label: 'Button', count: 1 }]);
  expect(inventory.otherExports).toMatchObject([
    { label: '@prior/ui · Button', count: 2 },
    { label: '@/controls · Button', count: 1 },
    { label: '@prior/ui · Checkbox', count: 1 },
  ]);
  const expanded = inspect(cwd, { ...manifest, packages: ['@acme/ds', '@prior/ui'] });
  expect(expanded.otherExports).toMatchObject([{ label: '@/controls · Button', count: 1 }]);
  expect(expanded.system.map((r) => r.count)).toEqual([3, 1]);
});

it('limits name matches without changing their total or adding them to either inventory count', () => {
  const cwd = app({
    'view.tsx': "import {Button as A, Checkbox as B} from 'old'; const view=<><A/><A/><B/></>",
  });
  const inventory = inspect(cwd, manifest);
  const text = renderInventory(inventory, 1);
  expect(text).toContain('Same export names in other modules  ·  3 sites');
  expect(text).toMatch(/2 +old · Button +view.tsx:1  <A>/);
  expect(text).toContain('1 more groups. Increase --limit');
  expect(text).not.toContain('old · Checkbox');
  expect(text).toContain('Uncounted name matches only. Check local aliases and other libraries');
  expect(text).toContain('Resolved system components  ·  0 sites');
  expect(text).toContain('Outside the mapping · direct package imports  ·  0 sites');
  expect(renderInventory(inventory, 0)).not.toContain('view.tsx');
  expect(renderInventory(inventory, 0)).toContain('2 more groups');
  expect(renderInventory(inventory, 2)).toContain('old · Checkbox');
});

it('omits the section without a matching direct export', () => {
  const cwd = app({
    'main.tsx':
      "import {Button} from '@acme/ds'; import {Other as Checkbox} from 'old'; const x=<><Button/><Checkbox/></>",
  });
  expect(renderInventory(inspect(cwd, manifest), 15)).not.toContain('Same export names');
});

it('the inspection command never scores or writes reports', () => {
  const cwd = app({
    'example.tsx': "import {Button as Buy} from '@acme/ds'; const x=<><Buy/><button/></>",
  });
  const run = (args: string[]) => successfulNode([cli, 'inspect', ...args], cwd);
  const output = run(['--package', '@acme/ds']);
  expect(output).toContain('example.tsx:1  <Buy>');
  expect(output).not.toMatch(/adoption|%/i);
  expect(run(['-m', resolve('fixtures/acme.json')])).toContain(
    'No resolved system use for Checkbox',
  );
  expect(readdirSync(cwd)).toEqual(['example.tsx']);
}, 20_000);

it.each([
  ['--package', 'bad name'],
  ['--package', 'ui', '-o', 'out.json'],
  ['--package', 'ui', '-m', 'a.json'],
])(
  'rejects invalid inspection arguments %#',
  (...args) => {
    const cwd = app({ 'example.tsx': 'const x=<button/>' });
    const result = runNode([cli, 'inspect', ...args], cwd);
    expect(result.status).toBe(1);
    expect(readdirSync(cwd)).toEqual(['example.tsx']);
  },
  20_000,
);

it.each([
  ['local', 'export const Button=()=>null', false, 0, 1],
  ['ignored', "export {Button} from '@acme/ds'", true, 0, 1],
  ['parse failure', 'export const Button=(', false, 1, 1],
  ['barrel', "export {Button} from '@acme/ds'", false, 0, 2],
] as const)(
  'separates package hints from a %s redirect',
  (_, content, ignored, failed, counted) => {
    const root = app({
      'package.json': { dependencies: { shortcut: 'npm:@acme/ds@2' } },
      'tsconfig.json': { compilerOptions: { paths: { shortcut: ['./bridge.ts'] } } },
      '.dsconsumeignore': ignored ? 'bridge.ts\n' : '',
      'bridge.ts': content,
      'App.tsx': [
        "import {Button, Extra} from '@acme/ds';",
        "import * as Alias from 'shortcut';",
        'const ui=<><Button/><Extra/><Alias.Button/><Alias.Extra/></>',
      ].join('\n'),
    });
    const draft = inspect(root, '@acme/ds');
    const mapped = inspect(root, manifest);
    const { report, scope } = scanWithScope(root, manifest);
    expect(report.coverage.failures).toHaveLength(failed);
    expect(report.totals.dsInstances).toBe(counted);
    expect(mapped.system[0]?.count).toBe(counted);
    expect(draft.outside.map((r) => r.count)).toEqual([2, 2]);
    expect(mapped.outside).toEqual([
      { label: '@acme/ds · Extra', count: 1, example: 'App.tsx:3  <Extra>' },
    ]);
    expect(scope.outsideSystemImports).toBe(1);
    expect(scope.messages).toContainEqual(expect.stringContaining('local or blocked'));
    const text = renderInventory(mapped, 50);
    expect(text).toContain('Local or blocked package paths  ·  ' + (3 - counted) + ' sites');
    expect(text).toContain('shortcut · Extra');
    expect(text.includes('shortcut · Button')).toBe(counted === 1);
    expect(renderInventory(mapped, 0)).not.toContain('App.tsx:3');
    expect(renderInventory(draft, 50)).not.toContain('Local or blocked package paths');
  },
);

it('explains npm alias grouping for draft and mapped inventories', () => {
  const root = app({
    'package.json': { dependencies: { shortcut: 'npm:@acme/ds@2' } },
    'App.tsx':
      "import {Extra} from '@acme/ds'; import {Extra as Alias} from 'shortcut'; const ui=<><Extra/><Alias/></>",
  });
  for (const mode of [manifest, '@acme/ds']) {
    const result = inspect(root, mode);
    expect(result.outside).toMatchObject([{ label: '@acme/ds · Extra', count: 2 }]);
    expect(renderInventory(result, 2)).toContain('grouped under their declared npm targets');
  }
  expect(scanWithScope(root, manifest).scope.outsideSystemImports).toBe(2);
});

it('leaves unresolved package subpaths in discovery and skips confirmed local overrides', () => {
  const root = app({
    'tsconfig.json': { compilerOptions: { paths: { '@acme/ds/shim': ['./shim.ts'] } } },
    'shim.ts': 'export const Button=()=>null',
    'App.tsx':
      "import {Button as A} from '@acme/ds/forms'; import {Button as B} from '@acme/ds/shim'; const ui=<><A/><B/></>",
  });
  const result = inspect(root, manifest);
  expect(result.namedSubpaths.map((r) => r.label)).toEqual(['@acme/ds/forms · Button']);
  expect(result.outside.map((r) => r.label)).toEqual(['@acme/ds/forms · Button']);
  expect(renderInventory(result, 10)).toContain('@acme/ds/shim · Button');
  expect(scanWithScope(root, manifest).scope.outsideSystemImports).toBe(1);
});

it.each([
  ['ordinary local implementation', 'export const Button=()=>null', false, 'blocked'],
  ['ignored local implementation', 'export const Button=()=>null', true, 'blocked'],
  ['unparseable local implementation', 'export const Button=(', false, 'blocked'],
  ['verified local forwarding barrel', "export {Button} from '@acme/ds'", false, 'resolved'],
  ['no listed-package imports', 'export const Button=()=>null', false, 'empty'],
] as const)(
  'distinguishes a wholly unresolved inventory from %s',
  (_, contents, ignored, expected) => {
    const root = app({
      'tsconfig.json': { compilerOptions: { paths: { '@acme/ds/Button': ['./bridge.ts'] } } },
      '.dsconsumeignore': ignored ? 'bridge.ts\n' : '',
      'bridge.ts': contents,
      'App.tsx':
        expected === 'empty'
          ? 'const view=<div/>'
          : "import {Button} from '@acme/ds/Button'; const view=<Button/>",
    });
    const mapping = {
      ...manifest,
      components: [
        {
          name: 'Button',
          export: 'Button',
          namedSubpaths: ['@acme/ds/Button'],
          replaces: ['button'],
        },
      ],
    };
    const result = inspect(root, mapping);
    const display = renderInventory(result, 50);
    const report = scanWithScope(root, mapping).report;
    expect(report.totals.dsInstances).toBe(expected === 'resolved' ? 1 : 0);
    expect(result.redirects).toHaveLength(expected === 'blocked' ? 1 : 0);
    expect(display.includes('No package uses found.')).toBe(expected === 'empty');
    expect(
      display.includes(
        'No resolved listed-package JSX uses. Review the unresolved paths above before interpreting adoption.',
      ),
    ).toBe(expected === 'blocked');
  },
);

it('shows distinct npm dependency names independently of canonical scoring and direct-name omissions', () => {
  const root = app({
    'package.json': {
      dependencies: { '@acme/ds': 'npm:@acme/ds@1', next: 'npm:@acme/ds@2' },
    },
    'App.tsx': [
      "import {Button} from '@acme/ds'; import {Button as New, Extra} from 'next';",
      "import type {Button as TypeOnly} from 'next'; const Forward=New;",
      'function Local(New:any){return <New/>}',
      'const page=<><Button/><New/><Extra/><Forward/><TypeOnly/><button/></>',
    ].join('\n'),
  });
  const detail =
    'Direct dependency-name JSX uses for @acme/ds in package.json: @acme/ds (npm:@acme/ds@1) · 1; next (npm:@acme/ds@2) · 2.';
  const { report, scope, inventory } = scanWithScope(root, manifest, 1, root, true);
  expect(report.totals).toMatchObject({ dsInstances: 3, rawEquivalents: 1 });
  expect(inventory?.sites).toHaveLength(4);
  expect(renderInventory(inspect(root, manifest), 50)).toContain(detail);
  expect(scope.messages.join(' ')).toContain(detail);
  expect(scope.messages[0]).toContain('Mappings group by canonical package name');
  expect(scope.messages.join(' ')).toContain('Written import names only');

  const aliasOnly = { ...manifest, packages: ['next'] };
  const aliasNotice = 'Listed alias next in package.json declares npm target @acme/ds.';
  const aliasScan = scanWithScope(root, aliasOnly);
  expect(aliasScan.report.totals).toMatchObject({ dsInstances: 0, rawEquivalents: 1 });
  expect(renderInventory(inspect(root, aliasOnly), 50)).toContain(aliasNotice);
  expect(aliasScan.scope.messages.join(' ')).toContain(aliasNotice);
  expect(aliasScan.scope.messages[0]).toContain('alias without its canonical target');
  const discovery = renderInventory(inspect(root, 'next'), 50);
  expect(discovery).toContain(aliasNotice);
  expect(discovery).toContain(detail);
  expect(discovery).not.toMatch(/adoption|%/i);
});

it('recognizes a plain canonical dependency and includes zero written uses of a neighboring declared alias', () => {
  const root = app({
    'package.json': { dependencies: { '@acme/ds': '^1', next: 'npm:@acme/ds@2' } },
    'App.tsx': "import * as Next from 'next'; const page=<Next.Button/>",
  });
  const detail =
    'Direct dependency-name JSX uses for @acme/ds in package.json: @acme/ds (^1) · 0; next (npm:@acme/ds@2) · 1.';
  expect(renderInventory(inspect(root, manifest), 50)).toContain(detail);
  const scan = scanWithScope(root, manifest);
  expect(scan.report.totals.dsInstances).toBe(1);
  expect(scan.scope.messages.join(' ')).toContain(detail);
});

it.each([
  { '@acme/ds': '^1', next: 'npm:@acme/ds@^1' },
  { '@acme/ds': 'npm:@acme/ds@1', next: 'npm:@other/ds@2' },
  { '@acme/ds': 'file:./vendor', next: 'npm:@acme/ds@2' },
])(
  'avoids a different-spec grouping for same specs, other targets or local dependencies (%#)',
  (deps) => {
    const root = app({
      'package.json': { dependencies: deps },
      'App.tsx': "import {Button} from 'next'; const page=<Button/>",
    });
    expect(renderInventory(inspect(root, manifest), 50)).not.toContain(
      'Direct dependency-name JSX uses',
    );
    expect(scanWithScope(root, manifest).scope.messages.join(' ')).not.toContain(
      'Direct dependency-name JSX uses',
    );
  },
);

it('keeps written alias evidence in its owning package and separate from a local path redirect', () => {
  const root = app({
    'package.json': { dependencies: { '@acme/ds': 'npm:@acme/ds@1', next: 'npm:@acme/ds@2' } },
    'tsconfig.json': { compilerOptions: { paths: { next: ['./bridge.ts'] } } },
    'bridge.ts': 'export const Button=()=>null',
    'App.tsx': "import {Button} from 'next'; const page=<Button/>",
    'nested/package.json': { dependencies: { next: 'npm:@acme/ds@3' } },
    'nested/tsconfig.json': { compilerOptions: { paths: {} } },
    'nested/App.tsx': "import {Button} from 'next'; const page=<Button/>",
  });
  const detail =
    'Direct dependency-name JSX uses for @acme/ds in package.json: @acme/ds (npm:@acme/ds@1) · 0; next (npm:@acme/ds@2) · 1.';
  const mapped = inspect(root, manifest);
  expect(mapped.redirects).toHaveLength(1);
  expect(renderInventory(mapped, 50)).toContain(detail);
  const scan = scanWithScope(root, manifest);
  expect(scan.report.totals.dsInstances).toBe(1);
  expect(scan.scope.messages.join(' ')).toContain(detail);
  expect(scan.scope.messages.join(' ')).toContain('Written import names only');
});

it('qualifies a single listed npm alias without asserting runtime identity for a local redirect', () => {
  const root = app({
    'package.json': { dependencies: { next: 'npm:@acme/ds@2' } },
    'tsconfig.json': { compilerOptions: { paths: { next: ['./bridge.ts'] } } },
    'bridge.ts': 'export const Button=()=>null',
    'App.tsx': "import {Button} from 'next'; const view=<Button/>",
  });
  const aliasOnly = { ...manifest, packages: ['next'] };
  const notice = 'Listed alias next in package.json declares npm target @acme/ds.';
  const scan = scanWithScope(root, aliasOnly);
  expect(scan.report.totals.dsInstances).toBe(0);
  expect(scan.scope.messages.join(' ')).toContain(notice);
  expect(renderInventory(inspect(root, aliasOnly), 50)).toContain(notice);
  expect(renderInventory(inspect(root, aliasOnly), 50)).not.toContain(
    'Direct dependency-name JSX uses',
  );
});

it('supports distinct named entry points without implicitly crediting the package root', () => {
  const cwd = app({
    'package.json': { dependencies: { old: 'npm:@acme/ds@2' } },
    'tsconfig.json': { compilerOptions: { paths: { '@acme/ds/blocked': ['./shim.ts'] } } },
    'shim.ts': 'export const Form=()=>null;',
    'barrel.ts': "export {Form as Forwarded} from 'old/new';",
    'view.tsx': [
      "import {Form as Legacy} from '@acme/ds';",
      "import {Form as Modern} from '@acme/ds/new';",
      "import * as UI from 'old/new'; import {Forwarded} from './barrel';",
      "import Default from '@acme/ds/default'; import {Form as WrongDefault} from '@acme/ds/default';",
      "import {Form as Unknown} from '@acme/ds/other'; import {Form as Blocked} from '@acme/ds/blocked';",
      "import {Form as Foreign} from '@other/ui/new'; import {Field as RootField} from '@acme/ds';",
      "import {Field as ModernField} from '@acme/ds/new';",
      'const view=<><Legacy/><Legacy.Field/><Modern/><Modern.Field/><UI.Form/><Forwarded/><Default/><WrongDefault/><Unknown/><Blocked/><Foreign/><RootField/><ModernField/><form/></>',
    ].join('\n'),
  });
  const parsed = manifestSchema.parse({
    ...manifest,
    components: [
      { name: 'LegacyForm', export: 'Form', replaces: [] },
      {
        name: 'NewForm',
        export: 'Form',
        includePackageRoot: false,
        namedSubpaths: ['@acme/ds/new'],
        replaces: ['form'],
      },
      {
        name: 'NewField',
        export: 'Form.Field',
        includePackageRoot: false,
        namedSubpaths: ['@acme/ds/new'],
        replaces: [],
      },
      {
        name: 'DefaultForm',
        export: 'Form',
        includePackageRoot: false,
        subpaths: ['@acme/ds/default'],
        replaces: [],
      },
      {
        name: 'Field',
        export: 'Field',
        includePackageRoot: false,
        namedSubpaths: ['@acme/ds/new'],
        replaces: [],
      },
    ],
  });
  const inventory = inspect(cwd, parsed);
  const { report, inventory: counted } = scanWithScope(cwd, parsed, 1, cwd, true);
  expect.soft(inventory.system.map((r) => [r.label, r.count])).toEqual([
    ['NewForm', 3],
    ['DefaultForm', 1],
    ['Field', 1],
    ['LegacyForm', 1],
    ['NewField', 1],
  ]);
  expect.soft(report.totals).toMatchObject({ dsInstances: 7, rawEquivalents: 1 });
  expect.soft(counted?.sites.map((site) => [site.kind, site.component])).toEqual([
    ['ds', 'LegacyForm'],
    ['ds', 'NewForm'],
    ['ds', 'NewField'],
    ['ds', 'NewForm'],
    ['ds', 'NewForm'],
    ['ds', 'DefaultForm'],
    ['ds', 'Field'],
    ['raw', 'NewForm'],
  ]);
  expect(inventory.namedSubpaths).toEqual([]);
  expect(inventory.redirects.map((r) => r.label)).toContain('@acme/ds/blocked · Form');
});

it('validates subpath-only claims and preserves ordinary package-root defaults', () => {
  const base = { name: 'Action', export: 'Button', replaces: [] };
  const entry = { ...base, includePackageRoot: false, namedSubpaths: ['@acme/ds/new'] };
  const valid = (components: unknown[]) =>
    manifestSchema.safeParse({ ...manifest, components }).success;
  expect.soft(valid([entry])).toBe(true);
  expect.soft(valid([base, { ...entry, name: 'Other' }])).toBe(true);
  expect
    .soft(
      valid([{ ...entry, name: 'Default', namedSubpaths: [], subpaths: ['@acme/ds/new'] }, entry]),
    )
    .toBe(true);
  expect.soft(valid([{ ...base, includePackageRoot: false }])).toBe(false);
  expect.soft(valid([{ ...entry, namedSubpaths: [], subpaths: [] }])).toBe(false);
  expect.soft(valid([{ ...entry, namedSubpaths: ['@other/ui/new'] }])).toBe(false);
  expect.soft(valid([{ ...entry, includePackageRoot: 'false' }])).toBe(false);
  expect.soft(valid([entry, { ...entry, name: 'Other' }])).toBe(false);
  expect.soft(valid([base, { ...base, name: 'Other', includePackageRoot: true }])).toBe(false);
  expect(JSON.stringify(manifestSchema.parse(manifest))).toBe(JSON.stringify(manifest));
});

it('avoids suggesting another label for a withheld exact compound path when names are split', () => {
  const cwd = app({
    'view.tsx': [
      "import {Form as Old} from '@acme/ds'; import {Form as New} from '@acme/ds/new';",
      "import {Form as Future} from '@acme/ds/future';",
      'New.Field=Other;',
      'const view=<><Old.Field/><New.Field/><Future.Field/></>',
    ].join('\n'),
  });
  const parsed = manifestSchema.parse({
    ...manifest,
    components: [
      { name: 'OldField', export: 'Form.Field', replaces: [] },
      {
        name: 'NewField',
        export: 'Form.Field',
        includePackageRoot: false,
        namedSubpaths: ['@acme/ds/new'],
        replaces: [],
      },
    ],
  });
  const result = inspect(cwd, parsed);
  expect.soft(result.system.map((r) => [r.label, r.count])).toEqual([['OldField', 1]]);
  expect
    .soft(result.compoundRefusals.map((r) => r.label))
    .toEqual(['NewField · root may be changed or passed to other code']);
  expect(result.namedSubpaths).toEqual([]);
});

const declarationPrefix = 'No matching in-scope package name or dependency declaration for ';
const declarationAdvice =
  'Check the owning package.json and compiler paths before relying on these counts.';

function declarationWarning(root: string, mapping: Manifest, expected: string | undefined) {
  const { report, scope } = scanWithScope(root, mapping);
  const text = [
    renderInventory(inspect(root, mapping), 100),
    scope.messages[0]!,
    renderTerminal(report, 100, scope),
    renderReview(report, scope),
  ];
  if (expected) {
    for (const output of text) expect.soft(output).toContain(expected);
  } else {
    for (const output of text) expect.soft(output).not.toContain(declarationPrefix);
  }
  return report;
}

it('flags package-shaped local imports with missing project configuration without changing their score', () => {
  const root = app({
    'package.json': { name: 'product', dependencies: { antd: '5.11.0' } },
    'src/view.tsx':
      "import Row from 'periscope/components/Row/Row'; import List from 'periscope/components/List/List'; const view=<><Row/><List/><List.Item/></>",
    'src/periscope/components/Row/Row.tsx': 'export default function Row(){return null;}',
    'src/periscope/components/List/List.tsx':
      'const List=Object.assign(()=>null,{Item:()=>null}); export default List;',
  });
  const mapping = manifestSchema.parse({
    version: 'local-alias-control',
    packages: ['periscope'],
    overrideProps: [],
    components: ['Row', 'List'].map((name) => ({
      name,
      export: 'default',
      includePackageRoot: false,
      subpaths: [`periscope/components/${name}/${name}`],
      replaces: [],
    })),
  });
  const warning = `${declarationPrefix}3 direct listed JSX sites (periscope: 3). ${declarationAdvice}`;
  expect.soft(renderInventory(inspect(root, 'periscope'), 100)).toContain(warning);
  expect(declarationWarning(root, mapping, warning).totals).toMatchObject({
    dsInstances: 2,
    rawEquivalents: 0,
    adoption: { value: 1 },
  });
  writeFileSync(
    join(root, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { paths: { 'periscope/*': ['./src/periscope/*'] } } }),
  );
  expect(declarationWarning(root, mapping, warning).totals).toMatchObject({
    dsInstances: 0,
    adoption: { value: null },
  });
  expect(inspect(root, mapping).redirects.reduce((n, x) => n + x.count, 0)).toBe(3);
  rmSync(join(root, 'tsconfig.json'));
  rmSync(join(root, 'package.json'));
  expect(declarationWarning(root, mapping, warning).totals.dsInstances).toBe(2);
});

const oneDirect = "import {Button} from '@acme/ds'; const view=<Button/>";
const missingDeclaration = `${declarationPrefix}1 direct listed JSX site (@acme/ds: 1). ${declarationAdvice}`;

it.each([
  ['dependencies', { dependencies: { '@acme/ds': '^1.0' } }],
  ['optionalDependencies', { optionalDependencies: { '@acme/ds': '1' } }],
  ['peerDependencies', { peerDependencies: { '@acme/ds': '*' } }],
  ['devDependencies', { devDependencies: { '@acme/ds': 'workspace:*' } }],
  ['local protocol', { dependencies: { '@acme/ds': 'file:../ui' } }],
] as const)('recognizes an in-scope package declaration in %s', (_, metadata) => {
  const root = app({ 'package.json': metadata, 'src/App.tsx': oneDirect });
  expect.soft(renderInventory(inspect(root, '@acme/ds'), 100)).not.toContain(declarationPrefix);
  expect(declarationWarning(root, manifest, undefined).totals.dsInstances).toBe(1);
});

it('keeps the listed library itself outside product discovery', () => {
  const root = app({ 'package.json': { name: '@acme/ds' }, 'src/App.tsx': oneDirect });
  expect(inspect(root, manifest).coverage.eligibleFiles).toBe(0);
  const report = declarationWarning(root, manifest, undefined);
  expect(report.coverage.eligibleFiles).toBe(0);
  expect(report.totals.dsInstances).toBe(0);
});

it('accepts an ancestor declaration inside the measured root and warns when that root is narrowed', () => {
  const root = app({
    'package.json': { dependencies: { '@acme/ds': '1' } },
    'packages/product/package.json': { name: 'product' },
    'packages/product/src/App.tsx': oneDirect,
  });
  expect(declarationWarning(root, manifest, undefined).totals.dsInstances).toBe(1);
  const narrow = join(root, 'packages/product');
  expect(declarationWarning(narrow, manifest, missingDeclaration).totals.dsInstances).toBe(1);
  expect.soft(renderInventory(inspect(narrow, '@acme/ds'), 100)).toContain(missingDeclaration);
});

it('does not treat a sibling package name or an out-of-root metadata symlink as an owning declaration', () => {
  const outside = app({ 'package.json': { dependencies: { '@acme/ds': '1' } } });
  const root = app({
    'app/App.tsx': oneDirect,
    'sibling/package.json': { name: '@acme/ds' },
  });
  symlinkSync(join(outside, 'package.json'), join(root, 'package.json'));
  expect(declarationWarning(root, manifest, missingDeclaration).totals.dsInstances).toBe(1);
});

it('counts written listed JSX imports only, in deterministic package order', () => {
  const root = app({
    'package.json': { dependencies: { '@declared/ui': '1' } },
    'App.tsx': [
      "import {Button as A, Unused, type TypeOnly} from '@acme/ds';",
      "import {Button as Z} from '@z/ui'; import {Button as Good} from '@declared/ui';",
      "import {Button as Other} from '@other/ui';",
      'function shadow(A:any){return <A/>}',
      'const view=<><Z/><Z/><A/><Good/><Other/><TypeOnly/><button/></>',
    ].join('\n'),
  });
  const mapping = manifestSchema.parse({
    ...manifest,
    packages: ['@z/ui', '@acme/ds', '@declared/ui'],
    components: [{ name: 'Button', export: 'Button', replaces: ['button'] }],
  });
  const warning = `${declarationPrefix}3 direct listed JSX sites (@acme/ds: 1, @z/ui: 2). ${declarationAdvice}`;
  expect(declarationWarning(root, mapping, warning).totals).toMatchObject({
    dsInstances: 4,
    rawEquivalents: 1,
  });
  expect
    .soft(renderInventory(inspect(root, '@z/ui'), 100))
    .toContain(`${declarationPrefix}2 direct listed JSX sites (@z/ui: 2). ${declarationAdvice}`);
});

it('keeps verified npm aliases and an indirect barrel outside the missing direct-declaration warning', () => {
  const alias = app({
    'package.json': { dependencies: { old: 'npm:@acme/ds@2' } },
    'App.tsx': "import {Button} from 'old'; const view=<Button/>",
  });
  expect(declarationWarning(alias, manifest, undefined).totals.dsInstances).toBe(1);
  expect.soft(renderInventory(inspect(alias, '@acme/ds'), 100)).not.toContain(declarationPrefix);
  expect.soft(renderInventory(inspect(alias, 'old'), 100)).not.toContain(declarationPrefix);
  const barrel = app({
    'bridge.ts': "export {Button as Save} from '@acme/ds'",
    'App.tsx': "import {Save} from './bridge'; const view=<Save/>",
  });
  expect(declarationWarning(barrel, manifest, undefined).totals.dsInstances).toBe(1);
  const empty = app({ 'App.tsx': "import {Button} from '@acme/ds'; const view=<div/>" });
  expect(declarationWarning(empty, manifest, undefined).totals.dsInstances).toBe(0);
});
