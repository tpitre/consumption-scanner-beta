// node scripts/beta-check.mjs [--scope] [path/to/.bin/dsconsume]
// Black-box check. Labels below are fixed independently of scanner internals.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { scope: { type: 'boolean' } },
});
assert(positionals.length <= 1, 'Expected at most one CLI path');
const cli = positionals.length
  ? resolve(positionals[0])
  : fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const manifest = {
  version: '1',
  packages: ['@shop/ui'],
  overrideProps: ['className', 'style', 'sx', 'css'],
  components: [
    { name: 'Button', export: 'Button', subpaths: ['@shop/ui/button'], replaces: ['button'] },
    { name: 'Checkbox', export: 'Checkbox', replaces: ['input[type=checkbox]'] },
  ],
};
const root = mkdtempSync(join(tmpdir(), 'dsconsume-beta-'));

function put(path, data) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, typeof data === 'string' ? data : JSON.stringify(data));
}

let runs = 0;
function scan(dir, tokens = false) {
  const target = `report-${++runs}.json`;
  const args = [
    cli,
    'scan',
    dir,
    '-m',
    'manifest.json',
    '-o',
    target,
    '--limit',
    '0',
    '--depth',
    '1',
  ];
  if (tokens) args.push('--tokens', 'catalog.json');
  const output = execFileSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
  const json = readFileSync(join(root, target), 'utf8');
  const report = JSON.parse(json);
  assert.equal(report.schemaVersion, tokens ? '2.0.0' : '1.0.0');
  return { report, output, json };
}

// Identity includes the site and classification. A wrong kind is both an extra
// prediction and a missed label. Duplicates must not cancel a missed finding.
function compare(title, expected, actual, sites) {
  const remaining = new Set(expected);
  assert.equal(remaining.size, expected.length);
  const extras = actual.filter((label) => !remaining.delete(label));
  const hits = expected.length - remaining.size;
  assert.deepEqual({ extra: extras, missed: [...remaining] }, { extra: [], missed: [] }, title);
  const negatives = sites - expected.length;
  console.log(
    [
      title,
      `accuracy ${hits + negatives}/${sites}`,
      `precision ${hits}/${actual.length}`,
      `recall ${hits}/${expected.length}`,
      `${negatives} negative sites`,
    ].join(' · '),
  );
}

