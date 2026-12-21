import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { detect } from '../src/adapters/react/detect.js';
import { type Manifest } from '../src/core/manifest.js';
import { parseReplacement } from '../src/core/replacement.js';

const manifest: Manifest = {
  version: '1',
  packages: ['@acme/ds'],
  components: [
    { name: 'Button', export: 'Button', replaces: ['button', 'a[role=button]'] },
    { name: 'Input', export: 'Input', replaces: ['input'] },
    { name: 'Checkbox', export: 'Checkbox', replaces: ['input[type=checkbox]'] },
    { name: 'Switch', export: 'Switch', replaces: ['input[type="checkbox"][role=switch]'] },
  ],
  overrideProps: ['className', 'style', 'css', 'sx'],
};

function scan(code: string, config = manifest) {
  const source = ts.createSourceFile('App.tsx', code, ts.ScriptTarget.Latest, true);
  return detect(source, config, (tag) =>
    ['Button', 'ui.Button'].includes(tag.getText()) ? 'Button' : undefined,
  );
}

describe('literal evidence in style fallbacks', () => {
  it.each([
    ['style', 'marginTop', 'theme?.space ?? 6', 'high'],
    ['style', 'marginTop', 'theme.space || -6', 'high'],
    ['style', 'marginTop', '0 || 6', 'high'],
    ['style', 'marginTop', '0 ?? 6', 'medium'],
    ['style', 'color', 'typeof theme || "red"', 'medium'],
    ['style', 'color', '(-3) || "red"', 'medium'],
    ['style', 'marginTop', '(theme?.space ?? 0) ?? 6', 'medium'],
    ['style', 'marginTop', '(theme?.space ?? 0) || 6', 'high'],
    ['style', 'marginTop', '(false as const) ?? 6', 'medium'],
    ['style', 'marginTop', '((active ? 6 : null) ?? gap)', 'high'],
    ['style', 'marginTop', '((active ? 0 : 1) || gap)', 'high'],
    ['style', 'height', '(enabled ? "auto" : "inherit") || "15px"', 'medium'],
    ['css', 'color', 'palette?.ink ?? other.ink ?? "#abc"', 'high'],
    ['css', 'color', '"" || "red"', 'high'],
    ['css', 'color', '"" ?? "red"', 'medium'],
    ['css', 'color', '"inherit" || "red"', 'medium'],
    ['style', 'color', '`var(--${key})` ?? "red"', 'medium'],
    ['style', 'color', '`var(--${key})` || "red"', 'medium'],
    ['style', 'color', '`${key}` ?? "red"', 'medium'],
    ['style', 'color', '`${key}` || "red"', 'high'],
    ['style', 'color', '`--${key}` || "red"', 'medium'],
    ['style', 'width', '`${key}px` || "4px"', 'medium'],
    ['style', 'color', '`${key}-${alt}` || "red"', 'medium'],
    ['style', 'color', '`${key}${alt}` || "red"', 'high'],
    ['style', 'color', '`\\u0020${key}` || "red"', 'medium'],
    ['style', 'color', '`\\\n${key}` || "red"', 'high'],
    ['style', 'color', '(flag ? `--${key}` : null) ?? "red"', 'high'],
    ['style', 'color', '(`--${key}` as string) ?? "red"', 'medium'],
    ['style', 'color', 'tag`var(--${key})` ?? "red"', 'high'],
    ['style', 'color', 'tag`var(--${key})` || "red"', 'high'],
    ['style', 'padding', '`4px ${key}` ?? "4px"', 'high'],
    ['style', 'color', '(`--${key}` ?? alt) || "red"', 'medium'],
    ['style', 'color', '(`${key}` ?? alt) || "red"', 'high'],
    ['style', 'color', '(`--${key}` || alt) ?? "red"', 'medium'],
    ['style', 'color', '(`${key}` || alt) ?? "red"', 'high'],
    ['style', 'color', '`${key}` ?? alt ?? "red"', 'medium'],
    ['style', 'color', 'key ?? alt ?? "red"', 'high'],
    ['style', 'color', '(key || `--${alt}`) ?? "red"', 'medium'],
    ['css', 'color', '(ink === "blue") || other.ink', 'medium'],
    ['style', 'color', '(ink === "blue") ?? "red"', 'medium'],
    ['style', 'color', 'theme.ink || pick("red")', 'medium'],
    ['sx', 'width', 'measured ?? 0.5', 'medium'],
    ['sx', 'width', 'measured ?? "18px"', 'high'],
    ['sx', 'padding', 'measured ?? 6', 'medium'],
    ['className', '', 'theme.name || "red"', 'low'],
  ])('%s %s with %s is %s', (prop, key, expr, severity) => {
    const value = key ? '{' + key + ':' + expr + '}' : expr;
    expect(scan('const view=<Button ' + prop + '={' + value + '}/>;')).toMatchObject([
      { overrides: [{ prop, severity }] },
    ]);
  });
  it.each([
    ['style', 'overrides ?? {padding: 5}', 'high'],
    ['style', '{} || {padding: 5}', 'medium'],
    ['style', '[] ?? {padding: 5}', 'medium'],
    ['sx', 'theme => ({color: theme.ink || "blue"})', 'high'],
  ])('%s whole value %s is %s', (prop, expr, severity) => {
    expect(scan('const view=<Button ' + prop + '={' + expr + '}/>;')).toMatchObject([
      { overrides: [{ prop, severity }] },
    ]);
  });
});

