import { describe, expect, it } from 'vitest';
import { cssStyles } from '../src/adapters/css/styles.js';

describe('style declarations', () => {
  it('preserves each declaration, including repeated values and nested rules', () => {
    const css =
      '\ufeff/* 📦 */\r\n.btn { color: red; margin: 4px; padding: 4px; }\r\n' +
      '@media (min-width: 900px) { .btn:hover { color: var(--text, red) !important; } }';
    const styles = cssStyles(css, 'css');
    expect(styles.map((d) => [d.property, d.value])).toEqual([
      ['color', 'red'],
      ['margin', '4px'],
      ['padding', '4px'],
      ['color', 'var(--text, red)'],
    ]);
    expect(styles.map((d) => d.offset)).toEqual([
      css.indexOf('red'),
      css.indexOf('4px'),
      css.lastIndexOf('4px'),
      css.indexOf('var('),
    ]);
  });

  it('skips definitions, comments and CSS Modules metadata while keeping references', () => {
    const css =
      ':root { --text: red; } :export { text: blue; } :import("./lib.css") { shared: foo; } ' +
      '.btn { composes: shared; /* color: orange; */ color: var(--text) }';
    expect(cssStyles(css, 'css')).toEqual([
      {
        kind: 'css',
        context: 'css',
        property: 'color',
        value: 'var(--text)',
        offset: css.indexOf('var('),
      },
    ]);
  });

  it('preserves offsets around comments, line breaks, strings and URLs in SCSS', () => {
    const scss =
      '$base: 8px; // color: red;\n' +
      '.x { padding /* unit */ : /* first */ $base // 20px\n 4px /* 12px */ 2px;\n' +
      'content: "/* kept */ //"; background: url(https://foo.test/a.svg) /* red */ center; }';
    const [padding, content, background] = cssStyles(scss, 'scss');
    expect(padding?.value).toMatch(/^\$base\s+4px\s+2px$/);
    expect(padding?.offset).toBe(scss.indexOf('$base //'));
    expect(padding!.offset + padding!.value.indexOf('2px')).toBe(scss.lastIndexOf('2px'));
    expect(content?.value).toBe('"/* kept */ //"');
    expect(background?.value).toMatch(/^url\(https:\/\/foo.test\/a.svg\)\s+center$/);
  });

  it('resolves nested Sass properties and CSS Module pseudo-selectors', () => {
    const styles = cssStyles(
      '.c { font: { size: 15px; weight: 700; } &:hover { color: $accent; } }',
      'scss',
    );
    expect(styles.map((d) => [d.property, d.value])).toEqual([
      ['font-size', '15px'],
      ['font-weight', '700'],
      ['color', '$accent'],
    ]);
  });

  it('reads styled template bodies and offsets relative to the surrounding source', () => {
    const body = 'color: xxxx; &:hover { box-shadow: 0 4px /* 2px */ #333; }';
    const [color, shadow] = cssStyles(body, 'styled', 64);
    expect(color).toMatchObject({
      context: 'styled',
      value: 'xxxx',
      offset: 64 + body.indexOf('xxxx'),
    });
    expect(shadow!.offset + shadow!.value.indexOf('#333')).toBe(64 + body.indexOf('#333'));
    expect(shadow!.value).not.toContain('2px');
  });

  it.each(['scss', 'css'] as const)(
    'propagates %s syntax diagnostics without a partial result',
    (context) => {
      expect(() => cssStyles('.ok { color: red; }\n.bad { padding: 8px;', context)).toThrow(
        expect.objectContaining({
          name: 'CssSyntaxError',
          line: 2,
          column: 1,
          reason: 'Unclosed block',
        }),
      );
    },
  );
});
