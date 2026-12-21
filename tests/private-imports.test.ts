import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Manifest } from '../src/core/manifest.js';
import { inspect } from '../src/inspect.js';
import { scanWithScope } from '../src/scan.js';

const system = '@team/ui';
const other = '@shop/replacement';
const forms = system + '/forms';
const consumer = 'src/view.tsx';
const manifest: Manifest = {
  version: '1',
  packages: [system],
  overrideProps: ['style'],
  components: [{ name: 'Button', export: 'Button', namedSubpaths: [forms], replaces: ['button'] }],
};
const fixtureRoots: string[] = [];
const externalFacade = { 'src/forward.mjs': "export {Button} from '@team/ui';" };

type Target = string | null | Target[] | { [condition: string]: Target };
type Fixture = {
  imports?: Record<string, Target>;
  dependencies?: Record<string, string>;
  module?: string;
  tag?: string;
  files?: Record<string, string | object>;
};

afterEach(() => {
  for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function project({ imports, dependencies, module = '#ui', tag = 'Button', files }: Fixture) {
  const root = mkdtempSync(join(tmpdir(), 'dsconsume-private-imports-'));
  fixtureRoots.push(root);
  const binding = tag === 'UI.Button' ? '* as UI' : '{' + tag + '}';
  const sources = {
    'package.json': { name: 'product', type: 'module', imports, dependencies },
    [consumer]: [
      'import ' + binding + " from '" + module + "';",
      'const subject = <' + tag + ' style={{padding: 12}}/>;',
      'const reference = <button/>;',
    ].join('\n'),
    'src/local-button.mjs': 'export const Button = () => null;',
    ...files,
  };
  for (const [file, content] of Object.entries(sources)) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}

function verify(fixture: Fixture, mapped: boolean, wrapper?: string) {
  const root = project(fixture);
  const direct = inspect(root, manifest);
  const { report, inventory } = scanWithScope(root, manifest, 1, root, true);
  const ds = Number(mapped);
  const rawSites = [...(wrapper ? [[wrapper, 2, 'raw']] : []), [consumer, 3, 'raw']];
  const mappedSites = mapped ? [[consumer, 2, 'ds']] : [];
  const overrideFindings = mapped ? [[consumer, 2, 'override', fixture.tag ?? 'Button']] : [];
  const rawFindings = rawSites.map(([file, line]) => [file, line, 'raw', 'button']);
  expect
    .soft(direct.system.map(({ label, count }) => [label, count]))
    .toEqual(mapped ? [['Button', 1]] : []);
  expect
    .soft(direct.raw.map(({ label, count }) => [label, count]))
    .toEqual([['Button', rawSites.length]]);
  expect.soft(direct.coverage).toEqual(report.coverage);
  expect.soft(report.coverage.failures).toEqual([]);
  expect.soft(report.totals).toMatchObject({
    dsInstances: ds,
    rawEquivalents: rawSites.length,
    meaningfulOverrides: ds,
    adoption: { value: ds / (ds + rawSites.length) },
  });
  expect
    .soft(inventory?.sites.map(({ file, line, kind }) => [file, line, kind]))
    .toEqual(wrapper ? rawSites : [...mappedSites, ...rawSites]);
  expect
    .soft(report.findings.map(({ file, line, kind, tag }) => [file, line, kind, tag]))
    .toEqual(wrapper ? rawFindings : [...overrideFindings, ...rawFindings]);
}

describe('package-scoped private imports', () => {
  // Ordinary target and condition semantics verified by generated Node ESM fixtures.
  it.each<{ name: string; fixture: Fixture; mapped: boolean }>([
    { name: 'exact external target', fixture: { imports: { '#ui': system } }, mapped: true },
    { name: 'named external subpath', fixture: { imports: { '#ui': forms } }, mapped: true },
    {
      name: 'namespace selection',
      fixture: { imports: { '#ui': system }, tag: 'UI.Button' },
      mapped: true,
    },
    {
      name: 'consumer barrel re-export',
      fixture: {
        imports: { '#ui': system },
        module: './forward.mjs',
        tag: 'Save',
        files: { 'src/forward.mjs': "export {Button as Save} from '#ui';" },
      },
      mapped: true,
    },
    {
      name: 'import condition selecting the listed package',
      fixture: { imports: { '#ui': { import: system, default: './src/local-button.mjs' } } },
      mapped: true,
    },
    { name: 'ordinary bare package', fixture: { module: system }, mapped: true },
    { name: 'unrelated external target', fixture: { imports: { '#ui': other } }, mapped: false },
    {
      name: 'unrelated local target',
      fixture: { imports: { '#ui': './src/local-button.mjs' } },
      mapped: false,
    },
    {
      name: 'local facade forwarding the listed binding',
      fixture: { imports: { '#ui': './src/forward.mjs' }, files: externalFacade },
      mapped: true,
    },
    {
      name: 'import condition selecting the unrelated local target',
      fixture: { imports: { '#ui': { import: './src/local-button.mjs', default: system } } },
      mapped: false,
    },
  ])('resolves $name', ({ fixture, mapped }) => verify(fixture, mapped));

  it('counts the native opening in the selected local wrapper and no extra native caller', () => {
    const wrapper = 'src/native-supplier.jsx';
    verify(
      {
        imports: { '#ui': { import: './' + wrapper, default: system } },
        files: {
          [wrapper]: 'const identity = (tag) => tag;\nexport const Button = () => <button/>;',
        },
      },
      false,
      wrapper,
    );
  });

  it('reports an unmapped external export under its resolved listed package', () => {
    const root = project({ imports: { '#ui': system }, tag: 'Extra' });
    expect
      .soft(inspect(root, manifest).outside)
      .toEqual([{ label: '@team/ui · Extra', count: 1, example: 'src/view.tsx:2  <Extra>' }]);
    const { report, scope } = scanWithScope(root, manifest);
    expect.soft(scope.outsideSystemImports).toBe(1);
    expect.soft(report.totals).toMatchObject({ dsInstances: 0, rawEquivalents: 1 });
  });

  it.each<{ name: string; fixture: Fixture; mapped: boolean }>([
    {
      name: 'wildcard selecting a listed named subpath',
      fixture: { imports: { '#ui/*': '@team/ui/*' }, module: '#ui/forms' },
      mapped: true,
    },
    {
      name: 'array skips null and selects its next valid target',
      fixture: { imports: { '#ui': [null, system] } },
      mapped: true,
    },
    {
      name: 'a nested private target stays unresolved',
      fixture: { imports: { '#ui': '#base', '#base': system } },
      mapped: false,
    },
    {
      name: 'a private target cycle stays unresolved',
      fixture: { imports: { '#ui': '#base', '#base': '#ui' } },
      mapped: false,
    },
    {
      name: 'null selected condition prevents the later default',
      fixture: { imports: { '#ui': { import: null, default: system } } },
      mapped: false,
    },
    {
      name: 'missing local target prevents a later array target',
      fixture: { imports: { '#ui': ['./src/absent.mjs', system] } },
      mapped: false,
    },
    {
      name: 'active null blocks mapped relative fallback',
      fixture: {
        imports: { '#ui': { import: null, default: './src/forward.mjs' } },
        files: externalFacade,
      },
      mapped: false,
    },
    {
      name: 'missing first array path blocks mapped relative fallback',
      fixture: {
        imports: { '#ui': ['./src/absent.mjs', './src/forward.mjs'] },
        files: externalFacade,
      },
      mapped: false,
    },
    {
      name: 'configured browser condition selects mapped external target',
      fixture: {
        imports: { '#ui': { browser: forms, import: './src/local-button.mjs' } },
        files: { 'tsconfig.json': { compilerOptions: { customConditions: ['browser'] } } },
      },
      mapped: true,
    },
    {
      name: 'exact private key does not expand literal star in external target',
      fixture: { imports: { '#ui': forms + '*' } },
      mapped: false,
    },
    {
      name: 'first matching condition wins even when it is default',
      fixture: { imports: { '#ui': { default: './src/local-button.mjs', import: system } } },
      mapped: false,
    },
    {
      name: 'nearest package selects its own import',
      fixture: {
        imports: { '#ui': other },
        files: { 'src/package.json': { name: 'nested', imports: { '#ui': system } } },
      },
      mapped: true,
    },
    {
      name: 'nearest package never inherits outer private imports',
      fixture: { imports: { '#ui': system }, files: { 'src/package.json': { name: 'nested' } } },
      mapped: false,
    },
    {
      name: 'an actual compiler path to an unrelated local target wins',
      fixture: {
        imports: { '#ui': system },
        files: {
          'tsconfig.json': { compilerOptions: { paths: { '#ui': ['./src/local-button.mjs'] } } },
        },
      },
      mapped: false,
    },
    {
      name: 'an actual compiler path to an eligible facade wins',
      fixture: {
        imports: { '#ui': null },
        files: {
          ...externalFacade,
          'tsconfig.json': { compilerOptions: { paths: { '#ui': ['./src/forward.mjs'] } } },
        },
      },
      mapped: true,
    },
    {
      name: 'an external private target follows the importing package npm alias',
      fixture: {
        imports: { '#ui': '@shop/library-alias/forms' },
        dependencies: { '@shop/library-alias': 'npm:@team/ui@1' },
      },
      mapped: true,
    },
    {
      name: 'an npm alias can take a private target away from its written mapped name',
      fixture: {
        imports: { '#ui': system },
        dependencies: { [system]: 'npm:@shop/replacement@1' },
      },
      mapped: false,
    },
  ])('honors $name', ({ fixture, mapped }) => verify(fixture, mapped));
});
