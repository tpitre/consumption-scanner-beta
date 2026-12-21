import { describe, expect, it } from 'vitest';
import { cssStyles } from '../src/adapters/css/styles.js';
import { parts } from '../src/tokens/values.js';

function options(value: string, property = 'color', context: 'css' | 'scss' = 'css') {
  const text = '.label { ' + property + ': ' + value + '; }';
  const styles = cssStyles(text, context);
  expect(styles).toHaveLength(1);
  const rows = parts(styles[0]!, new Set(), false);
  for (const row of rows) {
    expect(text.slice(row.offset, row.offset + row.value.length)).toBe(row.value);
  }
  return rows;
}

function values(value: string) {
  return options(value).map((row) => row.reference ?? row.literal);
}

describe('static CSS light-dark colors', () => {
  it('counts identical operands twice at their separate written locations', () => {
    const rows = options('LiGhT-DaRk( #abc, /* night */ #abc ) !important');
    expect(rows.map((r) => r.literal)).toEqual(['#abc', '#abc']);
    expect(rows[1]!.offset - rows[0]!.offset).toBe('#abc, /* night */ '.length);
  });

  it('matches a named color and a primary variable at a color property', () => {
    const rows = options('light-dark(red, var(--brand, #00f))', 'background-color');
    expect(rows.map((r) => [r.category, r.reference ?? r.literal])).toEqual([
      ['color', 'red'],
      ['color', '--brand'],
    ]);
  });

  it('keeps rgb commas and nested fallback commas inside their original operands', () => {
    expect(values('light-dark(rgb(12, 34, 56), var(--dark, var(--alt, red)))')).toEqual([
      'rgb(12, 34, 56)',
      '--dark',
    ]);
  });

  it('retains named and variable colors inside a simple sRGB mix', () => {
    expect(values('light-dark(color-mix(in srgb, var(--one), teal), #fafafa)')).toEqual([
      '--one',
      'teal',
      '#fafafa',
    ]);
  });

  it('applies the ordinary allowlist separately to each branch', () => {
    const [style] = cssStyles('.x{color:light-dark(#ddd,#eee)}', 'css');
    const rows = parts(style!, new Set(['#ddd']), false);
    expect(rows.map((r) => r.literal)).toEqual(['#eee']);
  });

  it.each([
    'light-dark()',
    'light-dark(red)',
    'light-dark(red, )',
    'light-dark(,blue)',
    'light-dark(red blue)',
    'light-dark(red, blue, green)',
    'light-dark(red / blue)',
    'light-dark(red,,blue)',
    'light-dark(red, 20px)',
    'light-dark(red, #12345)',
    'light-dark(red, nonsense)',
    'light-dark(var(not-a-custom-property), #111)',
    'light-dark(unknown(red), blue)',
    'light-dark(rgb(123), blue)',
    'light-dark(rgb(1 2,3), #eee)',
    'light-dark(color-mix(in srgb, red), blue)',
    'light-dark(color-mix(in srgb, foo, green), blue)',
    'light-dark("red", blue)',
    'light-dark(red, blue) extra',
    'var(--theme, light-dark(red, blue))',
  ])('does not mine malformed or fallback color pairs in %s', (value) => {
    expect(values(value)).toEqual(value.startsWith('var(') ? ['--theme'] : []);
  });

  it('does not expand grammar in unrelated categories, compound operands or template literals', () => {
    const text = 'light-dark(var(--ink), red)';
    expect(options(text, 'width')).toEqual([]);
    expect(options(text, 'color', 'scss')).toEqual([]);
    expect(values('some-other(' + text + ')')).toEqual([]);
    expect(values('color-mix(in srgb, ' + text + ', blue)')).toEqual(['blue']);
    expect(
      parts(
        { value: text, offset: 0, context: 'style', property: 'color', kind: 'string' },
        new Set(),
        false,
      ),
    ).toEqual([]);
  });

  it('preserves gradient, color-mix and fallback behavior', () => {
    expect(values('color-mix(in srgb, #fff, red)')).toEqual(['#fff', 'red']);
    expect(
      options('linear-gradient(#eee, var(--ink, blue))', 'background').map(
        (r) => r.reference ?? r.literal,
      ),
    ).toEqual(['#eee', '--ink']);
    expect(values('var(--ds-color, light-dark(var(--a), var(--b)))')).toEqual(['--ds-color']);
  });

  it.each(['co-lor', 'backgroundcolor', 'background-image', 'bogus-color'])(
    'requires a supported CSS property spelling, excluding %s',
    (property) => expect(options('light-dark(red, #fff)', property)).toEqual([]),
  );

  it('keeps the CSS property case-insensitive and respects hsl commas', () => {
    const rows = options('light-dark(hsl(210, 15%, 30%), white)', 'BACKGROUND-COLOR');
    expect(rows.map((r) => r.literal)).toEqual(['hsl(210, 15%, 30%)', 'white']);
  });
});
