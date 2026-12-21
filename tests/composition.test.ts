import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { inspect, renderInventory } from '../src/inspect.js';
import { scanWithScope } from '../src/scan.js';
import type { Manifest } from '../src/core/manifest.js';

const manifest: Manifest = {
  version: 'composition-policy',
  packages: ['@chakra-ui/react'],
  components: [
    { name: 'Button', export: 'Button', replaces: ['button'] },
    { name: 'Link', export: 'Link', replaces: ['a'] },
    { name: 'PaginationItem', export: 'Pagination.Item', replaces: [] },
  ],
  overrideProps: ['style'],
};

function sample(files: Record<string, string>, run: (root: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'dsconsume-composition-'));
  try {
    for (const [file, body] of Object.entries(files)) {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
    }
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const guidance = 'Check the library composition contract and forwarded ref, props and handlers';

it('surfaces written composition and qualifies direct native child advice without changing site credit', () => {
  sample(
    {
      'App.tsx': [
        "import { Button, Link, Pagination } from '@chakra-ui/react';",
        "import { Button as Unrelated } from '@other/ui';",
        'const Local = () => null;',
        'const view = <>',
        '<Button asChild><button aria-pressed="true" /></Button>',
        '<Pagination.Item asChild><Button /></Pagination.Item>',
        '<Link asChild={true}><a href="/foo" /></Link>',
        '<Button asChild {...props}><button /></Button>',
        '<Button {...props} asChild><button /></Button>',
        '<Button asChild={false}><button /></Button>',
        '<Button asChild={dynamic}><button /></Button>',
        '<Button asChild>{maybe}<button /></Button>',
        '<Button asChild><button /><button /></Button>',
        '<Unrelated asChild><button /></Unrelated>',
        '<Local asChild><button /></Local>',
        '<button />',
        '</>;',
      ].join('\n'),
      'ignored.test.tsx':
        "import { Button } from '@chakra-ui/react'; const t = <Button asChild><button/></Button>;",
      'failed.tsx':
        "import { Button } from '@chakra-ui/react'; const t = <Button asChild><button/></Button>; <",
    },
    (root) => {
      const { report, scope, inventory } = scanWithScope(root, manifest, 1, root, true);
      expect(report.coverage).toMatchObject({ eligibleFiles: 2, parsedFiles: 1 });
      expect(report.totals).toMatchObject({
        dsInstances: 10,
        rawEquivalents: 12,
        meaningfulOverrides: 0,
      });
      expect(inventory?.sites).toHaveLength(22);
      expect(report.findings).toHaveLength(12);
      expect(
        report.findings.filter((f) => f.suggestion.includes(guidance)).map((f) => f.line),
      ).toEqual([5, 7, 9]);
      expect(report.findings[0]!.suggestion).toContain('aria-pressed');
      expect(report.findings[1]!.suggestion).toContain('link destination');
      const text = scope.messages.join('\n');
      expect(text).toContain('7 mapped JSX sites have a written true asChild prop');
      expect(text).toContain('Multiple written JSX sites can compose one rendered element');
      expect(text).toContain('App.tsx:5:1 <Button> direct child <button>');
      expect(text).toContain(
        'App.tsx:8:1 <Button> direct child <button> (later spread may change asChild)',
      );
      const output = renderInventory(inspect(root, manifest), 100);
      expect(output).toContain('7 mapped JSX sites have a written true asChild prop');
      expect(output).toContain('App.tsx:6:1 <Pagination.Item> direct child <Button>');
      expect(output).not.toContain('ignored.test.tsx');
    },
  );
});

it('uses the last explicit boolean attribute and refuses uncertain or indirect child attribution', () => {
  sample(
    {
      'App.tsx': [
        "import { Button } from '@chakra-ui/react';",
        'const view = <>',
        '<Button asChild {...{id: "safe"}}><button /></Button>',
        '<Button asChild {...{asChild: false}}><button /></Button>',
        '<Button asChild={true as boolean}>{/*comment*/}<button /></Button>',
        '<Button asChild><><button /></></Button>',
        '<Button asChild={false}><button /></Button>',
        '<Button asChild="true"><button /></Button>',
        '<Button asChild asChild={false}><button /></Button>',
        '<Button asChild={false} asChild><button /></Button>',
        '</>;',
      ].join('\n'),
    },
    (root) => {
      const { report, scope } = scanWithScope(root, manifest);
      expect(report.totals).toMatchObject({ dsInstances: 8, rawEquivalents: 8 });
      expect(
        report.findings.filter((f) => f.suggestion.includes(guidance)).map((f) => f.line),
      ).toEqual([3, 5, 10]);
      const output = renderInventory(inspect(root, manifest), 100);
      expect(output).toContain('5 mapped JSX sites have a written true asChild prop');
      expect(output).toContain(
        'App.tsx:4:1 <Button> direct child <button> (later spread may change asChild)',
      );
      expect(output).toContain('App.tsx:6:1 <Button> (no single written JSX child)');
      expect(scope.messages[0]).toContain('5 mapped JSX sites have a written true asChild prop');
    },
  );
});
