import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { manifestSchema } from '../src/core/manifest.js';
import { inspect } from '../src/inspect.js';
import { renderTerminal } from '../src/reporters/terminal.js';
import { renderReview } from '../src/reporters/review.js';
import { scanWithScope } from '../src/scan.js';

const dirs: string[] = [];
function temp() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'finding evidence ')));
  dirs.push(root);
  return root;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(tags: string, name = 'Button') {
  const root = temp();
  writeFileSync(
    join(root, 'App.tsx'),
    [
      'import { ' + name + ' as Save } from "@ui/core";',
      'const row = {width: 24};',
      'const box = {height: "20px"};',
      'const view = <>' + tags + '</>;',
    ].join('\n'),
  );
  const manifest = manifestSchema.parse({
    version: '1',
    packages: ['@ui/core'],
    overrideProps: ['style', 'sx', 'css', 'className'],
    components: [
      { name, export: name, replaces: ['button', 'a[role=button]'] },
      { name: 'Link', export: 'Link', replaces: ['a'] },
      { name: 'Field', export: 'Field', replaces: ['input'] },
      { name: 'Check', export: 'Check', replaces: ['input[type=checkbox]'] },
      {
        name: 'Panel',
        export: 'Panel',
        replaces: ['div[data-kind="a&b"]', 'div[data-kind="©π😀"]'],
      },
    ],
  });
  const { report, scope } = scanWithScope(root, manifest);
  expect(report.coverage.parsedFiles).toBe(1);
  return {
    report,
    scope,
    inventory: inspect(root, manifest),
    text: renderTerminal(report, 30, scope),
  };
}

