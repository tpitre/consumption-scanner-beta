import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readManifest, type TokenOptions } from '../src/core/manifest.js';
import { reportV2Schema } from '../src/core/report.js';
import { renderTerminal } from '../src/reporters/terminal.js';
import { renderReview } from '../src/reporters/review.js';
import { scanWithScope } from '../src/scan.js';

const message = 'Token usage excludes ';
const manifest = readManifest('fixtures/acme.json');
function check(text: string, options: TokenOptions = {}, files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'layout-constant-'));
  try {
    for (const [file, code] of Object.entries({ 'App.tsx': text, ...files }))
      writeFileSync(join(root, file), code);
    const { report, scope, inventory } = scanWithScope(
      root,
      { ...manifest, tokens: options },
      1,
      root,
      true,
    );
    const plain = scanWithScope(root, manifest, 1, root, true);
    expect(inventory).toBeDefined();
    expect(plain.scope.messages.join(' ')).not.toContain(message);
    expect(plain.inventory).toEqual(inventory);
    expect(plain.report.totals).toEqual(report.totals);
    expect(plain.report.findings).toEqual(report.findings);
    expect(JSON.stringify(report)).not.toContain(message);
    const lead = scope.messages[0]!;
    expect(renderTerminal(report, 0, scope)).toContain(lead);
    expect(renderReview(report, scope)).toContain(lead);
    return { lead, report: reportV2Schema.parse(report) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('layout constants outside token usage', () => {
  it('locates the style read and its declaration without recommending a shared initializer edit', () => {
    const read = (init: string) =>
      check(
        [
          "import {Button} from '@acme/ds'",
          'export const GAP = ' + init,
          'const chart = 240 - 25 - GAP',
          'const v = <Button style={{marginBottom: GAP, padding: 4}}/>',
        ].join('\r\n'),
        { source: 'catalog.css' },
        { 'catalog.css': ':root {--ds-space-gap: 4px}' },
      );
    const a = read('4'),
      b = read("'var(--ds-space-gap, 4px)'");
    expect(a.report).toEqual(b.report);
    expect(a.report.tokens.totals).toMatchObject({ hardcoded: 1, exact: 1, tokenized: 0 });
    expect(a.report.tokens.findings.map((x) => x.property)).toEqual(['padding']);
    expect(a.lead).toContain(message + '1 written style value from a local constant.');
    expect(a.lead).toContain('App.tsx:4:41 (style.marginBottom, declared on line 2)');
    expect(a.lead).toContain('Check other uses before changing the declaration.');
    expect(a.lead).toContain('A CSS variable can break calculations that need a number.');
    expect(b.lead).toEqual(a.lead);
  });
  it('counts each written use, including before a spread, even when the property repeats', () => {
    const { lead, report } = check(
      "const SIZE='360px'; const ROW=44; const v=<><td style={{width:SIZE,minWidth:SIZE,...extra}}/><td style={{width:SIZE}}/><Box style={{height:ROW}}/></>",
    );
    expect(report.tokens.totals).toMatchObject({
      hardcoded: 0,
      tokenized: 0,
      tokenUsage: { value: null },
    });
    expect(lead).toContain(message + '4 written style values from local constants.');
    expect(lead.match(/style\.width,/g)).toHaveLength(2);
    expect(lead).toContain('style.minWidth, declared on line 1');
    expect(lead).toContain('style.height, declared on line 1');
  });
  it.each(['style', 'sx', 'css'])(
    'follows only transparent wrappers, signed literals and shorthand in %s',
    (prop) => {
      const { lead } = check(
        'const gap = (-8 as const); const N = ("12px" satisfies string); const v=<i ' +
          prop +
          '={({gap, maxInlineSize:(N as string)!, "border-top-left-radius": N} as const)}/>',
      );
      expect(lead).toContain(message + '3 written');
      for (const key of ['gap', 'maxInlineSize', 'border-top-left-radius'])
        expect(lead).toContain('(' + prop + '.' + key + ', declared on line 1)');
    },
  );
  it('follows the nearest live binding including a type-only shadow and skips parameters and later bindings', () => {
    const { lead } = check(
      [
        'const W=7;',
        'function local(){const W=8; return <b style={{width:W}}/>}',
        'function early(){return <b style={{width:W}}/>; const W=8;}',
        'function typeOnly<W>(){return <b style={{width:W}}/>}',
        'function param(W:number){return <b style={{width:W}}/>}',
        'function mutable(){let W=8;return <b style={{width:W}}/>}',
      ].join('\n'),
    );
    expect(lead).toContain(message + '2 written');
    expect(lead).toMatch(
      /App\.tsx:2:\d+ \(style.width, declared on line 2\), App\.tsx:4:\d+ \(style.width, declared on line 1\)/,
    );
  });
  it('shows five deterministic use positions with no value or identifier disclosure', () => {
    const other = 'export const PRIVATE_NAME="8888px"; const v=<b style={{height:PRIVATE_NAME}}/>';
    const { lead } = check(
      'export const v=null',
      {},
      Object.fromEntries(['Z', 'D', 'F', 'C', 'A', 'B', 'E', 'G'].map((x) => [x + '.jsx', other])),
    );
    // D.jsx matches the scanner's existing declaration-file exclusion.
    expect(lead).toContain(message + '7 written');
    expect(lead.match(/[A-Z]\.jsx:/g)).toEqual(['A.jsx:', 'B.jsx:', 'C.jsx:', 'E.jsx:', 'F.jsx:']);
    expect(lead).toContain('and 2 more.');
    expect(lead).not.toMatch(/PRIVATE_NAME|8888/);
  });
  it('ignores dynamic expressions, slot contexts, computed lookalikes and scalar aliases', () => {
    const { lead } = check(
      [
        'const W=4; const H=W; const dynamic=String(W);',
        'const v=<><div style={{width:dynamic, padding:H, "--size":W, widthVariant:W, minWidth: W || 2}}/>',
        '<x style={{["margin"]:W}}/><Card slotProps={{root:{style:{height:W}}}}/>',
        '<div style={{gap:"4px",width:4}}/></>',
      ].join('\n'),
    );
    expect(lead).not.toContain(message);
  });
  it('omits declaration-only, shadowed and using bindings beside a real reference', () => {
    const { lead } = check(
      [
        'export declare const X=10; const S=3;',
        'const v=<i style={{height:X,width:S}}/>;',
        'function x(){using S=1;return <i style={{gap:S}}/>}',
        'namespace T {export declare const W=20;export const a=<i style={{width:W}}/>}',
      ].join('\n'),
    );
    expect(lead).toContain(message + '1 written');
    expect(lead).toContain('style.width, declared on line 1');
  });
  it('orders a nested JSX read inside a spread before later outer properties', () => {
    const { lead } = check(
      'const N=4; const v=<i style={{gap:N,...render(<b style={{top:N}}/>),bottom:N}}/>',
    );
    expect(lead.match(/style\.\w+,/g)).toEqual(['style.gap,', 'style.top,', 'style.bottom,']);
  });
  it('requires a same-file lexical const with a directly written layout value', () => {
    const { lead, report } = check(
      [
        'import {W} from "./Other";',
        'declare const AMBIENT=44;',
        'const V=3, A=V, C={width:V}, {width:D}=C;',
        'let L=5; var M=2; const Bad=1e999;',
        'const t=<i style={{top:W,left:AMBIENT,width:A,height:D,bottom:L,right:M,gap:Bad}}/>;',
        'async function use(){await using H=4;return <b style={{height:H}}/>}',
        'const s=<i style={{height:V+1,width:C.width, "--x-width":V,widthVariant:V,["top"]:V}} data={{padding:V}}/>;',
        'const o=<i style={C} sx={[{height:V}]} css={{"&:hover":{height:V}}}/>;',
      ].join('\n'),
      {},
      { 'Other.ts': 'export const W=15;' },
    );
    expect(report.coverage.parsedFiles).toBe(2);
    expect(lead).not.toContain(message);
  });
  it('respects allowlists, zeroes and full width, exclusions and syntax failures', () => {
    const { lead, report } = check(
      'const P="100%",Z=-0,H=8,W="var(--ds-size)",V="3px"; const v=<b style={{width:P,top:Z,height:H,left:W,gap:V}}/>',
      { allowlist: ['8px', '--ds-size', '3px'] },
      {
        '.dsconsumeignore': 'Ignored.tsx\n',
        'Ignored.tsx': 'const X=55; const v=<i style={{width:X}}/>',
        'Broken.tsx': 'const W=7; const x=<i style={{gap:W}}>',
      },
    );
    expect(report.coverage).toMatchObject({ eligibleFiles: 2, parsedFiles: 1 });
    expect(lead).not.toContain(message);
  });
});
