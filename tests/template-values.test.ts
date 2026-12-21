import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { reactStyles } from '../src/adapters/react/styles.js';
import { parts } from '../src/tokens/values.js';

function decisions(mode: string, key: string, text: string) {
  const input =
    mode === 'style' || mode === 'sx'
      ? 'const a = <div ' + mode + "={{'" + key + "': `" + text + '`}}/>'
      : mode === 'styled'
        ? "import {styled} from '@mui/material'; const a = styled('div')(({theme}) => ({'" +
          key +
          "': `" +
          text +
          '`}));'
        : "import {css} from '@emotion/react'; const a = css`" + key + ': ' + text + ';`';
  const source = ts.createSourceFile('cases.tsx', input, ts.ScriptTarget.Latest, true);
  return reactStyles(source)
    .flatMap((style) => parts(style, new Set(), false))
    .map((part) => ({
      decision: part.reference ?? part.literal,
      at: part.offset - input.indexOf(text),
    }));
}

describe.each(['style', 'emotion'])('%s template interpolation', (mode) => {
  it.each([
    ['color', 'var(--ds-ink${mode})'],
    ['color', 'var(--ds-${suffix}, #fff)'],
    ['color', '#fff${alpha}'],
    ['color', 'rgb(${r}, 0, 0)'],
    ['padding', '${n}8px'],
    ['padding', '${theme.spacing(2)}px'],
    ['color', '${theme.palette.ink}88'],
    ['color', 'var(--ds-${theme.palette.name})'],
    ['background', 'url(${theme.palette.ink})'],
    ['color', '"${theme.palette.ink}"'],
    ['color', 'myFn(${theme.palette.ink})'],
    ['color', 'var(--ds-ink${a}${b}, ${theme.palette.ink})'],
  ])('declines a partial %s value in %s', (prop, text) => {
    expect(decisions(mode, prop, text)).toEqual([]);
  });
  it('checks the complete variable name, never the dynamic fallback', () => {
    expect(decisions(mode, 'color', 'var(--ds-ink, ${theme.palette.fallback})')).toEqual([
      { decision: '--ds-ink', at: 0 },
    ]);
  });
  it.each([
    ['width', '${theme.layout.unit}rem', 'layout.unit'],
    ['margin', 'calc(${tokens.space.md}px + 100%)', 'space.md'],
    ['transition', 'opacity ${ds.motion.time}ms', 'motion.time'],
    ['width', '${designSystem.panel.ratio}%', 'panel.ratio'],
  ])('recognizes a complete path supplying the magnitude in %s', (prop, text, name) => {
    expect(decisions(mode, prop, text)).toEqual([{ decision: name, at: text.indexOf('{') + 1 }]);
  });
  it.each([
    '${theme.space.x}8px',
    '1${theme.space.x}px',
    '${theme.space.x}${unit}',
    '${theme.space.x}foo',
    '${8}px',
    '${n}px',
    '${theme.scale()}px',
  ])('declines an ambiguous magnitude in %s', (text) => {
    expect(decisions(mode, 'width', text)).toEqual([]);
  });
  it('keeps neighboring static values and their original positions', () => {
    const text = '8px ${prefix}8px ${theme.spacing(2)} 4px';
    expect(decisions(mode, 'padding', text)).toEqual([
      { decision: '8px', at: 0 },
      { decision: '4px', at: text.indexOf('4px') },
      // The expression is a separate style. Spacing points at the factor.
      { decision: 'spacing.2', at: text.indexOf('2)') },
    ]);
    const gradient = 'linear-gradient(#fff${a}, #fff)';
    expect(decisions(mode, 'background', gradient)).toEqual([
      { decision: '#fff', at: gradient.lastIndexOf('#fff') },
    ]);
    const mixed = 'calc(${length} - 8px)';
    expect(decisions(mode, 'width', mixed)).toEqual([
      { decision: '8px', at: mixed.indexOf('8px') },
    ]);
  });
  it('keeps direct theme references and does not promote dynamic shadows', () => {
    expect(decisions(mode, 'color', '${theme.palette.ink}')).toEqual([
      { decision: 'palette.ink', at: 2 },
    ]);
    expect(decisions(mode, 'box-shadow', '0 2px 8px ${shade}')).toEqual([]);
    expect(decisions(mode, 'box-shadow', '0 2px 8px')).toEqual([{ decision: '0 2px 8px', at: 0 }]);
  });
  it('keeps known complete operands beside a computed name', () => {
    const text = 'var(--ds-gap${variant}) var(--ds-gap) 8px';
    expect(decisions(mode, 'padding', text)).toEqual([
      { decision: '--ds-gap', at: text.lastIndexOf('var') },
      { decision: '8px', at: text.indexOf('8px') },
    ]);
  });
  it('preserves variables inside nested color arithmetic without counting channel numbers', () => {
    const text = 'rgb(calc(var(--ds-red) + 1) 0 0 / ${alpha})';
    expect(decisions(mode, 'color', text)).toEqual([
      { decision: '--ds-red', at: text.indexOf('var') },
    ]);
    const partial = 'rgb(calc(var(--ds-red${mode}) + 1) 0 0 / ${alpha})';
    expect(decisions(mode, 'color', partial)).toEqual([]);
  });
  it('preserves explicit channel references inside a dynamic color', () => {
    const rgb = 'rgb(var(--ds-channels) / var(--ds-alpha, ${alpha}))';
    expect(decisions(mode, 'color', rgb)).toEqual([
      { decision: '--ds-channels', at: rgb.indexOf('var') },
      { decision: '--ds-alpha', at: rgb.lastIndexOf('var') },
    ]);
    const shadow = '0 2px 8px rgb(var(--ds-channels) / ${alpha})';
    expect(decisions(mode, 'box-shadow', shadow)).toEqual([
      { decision: '--ds-channels', at: shadow.indexOf('var') },
    ]);
    expect(decisions(mode, 'color', 'rgb(var(--ds-r${mode}) / ${a})')).toEqual([]);
  });
  it('ignores a template hole inside a CSS comment', () => {
    const text = 'var(--ds-gap/* ${theme.spacing(2)} */) 8px';
    expect(decisions(mode, 'padding', text)).toEqual([
      { decision: '--ds-gap', at: 0 },
      { decision: '8px', at: text.indexOf('8px') },
    ]);
  });
});

describe.each(['styled', 'sx', 'emotion'])('%s static declaration priority', (mode) => {
  it.each(['!important', '!IMPORTANT', '! important', ' !important'])(
    'recognizes a complete reference before %s',
    (priority) => {
      expect(decisions(mode, 'color', '${theme.palette.ink}' + priority)).toEqual([
        { decision: 'palette.ink', at: 2 },
      ]);
    },
  );
  it.each([
    '${theme.palette.ink}88!important',
    '#${theme.palette.ink}!important',
    'url(${theme.palette.ink}!important)',
    'myFn(${theme.palette.ink}!important',
    '${theme.palette.ink}!importantish',
    '${theme.palette.ink}!important ${suffix}',
    '"${theme.palette.ink}!important"',
  ])('does not treat %s as a complete reference with declaration priority', (text) => {
    expect(decisions(mode, 'color', text)).toEqual([]);
  });
});

it('does not infer CSS priority from an adjacent string in React inline style', () => {
  expect(decisions('style', 'color', '${theme.palette.ink}!important')).toEqual([]);
});