describe('native selectors and advice', () => {
  it('checks dialog behavior including custom roles without changing the native count', () => {
    const root = temp();
    writeFileSync(
      join(root, 'App.tsx'),
      'const view=<><dialog ref={ref}/><dialog role="alertdialog"/><dialog {...props}/><section/>' +
        '<dialog {...props} role="alertdialog"/><dialog role="alertdialog" {...props}/><dialog {...{open: true}}/></>;',
    );
    const { report, scope } = scanWithScope(
      root,
      manifestSchema.parse({
        version: '1',
        packages: ['@ui/core'],
        overrideProps: ['style'],
        components: [
          { name: 'Sheet', export: 'Sheet', replaces: ['dialog'] },
          { name: 'Area', export: 'Area', replaces: ['section'] },
        ],
      }),
    );
    expect(report.totals.rawEquivalents).toBe(7);
    const [plain, explicit, uncertain, other, restored, replaced, unrelated] = report.findings.map(
      (f) => f.suggestion,
    );
    for (const advice of [plain, explicit, uncertain]) {
      expect(advice).toContain('Sheet');
      expect(advice).toContain('ref calls');
      expect(advice).toContain('accessible name');
      expect(advice).toContain('focus on open and close');
      expect(advice).toContain('dismissal and successful completion');
    }
    expect(explicit).toContain('role="alertdialog"');
    expect(uncertain).toContain('effective role');
    expect(restored).toBe(explicit);
    expect(replaced).toBe(uncertain);
    expect(unrelated).toBe(plain);
    expect(plain).not.toContain('effective role');
    expect(other).not.toContain('ref calls');
    expect(renderTerminal(report, 30, scope)).toContain(plain);
    expect(renderReview(report, scope)).toContain('dismissal and successful completion');
  });

  it('compares decoded quoted attributes once, leaving expression strings unchanged', () => {
    const { report, inventory } = fixture(
      '<input type="che&#99;kbox"/><input type="CHECK&#x42;OX"/>' +
        '<input type={"che&#99;kbox"}/><input type="che&amp;#99;kbox"/>' +
        '<div data-kind="a&amp;b"/><div data-kind={"a&amp;b"}/>' +
        '<div data-kind="&copy;&pi;&#x1F600;"/><div data-kind="a&unknown;b"/>',
    );
    expect(report.findings.map((f) => f.component)).toEqual([
      'Check',
      'Check',
      'Field',
      'Field',
      'Panel',
      'Panel',
    ]);
    expect(inventory.raw.map((r) => [r.label, r.count])).toEqual([
      ['Check', 2],
      ['Field', 2],
      ['Panel', 2],
    ]);
    expect(report.findings[0]?.snippet).toContain('&#99;');
  });
  it('does not guess after uncertain spreads or out-of-range code points', () => {
    const { report } = fixture(
      '<input type="&#999999999;"/><input type="che&#99;kbox" {...other}/><input {...other} type="che&#99;kbox"/>',
    );
    expect(report.findings.map((f) => f.component)).toEqual(['Check']);
  });
  it('preserves the role caution for role-based mappings and the actual target for new tabs', () => {
    const { report } = fixture(
      '<a role="butt&#111;n"/><a role={"button" as const}/><a target="&#95;blank"/><a target={"&#95;blank"}/>',
    );
    expect(report.findings.map((f) => f.component)).toEqual(['Button', 'Button', 'Link', 'Link']);
    for (const f of report.findings.slice(0, 2))
      expect(f.suggestion).toContain('keyboard, focus and ARIA');
    expect(report.findings[2]?.suggestion).toContain('new tab');
    expect(report.findings[3]?.suggestion).not.toContain('new tab');
  });
  it('does not assert a role that might be overwritten or erased', () => {
    const { report } = fixture(
      '<button role="switch" {...other}/><button role="switch" {...{role:null}}/><button role="switch" {...{title:"tip"}}/><button {...other} role={"switch" as const}/>',
    );
    expect(report.totals.rawEquivalents).toBe(4);
    for (const f of report.findings.slice(0, 2)) {
      expect(f.suggestion).not.toContain('role="switch"');
      expect(f.suggestion).toContain('effective role');
    }
    for (const f of report.findings.slice(2)) expect(f.suggestion).toContain('role="switch"');
  });
  it('does not interpolate decoded control bytes into advice', () => {
    const { report } = fixture('<button role="a&#27;[31m"/><button role="line&#10;break"/>');
    for (const f of report.findings) expect(f.suggestion).not.toMatch(/[\u0000-\u001f]/);
  });
  it.each(['button', 'myButton'])('avoids proposing a bare intrinsic tag for %s', (name) => {
    const { report } = fixture('<button/><Save style={row}/>', name);
    expect(report.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 1 });
    expect(report.findings[0]?.suggestion).toContain('the ' + name + ' export from @ui/core');
    expect(report.findings[0]?.suggestion).toContain('capitalized');
    expect(report.findings[1]?.suggestion).toContain('Check the Save API and theme');
  });
});
describe('evidence per styling prop', () => {
  const keep =
    'Keep the existing styles unless the replacement looks and works the same across sizes and states.';

  it('qualifies only displayed medium overrides once in the terminal', () => {
    const { report, scope } = fixture(
      '<Save style={row} sx={theme.item}/><button/><Save className="row"/>' +
        '<Save style={dynamic}/><Save sx={theme.item} className="label"/>' +
        '<Save style={dynamic} css={selected}/><Save/>',
    );
    const saved = JSON.stringify(report);
    for (const limit of [0, 1, 2]) expect(renderTerminal(report, limit, scope)).not.toContain(keep);
    for (const limit of [3, 4, 5, 6, 20]) {
      expect(renderTerminal(report, limit, scope).split(keep)).toHaveLength(2);
    }
    expect(JSON.stringify(report)).toBe(saved);
    expect(saved).not.toContain(keep);
  });

  it('keeps the medium override reminder outside the saved review data', () => {
    const { report, scope } = fixture('<Save sx={theme.item}/><Save className="layout"/>');
    const html = renderReview(report, scope);
    const data = html.split('id="scan">')[1]!.split('</script>')[0]!;
    expect(JSON.parse(data).items).toEqual(report.findings);
    expect(data).not.toContain(keep);
    expect(html).toContain(keep);
  });

  it('qualifies high-severity actions while preserving detection and neighboring advice', () => {
    const { report, scope, text } = fixture(
      '<Save style={{maxHeight:"400px"}}/><Save style={row} sx={box}/>' +
        '<Save style={row} sx={theme.panel} className="layout"/>' +
        '<Save style={dynamic}/><Save className="layout"/><Save style={{}}/><button/>',
    );
    expect(report.totals).toMatchObject({
      dsInstances: 6,
      rawEquivalents: 1,
      meaningfulOverrides: 4,
      lowOnlyOverrides: 1,
    });
    const caution = ' Preserve required behavior and styling when no equivalent is verified.';
    const proposed = [
      'Check the Button API and theme for a supported replacement for the literal in style.' +
        caution,
      'Check the local style at line 2 and sx at line 3. Check the Button API and theme for a supported replacement for the literals in style, sx.' +
        caution,
      'Check the local style at line 2. Check the Button API and theme for a supported replacement for the literal in style.' +
        caution +
        ' Review sx separately for a variant or layout prop.',
      'Check the Button API for a variant or layout prop that can replace style.',
      'Check whether className changes Button styling. Keep layout-only classes.',
      'Consider the Button export from @ui/core for <button>. Check type, disabled behavior, focus and handlers before switching controls.',
    ];
    expect(report.findings.map((f) => f.suggestion)).toEqual(proposed);
    expect(report.findings.map((f) => (f.kind === 'override' ? f.severity : f.kind))).toEqual([
      'high',
      'high',
      'high',
      'medium',
      'low',
      'raw',
    ]);
    const html = renderReview(report, scope);
    for (const [index, suggestion] of proposed.entries()) {
      expect(text).toContain(suggestion);
      if (index < 5) expect(html).toContain(suggestion);
    }
    expect(text.split(caution)).toHaveLength(4);
    expect(html.split(caution)).toHaveLength(4);
  });
  it.each(['style={row} sx={theme.panel}', 'sx={theme.panel} style={row}'])(
    'does not describe a theme reference as a literal for %s',
    (attrs) => {
      const { report, text } = fixture('<Save className="row" ' + attrs + '/>');
      expect(report.totals).toMatchObject({
        dsInstances: 1,
        meaningfulOverrides: 1,
        lowOnlyOverrides: 0,
      });
      expect(report.findings).toHaveLength(1);
      const hint = report.findings[0]!.suggestion;
      expect(hint).toContain('literal in style.');
      expect(hint).toContain('sx');
      expect(hint).toContain('line 2');
      for (const s of ['style (high)', 'sx (medium)', 'className (low)']) expect(text).toContain(s);
    },
  );
  it.each(['style={row} sx={box}', 'sx={box} style={row}'])(
    'retains both local style origins for %s',
    (attrs) => {
      const { report } = fixture('<Save ' + attrs + '/>');
      expect(report.findings[0]?.suggestion).toContain('style at line 2');
      expect(report.findings[0]?.suggestion).toContain('sx at line 3');
    },
  );
  it('decodes direct JSX prop values for empty and literal evidence only once', () => {
    const { report } = fixture(
      '<Save css="color: &#35;fff"/><Save css={"color: &#35;fff"}/><Save className="&#32;"/><Save className={"&#32;"}/>',
    );
    expect(report.findings.map((f) => f.kind === 'override' && f.severity)).toEqual([
      'high',
      'medium',
      'low',
    ]);
  });
});