function components() {
  // One tag per directory makes even clean DS sites observable via rollups.
  // Columns are directory, JSX expression, kind of site, expected finding.
  const sites = [
    ['plain', '<Button />', 'ds'],
    ['alias', '<Save style={{ width: 60 }} className="wide" />', 'ds', 'Button high'],
    ['namespace', '<UI.Checkbox sx={{ color: theme.ink }} />', 'ds', 'Checkbox medium'],
    ['subpath', '<Confirm className="toolbar" />', 'ds', 'Button low'],
    ['barrel', '<Action css={{ color: "#aa2244" }} />', 'ds', 'Button high'],
    ['empty', '<Button className="" style={{}} sx={null} />', 'ds'],
    ['loop', 'items.map(item => <Button key={item} />)', 'ds'],
    ['wrapper', '<Button {...props} />', 'ds'],
    ['native', '<button />', 'raw', 'Button raw'],
    ['literal', '<input type={"checkbox"} />', 'raw', 'Checkbox raw'],
    ['known-last', '<input {...props} type="checkbox" />', 'raw', 'Checkbox raw'],
    ['dynamic', '<input type={props.type} />'],
    ['spread-last', '<input type="checkbox" {...props} />'],
    ['other-input', '<input type="file" />'],
    ['layout', '<div className="container" />'],
    ['wrong-source', '<OtherButton className="wide" />'],
    ['unlisted', '<UI.Badge className="pill" />'],
    ['compound', '<Button.Group className="group" />'],
    ['shadow', 'items.map(Button => <Button className="local" />)'],
    ['consumer', '<Wrapper className="pass-through" />'],
    ['computed', '<Choice className="local" />'],
  ];
  const imports = [
    'import { Button, Button as Save } from "@shop/ui";',
    'import * as UI from "@shop/ui";',
    'import Confirm from "@shop/ui/button";',
    'import { Button as OtherButton } from "another-kit";',
    'import { Action } from "@/bridge";',
    'const Choice = enabled ? Button : OtherButton;',
  ].join('\n');
  put('mixed/bridge.ts', 'export { Button as Action } from "@shop/ui";');
  put('mixed/tsconfig.json', { compilerOptions: { paths: { '@/*': ['./*'] } } });
  for (const [id, expr] of sites) {
    const extra = id === 'consumer' ? 'import Wrapper from "../wrapper/view";\n' : '';
    put(`mixed/${id}/view.tsx`, imports + '\n' + extra + 'export default props => ' + expr + ';');
  }
  put('mixed/.dsconsumeignore', 'experimental/\n');
  put('mixed/design/package.json', { name: '@shop/ui' });
  for (const file of [
    'design/Source.tsx',
    'view.test.tsx',
    'view.stories.jsx',
    'generated/A.jsx',
    'experimental/A.jsx',
    'node_modules/A.jsx',
  ]) {
    put('mixed/' + file, 'export default () => <button />;');
  }

  const { report } = scan('mixed');
  assert.equal(report.coverage.parsedFiles, sites.length + 1);
  assert.deepEqual(report.coverage.failures, []);
  const scope = [];
  for (const { directory, dsInstances, rawEquivalents } of report.directories) {
    if (dsInstances) scope.push(directory + ' ds ' + dsInstances);
    if (rawEquivalents) scope.push(directory + ' raw ' + rawEquivalents);
  }
  compare(
    'Mapped JSX',
    sites.filter((r) => r[2]).map(([id, , kind]) => id + ' ' + kind + ' 1'),
    scope,
    sites.length,
  );
  const found = report.findings.map((f) => {
    const line = readFileSync(join(root, 'mixed', f.file), 'utf8').split('\n')[f.line - 1];
    assert(line.slice(f.column - 1).startsWith('<' + f.tag));
    assert(f.snippet.includes(f.tag) && f.suggestion.includes(f.component));
    return [f.file, f.component, f.severity ?? f.kind].join(' ');
  });
  compare(
    'Component findings',
    sites.filter((r) => r[3]).map(([id, , , label]) => id + '/view.tsx ' + label),
    found,
    sites.length,
  );
  assert.deepEqual(
    report.components.map((c) => [c.component, c.dsInstances, c.rawEquivalents]),
    [
      ['Button', 7, 1],
      ['Checkbox', 1, 2],
    ],
  );
  assert.equal(report.totals.meaningfulOverrides, 3);
  assert.equal(report.totals.lowOnlyOverrides, 1);
}

function tokenSites() {
  // One declaration per line. Empty labels are deliberate negatives.
  const rows = [
    ['padding: 8px', 'exact', '--ds-gap'],
    ['color: #202021', 'near', '--ds-ink'],
    ['height: 37px', 'unmatched'],
    ['color: var(--ds-gone)', 'ghost', '--ds-gone'],
    ['color: var(--ds-ink, #fff)'],
    ['margin: var(--local)'],
    ['border: 1px solid currentColor'],
    ['padding: 0'],
    ['width: 100%'],
    ['content: "12px"'],
    ['background: url("icon.svg#def")'],
    ['/* padding: 8px */'],
  ];
  put('styles/site.scss', rows.map(([css]) => '.site { ' + css + '; }').join('\n'));
  put(
    'styles/Card.jsx',
    'export const card = <div style={{ color: "#202020", margin: "var(--ds-gap)" }} />;',
  );
  const {
    report: { tokens },
  } = scan('styles', true);
  const expected = ['Card.jsx 1 exact --ds-ink'];
  rows.forEach(([, kind, token], i) => {
    if (kind) expected.push(['site.scss', i + 1, kind, token ?? '-'].join(' '));
  });
  const actual = tokens.findings.map((f) => {
    const line = readFileSync(join(root, 'styles', f.file), 'utf8').split('\n')[f.line - 1];
    assert(line.slice(f.column - 1).startsWith(f.value) && f.suggestion);
    return [f.file, f.line, f.kind, f.token ?? '-'].join(' ');
  });
  compare('Token findings', expected, actual, rows.length + 2);
  assert.deepEqual(tokens.references.map((r) => [r.file, r.line, r.token, r.verified]).sort(), [
    ['Card.jsx', 1, '--ds-gap', true],
    ['site.scss', 5, '--ds-ink', true],
    ['site.scss', 6, '--local', false],
  ]);
  assert.equal(tokens.totals.tokenUsage.value, 2 / 6);
}

