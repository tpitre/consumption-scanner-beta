import { describe, expect, it } from 'vitest';
import { cssStyles } from '../src/adapters/css/styles.js';
import { parseCatalog } from '../src/tokens/catalog.js';
import { parts } from '../src/tokens/values.js';

function declarations(code: string) {
  return cssStyles('.x{' + code + '}', 'scss').flatMap((style) => parts(style, new Set(), false));
}

describe('source-level token measurements', () => {
  it('retains the literal and reference in a grouped calc, with exact source positions', () => {
    const text = 'margin-left: calc((48px - var(--lg-button-size)) / 2);';
    const [literal, reference] = declarations(text);
    expect(literal).toMatchObject({ literal: '48px', offset: 3 + text.indexOf('48px') });
    expect(reference).toMatchObject({
      reference: '--lg-button-size',
      offset: 3 + text.indexOf('var('),
    });
  });

  it('counts only the first var argument, including when the function uses uppercase', () => {
    const parts = declarations('color: VAR(--Ink, var(--fallback, #fff)); width:var(--size,8px);');
    expect(parts.map((p) => p.reference)).toEqual(['--Ink', '--size']);
    expect(declarations('color:var(, --ds-red); background:var(--ds-blue extra, red);')).toEqual(
      [],
    );
  });

  it('recognizes simple Sass interpolations, ignoring arbitrary expressions and preserving offsets', () => {
    const text = 'background-color: #{$color-blue-2}; margin:#{$x + $y};';
    expect(declarations(text)).toEqual([
      {
        category: 'color',
        value: '$color-blue-2',
        reference: '$color-blue-2',
        offset: 3 + text.indexOf('$color-blue-2'),
      },
    ]);
  });

  it('distinguishes CSS variables, valid font references and fallback literals from strings', () => {
    const text = String.raw`font-family:var(--ui-font), "Assistant"; padding:var(--ds-\67 ap); color:var(--ds-美,red);`;
    expect(declarations(text).map((p) => p.reference)).toEqual([
      '--ui-font',
      '--ds-gap',
      '--ds-美',
    ]);
  });

  it('retains modern units and 1px spacing while excluding hairlines and zeroes', () => {
    const parts = declarations(
      'border-spacing:1px; border-top:1px solid currentColor; width:calc(100% - 2cqi); height:30svb; font-size:1lh; padding:0px; outline-offset:1px;',
    );
    expect(parts.map((p) => p.literal)).toEqual(['1px', '2cqi', '30svb', '1lh', '1px']);
  });

  it('normalizes fractional sx dimensions without changing numeric React style units', () => {
    const value = { property: 'width', value: '0.55', offset: 12, kind: 'number' } as const;
    const measure = (context: 'sx' | 'style') => parts({ ...value, context }, new Set(), true);
    expect(measure('sx')[0]).toMatchObject({ literal: '55%', value: '0.55', offset: 12 });
    expect(measure('style')[0]).toMatchObject({ literal: '0.55px', value: '0.55', offset: 12 });
  });

  it('keeps references visible in color functions and shadows, and skips all-zero shadows', () => {
    const values = declarations(
      'color:oklch(var(--lightness) 0.12 60); box-shadow:0 1px 2px VAR(--shade); text-shadow:0px 0px 0px;',
    );
    expect(values.map((p) => p.reference ?? p.literal)).toEqual([
      '--lightness',
      '1px',
      '2px',
      '--shade',
    ]);
  });
});

describe('catalog trust', () => {
  it('does not collapse a shorthand of fallback expressions into a whole-value alias', () => {
    const catalog = parseCatalog(
      ':root { --space:8px; --pair:var(--space,4px) var(--space,4px); --alias:var(--space, var(--other)); }',
      'css',
    );
    expect(catalog.tokens.has('--pair')).toBe(true);
    expect(catalog.candidates('8px', 'spacing').map((t) => t.name)).toEqual(['--alias', '--space']);
  });

  it('normalizes equivalent CSS escapes without merging differently cased names', () => {
    const catalog = parseCatalog(
      String.raw`:root { --ds-\67 ap: 8px; --ds-Gap:12px; --alias:VAR(--ds-gap); }`,
      'css',
    );
    expect(catalog.tokens.get('--alias')?.value).toBe('8px');
    expect(catalog.tokens.get('--ds-Gap')?.value).toBe('12px');
  });

  it('keeps modes, broken references and cycles out of replacement suggestions', () => {
    const catalog = parseCatalog(
      ':root{--a:var(--b, red);--b:var(--a);--c:var(--absent, blue);--bg:#fff;--surface:var(--bg);--stable:green} .dark{--bg:#111}',
      'css',
    );
    expect([...catalog.tokens.keys()]).toEqual(['--bg', '--surface', '--stable']);
    expect(catalog.candidates('#fff', 'color')).toHaveLength(0);
    expect(catalog.candidates('#111', 'color')).toHaveLength(0);
    expect(catalog.near('#fdfdfd')).toBeUndefined();
  });
});