describe.skipIf(process.platform === 'win32')('fresh trial setup', () => {
  it.each(['README.md', 'PILOT.md'])(
    'keeps %s in the new local folder even with CDPATH',
    (file) => {
      const root = temp();
      const other = join(root, 'older');
      mkdirSync(join(other, 'scanner-trial'), { recursive: true });
      const saved = join(other, 'scanner-trial', 'package.json');
      writeFileSync(saved, 'unchanged');
      const script = readFileSync(file, 'utf8')
        .split('```sh\n')
        .slice(1)
        .map((x) => x.split('```')[0]!)
        .find((x) => x.includes('mkdir scanner-trial'))!;
      // Run only the filesystem setup prefix, with no package manager on PATH.
      const prefix = script.split('npm install')[0]!;
      expect(prefix).not.toContain('npm');
      expect(prefix).toMatch(/&&\s*$/);
      const result = spawnSync('/bin/sh', [], {
        input: 'umask 022\n' + prefix + 'pwd -P\n',
        cwd: root,
        env: { PATH: '/bin', CDPATH: other },
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
      expect(readFileSync(saved, 'utf8')).toBe('unchanged');
      expect(result.stdout.trim()).toBe(join(root, 'scanner-trial'));
      expect(statSync(join(root, 'scanner-trial')).mode & 0o777).toBe(0o700);
      expect(JSON.parse(readFileSync(join(root, 'scanner-trial', 'package.json'), 'utf8'))).toEqual(
        { name: 'scanner-trial', private: true },
      );
    },
  );
});
