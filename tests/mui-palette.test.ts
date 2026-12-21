import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { manifestSchema, type TokenOptions } from '../src/core/manifest.js';
import { reportV2Schema } from '../src/core/report.js';
import { scanWithScope } from '../src/scan.js';

const primary = 'import {Box} from "@mui/material";';
const colors = {
  'palette.rim': '#293543',
  'palette.note.400': '#eda235',
  'palette.grey': '#3344ab',
  'palette.red': '#00aabb',
  'palette.broken': '{palette.oops}',
  'spacing.2': '16px',
};
function sample(
  lines: string[],
  files: Record<string, string> = {},
  tokens: TokenOptions = { source: 'catalog.json' },
  packages = ['@mui/material', '@mui/system'],
) {
  const dir = mkdtempSync(join(tmpdir(), 'scanner-palette-'));
  try {
    const manifest = manifestSchema.parse({
      version: 'palette-check',
      packages,
      overrideProps: ['sx'],
      components: [],
      tokens,
    });
    const app = join(dir, 'app');
    writeFileSync(join(dir, 'catalog.json'), JSON.stringify(colors));
    for (const [file, text] of Object.entries({ 'View.tsx': lines.join('\n'), ...files })) {
      const dest = join(app, file);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, text);
    }
    const { report, scope } = scanWithScope(app, manifest, 1, dir);
    expect(report.coverage.failures).toEqual([]);
    expect(report.totals.dsInstances).toBe(0);
    return { ...reportV2Schema.parse(report).tokens, messages: scope.messages.join(' ') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('MUI implicit palette strings in sx', () => {
  it.each([
    'color',
    'backgroundColor',
    'bgcolor',
    'outlineColor',
    'borderColor',
    'borderTopColor',
    'borderBottomColor',
    'borderLeftColor',
    'borderRightColor',
  ])('uses the exact catalog path for %s without a component mapping', (property) => {
    const one = '<Box sx={{ ' + property + ': "rim" }} />;';
    const nested = '<Box sx={{ "&:focus": { ' + property + ': {xs: "note.400", md: "rim"} } }} />;';
    const { references, totals } = sample([primary, one, nested]);
    expect(references.map((r) => [r.line, r.column, r.token, r.verified, r.property])).toEqual([
      [2, one.indexOf('rim') + 1, 'palette.rim', true, property],
      [3, nested.indexOf('note.400') + 1, 'palette.note.400', true, property],
      [3, nested.indexOf('rim') + 1, 'palette.rim', true, property],
    ]);
    expect(totals).toMatchObject({ tokenized: 3, hardcoded: 0, tokenUsage: { value: 1 } });
  });

  it.each([
    'fill',
    'stroke',
    'background',
    'backgroundImage',
    'accentColor',
    'caretColor',
    'textDecorationColor',
    'border-color',
    'Color',
    'bgColor',
  ])('does not turn %s into a palette lookup', (property) => {
    const { references, findings } = sample([
      primary,
      '<Box sx={{ "' + property + '": "note.400" }} />;',
      '<Box sx={{ "' + property + '": "#abc123" }} />;',
      '<Box sx={t=>({ "' + property + '": t.palette.rim })} />;',
    ]);
    expect(references.map((r) => [r.line, r.token])).toEqual([[4, 'palette.rim']]);
    expect(findings.map((f) => [f.line, f.value])).toEqual([[3, '#abc123']]);
  });

  it('resolves only MUI value bindings through package aliases, barrels, namespaces and subpaths', () => {
    const { references } = sample(
      [
        'import {Panel} from "./ui";',
        'import * as System from "@mui/system";',
        'import {Typography as Text} from "ui-alias";',
        'import {Box as Other} from "other";',
        'import {ThemeProvider} from "@mui/system";',
        'import type {Stack} from "@mui/material";',
        'import {Box as box} from "@mui/material";',
        'const Alias = (Panel as typeof Panel);',
        '<Alias sx={{color:"rim"}}/>;',
        '<System.Stack sx={{color:"note.400"}}/>;',
        '<Text sx={{color:"rim"}}/>;',
        '<Other sx={{color:"note.400"}}/>;',
        '<ThemeProvider sx={{color:"note.400"}}/>;',
        '<Stack sx={{color:"note.400"}}/>;',
        'function shadow(Panel: any){return <Panel sx={{color:"note.400"}}/>;}',
        '<box sx={{color:"note.400"}}/>;',
        '<div sx={{color:"note.400"}}/>;',
      ],
      {
        'ui.ts': 'export {default as Panel} from "@mui/material/Paper";',
        'package.json': '{"dependencies":{"ui-alias":"npm:@mui/material@9"}}',
      },
    );
    expect(references.map((r) => [r.line, r.token])).toEqual([
      [9, 'palette.rim'],
      [10, 'palette.note.400'],
      [11, 'palette.rim'],
    ]);
  });
  it('honors a local redirect and a competing star before trusting the package name', () => {
    const { references } = sample(
      [
        primary,
        'import {Stack} from "./barrel";',
        'import Grid from "@mui/system/Grid";',
        '<Box sx={{color:"note.400"}}/>;',
        '<Stack sx={{color:"note.400"}}/>;',
        '<Grid sx={{color:"rim"}}/>;',
      ],
      {
        'tsconfig.json': '{"compilerOptions":{"paths":{"@mui/material":["./mock"]}}}',
        'mock.ts': 'export const Box = () => null;',
        'barrel.ts': 'export * from "@mui/system";export * from "unrelated";',
      },
    );
    expect(references.map((r) => r.line)).toEqual([6]);
  });
  it('keeps implicit colors out of native style, unknown slots, custom components and non-MUI scans', () => {
    const code = [
      primary,
      'const Local = () => null;',
      '<Box style={{color:"note.400"}} css={{color:"note.400"}}/>;',
      '<Box slotProps={{root:{sx:{color:"note.400"}}}}/>;',
      '<Local sx={{color:"note.400"}}/>;',
      '<Box sx={{color:"rim", backgroundColor:"note.400"}}/>;',
    ];
    expect(sample(code).references.map((r) => r.line)).toEqual([6, 6]);
    expect(sample(code, {}, { source: 'catalog.json' }, ['@company/ui']).references).toEqual([]);
  });
  it('keeps count-only and partial catalog semantics, including caller-specified prefixes', () => {
    const code = [
      primary,
      '<Box sx={{color:"rim", bgcolor:"absent.500", outlineColor:"unknown",borderColor:"broken"}}/>;',
    ];
    const bare = sample(code, {}, {});
    expect(bare.references.map((r) => [r.token, r.verified])).toEqual([
      ['palette.absent.500', false],
    ]);
    expect(bare.totals.tokenUsage.value).toBeNull();
    const partial = sample(code);
    expect(partial.references.map((r) => [r.token, r.verified])).toEqual([
      ['palette.rim', true],
      ['palette.absent.500', false],
      ['palette.broken', false],
    ]);
    const strict = sample(code, {}, { source: 'catalog.json', prefixes: ['palette.'] });
    expect(strict.findings.map((f) => [f.kind, f.token])).toEqual([
      ['ghost', 'palette.absent.500'],
      ['ghost', 'palette.broken'],
    ]);
  });
  it('preserves explicit names, numeric spacing and allowlist exclusions', () => {
    const code = [
      primary,
      'const base = {outlineColor:"rim", p:2};',
      '<Box sx={t=>[base,{...base, color:"note.400", fill:t.palette.note[400]}]}/>;',
    ];
    const { references, totals } = sample(
      code,
      {},
      { source: 'catalog.json', allowlist: ['palette.rim', 'note.400'] },
    );
    expect(references.map((r) => r.token)).toEqual(['spacing.2', 'palette.note.400']);
    expect(totals.tokenized).toBe(2);
  });
  it('preserves the grey transform on color aliases and checks catalog hits before ordinary CSS colors', () => {
    const t = sample([
      primary,
      '<Box sx={{color:"grey", bgcolor:"grey", backgroundColor:"grey"}}/>;',
      '<Box sx={{outlineColor:"grey", color:"red"}}/>;',
      '<Box sx={{color:"currentColor",borderColor:"transparent"}}/>;',
    ]);
    expect(t.references.map((r) => [r.property, r.token])).toEqual([
      ['outlineColor', 'palette.grey'],
      ['color', 'palette.red'],
    ]);
    expect(t.findings.map((f) => f.value)).toEqual(['grey', 'grey', 'grey', 'transparent']);
  });
  it.each([false, true])(
    'checks a declaration used by different sx renderers in either order (reversed %s)',
    (reverse) => {
      const calls = ['<Box sx={shared}/>;', '<Local sx={shared}/>;'];
      const t = sample([
        primary,
        'const Local = () => null;',
        'const shared={color:"note.400",outlineColor:"rim", padding:"12px"};',
        ...(reverse ? calls.reverse() : calls),
      ]);
      expect(t.references).toEqual([]);
      expect(t.findings.map((f) => f.value)).toEqual(['12px']);
      expect(t.messages).toMatch(/2 shared style values excluded.*View.tsx:3/);
    },
  );
  it('counts repeated uses of the same declaration once', () => {
    const t = sample([
      primary,
      'const base = {color:"rim"};',
      '<Box sx={base}/>;',
      '<Box sx={{...base}}/>;',
      '<Box sx={[base,base]}/>;',
    ]);
    expect(t.references.map((r) => r.token)).toEqual(['palette.rim']);
    expect(t.messages).not.toContain('shared style');
  });
});
