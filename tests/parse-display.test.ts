import { Script } from 'node:vm';
import { expect, it } from 'vitest';
import { readManifest } from '../src/core/manifest.js';
import { renderReview } from '../src/reporters/review.js';
import { renderTerminal } from '../src/reporters/terminal.js';
import { scanWithScope } from '../src/scan.js';

const { report, scope } = scanWithScope('fixtures/shop', {
  ...readManifest('fixtures/acme.json'),
  tokens: {},
});

// Run the actual inline metric renderer with a small text-only DOM.
function metrics(html: string, field = 1) {
  const values: Record<string, string> = {};
  class Element {
    textContent = '';
    children: Element[] = [];
    append(...nodes: Element[]) {
      this.children.push(...nodes);
    }
  }
  const scan = html.split('id="scan">')[1]!.split('</script>')[0]!;
  const header = html.split('<script>')[1]!.split('const [lead, ...notes]')[0]!;
  const container = new Element();
  const document = {
    createElement: () => new Element(),
    getElementById(id: string) {
      if (id === 'scan') return { textContent: scan };
      return id === 'metrics' ? container : new Element();
    },
  };
  new Script(header).runInNewContext({ document });
  for (const { children } of container.children)
    values[children[0]!.textContent] = children[field]!.textContent;
  return values;
}

it.each([
  { props: ['style', 'className'], message: 'Only an explicit style prop can lower this score.' },
  { props: ['style', 'sx'], message: 'Only explicit style or sx props can lower this score.' },
  {
    props: ['style', 'sx', 'className', 'css'],
    message: 'Only explicit style, sx or css props can lower this score.',
  },
  { props: ['styles'], message: 'Only an explicit styles prop can lower this score.' },
  {
    props: ['UNSAFE_width', 'UNSAFE_height', 'styles', '_text', 'css'],
    message:
      'Only explicit UNSAFE_width, UNSAFE_height, styles, _text or css props can lower this score.',
  },
  {
    props: ['style', 'sx', 'css', 'bg', 'w', 'h'],
    message: 'Only explicit props listed in overrideProps can lower this score.',
  },
  {
    props: ['custom'.repeat(20)],
    message: 'Only explicit props listed in overrideProps can lower this score.',
  },
  {
    props: ['className'],
    message: 'Only className is checked. With these settings, this score is always 100%.',
  },
  {
    props: [],
    message: 'No override props are checked. With these settings, this score is always 100%.',
  },
])('shows the applicable override policy next to both scores ($props)', ({ props, message }) => {
  const { report, scope } = scanWithScope('fixtures/shop', {
    ...readManifest('fixtures/acme.json'),
    overrideProps: props,
  });
  const cli = renderTerminal(report, 0, scope);
  const description = metrics(renderReview(report, scope), 2)['Override-free'];
  const start = cli.split('Override-free usage ')[1]!.split('\n');
  expect.soft(start[1]).toBe('  ' + message);
  expect.soft(description).toContain(message);
  expect(JSON.stringify(report)).not.toContain(message);
});

it.each([
  [968, 1019, '<95%', '<95%'],
  [969, 1020, '95.00%', '95%'],
  [970, 1021, '>95%', '>95%'],
  [18, 19, '94.74%', '94.74%'],
  [20, 21, '95.24%', '95.24%'],
  [0, 1, '0%', '0%'],
  [1, 1, '100%', '100%'],
] as const)(
  'displays %i/%i parsed on the correct side of the floor',
  (parsedFiles, eligibleFiles, cli, page) => {
    if (report.schemaVersion !== '2.0.0') throw Error('Token fixture required');
    const parseRate = { value: parsedFiles / eligibleFiles, reason: null };
    const coverage = { parsedFiles, eligibleFiles, parseRate, failures: [] };
    const data = {
      ...report,
      coverage,
      totals: { ...report.totals, adoption: parseRate, overrideRate: parseRate },
      tokens: {
        ...report.tokens,
        stylesheets: coverage,
        totals: { ...report.tokens.totals, tokenUsage: parseRate },
      },
    };
    const text = renderTerminal(data, 0, scope);
    const cards = metrics(renderReview(data, scope));
    const counts = parsedFiles + '/' + eligibleFiles;
    expect.soft(text).toContain('Parsed ' + counts + ' files  ·  ' + cli + '\n');
    expect.soft(text).toContain('Stylesheets parsed  ' + counts + '  ·  ' + cli + '\n');
    expect.soft(cards['Source parsed']).toBe(page);
    expect.soft(cards['Styles parsed']).toBe(page);
    const ordinary = page.startsWith('<') || page.startsWith('>');
    expect(cards['Mapped adoption']).toBe(ordinary ? '95%' : page);
    expect(cards['Override-free']).toBe(ordinary ? '95%' : page);
    expect(cards['Token usage']).toBe(ordinary ? '95%' : page);
    expect(text).toContain('Mapped adoption     ' + (ordinary ? '95.00%' : cli) + '  (');
  },
);
