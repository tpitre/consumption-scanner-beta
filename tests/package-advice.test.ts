import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { manifestSchema } from '../src/core/manifest.js';
import { renderTerminal } from '../src/reporters/terminal.js';
import { renderReview } from '../src/reporters/review.js';
import { scanWithScope } from '../src/scan.js';

const team = '@team/ui';
const named = { namedSubpaths: [team + '/actions'], includePackageRoot: false };
const defaults = { subpaths: [team + '/Button'], includePackageRoot: false };
const alias = { payui: 'npm:@team/ui@2' };
const normal = { [team]: '2', ...alias };
const foreign = { [team]: 'npm:@outsider/ui@3' };
const rootHint = 'Check the mapped export from @team/ui.';
const raw = 'const view=<button/>';
const pkg = (dependencies: object, devDependencies?: object) =>
  JSON.stringify({ dependencies, devDependencies });

function show(files: Record<string, string>, mapping: object = {}, packages = [team]) {
  const dir = mkdtempSync(join(tmpdir(), 'package-advice-'));
  try {
    for (const [file, text] of Object.entries(files)) {
      const path = join(dir, file);
      mkdirSync(dirname(path), { recursive: true });
      if (text === 'link:../metadata.json') symlinkSync('../metadata.json', path, 'file');
      else writeFileSync(path, text);
    }
    const manifest = manifestSchema.parse({
      version: '1',
      packages,
      overrideProps: ['style'],
      components: [{ name: 'ModernButton', export: 'Button', replaces: ['button'], ...mapping }],
    });
    const { report, scope } = scanWithScope(dir, manifest, 1, dir);
    const html = renderReview(report, scope);
    const data = JSON.parse(/id="scan">(.+?)<\/script>/.exec(html)![1]!);
    expect(data.items).toEqual(report.findings);
    return { report, output: renderTerminal(report, 20, scope), review: data.scope };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('compiler redirects on a proposed import', () => {
  const save = 'const x=<button type="submit" aria-pressed={false}>Save</button>';
  const preview = 'export const Button = () => <span/>';
  const config = (paths: Record<string, string[]>, baseUrl?: string) =>
    JSON.stringify({ compilerOptions: { paths, baseUrl } });
  const exact = config({ [team]: ['./preview'] });
  it.each([
    ['root', {}, exact],
    ['named', named, config({ '@team/ui/*': ['./missing/*', './preview'] })],
    ['default', defaults, config({ [team + '/Button']: ['./preview.tsx'] })],
    [
      'one of two routes',
      { ...defaults, ...named },
      config({ [team + '/actions']: ['./preview'] }),
    ],
    ['ignored', {}, exact, { '.dsconsumeignore': 'preview.tsx\n' }],
    ['parse failure', {}, exact, { 'preview.tsx': 'export const Button=<' }],
    ['baseUrl', {}, config({}, './src'), { 'src/@team/ui/index.tsx': preview }],
    ['extends', {}, '{"extends":"./shared.json"}', { 'shared.json': exact }],
    [
      'overlapping projects',
      {},
      '{"files":[],"references":[{"path":"./a.json"},{"path":"./b.json"}]}',
      {
        'a.json': '{"files":["View.tsx"]}',
        'b.json': '{"files":["View.tsx"],"compilerOptions":{"paths":{"@team/ui":["./preview"]}}}',
      },
    ],
  ] as const)(
    'checks %s before any import is written',
    (_name, mapping, settings, extra?: Record<string, string>) => {
      const { report, review, output } = show(
        {
          'tsconfig.json': settings,
          'preview.tsx': preview,
          'View.tsx': save,
          ...extra,
        },
        mapping,
      );
      expect(report.totals).toMatchObject({ dsInstances: 0, rawEquivalents: 1 });
      const suggestion = report.findings[0]!.suggestion;
      expect(suggestion).toContain('project paths');
      expect(suggestion).not.toContain(team);
      for (const part of ['ModernButton', 'aria-pressed', 'type', 'disabled', 'focus'])
        expect(suggestion).toContain(part);
      expect(output).toContain(suggestion);
      expect(output).not.toContain(rootHint);
      expect(review.skipPackageHint).toEqual([0]);
    },
  );
  it.each([
    ['unrelated', config({ other: ['./preview'] })],
    ['missing', config({ [team]: ['./absent'] })],
    ['baseUrl miss', config({}, './src')],
    ['exact path beats wildcard', config({ '@team/*': ['./preview'], [team]: ['./absent'] })],
  ])('preserves the specific route for %s', (_label, settings) => {
    const { report, output, review } = show({
      'View.tsx': save,
      'tsconfig.json': settings!,
      'preview.tsx': preview,
    });
    expect(report.findings[0]!.suggestion).toContain('the Button export from @team/ui');
    expect(output).toContain(rootHint);
    expect(review.skipPackageHint).toBeUndefined();
  });
  it('keeps advice per importer, including a sibling governed by another project', () => {
    const { report, review } = show({
      'tsconfig.json': exact,
      'preview.tsx': preview,
      'a.tsx': save,
      'b.tsx': "import {Button} from '@team/ui';const cancel=<Button/>;" + save,
      'c/tsconfig.json': '{}',
      'c/c.tsx': save,
    });
    expect(report.totals).toMatchObject({ dsInstances: 0, rawEquivalents: 3 });
    expect(report.findings.map((f) => f.suggestion.includes(team))).toEqual([false, false, true]);
    expect(review.skipPackageHint).toEqual([0, 1]);
  });
});

function checkCaution(suggestion: string) {
  expect(suggestion).toContain('npm aliases');
  expect(suggestion).toContain('owning package.json');
  expect(suggestion).toContain('installed versions and exports');
  expect(suggestion).toContain('ModernButton');
  expect(suggestion).not.toMatch(/@team|payui|@outsider|<ModernButton>/);
}

describe.each([
  ['root', {}, 'the Button export from @team/ui'],
  ['named only', named, 'the Button export from @team/ui/actions'],
  ['default only', defaults, 'the default export from @team/ui/Button'],
  [
    'both subpaths',
    { ...named, ...defaults },
    'from @team/ui/actions or the default export from @team/ui/Button',
  ],
] as const)('%s', (policy, mapping, description) => {
  it('keeps ordinary suggestions and only offers the package root when allowed', () => {
    const { report, output, review } = show(
      { 'package.json': pkg(normal), 'App.tsx': raw },
      mapping,
    );
    const suggestion = report.findings[0]!.suggestion;
    expect(suggestion).toContain(description);
    expect(suggestion).not.toContain('npm aliases');
    expect(output.includes(rootHint)).toBe(policy === 'root');
    expect(review.skipPackageHint).toEqual(policy === 'root' ? undefined : [0]);
  });
  it.each([
    ['alias only, unused', pkg(alias)],
    ['canonical name redirected', pkg({ ...alias, ...foreign })],
    ['blocked without an alternative', pkg(foreign)],
    ['two aliases', pkg({ ...alias, older: 'npm:@team/ui@1' })],
    ['contradictory canonical', pkg(normal, foreign)],
    ['contradictory alias', pkg(alias, { payui: 'npm:@outsider/ui@1' })],
    ['invalid canonical redirect', pkg({ [team]: 'npm:' })],
  ])('withholds an unverified route (%s)', (_, metadata) => {
    const { report, output, review } = show({ 'package.json': metadata, 'App.tsx': raw }, mapping);
    expect(report.totals).toMatchObject({
      dsInstances: 0,
      rawEquivalents: 1,
      adoption: { value: 0 },
    });
    const suggestion = report.findings[0]!.suggestion;
    checkCaution(suggestion);
    expect(suggestion).toContain('disabled behavior');
    expect(output).toContain(suggestion);
    expect(output).not.toContain(rootHint);
    expect(review.skipPackageHint).toEqual([0]);
  });
});

it('distinguishes owners per finding and preserves mapped, unrelated, override and role controls', () => {
  const { report, output, review } = show({
    'package.json': pkg(normal),
    'App.tsx': raw,
    'cart/package.json': pkg(alias),
    'cart/src/App.tsx':
      "import {Button as Save} from 'payui'; import {Button as Other} from '@else/ui'; const v=<><Save style={{padding:4}}/><Other/><button role=\"switch\"/></>",
    'cart/nested/package.json': pkg({ [team]: '2' }),
    'cart/nested/View.tsx': raw,
  });
  expect(report.totals).toMatchObject({
    dsInstances: 1,
    meaningfulOverrides: 1,
    rawEquivalents: 3,
    adoption: { value: 0.25 },
  });
  const index = report.findings.findIndex((f) => f.file === 'cart/src/App.tsx' && f.kind === 'raw');
  const suggestion = report.findings[index]!.suggestion;
  checkCaution(suggestion);
  expect(suggestion).toContain('keyboard, focus and ARIA');
  expect(output).toContain('Check the Save API');
  expect(output.split(rootHint)).toHaveLength(3);
  expect(review.skipPackageHint).toEqual([index]);
});

it.each([
  pkg({ payui: 'npm:@outsider/ui@2' }),
  pkg({ [team]: 'npm:@team/ui@2' }),
  pkg({}),
  pkg(normal, { [team]: '^2' }),
])('keeps ordinary root suggestions (%s)', (metadata) => {
  const { report, output, review } = show({ 'package.json': metadata, 'App.tsx': raw });
  expect(report.findings[0]!.suggestion).toContain(
    'the Button export from @team/ui (reported as ModernButton)',
  );
  expect(output).toContain(rootHint);
  expect(review.skipPackageHint).toBeUndefined();
});

it('checks only eligible packages and omits pooled fallback advice on uncertainty', () => {
  const files = { 'package.json': pkg({ [team]: '2', other: 'npm:foreign@2' }), 'App.tsx': raw };
  const packages = [team, 'other'];
  expect(show(files, { package: team }, packages).output).toContain(rootHint);
  expect(show(files, named, packages).output).toContain('the Button export from @team/ui/actions');
  const pooled = show(files, { name: 'Button' }, packages);
  expect(pooled.output).toContain('npm aliases');
  expect(pooled.output).not.toContain('Verify the mapped export in');
  expect(pooled.output).not.toContain('Consider <Button>');
});

it('preserves the existing discovery error for malformed regular package.json', () => {
  expect(() => show({ 'package.json': '{', 'App.tsx': raw })).toThrow(SyntaxError);
});

it('does not require valid dependency fields or compiler options to read raw controls', () => {
  const { report } = show({
    'package.json': '{"dependencies":null}',
    'tsconfig.json': '{',
    'App.tsx': raw,
  });
  expect(report.totals.rawEquivalents).toBe(1);
});

it.skipIf(process.platform === 'win32')(
  'does not turn malformed linked metadata into a new raw-only scan failure',
  () => {
    const { report } = show({
      'metadata.json': '{',
      'linked/package.json': 'link:../metadata.json',
      'linked/App.tsx': raw,
    });
    expect(report.totals.rawEquivalents).toBe(1);
  },
);

it('does not infer package root permission from a report without display scope', () => {
  const { report } = show({ 'package.json': pkg(normal), 'App.tsx': raw }, named);
  expect(renderTerminal(report, 20)).not.toContain(rootHint);
});

describe('local dependency replacement advice', () => {
  const save = 'const view=<button type="submit" aria-pressed={false}>Save</button>';
  const local = (name: string, entries: object, protocol = 'file') => ({
    'shop/App.tsx': save,
    'shop/package.json': pkg({ [team]: protocol + ':../vendor' }),
    'vendor/package.json': JSON.stringify({ name, exports: entries }),
  });
  function caution(result: ReturnType<typeof show>, why: string) {
    const { report, output, review } = result;
    expect(report.totals.rawEquivalents).toBe(1);
    const index = report.findings.findIndex((item) => item.kind === 'raw');
    const suggestion = report.findings[index]!.suggestion;
    expect(suggestion).toContain(why);
    expect(suggestion).toContain('package.json');
    expect(suggestion).toContain('aria-pressed');
    expect(suggestion).toContain('disabled');
    expect(suggestion).not.toMatch(/@team|@local|<Button>|<ModernButton>/);
    expect(output).toContain(suggestion);
    expect(output).not.toContain(rootHint);
    expect(output).not.toContain('Verify the mapped export in');
    expect(review.skipPackageHint).toEqual([index]);
  }

  describe.each([
    ['root', {}, '.'],
    ['same label', { name: 'Button' }, '.'],
    ['named', named, './actions'],
    ['default', defaults, './Button'],
  ] as const)('%s', (_kind, mapping, path) => {
    it.each(['file', 'link'])(
      'withholds a foreign %s: package even without an import',
      (protocol) => {
        const result = show(local('@local/old', { [path]: './index.js' }, protocol), mapping);
        caution(result, 'different package');
        expect(result.report.totals.dsInstances).toBe(0);
      },
    );
    it('withholds an explicitly blocked entry', () => {
      caution(show(local(team, { [path]: null }), mapping), 'blocks');
    });
    it('withholds a route with only empty or null target branches', () => {
      const targets = { import: [null, []], default: { browser: null } };
      caution(show(local(team, { [path]: targets }, 'link'), mapping), 'blocks');
    });
    it('keeps a route with a target under a custom condition', () => {
      const targets = { other: './x.js', default: null };
      const result = show(local(team, { [path]: targets }), mapping);
      expect(result.output).toContain(path === '.' ? rootHint : 'from ' + team + path.slice(1));
      expect(result.report.findings[0]!.suggestion).not.toContain('blocks');
    });
    it('withholds an entry omitted from a local export map', () => {
      const other = path === '.' ? './actions' : '.';
      caution(show(local(team, { [other]: './index.js' }, 'link'), mapping), 'blocks');
    });
    it('matches the right entry when the map has a wildcard', () => {
      const files = local(team, { './*': null, './actions': './index.js' });
      if (path === './actions') {
        expect(show(files, mapping).output).toContain('from @team/ui/actions');
      } else {
        caution(show(files, mapping), 'blocks');
      }
    });
    it('keeps a permitted path when a different entry is blocked', () => {
      const result = show(
        local(team, { [path === '.' ? './actions' : '.']: null, [path]: './index.js' }),
        mapping,
      );
      expect(result.output).toContain(path === '.' ? rootHint : 'from ' + team + path.slice(1));
      expect(result.review.skipPackageHint).toEqual(path === '.' ? undefined : [0]);
    });
  });

  it.each([
    ['root', {}, '.'],
    ['named', named, './actions'],
    ['default', defaults, './Button'],
  ] as const)('checks an unwritten %s route across declarations', (_, mapping, path) => {
    const owner = JSON.stringify({
      devDependencies: { [team]: 'file:../vendor' },
      peerDependencies: { [team]: '^1' },
    });
    const sample = (entry: string | null) => ({
      ...local(team, { [path]: entry }),
      'shop/package.json': owner,
    });
    caution(show(sample(null), mapping), 'blocks');
    expect(show(sample('./index.js'), mapping).output).toContain('from ' + team + path.slice(1));
  });

  it('does not present an unsafe menu of mixed subpaths', () => {
    const files = local(team, { './Button': './index.js', './actions': null });
    caution(show(files, { ...named, ...defaults }), 'blocks');
    expect(show(files, defaults).output).toContain('the default export from @team/ui/Button');
  });

  it('checks only the eligible route and the importer’s own declaration', () => {
    const files = {
      ...local('@local/old', {}),
      'package.json': pkg({ [team]: '1' }),
      'App.tsx': save,
    };
    const { report, output, review } = show(files);
    expect(report.totals.rawEquivalents).toBe(2);
    const index = report.findings.findIndex((item) => item.file === 'shop/App.tsx');
    expect(review.skipPackageHint).toEqual([index]);
    expect(output.split(rootHint)).toHaveLength(2);
    expect(report.findings[1 - index]!.suggestion).toContain('from @team/ui');
    expect(report.findings[index]!.suggestion).toContain('different package');
  });

  it('keeps another package independent and flags pooled ambiguity', () => {
    const files = local('@local/old', {});
    const packages = [team, 'other'];
    expect(show(files, { package: 'other' }, packages).output).toContain(
      'the Button export from other',
    );
    caution(show(files, {}, packages), 'different package');
  });

  it('does not overlook a conflicting local declaration in another dependency field', () => {
    const files = {
      ...local('@local/old', {}),
      'shop/package.json': pkg({ [team]: '2' }, { [team]: 'file:../vendor' }),
    };
    caution(show(files), 'different package');
  });

  it.each([
    ['adapter', 1],
    ['vendor', 0],
  ] as const)('checks advice independently of a forwarding facade in %s', (dir, count) => {
    const files = {
      'shop/package.json': pkg({ [team]: 'file:../' + dir }),
      [dir + '/package.json']: JSON.stringify({
        name: '@local/old',
        exports: { '.': './index.js' },
      }),
      [dir + '/index.js']: "export {Button} from 'other'",
      'shop/App.tsx':
        "import { Button as Cancel } from '@team/ui'; const c = <Cancel style={{padding:4}}/>; " +
        save,
    };
    const result = show(files, {}, [team, 'other']);
    expect(result.report.coverage.parsedFiles).toBe(1 + count);
    expect(result.report.totals).toMatchObject({
      dsInstances: count,
      meaningfulOverrides: count,
      adoption: { value: count / (count + 1) },
    });
    caution(result, 'different package');
  });
});

describe('native advice for multiple import paths', () => {
  it.each([
    ['named', { name: 'Button', namedSubpaths: [team + '/components'] }],
    ['default', { name: 'Button', export: 'Buton', subpaths: [team + '/Button'] }],
    ['pooled', { subpaths: [team + '/Button'] }, [team, 'other']],
  ] as const)(
    'checks the actual %s import without prescribing a root export',
    (_, mapping, packages?: readonly string[]) => {
      const { report, output, review } = show(
        { 'App.tsx': raw },
        mapping,
        packages ? [...packages] : [team],
      );
      const text = report.findings[0]!.suggestion;
      expect(text).toContain('A subpath can work even when the package root lacks this export.');
      expect(text).toContain('named or default import');
      expect(text).toContain('disabled behavior');
      expect(text).toContain(packages ? '@team/ui or other' : team);
      expect(text).not.toContain('Buton export');
      expect(output).toContain(text);
      expect(output).not.toContain(rootHint);
      expect(review.skipPackageHint).toEqual([0]);
      expect(report.totals).toMatchObject({ dsInstances: 0, rawEquivalents: 1 });
    },
  );
  it('retains the more specific warning when a root is blocked', () => {
    const result = show(
      {
        'shop/App.tsx': raw,
        'shop/package.json': pkg({ [team]: 'file:../vendor' }),
        'vendor/package.json': JSON.stringify({
          name: team,
          exports: { './Button': './index.js' },
        }),
      },
      { subpaths: [team + '/Button'] },
    );
    expect(result.report.findings[0]!.suggestion).toContain('blocks');
    expect(result.output).not.toContain('A subpath can work');
  });
  it('checks identity when a subpath supplies a default export', () => {
    const text = show({ 'App.tsx': raw }, defaults).report.findings[0]!.suggestion;
    expect(text).toContain('the default export from @team/ui/Button');
    expect(text).toContain('Confirm that the default export is the intended component.');
  });
});
