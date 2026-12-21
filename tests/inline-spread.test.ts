import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { Manifest } from '../src/core/manifest.js';
import { inspect, renderInventory } from '../src/inspect.js';
import { renderReview } from '../src/reporters/review.js';
import { renderTerminal } from '../src/reporters/terminal.js';
import { scanWithScope } from '../src/scan.js';

const policy: Manifest = {
  version: '1',
  packages: ['@acme/ds'],
  components: [{ name: 'Button', export: 'Button', replaces: ['button'] }],
  overrideProps: ['style', 'sx', 'className'],
};

function sample(tags: string[], manifest = policy, extra: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsconsume-spread-'));
  try {
    const source = [
      "import { Button, Button as Save, Badge } from '@acme/ds';",
      'const view = <>',
      ...tags,
      '</>;',
    ].join('\n');
    writeFileSync(join(root, 'App.tsx'), source);
    for (const [file, body] of Object.entries(extra)) writeFileSync(join(root, file), body);
    const { report, scope, inventory } = scanWithScope(root, manifest, 2, root, true);
    const html = renderReview(report, scope, 'spread-check');
    const data = JSON.parse(html.split('id="scan">')[1]!.split('</script>')[0]!);
    const mapped = inspect(root, manifest);
    return {
      report,
      inventory,
      data,
      notes: scope.messages.join('\n'),
      output: renderTerminal(report, 0, scope),
      mapped: renderInventory(mapped, 20),
      short: renderInventory(mapped, 1),
      draft: renderInventory(inspect(root, '@acme/ds'), 20),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it('distinguishes a hidden style from its removal with no findings or score changes', () => {
  const hidden = sample(['  <Button {...{ style: { padding: 16 } }}>Save</Button>']);
  const removed = sample(['  <Button>Save</Button>']);
  expect(hidden.report).toEqual(removed.report);
  expect(hidden.report.totals.overrideRate.value).toBe(1);
  expect(hidden.report.findings).toEqual([]);
  expect(hidden.inventory?.sites).toEqual(removed.inventory?.sites);
  expect(hidden.inventory?.parsedSourceSha256).not.toBe(removed.inventory?.parsedSourceSha256);
  expect(hidden.data.items).toEqual([]);
  expect(hidden.data.sample).toEqual([]);
  expect(hidden.draft).toBe(removed.draft);
  expect(removed.notes).not.toContain('inline spread');
  for (const text of [hidden.mapped, hidden.output, hidden.notes]) {
    expect(text).toContain('1 mapped JSX site names a configured style prop in an inline spread');
    expect(text).toContain('App.tsx:3:3 <Button> style');
    expect(text).not.toContain('padding');
  }
  expect(hidden.data.scope.messages[0]).toContain('The override score checks direct props only');
  expect(hidden.data.scope.messages.join(' ')).toContain('App.tsx:3:3 <Button> style');
});

it('checks the last written key separately for each prop and counts each opening once', () => {
  const result = sample([
    '<Save style={{ padding: 16 }} {...{ "style": null }} />',
    '<Button {...{ style, sx: theme }} style={undefined} />',
    '<Button {...{ style: first }} {...{ style: second }} {...other} />',
    '<Button {...({ ["className"]: "dense" } as const)} />',
    '<Button {...{ style }} style={{ padding: 4 }} />',
    '<Button className="primary" {...{ style, sx: theme }} />',
  ]);
  expect(result.report.totals).toMatchObject({
    dsInstances: 6,
    meaningfulOverrides: 2,
    lowOnlyOverrides: 1,
  });
  expect(result.report.findings.map((f) => [f.line, f.kind === 'override' && f.severity])).toEqual([
    [3, 'high'],
    [7, 'high'],
    [8, 'low'],
  ]);
  expect(result.data.items).toEqual(result.report.findings);
  expect(result.data.order).toEqual([0, 1, 2]);
  expect(result.inventory?.sites.map((s) => s.findingNumber)).toEqual([1, null, null, null, 2, 3]);
  expect(result.mapped).toContain(
    '5 mapped JSX sites name configured style props in inline spreads',
  );
  for (const example of [
    'App.tsx:3:1 <Save> style',
    'App.tsx:4:1 <Button> sx',
    'App.tsx:5:1 <Button> style',
    'App.tsx:6:1 <Button> className',
    'App.tsx:8:1 <Button> style, sx',
  ])
    expect(result.mapped).toContain(example);
  expect(result.mapped).not.toContain('App.tsx:7:1');
  expect(result.notes).not.toContain('App.tsx:8:1');
  expect(result.short).toContain('4 more sites');
  expect(result.short).not.toContain('App.tsx:4:1');
});

it('does not infer spread keys from unknown objects or override a later direct write', () => {
  const result = sample([
    '<Button {...props} />',
    '<Button {...{ options: { style: value }, id }} />',
    '<Button {...{ [field]: value }} />',
    '<Button {...{ style }} {...props} style={undefined} />',
    '<Button {...{ style }} style={{ padding: 16 }} />',
    '<Button style={{ padding: 16 }} {...props} />',
  ]);
  expect(result.report.totals).toMatchObject({ dsInstances: 6, meaningfulOverrides: 2 });
  for (const text of [result.mapped, result.notes, result.output])
    expect(text).not.toContain('inline spread');
});

it('excludes native, unmapped, ignored, failed and unconfigured uses', () => {
  const source = "import { Button } from '@acme/ds'; const v=<Button {...{style}}/>;";
  const result = sample(
    ['<button {...{style}} />', '<Badge {...{style}} />', '<Button {...{color}} />'],
    policy,
    { 'ignored.test.tsx': source, 'failed.tsx': source + ' <' },
  );
  expect(result.report.coverage).toMatchObject({ eligibleFiles: 2, parsedFiles: 1 });
  expect(result.report.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 1 });
  for (const text of [result.draft, result.mapped, result.notes, result.output])
    expect(text).not.toContain('inline spread');
});

it('uses the approved prop names even when the policy checks className alone', () => {
  const result = sample(['<Button {...{style}} />', '<Button {...{className}} />'], {
    ...policy,
    overrideProps: ['className'],
  });
  expect(result.report.findings).toEqual([]);
  expect(result.output).toContain('Only className is checked.');
  expect(result.notes).toContain('App.tsx:4:1 <Button> className');
  expect(result.notes).not.toContain('App.tsx:3:1');
});
