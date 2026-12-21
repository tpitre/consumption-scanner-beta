import { Script } from 'node:vm';
import { expect, it } from 'vitest';
import { readManifest } from '../src/core/manifest.js';
import { renderReview } from '../src/reporters/review.js';
import { scanWithScope } from '../src/scan.js';

const manifest = readManifest('fixtures/acme.json');

// Run the report header, including the disclosure, without a browser dependency.
function header(html: string) {
  class Cell {
    textContent = '';
    hidden = true;
    children: Cell[] = [];
    append(...nodes: Cell[]) {
      this.children.push(...nodes);
    }
  }
  const ids = new Map<string, Cell>();
  const byId = (id: string) => {
    if (!ids.has(id)) ids.set(id, new Cell());
    return ids.get(id)!;
  };
  byId('scan').textContent = html.split('id="scan">')[1]!.split('</script>')[0]!;
  const script = html.split('<script>')[1]!.split('const answers =')[0]!;
  const document = { createElement: () => new Cell(), getElementById: byId };
  new Script(script).runInNewContext({ document });
  return {
    hidden: byId('counts').hidden,
    rows: byId('countRows').children.map((row) => row.children.map((cell) => cell.textContent)),
  };
}

it('shows every manifest label in order even when no findings are selected for review', () => {
  const { report, scope } = scanWithScope('fixtures/shop', {
    ...manifest,
    overrideProps: [],
    components: [
      { name: 'UnusedButton', export: 'LegacyButton', replaces: [] },
      ...manifest.components.map((c) => ({ ...c, replaces: [] })),
    ],
  });
  expect(report.findings).toEqual([]);
  const html = renderReview(report, scope);
  expect(header(html)).toEqual({
    hidden: false,
    rows: [
      ['UnusedButton', '0', '0'],
      ['Button', '3', '0'],
      ['Checkbox', '1', '0'],
    ],
  });
  expect(html).toContain('Component counts');
  expect(html).toContain('inspect --package');
});

it('keeps native and system counts separate, including class-only and override sites', () => {
  const { report, scope } = scanWithScope('fixtures/shop', manifest);
  const data = header(renderReview(report, scope));
  expect(data.hidden).toBe(false);
  expect(data.rows).toEqual(
    report.components.map((c) => [c.component, String(c.dsInstances), String(c.rawEquivalents)]),
  );
});

it('omits the disclosure for token-only reviews', () => {
  const { report, scope } = scanWithScope('fixtures/shop', {
    ...manifest,
    components: [],
    tokens: {},
  });
  expect(header(renderReview(report, scope))).toEqual({ hidden: true, rows: [] });
});