function boundaries() {
  put('empty/Other.jsx', 'import {Button} from "another-kit"; export default () => <Button/>;');
  const empty = scan('empty', true);
  for (const rate of [
    empty.report.totals.adoption,
    empty.report.totals.overrideRate,
    empty.report.tokens.totals.tokenUsage,
  ]) {
    assert.equal(rate.value, null);
    assert(rate.reason);
  }
  if (values.scope) assert.match(empty.output, /No listed DS component resolved/);

  put('partial/Broken.tsx', 'const invalid = <button>');
  put(
    'partial/Other.jsx',
    'import {Button} from "another-kit"; export default () => <><Button/><button/></>;',
  );
  const partial = scan('partial');
  assert.equal(partial.report.coverage.parseRate.value, 0.5);
  assert.deepEqual(
    partial.report.coverage.failures.map((f) => f.file),
    ['Broken.tsx'],
  );
  assert.equal(partial.report.totals.rawEquivalents, 1);
  assert.equal(partial.report.totals.adoption.value, 0);
  assert.equal(partial.report.totals.overrideRate.value, null);
  assert(partial.report.totals.overrideRate.reason);
  assert.match(partial.output, /Not computed/);
  if (values.scope) {
    assert.match(partial.output, /No listed DS component resolved/);
    assert.match(partial.output, /Below 95% parse coverage/);
  }
}

function edits() {
  put(
    'cart/Checkout.jsx',
    'import { Button } from "@shop/ui"; export default () => <><Button/><Button style={{ display: "block" }}/></>;',
  );
  put('cart/Save.jsx', 'export default () => <button/>;');
  put('cart/cart.css', '.cart { color: var(--ds-ink); padding: 8px }');
  function check(adoption, clean, usage) {
    const result = scan('cart', true);
    const { totals, tokens } = result.report;
    assert.deepEqual(
      [totals.adoption.value, totals.overrideRate.value, tokens.totals.tokenUsage.value],
      [adoption, clean, usage],
    );
    return result;
  }
  check(2 / 3, 1 / 2, 1 / 2);
  put('cart/Save.jsx', 'import { Button } from "@shop/ui"; export default () => <Button/>;');
  check(1, 2 / 3, 1 / 2);
  put(
    'cart/Checkout.jsx',
    'import { Button } from "@shop/ui"; export default () => <><Button/><Button/></>;',
  );
  check(1, 1, 1 / 2);
  put('cart/cart.css', '.cart { color: var(--ds-ink); padding: var(--ds-gap) }');
  const last = check(1, 1, 1);
  if (values.scope) assert.match(last.output, /No mapped native alternatives found/);
  assert.equal(last.report.findings.length + last.report.tokens.findings.length, 0);
  assert.equal(scan('cart', true).json, last.json);
  console.log(
    'Three isolated edits · adoption 2/3 → 3/3 · override-free 1/2 → 3/3 · tokens 1/2 → 2/2',
  );
}

// One directory per scenario, including shared barrels and shadowing files.
// A scenario passes only if all three totals agree, even when its percentage looks plausible.
function bindings() {
  const load = (name) =>
    JSON.parse(
      readFileSync(new URL('../validation/controls/' + name + '.json', import.meta.url), 'utf8'),
    );
  const cases = load('cases');
  put('manifest.json', load('manifest'));
  for (const [name, scenario] of Object.entries(cases)) {
    put('binding/' + name + '/App.tsx', scenario.body);
    for (const [extra, file] of Object.entries(scenario.files))
      put('binding/' + name + '/' + extra, file);
  }
  const { report } = scan('binding');
  assert.deepEqual(report.coverage.failures, []);
  const observed = new Map(
    report.directories.map((d) => [
      d.directory,
      [d.dsInstances, d.rawEquivalents, d.meaningfulOverrides],
    ]),
  );
  const misses = Object.keys(cases).filter(
    (name) => JSON.stringify(cases[name].expected) !== JSON.stringify(observed.get(name)),
  );
  console.log(
    'Binding and selector scenarios · ' +
      (observed.size - misses.length) +
      '/' +
      Object.keys(cases).length +
      ' exact triples',
  );
  assert.deepEqual(misses, [], 'Mismatched cases: ' + misses.join(', '));
  assert.equal(observed.size, Object.keys(cases).length);
}

try {
  put('manifest.json', manifest);
  put('catalog.json', { '--ds-gap': '8px', '--ds-ink': '#202020' });
  console.log('Generated fixtures only. These counts do not estimate accuracy on real apps.');
  components();
  tokenSites();
  boundaries();
  edits();
  bindings();
  console.log(
    'Partial parse, exclusions and repeatability passed.' +
      (values.scope ? ' Scope warnings passed.' : ''),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
