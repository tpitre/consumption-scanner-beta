import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readManifest } from '../src/core/manifest.js';
import { reportV2Schema } from '../src/core/report.js';
import { scan } from '../src/scan.js';

function review(text: string, file = 'View.jsx') {
  const root = mkdtempSync(join(tmpdir(), 'token-declarations-'));
  try {
    writeFileSync(join(root, file), text);
    writeFileSync(
      join(root, 'catalog.css'),
      ':root{--ds-paint:#123456; --ds-size:16px; --ds-line-height:1.5; --ds-font-weight:1.5; --ds-font-size:1.5; --ds-height:1; --ds-gap:12px;}',
    );
    const manifest = { ...readManifest('fixtures/acme.json'), tokens: { source: 'catalog.css' } };
    const result = reportV2Schema.parse(scan(root, manifest, 1, root));
    expect(result.coverage.failures).toEqual([]);
    expect(result.tokens.stylesheets.failures).toEqual([]);
    return result;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('CSS custom properties in style objects', () => {
  it.each(['style', 'sx', 'css'])(
    'ignores definitions in %s and still checks the consumer and override',
    (prop) => {
      const sample = (name: string) =>
        review(`import {Button} from '@acme/ds';
  const s={'${name}':'var(--ds-paint)','--radius':'3px','--padding':'12px','--ghost-color':'var(--ds-nope)',background:'var(${name})',gap:'12px'};
  export const v=<Button ${prop}={s}/>`);
      const a = sample('--brand-color'),
        b = sample('--brand-ink');
      expect(a.tokens.totals).toEqual(b.tokens.totals);
      expect(a.tokens.totals).toMatchObject({
        tokenized: 0,
        hardcoded: 1,
        unverified: 1,
        ghosts: 0,
      });
      expect(a.tokens.references.map((r) => [r.property, r.token])).toEqual([
        ['background', '--brand-color'],
      ]);
      expect(a.tokens.findings.map((r) => r.property)).toEqual(['gap']);
      expect(a.totals.dsInstances).toBe(1);
      expect(a.findings.map((f) => f.kind)).toEqual(['override']);
    },
  );
  it('counts the consuming property once when two callers share a style object', () => {
    const r = review(
      "const paint={'--highlight-color':'var(--ds-paint)',color:'var(--ds-paint)'}; const x=<><i style={paint}/><i style={paint}/></>",
    );
    expect(r.tokens.references.map((t) => [t.property, t.token])).toEqual([
      ['color', '--ds-paint'],
    ]);
  });
  it('excludes declarations in slot styles and nested selectors', () => {
    const r = review(
      "const x=<Panel slotProps={{header:{style:{'--spacing-color':'#123456',color:'#123456'}}}} sx={{'&:hover':{'--radius':'3px',borderRadius:'4px'}}}/>",
    );
    expect(r.tokens.findings.map((t) => t.property).sort()).toEqual(['borderRadius', 'color']);
  });
  it('checks an ordinary property that reads a catalog name even when a local definition shadows it', () => {
    const r = review(
      "const x=<i style={{'--ds-paint':'#ffccee', borderColor:'var(--ds-paint)', WebkitTextFillColor:'#123456'}}/>",
    );
    expect(r.tokens.references.map((t) => t.property)).toEqual(['borderColor']);
    expect(r.tokens.findings.map((t) => t.property)).toEqual(['WebkitTextFillColor']);
  });
  it('preserves stylesheet and object-template behavior', () => {
    const d =
      '--brand-color: var(--ds-paint); --radius: 3px; border-radius: 3px; background: var(--ds-paint);';
    for (const { tokens } of [
      review('.a{' + d + '}', 'a.css'),
      review("import styled from 'styled-components';const X=styled.div`" + d + '`;'),
    ]) {
      expect(tokens.references.map((t) => t.property)).toEqual(['background']);
      expect(tokens.findings.map((t) => t.property)).toEqual(['border-radius']);
    }
  });
});

describe('unitless line height in font shorthand', () => {
  it.each(['font:400 20px/1 dashicons', 'font: normal normal normal 14px/1 FontAwesome'])(
    'keeps the line height in %s',
    (declaration) => {
      const text = '.editor { ' + declaration + '; }';
      const t = review(text, 'a.scss').tokens;
      expect(t.findings.filter((f) => f.value === '1').map((f) => f.column)).toEqual([
        text.indexOf('/1') + 2,
      ]);
    },
  );
  it.each([
    'var(--ds-size)/1.5 Arial',
    'var(--ds-size) /* a */ / /* b */ 1.5 "Name/1"',
    'var(--ds-size) / 1.50 Arial',
  ])('compares the outer value to line-height tokens in %s', (font) => {
    const t = review('.a { font: ' + font + '; }', 'a.css').tokens;
    expect(t.findings.map((f) => [f.kind, f.token, f.alternatives])).toEqual([
      ['exact', '--ds-line-height', []],
    ]);
    expect(t.totals.tokenUsage.value).toBe(0.5);
  });
  it.each(['style', 'sx', 'css'])(
    'gives equivalent %s shorthand and longhand the same score',
    (name) => {
      const read = (value: string) => review(`const a=<i ${name}={{${value}}}/>`).tokens;
      const a = read("font:'var(--ds-size)/1.5 Arial'");
      const b = read("fontSize:'var(--ds-size)',lineHeight:1.5,fontFamily:'Arial'");
      expect(a.totals).toEqual(b.totals);
      expect(a.findings[0]?.token).toBe('--ds-line-height');
    },
  );
  it('leaves nested division, comments, zero, normal, family strings and fallback text alone', () => {
    for (const font of [
      'calc(16px / 2) Arial',
      '16px /* /1.5 */ Arial',
      '16px/0 Arial',
      '16px/normal "Type/1.5"',
      '16px/var(--ds-line-height, 1.5) Arial',
      '16px/calc(3 / 2) Arial',
    ]) {
      expect(
        review('.a{font:' + font + '}', 'a.css').tokens.findings.map((f) => f.value),
        font,
      ).toEqual(['16px']);
    }
  });
});
