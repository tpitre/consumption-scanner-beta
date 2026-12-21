import { describe, expect, it } from 'vitest';
import { parseCatalog } from '../src/tokens/catalog.js';

describe('published token catalogs', () => {
  it('resolves nested DTCG and Style Dictionary definitions, including dimensions and zero', () => {
    const catalog = parseCatalog(
      JSON.stringify({
        $description: 'Checkout theme',
        $extensions: { custom: { id: 'not-a-token' } },
        metadata: { created: 'yesterday' },
        space: { $type: 'dimension', sm: { $value: { value: 8, unit: 'px' } } },
        semantic: { spacing: { inline: { value: '{space.sm}' } } },
        zIndex: { background: { type: 'number', value: 0 } },
        color: {
          brand: {
            $type: 'color',
            $root: { $value: { colorSpace: 'srgb', components: [0, 0, 1], alpha: 0.25 } },
          },
        },
        type: { body: { value: '1rem' } },
        fontWeight: { normal: 400 },
      }),
      'json',
      ['space.sm'],
    );
    expect([...catalog.tokens.keys()]).toEqual([
      'space.sm',
      'semantic.spacing.inline',
      'zIndex.background',
      'color.brand',
      'type.body',
      'fontWeight.normal',
    ]);
    expect(catalog.tokens.get('space.sm')).toEqual({
      name: 'space.sm',
      value: '8px',
      primitive: true,
    });
    expect(catalog.exact('8px', 'spacing')).toEqual({
      name: 'semantic.spacing.inline',
      value: '8px',
      primitive: false,
    });
    expect(catalog.exact('0', 'zIndex')?.name).toBe('zIndex.background');
    expect(catalog.exact('rgba(0,0,255,0.25)', 'color')?.name).toBe('color.brand');
    expect(catalog.exact('400', 'typography')?.name).toBe('fontWeight.normal');
  });
  it('keeps canonical CSS names case-sensitive and recognizes forward aliases with fallbacks', () => {
    const catalog = parseCatalog(
      `
      /* --phantom: #000; */
      :root { --Ink: var(--base, #eee); --ink: #123; --base: white }
      .other { color: black; content: "--fake: #000;"; }
    `,
      'css',
      ['--base'],
    );
    expect([...catalog.tokens.keys()]).toEqual(['--Ink', '--ink', '--base']);
    expect(catalog.tokens.get('--ink')?.value).toBe('#123');
    expect(catalog.exact('#fff', 'color')?.name).toBe('--Ink');
    expect(catalog.exact('#eee', 'color')).toBeUndefined();
  });
  it('avoids suggestions from mode-dependent variables, including their aliases', () => {
    const catalog = parseCatalog(
      ':root{--bg:white;--space:8px;--page-bg:var(--bg)} .dark{--bg:black;--space:8px}',
      'css',
    );
    expect(catalog.tokens.has('--page-bg')).toBe(true);
    expect(catalog.exact('white', 'color')).toBeUndefined();
    expect(catalog.exact('black', 'color')).toBeUndefined();
    expect(catalog.near('#fdfdfd')).toBeUndefined();
    expect(catalog.exact('8px', 'spacing')?.name).toBe('--space');
  });
  it('ignores SCSS comments and follows static Sass aliases', () => {
    const catalog = parseCatalog('// $phantom: #333;\n$base: 8px !default; $gap: $base;', 'scss', [
      '$base',
    ]);
    expect([...catalog.tokens.keys()]).toEqual(['$base', '$gap']);
    expect(catalog.exact('8px', 'spacing')?.name).toBe('$gap');
  });
  it('omits missing targets and cycles and still serves valid aliases', () => {
    const catalog = parseCatalog(
      JSON.stringify({
        a: '{b}',
        b: '{c}',
        c: '{a}',
        missing: '{nothing}',
        ok: '{level.1}',
        level: { '1': '{source}' },
        source: '2rem',
      }),
      'json',
    );
    expect([...catalog.tokens.keys()]).toEqual(['ok', 'level.1', 'source']);
    expect(catalog.tokens.get('ok')?.value).toBe('2rem');
  });
  it('rejects documents with no usable token definitions', () => {
    for (const input of ['{}', '{"$description":"tokens"}', '{"a":"{missing}"}', '{"a":"{a}"}']) {
      expect(() => parseCatalog(input, 'json')).toThrow(/No usable design tokens/);
    }
    expect(() => parseCatalog('body{color:red}', 'css')).toThrow(/No usable design tokens/);
    expect(() => parseCatalog('[]', 'json')).toThrow(/JSON object/);
  });
});

