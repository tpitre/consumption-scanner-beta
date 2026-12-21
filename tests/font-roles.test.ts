import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readManifest } from '../src/core/manifest.js';
import { reportV2Schema } from '../src/core/report.js';
import { scan } from '../src/scan.js';

function review(css: string, tokens: object) {
  const dir = mkdtempSync(join(tmpdir(), 'font-roles-'));
  try {
    writeFileSync(join(dir, 'ui.css'), '.a { ' + css + ' }');
    writeFileSync(join(dir, 'tokens.json'), JSON.stringify(tokens));
    const manifest = { ...readManifest('fixtures/acme.json'), tokens: { source: 'tokens.json' } };
    const { findings } = reportV2Schema.parse(scan(dir, manifest, 1, dir)).tokens;
    return findings
      .sort((a, b) => a.column - b.column)
      .map((f) => [f.property, f.value, f.token, ...f.alternatives]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('font roles in exact token recommendations', () => {
  it.each(['--ds-line-height', 'lineHeight', '--ds-lineheight', 'typography.lineHeight'])(
    'recognizes %s for line-height and keeps it out of unrelated size slots',
    (name) => {
      expect(
        review('line-height: 16px; font-size: 16px; height: 16px;', { [name]: '16px' }),
      ).toEqual([
        ['line-height', '16px', name],
        ['font-size', '16px', null],
        ['height', '16px', null],
      ]);
    },
  );

  it('rejects both swapped roles just as the longhands do', () => {
    expect(
      review('font-size: 16px; line-height: 24px; font: 16px/24px Arial;', {
        typography: { fontSize: '24px', lineHeight: '16px' },
      }),
    ).toEqual([
      ['font-size', '16px', null],
      ['line-height', '24px', null],
      ['font', '16px', null],
      ['font', '24px', null],
    ]);
  });

  it('keeps the weight, size and line height distinct even when values coincide', () => {
    expect(
      review('font: italic 700 16px /* separation */ / 16px Arial;', {
        typography: {
          fontWeight: 700,
          lineHeight: '16px',
          letterSpacing: '16px',
          fontSize: '16px',
        },
      }),
    ).toEqual([
      ['font', '700', 'typography.fontWeight'],
      ['font', '16px', 'typography.fontSize'],
      ['font', '16px', 'typography.lineHeight'],
    ]);
  });

  it('keeps ordinary sizes and neutral typography candidates in a shorthand without a slash', () => {
    expect(
      review('font: 16px "Arial/Book", sans-serif;', {
        typography: { lineHeight: '16px', fontSize: '16px', body: '16px' },
      }),
    ).toEqual([['font', '16px', 'typography.fontSize', 'typography.body']]);
  });

  it('does not infer roles for a nested calculation or mistake its division for the outer slash', () => {
    expect(
      review('font: calc(16px / 2) / 24px Arial;', {
        typography: { fontSize: '16px', lineHeight: '24px' },
      }),
    ).toEqual([
      ['font', '16px', null],
      ['font', '24px', 'typography.lineHeight'],
    ]);
  });
});
