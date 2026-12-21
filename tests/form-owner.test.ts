import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { manifestSchema } from '../src/core/manifest.js';
import { scanWithScope } from '../src/scan.js';
import { renderReview } from '../src/reporters/review.js';
import { renderTerminal } from '../src/reporters/terminal.js';

function sample(tags: string) {
  const root = mkdtempSync(join(tmpdir(), 'dsconsume-form-'));
  try {
    writeFileSync(
      join(root, 'Panel.tsx'),
      "import { Button } from '@app/ui';\nconst page=<>" + tags + '</>;',
    );
    const manifest = manifestSchema.parse({
      version: '1',
      packages: ['@app/ui'],
      overrideProps: ['className'],
      components: [
        {
          name: 'Button',
          export: 'Button',
          replaces: ['button'],
          namedSubpaths: ['@app/ui/buttons'],
        },
      ],
    });
    const { report, scope, inventory } = scanWithScope(root, manifest, 1, root, true);
    const page = JSON.parse(
      renderReview(report, scope, 'owner-01').split('id="scan">')[1]!.split('</script>')[0]!,
    );
    const terminal = renderTerminal(report, 20, scope);
    expect(page.items).toEqual(report.findings);
    for (const item of report.findings) expect(terminal).toContain(item.suggestion);
    return { report, inventory, page, advice: report.findings.map((x) => x.suggestion) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it.each([
  'type="submit" hidden form="profile" ref={save}',
  'ref={el => register(el)} form={targetId} type="SUBMIT"',
  'form={targetId} ref={save} {...extra}',
  'form={targetId} ref={save} role="switch" aria-checked={active}',
])('calls for a form and ref check on a native button with %s', (props) => {
  const { report, inventory, page, advice } = sample(
    '<button ' + props + '>Save</button><Button/>',
  );
  expect(report.totals).toMatchObject({
    dsInstances: 1,
    rawEquivalents: 1,
    adoption: { value: 0.5 },
  });
  expect(inventory?.sites.map((x) => [x.kind, x.findingNumber])).toEqual([
    ['raw', 1],
    ['ds', null],
  ]);
  expect(page.sample).toEqual([0]);
  expect(advice[0]).toContain('form owner');
  expect(advice[0]).toContain('ref reaches the button');
  expect(advice[0]).toContain('programmatic');
  expect(advice[0]).toContain('Check the import');
  if (props.includes('switch')) expect(advice[0]).toContain('role="switch"');
});

it('checks the form owner without inventing a ref or claiming an effective type', () => {
  const { advice } = sample('<button form={target} type={action} />');
  expect(advice[0]).toContain('form owner');
  expect(advice[0]).not.toMatch(/\bref\b|programmatic/);
});

it('keeps ordinary buttons, a spread alone, unrelated attributes and mapped controls separate', () => {
  const { advice, report } = sample(
    '<button type="submit"/><button ref={focus}/><button formAction="save"/><button {...attrs}/><Button form="profile" ref={save} className="compact"/><Other form="profile" ref={save}/>',
  );
  expect(report.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 4, lowOnlyOverrides: 1 });
  expect(advice).toHaveLength(5);
  for (const text of advice) expect(text).not.toMatch(/form owner|programmatic/);
});