describe('literal evidence in style callback returns', () => {
  it.each([
    ["t => ({ color: '#18354b' })", 'high'],
    ["t => { return { color: '#18354b' }; }", 'high'],
    ["function (t) { return { color: 'orange' }; }", 'high'],
    ["t => { if (active) return { height: '18px' }; return t.card; }", 'high'],
    ["t => { const ignored = '#345'; return { color: t.ink }; }", 'medium'],
    ['t => { function nested() { return {width: 83}; } return t.card; }', 'medium'],
    ['t => { return { p: 2, width: 0.5 }; }', 'medium'],
    ['function (t) { return; }', 'medium'],
    ['function* (t) { return {width: 83}; }', 'medium'],
  ])('classifies %s as %s', (expression, severity) => {
    const rows = scan('const view = <Button sx={' + expression + '} />;');
    expect(rows).toMatchObject([{ overrides: [{ prop: 'sx', severity }] }]);
  });
});

describe('native replacement selectors', () => {
  it('accepts literal attribute tests and rejects unsupported or ambiguous syntax', () => {
    expect(parseReplacement("a[role='button'][data-kind=primary]")).toEqual({
      tag: 'a',
      attributes: new Map([
        ['role', 'button'],
        ['data-kind', 'primary'],
      ]),
    });
    for (const invalid of [
      'a[role]',
      '*',
      'a.button',
      'Button',
      'a[href="x"][href=y]',
      'input[type=x] trailing',
    ]) {
      expect(parseReplacement(invalid)).toBeUndefined();
    }
  });

  it('matches each native site once using the most specific known replacement', () => {
    const actual = scan(
      '<><input /><input type="text" /><input type={"checkbox"} />' +
        '<input role="switch" type="checkbox" /><a role="button"/><a/><button style={styles}/></>',
    );
    expect(actual.map((s) => s.component)).toEqual([
      'Input',
      'Input',
      'Checkbox',
      'Switch',
      'Button',
      'Button',
    ]);
    expect(actual.every((s) => s.kind === 'raw' && !s.overrides.length)).toBe(true);
  });

  it('skips ambiguous matches and respects the order of spread attributes', () => {
    const actual = scan(
      '<><input type={kind}/><a role="button" {...props}/>' +
        '<a {...props} role="button" /><input type="text" {...props}/><input {...props} type="email"/></>',
    );
    expect(actual.map((s) => s.component)).toEqual(['Button', 'Input']);
    const config = {
      ...manifest,
      components: [
        ...manifest.components,
        { name: 'ExternalLink', export: 'ExternalLink', replaces: ['a[target=_blank]'] },
      ],
    };
    expect(scan('<a target="_blank" role="button"/>', config)).toEqual([]);
  });
});

describe('JSX observations', () => {
  it('counts opening and self-closing tags only, including nested children and one site in a loop', () => {
    const result = scan(
      '<div>\n  <ui.Button><span>OK</span></ui.Button>\n' +
        '  {items.map(i => <Button key={i} />)}<Other/><button>Cancel</button></div>',
    );
    expect(result).toHaveLength(3);
    expect(result[0]).toEqual({
      kind: 'ds',
      component: 'Button',
      tag: 'ui.Button',
      line: 2,
      column: 3,
      snippet: '<ui.Button>',
      overrides: [],
    });
    expect(result[1]?.tag).toBe('Button');
    expect(result[2]?.tag).toBe('button');
  });

  it('keeps explicit overrides together on one occurrence and ignores unlisted props and spreads', () => {
    const result = scan(
      '<Button className={styles.cta} {...props} sx={{p:2}} css={{color: "#123"}} style={s} />',
      { ...manifest, overrideProps: ['className', 'sx', 'css'] },
    );
    expect(result).toHaveLength(1);
    expect(result[0]?.overrides).toEqual([
      { prop: 'className', severity: 'low' },
      { prop: 'sx', severity: 'medium' },
      { prop: 'css', severity: 'high' },
    ]);
  });

  it('skips statically empty values but keeps a dynamic override', () => {
    const result = scan(
      '<><Button sx={{} as const} className=" " style={null} css={false}/>' +
        '<Button style={undefined} sx={[false, null]} className={cls}/></>',
    );
    expect(result.map((s) => s.overrides)).toEqual([[], [{ prop: 'className', severity: 'low' }]]);
  });

  it.each([
    ['sx={{p: 2, borderRadius: 1, width: 0.5}}', 'medium'],
    ['sx={{color: "text.primary", fontSize: "var(--font-size-14px)"}}', 'medium'],
    ['sx={{color: "rgba(var(--channel), 0.9)"}}', 'medium'],
    ['sx={theme => ({ padding: theme.spacing(2) })}', 'medium'],
    ['className="bg-[#123456]"', 'low'],
    ['style={{ marginTop: 4 }}', 'high'],
    ['style={{ marginLeft: -8 }}', 'high'],
    ['sx={{ width: 100 }}', 'high'],
    ['style={{ color: "red" }}', 'high'],
    ['sx={theme => ({ color: "rgba(255,0,0,1)" })}', 'high'],
    ['sx={[theme.card, active && {"&:hover": {borderColor: "#aabbccdd"}}]}', 'high'],
    ['sx={{fontSize: large ? "1.5rem" : theme.font.sm}}', 'high'],
    ['css="padding: 5px;"', 'high'],
    ['css="background-color: hotpink;"', 'high'],
  ])('grades %s as %s', (attribute, severity) => {
    expect(scan('<Button ' + attribute + '/>')[0]?.overrides[0]?.severity).toBe(severity);
  });

  it('keeps late evidence visible in a bounded snippet', () => {
    const long = 'x'.repeat(300);
    const result = scan(
      '<Button title="' + long + '" className="test"\n style={{ color: "#fff" }}/>',
    );
    expect(result[0]?.snippet.length).toBeLessThanOrEqual(240);
    expect(result[0]?.snippet).toContain('style={{ color: "#fff" }}');
  });
});