describe('token matching', () => {
  it('distinguishes dimensions by unit and category', () => {
    const catalog = parseCatalog(
      JSON.stringify({
        spacing: { small: '8px' },
        size: { small: '8px' },
        'font-size': '8px',
        radius: '8px',
        zIndex: 400,
        duration: '200ms',
        shadow: '0  1px 3px #000',
      }),
      'json',
    );
    expect(catalog.exact('8.0PX', 'spacing')?.name).toBe('spacing.small');
    expect(catalog.exact('8px', 'size')?.name).toBe('size.small');
    expect(catalog.exact('8px', 'typography')?.name).toBe('font-size');
    expect(catalog.exact('8px', 'radius')?.name).toBe('radius');
    expect(catalog.exact('8px', 'duration')).toBeUndefined();
    expect(catalog.exact('8rem', 'spacing')).toBeUndefined();
    expect(catalog.exact('400', 'typography')).toBeUndefined();
    expect(catalog.exact('0.2s', 'duration')).toBeUndefined();
    expect(catalog.exact('0 1px 3px #000', 'shadow')?.name).toBe('shadow');
  });
  it('carries the original dimension category through an otherwise generic alias', () => {
    const catalog = parseCatalog('{"space":{"sm":"8px"},"inline":"{space.sm}"}', 'json', [
      'space.sm',
    ]);
    expect(catalog.exact('8px', 'spacing')?.name).toBe('inline');
    expect(catalog.exact('8px', 'size')).toBeUndefined();
    expect(catalog.exact('8px', 'radius')).toBeUndefined();
  });
  it('prefers a semantic alias, only returning near colors when alpha agrees and delta E is small', () => {
    const catalog = parseCatalog(
      JSON.stringify({
        color: { primary: '#ff0000', secondary: '#eee', neutral: '#fff' },
        alert: '{color.primary}',
      }),
      'json',
      ['color.primary'],
    );
    for (const input of ['#f00', 'red', 'hsl(0,100%,50%)', 'rgb(255, 0, 0)']) {
      expect(catalog.exact(input, 'color')?.name).toBe('alert');
      expect(catalog.near(input)).toBeUndefined();
    }
    expect(catalog.near('#fdfdfd')?.token.name).toBe('color.neutral');
    expect(catalog.near('#fe0000')?.token.name).toBe('alert');
    expect(catalog.near('#fe0000')?.deltaE).toBeGreaterThan(0);
    expect(catalog.near('#fe0000')?.deltaE).toBeLessThanOrEqual(5);
    expect(catalog.near('blue')).toBeUndefined();
    expect(catalog.near('rgba(255,0,0,0.5)')).toBeUndefined();
    expect(catalog.exact('#ff000080', 'color')).toBeUndefined();
    expect(catalog.near('8px')).toBeUndefined();
  });
});

describe('conflicting stylesheet declarations', () => {
  it.each([
    ['two missing', 'var(--lost)', 'var(--gone)', ''],
    ['missing and cyclic', 'var(--lost)', 'var(--back)', '--back:var(--ink);'],
    ['cycles only', 'var(--back)', 'var(--other)', '--back:var(--ink);--other:var(--back);'],
  ])('rejects %s targets and upstream aliases', (_, first, second, extra) => {
    const catalog = parseCatalog(
      ':root{--keep:green;--text:var(--ink);--ink:' +
        first +
        ';' +
        extra +
        '}.dark{--ink:' +
        second +
        '}',
      'css',
    );
    expect([...catalog.tokens.keys()]).toEqual(['--keep']);
  });
  it.each([
    ['red', 'blue'],
    ['var(--lost)', 'blue'],
    ['red', 'var(--lost)'],
    ['var(--back)', 'red'],
  ])('keeps a reachable name without inferring a fixed value from %s and %s', (first, second) => {
    const catalog = parseCatalog(
      ':root{--text:var(--ink);--ink:' + first + ';--back:var(--text)}.dark{--ink:' + second + '}',
      'css',
    );
    expect([...catalog.tokens.keys()]).toEqual(['--text', '--ink', '--back']);
    expect(catalog.exact('red', 'color')).toBeUndefined();
    expect(catalog.exact('blue', 'color')).toBeUndefined();
  });
  it('checks Sass chains and keeps identical values eligible for suggestions', () => {
    const catalog = parseCatalog('$gap:8px;$gap:8px;$a:$b;$a:$lost;$b:$a;$c:$a;', 'scss');
    expect([...catalog.tokens.keys()]).toEqual(['$gap']);
    expect(catalog.exact('8px', 'spacing')?.name).toBe('$gap');
  });
  it('follows a long cycle with a single usable exit', () => {
    const chain = Array.from(
      { length: 12000 },
      (_, i) => '--t' + i + ':var(--t' + (i + 1) + ');',
    ).join('');
    const catalog = parseCatalog(
      ':root{' + chain + '--t12000:var(--t0);--t12000:var(--absent);--t12000:8px}',
      'css',
    );
    expect(catalog.tokens.size).toBe(12001);
    expect(catalog.exact('8px', 'spacing')).toBeUndefined();
  });
});
