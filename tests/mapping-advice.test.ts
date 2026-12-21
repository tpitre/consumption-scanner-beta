import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { manifestSchema, type Manifest } from '../src/core/manifest.js';
import { scan } from '../src/scan.js';

function review(entry: Omit<Manifest['components'][number], 'replaces'>, tags: string) {
  const dir = mkdtempSync(join(tmpdir(), 'mapping-advice-'));
  try {
    writeFileSync(
      join(dir, 'App.tsx'),
      "import { Button as Save } from '@new/ui'; export const view=<>" + tags + '</>',
    );
    return scan(
      dir,
      manifestSchema.parse({
        version: '1',
        packages: ['@old/ui', '@new/ui'],
        overrideProps: ['style'],
        components: [{ ...entry, replaces: ['button', 'a[target=_blank]'] }],
      }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const alias = { name: 'NewButton', export: 'Button', package: '@new/ui' };
describe('recommendations for mappings with distinct reporting labels', () => {
  it('keeps label accounting and names the configured export and actual JSX use', () => {
    const result = review(alias, '<button/><Save style={{padding:4}}/>');
    expect(result.totals).toMatchObject({
      rawEquivalents: 1,
      dsInstances: 1,
      meaningfulOverrides: 1,
    });
    expect(result.findings.map((f) => f.component)).toEqual(['NewButton', 'NewButton']);
    const [raw, use] = result.findings;
    expect(raw!.suggestion).toContain(
      'the Button export from @new/ui (reported as NewButton) for <button>',
    );
    expect(use!.suggestion).toContain('Check the Save API and theme');
  });
  it('retains role and new tab cautions without inventing a JSX name', () => {
    const result = review(alias, '<button role="switch"/><a target="_blank"/>');
    expect(result.findings).toHaveLength(2);
    expect(result.findings[0]!.suggestion).toContain('keyboard, focus and ARIA');
    expect(result.findings[1]!.suggestion).toContain('new tab and rel');
    for (const f of result.findings)
      expect(f.suggestion).toContain('the Button export from @new/ui (reported as NewButton)');
  });
  it('does not choose an import name or one package for a shared default', () => {
    const result = review({ name: 'Shared', export: 'default' }, '<button/>');
    expect(result.findings[0]!.suggestion).toContain(
      'the default export (reported as Shared) for <button>',
    );
  });
  it('preserves advice for matching export names', () => {
    const result = review({ ...alias, name: 'Button' }, '<button/>');
    expect(result.findings[0]!.suggestion).toBe(
      'Consider the Button export from @new/ui for <button>. Check type, disabled behavior, focus and handlers before switching controls.',
    );
  });
  it('names the actual entry points for subpath-only replacements', () => {
    const named = review(
      { ...alias, name: 'Button', includePackageRoot: false, namedSubpaths: ['@new/ui/modern'] },
      '<button/><Save/>',
    );
    expect(named.totals).toMatchObject({ dsInstances: 0, rawEquivalents: 1 });
    expect(named.findings[0]!.suggestion).toContain('the Button export from @new/ui/modern');
    const compound = review(
      {
        name: 'NewItem',
        export: 'Menu.Item',
        package: '@new/ui',
        includePackageRoot: false,
        subpaths: ['@new/ui/Menu'],
        namedSubpaths: ['@new/ui/modern'],
      },
      '<button/>',
    );
    expect(compound.findings[0]!.suggestion).toContain(
      'the Menu.Item member from @new/ui/modern or the Item member of the default export from @new/ui/Menu (reported as NewItem)',
    );
  });
});
