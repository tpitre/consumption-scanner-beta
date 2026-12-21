import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runNode, successfulNode } from './cli-process.js';
import { readManifest } from '../src/core/manifest.js';
import { sampleIndices } from '../src/core/draw.js';
import { scanWithScope } from '../src/scan.js';
import { renderReview } from '../src/reporters/review.js';
import { renderTerminal } from '../src/reporters/terminal.js';
import { writeReport } from '../src/reporters/json.js';

const manifest = readManifest('fixtures/acme.json');
const roots: string[] = [];
function fixture(text: string) {
  const dir = mkdtempSync(join(tmpdir(), 'dsconsume-review-'));
  roots.push(dir);
  writeFileSync(join(dir, 'Page.tsx'), text);
  return dir;
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('denominators and offline review', () => {
  it.each([
    { markup: 'styles={{width: 150}}', props: ['style'], rate: 1, findings: 0 },
    { markup: 'styles={{width: 150}}', props: ['styles'], rate: 0, findings: 1 },
    { markup: '{...{style:{width:150}}}', props: ['style'], rate: 1, findings: 0 },
    { markup: 'style={{}}', props: ['style'], rate: 1, findings: 0 },
    { markup: 'className="large"', props: ['className', 'style'], rate: 1, findings: 1 },
    {
      markup: 'style={{width:150}} className="x"',
      props: ['className', 'style'],
      rate: 0,
      findings: 1,
    },
  ])(
    'keeps the score and explains the policy for $markup with $props',
    ({ markup, props, rate, findings }) => {
      const root = fixture(`import { Button } from '@acme/ds'; const view = <Button ${markup} />;`);
      const { report, scope } = scanWithScope(root, { ...manifest, overrideProps: props });
      expect(report.totals.overrideRate.value).toBe(rate);
      expect(report.findings).toHaveLength(findings);
      const basis =
        'Only an explicit ' + props.find((p) => p !== 'className') + ' prop can lower this score.';
      expect.soft(renderTerminal(report, 0, scope)).toContain(basis);
      expect.soft(renderReview(report, scope)).toContain(basis);
      expect(JSON.stringify(report)).not.toContain(basis);
    },
  );
  it.each([
    { props: [], note: 'No override props are checked.', low: 0 },
    { props: ['className'], note: 'Only className is checked.', low: 1 },
  ])('qualifies a guaranteed 100% with overrideProps $props', ({ props, note, low }) => {
    const root = fixture(
      'import {Button} from "@acme/ds";const app=<><Button className="wide" style={{width:160}}/><button/></>;',
    );
    const { report, scope } = scanWithScope(root, { ...manifest, overrideProps: props });
    expect(report.totals).toMatchObject({
      overrideRate: { value: 1 },
      lowOnlyOverrides: low,
      meaningfulOverrides: 0,
    });
    const warning = note + ' With these settings, this score is always 100%.';
    expect(JSON.stringify(report)).not.toContain(warning);
    expect(renderTerminal(report, 0, scope)).toContain(
      'Override-free usage 100%  (0 meaningful overrides, ' + low + ' low only)\n  ' + warning,
    );
    expect(renderReview(report, scope)).toContain('"overrideLimit":"' + warning + '"');
  });

  it('checks the configured props even without findings and keeps token-only and empty rates separate', () => {
    const root = fixture('import {Button} from "@acme/ds";const app=<Button/>;');
    for (const overrideProps of [['className'], ['style'], ['className', 'sx'], ['UNSAFE_width']]) {
      const { report, scope } = scanWithScope(root, { ...manifest, overrideProps, tokens: {} });
      expect(report.totals.overrideRate.value).toBe(1);
      expect(report.findings).toEqual([]);
      const limited = overrideProps.length === 1 && overrideProps[0] === 'className';
      expect(renderTerminal(report, 0, scope).includes('always 100%')).toBe(limited);
      expect(renderReview(report, scope).includes('"overrideLimit":')).toBe(limited);
    }
    writeFileSync(join(root, 'Page.tsx'), 'const app=<button/>;');
    for (const components of [manifest.components, []]) {
      const { report, scope } = scanWithScope(root, {
        ...manifest,
        components,
        overrideProps: [],
        tokens: {},
      });
      expect(report.totals.overrideRate.value).toBeNull();
      expect(renderTerminal(report, 0, scope)).not.toContain('always 100%');
      expect(renderReview(report, scope)).not.toContain('"overrideLimit":');
      expect(renderReview(report, scope)).not.toContain('"overrideBasis":');
      expect(renderTerminal(report, 0, scope)).not.toContain('can lower this score.');
    }
  });

  it('groups repeated static declarations across files without reclassifying a class-only finding', () => {
    const root = fixture(
      [
        "import {Button} from '@acme/ds'; import {css as makeClass, cx} from '@emotion/css';",
        "import {useStyles2 as useStyles} from '@grafana/ui';",
        'const create=()=>{return {other:makeClass({height:12}),gap:makeClass({marginBottom:0})}};',
        'const styles=useStyles(create);',
        'const v=<><div className={cx(styles.other)} /><Button className={styles.gap}/><Button className={styles.gap}/></>;',
      ].join('\n'),
    );
    writeFileSync(
      join(root, 'Sibling.tsx'),
      "import {Button} from '@acme/ds'; const x=<Button style={{marginBottom:0,height:12}} />",
    );
    const { report, scope } = scanWithScope(root, manifest);
    expect(report.totals).toMatchObject({
      dsInstances: 3,
      lowOnlyOverrides: 2,
      meaningfulOverrides: 1,
    });
    expect(scope.repeated).toEqual([
      {
        component: 'Button',
        property: 'marginBottom',
        value: '0',
        files: 2,
        members: [
          { index: 0, line: 3, prop: 'className' },
          { index: 1, line: 3, prop: 'className' },
          { index: 2, line: 1, prop: 'style' },
        ],
      },
    ]);
    expect(report.findings).toHaveLength(3);
    expect(report).not.toHaveProperty('repeated');
    expect(renderTerminal(report, 0, scope)).not.toContain('Repeated style');
    expect(renderTerminal(report, 3, scope)).toContain('3 sites in 2 files · Page.tsx:3');
    expect(renderReview(report, scope)).toContain('"property":"marginBottom"');
    expect(scanWithScope(root, { ...manifest, overrideProps: ['style'] }).scope.repeated).toEqual(
      [],
    );
  });
  it('does not pool unrelated, dynamic, overwritten, shadowed or mutable class bindings', () => {
    const root = fixture(
      "import {Button} from '@acme/ds'; const v=<Button style={{width:12,margin:0,color:'#123'}}/>",
    );
    writeFileSync(
      join(root, 'Second.tsx'),
      [
        "import {Button,Checkbox} from '@acme/ds'; import {useStyles2} from '@grafana/ui'; import {css} from '@emotion/css';",
        'const fn=()=>({item:css({margin:0})}); const s=useStyles2(fn);s.item=other;',
        'function Example(css:any){return <Button className={css({margin:0})}/>} ',
        'function Different(useStyles2:any){const x=useStyles2(fn);return <Button className={x.item}/>} ',
        'const v=<><Button className={s.item}/><Button sx={{width:12}}/><Checkbox style={{margin:0}}/>',
        "<Button style={{color:'#123',...dynamic}}/><Button className={css({margin:0},other)}/>",
        '<Button style={{margin:0,[dynamic]:5}}/><Button style={{margin:0,margin:2}}/></>',
      ].join('\n'),
    );
    expect(scanWithScope(root, manifest).scope.repeated).toEqual([]);
  });
  it('checks link context, a new tab and forwarded button positioning before proposing a swap', () => {
    const root = fixture(
      [
        "import {Button as Action} from '@acme/ds'; import {Button} from './other';",
        'const v=<><Action><a href="/a"/></Action><Button><a href="/b"/></Button>',
        '<a target="_blank"/><a target="_blank" {...unknown}/><button style={row}/><label/></>',
      ].join('\n'),
    );
    const { report } = scanWithScope(root, {
      ...manifest,
      components: [
        ...manifest.components,
        { name: 'Link', export: 'Link', replaces: ['a'] },
        { name: 'Label', export: 'Label', replaces: ['label'] },
      ],
    });
    const hints = report.findings.map((f) => f.suggestion);
    expect(hints[0]).toContain('inside <Action>');
    expect(hints[1]).not.toContain('inside');
    expect(hints[2]).toContain('new tab');
    expect(hints[3]).not.toContain('new tab');
    expect(hints[4]).toContain('positioned rows');
    expect(hints[5]).toContain('association');
  });
  it('distinguishes a perfect mapped score from native, unknown, dynamic and unlisted sites', () => {
    const root = fixture(
      "import {Button, Drawer} from '@acme/ds'; import Panel from '@acme/ds/Other'; const view=<><Button/><div/><Drawer/><Local/><Panel/><input type={which}/></>",
    );
    const { report, scope } = scanWithScope(root, manifest);
    expect(report.totals.adoption.value).toBe(1);
    expect(scope).toMatchObject({
      jsxSites: 6,
      nativeSites: 2,
      ambiguous: 1,
      outsideComponents: 3,
      outsideSystemImports: 2,
    });
    expect(scope.examples.map((e) => e.tag)).toEqual(['Drawer', 'Panel', 'input']);
    expect(scope.messages.join(' ')).toContain('No mapped native alternatives found');
    expect(report).not.toHaveProperty('scope');
  });
  it('makes the counted system sites without native replacement rules visible separately from observed raw sites', () => {
    const root = fixture(
      "import {Button, Icon} from '@acme/ds'; const view=<><Button/><Icon/><Icon/><Unmapped/></>;",
    );
    const input = {
      ...manifest,
      components: [...manifest.components, { name: 'Icon', export: 'Icon', replaces: [] }],
    };
    const { report, scope } = scanWithScope(root, input);
    expect(report.totals).toMatchObject({ dsInstances: 3, rawEquivalents: 0 });
    expect.soft(scope.withoutNativeReplacement).toBe(2);
    expect.soft(scope.messages).toContain('2 counted DS sites have no native replacement rule.');
    expect.soft(renderReview(report, scope)).toContain('"withoutNativeReplacement":2');
    expect
      .soft(readFileSync('review/review.js', 'utf8'))
      .toContain('scope.withoutNativeReplacement');
    expect(report).not.toHaveProperty('withoutNativeReplacement');
    writeFileSync(join(root, 'Page.tsx'), "import {Button} from '@acme/ds'; const view=<Button/>;");
    const zero = scanWithScope(root, input);
    expect(zero.scope.withoutNativeReplacement).toBeUndefined();
    expect(zero.scope.messages.join(' ')).not.toContain('no native replacement rule.');
    writeFileSync(join(root, 'Page.tsx'), "import {Icon} from '@acme/ds'; const view=<Icon/>;");
    const singular = scanWithScope(root, input);
    expect.soft(singular.scope.withoutNativeReplacement).toBe(1);
    expect
      .soft(singular.scope.messages)
      .toContain('1 counted DS site has no native replacement rule.');
  });
  it('explains why changing a caller to an unmapped export can leave adoption unchanged', () => {
    const page = (from: string) =>
      "import {Button} from '@acme/ds'; import {Field} from '" +
      from +
      "'; const page=<><Button/><Field/></>;";
    const root = fixture(page('./local'));
    writeFileSync(join(root, 'local.tsx'), 'export const Field=()=> <button/>;');
    const before = scanWithScope(root, manifest);
    writeFileSync(join(root, 'Page.tsx'), page('@acme/ds/forms'));
    const after = scanWithScope(root, manifest);
    expect(before.scope.outsideSystemImports).toBe(0);
    expect(after.scope.outsideSystemImports).toBe(1);
    expect(JSON.stringify(before.report)).toBe(JSON.stringify(after.report));
    expect(after.report.totals.adoption.value).toBe(0.5);
    const hint = 'Switching a caller to an unmapped export can leave adoption unchanged.';
    expect(renderTerminal(before.report, 0, before.scope)).not.toContain(hint);
    const output = renderTerminal(after.report, 0, after.scope);
    expect(output).toMatch(/Mapped adoption\s+50\.00%/);
    expect(output).toContain('1 uncounted JSX site imports directly');
    expect(output).toContain(hint);
    expect(output).toContain('inspect -m');
    expect(after.scope.messages.join(' ')).not.toContain(hint);
  });
  it('warns when a shared native control stops matching even without a migration', () => {
    const note =
      'One JSX site can serve many callers. A higher score or a missing finding cannot prove a migration. Trace the original control in source.';
    const root = fixture(
      "import {Button} from '@acme/ds'; import {Shared} from './shared'; const app=<><Shared/><Shared/><Button/></>;",
    );
    const shared = join(root, 'shared.tsx');
    writeFileSync(shared, 'export const Shared=()=> <button/>;');
    const before = scanWithScope(root, manifest);
    expect(before.report.totals.adoption.value).toBe(0.5);
    expect(before.report.findings).toHaveLength(1);
    writeFileSync(shared, "const Tag='button'; export const Shared=()=> <Tag/>;");
    const after = scanWithScope(root, manifest);
    expect(after.report.totals.adoption.value).toBe(1);
    expect(after.report.findings).toHaveLength(0);
    for (const { report, scope } of [before, after]) {
      expect(scope.outsideSystemImports).toBe(0);
      expect(renderTerminal(report, 0, scope)).toContain(note);
      expect(JSON.stringify({ report, scope })).not.toContain(note);
    }
    writeFileSync(join(root, 'Page.tsx'), 'const app=<div/>;');
    for (const input of [manifest, { ...manifest, components: [], tokens: {} }]) {
      const { report, scope } = scanWithScope(root, input);
      expect(report.totals.adoption.value).toBeNull();
      expect(renderTerminal(report, 0, scope).includes(note)).toBe(input.components.length > 0);
    }
  });
  it('explains a lower adoption rate after consolidating repeated mapped component sites', () => {
    const root = fixture(
      "import {Button} from '@acme/ds'; const app=<><Button/><Button/><button/></>;",
    );
    const before = scanWithScope(root, manifest);
    writeFileSync(
      join(root, 'Page.tsx'),
      "import {Button} from '@acme/ds'; const Shared=()=> <Button/>; const app=<><Shared/><Shared/><button/></>;",
    );
    const after = scanWithScope(root, manifest);
    expect(before.report.totals).toMatchObject({
      dsInstances: 2,
      rawEquivalents: 1,
      adoption: { value: 2 / 3 },
    });
    expect(after.report.totals).toMatchObject({
      dsInstances: 1,
      rawEquivalents: 1,
      adoption: { value: 0.5 },
    });
    const note =
      'With native equivalents remaining, consolidating mapped sites into a shared component can lower adoption.';
    for (const { report, scope } of [before, after]) {
      expect.soft(renderTerminal(report, 0, scope)).toContain(note);
      expect.soft(renderReview(report, scope)).toContain(note);
      expect.soft(JSON.stringify({ report, scope })).not.toContain(note);
    }
  });
  it('explains why a conditional wrapper and forwarded caller styling can leave both rates unchanged', () => {
    const note =
      'Mapped JSX in alternative wrapper branches counts separately. A caller can switch branches or forward styling while both rates stay unchanged.';
    const grouped =
      'Mapped adoption combines the listed packages. For a library-to-library migration, compare package-specific counts and trace wrapper callers.';
    const input = {
      ...manifest,
      packages: ['@acme/ds', '@target/ui'],
      components: [
        { name: 'LegacyButton', export: 'Button', package: '@acme/ds', replaces: [] },
        { name: 'TargetButton', export: 'Button', package: '@target/ui', replaces: ['button'] },
      ],
    };
    const root = fixture("import {Shared} from './Shared'; const page=<Shared keepLegacy/>;");
    writeFileSync(
      join(root, 'Shared.tsx'),
      "import {Button as Legacy} from '@acme/ds'; import {Button as Target} from '@target/ui'; export const Shared=({keepLegacy, ...props}: any)=>keepLegacy ? <Legacy {...props}/> : <Target {...props}/>;",
    );
    const before = scanWithScope(root, input);
    writeFileSync(
      join(root, 'Page.tsx'),
      "import {Shared} from './Shared'; const page=<Shared style={{marginTop:3}}/>;",
    );
    const after = scanWithScope(root, input);
    expect(before.report).toEqual(after.report);
    expect(after.report.totals).toMatchObject({
      dsInstances: 2,
      rawEquivalents: 0,
      meaningfulOverrides: 0,
      adoption: { value: 1 },
      overrideRate: { value: 1 },
    });
    for (const { report, scope } of [before, after]) {
      expect.soft(renderTerminal(report, 0, scope)).toContain(note);
      expect.soft(renderTerminal(report, 0, scope)).toContain(grouped);
      expect.soft(renderReview(report, scope)).toContain(note);
      expect.soft(renderReview(report, scope)).toContain(grouped);
      expect.soft(JSON.stringify({ report, scope })).not.toContain(note);
      expect.soft(JSON.stringify({ report, scope })).not.toContain(grouped);
    }
    const single = scanWithScope(root, manifest);
    expect.soft(renderTerminal(single.report, 0, single.scope)).toContain(note);
    expect.soft(renderTerminal(single.report, 0, single.scope)).not.toContain(grouped);
    const tokenOnly = scanWithScope(root, { ...input, components: [], tokens: {} });
    expect.soft(renderTerminal(tokenOnly.report, 0, tokenOnly.scope)).not.toContain(note);
    expect.soft(renderTerminal(tokenOnly.report, 0, tokenOnly.scope)).not.toContain(grouped);
  });
  it('explains native CSS use and compound replacement decisions in the display', () => {
    const note =
      'Native JSX may already use design system CSS. Review related tags together, including table rows and cells, before proposing React component replacements.';
    const root = fixture(
      'import {Button} from \'@acme/ds\'; const app=<><Button/><table className="system-table"><tbody><tr><td>Item</td></tr></tbody></table></>;',
    );
    const input = {
      ...manifest,
      components: [
        ...manifest.components,
        { name: 'Table', export: 'Table', replaces: ['table'] },
        { name: 'Row', export: 'Row', replaces: ['tr'] },
        { name: 'Cell', export: 'Cell', replaces: ['td'] },
      ],
    };
    const { report, scope } = scanWithScope(root, input);
    expect(report.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 3 });
    expect(renderTerminal(report, 0, scope)).toContain(note);
    expect(renderReview(report, scope)).toContain(note);
    expect(JSON.stringify({ report, scope })).not.toContain(note);
    writeFileSync(join(root, 'Page.tsx'), "import {Button} from '@acme/ds'; const app=<Button/>;");
    const mappedOnly = scanWithScope(root, input);
    expect(mappedOnly.report.totals.rawEquivalents).toBe(0);
    expect(renderTerminal(mappedOnly.report, 0, mappedOnly.scope)).not.toContain(note);
    const tokenOnly = scanWithScope(root, { ...input, components: [], tokens: {} });
    expect(renderTerminal(tokenOnly.report, 0, tokenOnly.scope)).not.toContain(note);
  });
  it('distinguishes a measured zero from no adoption score and token-only scans', () => {
    const root = fixture("import {Field} from '@acme/ds'; const view=<><Field/><button/></>;");
    const zero = scanWithScope(root, manifest);
    const note = 'can leave adoption unchanged';
    expect(zero.report.totals.adoption.value).toBe(0);
    expect(renderTerminal(zero.report, 0, zero.scope)).toContain(note);
    writeFileSync(join(root, 'Page.tsx'), "import {Field} from '@acme/ds'; const view=<Field/>;");
    for (const input of [manifest, { ...manifest, components: [], tokens: {} }]) {
      const { report, scope } = scanWithScope(root, input);
      expect(scope.outsideSystemImports).toBe(1);
      expect(report.totals.adoption.value).toBeNull();
      expect(renderTerminal(report, 0, scope)).not.toContain(note);
    }
  });
  it('keeps unverified token references outside the score and exposes the warning in the review script', () => {
    const root = fixture('const view=<div/>;');
    writeFileSync(join(root, 'catalog.css'), ':root { --known: #123456; }');
    writeFileSync(
      join(root, 'page.css'),
      'div { color: var(--unknown); background-color: var(--known); margin: 12px; }',
    );
    const { report, scope } = scanWithScope(
      root,
      { ...manifest, components: [], tokens: { source: 'catalog.css', prefixes: [] } },
      2,
      root,
    );
    expect(report.schemaVersion).toBe('2.0.0');
    if (report.schemaVersion !== '2.0.0') throw new Error('Expected token report');
    expect(report.tokens.totals).toMatchObject({
      tokenized: 1,
      hardcoded: 1,
      unverified: 1,
      tokenUsage: { value: 0.5 },
    });
    expect(scope.messages).toContain('1 unverified token reference is outside the token score.');
    const review = renderReview(report, scope);
    expect(review).toContain('Token usage excludes ');
    expect(review).toContain('Check catalog coverage before interpreting token usage.');
    const payload = JSON.parse(review.split('id="scan">')[1]!.split('</script>')[0]!);
    expect(payload.tokens.totals).toEqual(report.tokens.totals);
    expect(payload.scope).toEqual(scope);
  });
  it('points unverified Sass references to same-sheet declarations without scoring their values', () => {
    const root = fixture('const view=<div/>;');
    writeFileSync(join(root, 'catalog.scss'), '$ds-known: 8px;');
    writeFileSync(join(root, 'other.scss'), '$remote: 3px;');
    writeFileSync(
      join(root, 'page.scss'),
      [
        '$gap: 8px;',
        '$ds-known: 4px;',
        '$ds-local: red;',
        '$allowed: 2px;',
        '.card {',
        '  padding: $gap;',
        '  margin: $gap;',
        '  color: $ds-local;',
        '  border-radius: $remote;',
        '  width: $GAP;',
        '  height: $ds-known;',
        '  gap: $allowed;',
        '  $gap: 12px;',
        '  --local: 8px;',
        '  padding-top: var(--local);',
        '  // $comment: 8px;',
        '  padding-left: $comment;',
        '  margin-top: 13px;',
        '}',
      ].join('\n'),
    );
    const input = { ...manifest, components: [] };
    const { report, scope } = scanWithScope(
      root,
      { ...input, tokens: { source: 'catalog.scss', allowlist: ['$allowed'] } },
      2,
      root,
    );
    if (report.schemaVersion !== '2.0.0') throw new Error('Expected token report');
    expect(report.tokens.totals).toMatchObject({
      tokenized: 1,
      hardcoded: 1,
      ghosts: 1,
      unverified: 6,
      tokenUsage: { value: 0.5 },
    });
    const warning =
      '2 unverified Sass variable references have declarations in the same stylesheet, including page.scss:6:12 ($gap, declaration line 1, 2 references). Check Sass scope, assignments and compiled values. Token changes at these declarations can leave the reported counts unchanged.';
    expect(scope.messages[0]).toContain(warning);
    expect(renderTerminal(report, 0, scope)).toContain(warning);
    const review = renderReview(report, scope);
    const payload = JSON.parse(review.split('id="scan">')[1]!.split('</script>')[0]!);
    expect(payload.scope.messages[0]).toContain(warning);
    expect(report.tokens.findings.find((finding) => finding.kind === 'ghost')?.suggestion).toBe(
      'A declaration of $ds-local appears in this stylesheet at line 3. Check Sass scope, assignments and compiled values before replacing it.',
    );
    const countOnly = scanWithScope(
      root,
      { ...input, tokens: { allowlist: ['$allowed'] } },
      2,
      root,
    );
    if (countOnly.report.schemaVersion !== '2.0.0') throw new Error('Expected token report');
    expect(countOnly.report.tokens.totals).toMatchObject({
      tokenized: 0,
      hardcoded: 1,
      ghosts: 0,
      unverified: 8,
      tokenUsage: { value: null },
    });
    expect(countOnly.scope.messages[0]).toContain(
      '4 unverified Sass variable references have declarations in the same stylesheet, including page.scss:6:12 ($gap, declaration line 1, 2 references) | page.scss:8:10 ($ds-local, declaration line 3, 1 reference) | page.scss:11:11 ($ds-known, declaration line 2, 1 reference).',
    );
  });
  it('treats a declaration as a source clue when a Sass catalog alias is unresolved', () => {
    const root = fixture('const view=<div/>;');
    writeFileSync(join(root, 'catalog.scss'), '$ds-known: $missing; $ds-valid: 8px;');
    writeFileSync(join(root, 'page.scss'), '$ds-known: 12px;\n.card {padding: $ds-known;}');
    const { report } = scanWithScope(
      root,
      { ...manifest, components: [], tokens: { source: 'catalog.scss' } },
      2,
      root,
    );
    if (report.schemaVersion !== '2.0.0') throw new Error('Expected token report');
    expect(report.tokens.findings).toHaveLength(1);
    expect(report.tokens.findings[0]?.suggestion).toBe(
      '$ds-known is declared in the supplied catalog but its alias chain could not be resolved. A declaration of $ds-known appears in this stylesheet at line 1. Check Sass scope, assignments and compiled values before replacing it.',
    );
  });
  it('discloses same-name exports from other systems without crediting those sites', () => {
    const root = fixture(
      "import {Button as Action, Other as Checkbox} from '@legacy/ui'; import * as Controls from '@legacy/ui'; import {Button} from '@acme/ds'; const view=<><Button/><Action/><Controls.Button/><Checkbox/></>;",
    );
    const { scope, report } = scanWithScope(root, manifest);
    expect(report.totals.dsInstances).toBe(1);
    expect(scope.otherExports).toEqual([
      { module: '@legacy/ui', name: 'Button', file: 'Page.tsx', line: 1, count: 2 },
    ]);
    expect(scope.messages.join(' ')).toContain('2 × Button from @legacy/ui');
  });
  it('includes production config files, keeps tool configs excluded and focuses long evidence on the meaningful prop', () => {
    const root = fixture(
      "import {Button} from './config'; const view=<Button className='foo' title='" +
        'x'.repeat(300) +
        "' style={props}/>",
    );
    writeFileSync(join(root, 'config.ts'), "export {Button} from '@acme/ds';");
    writeFileSync(join(root, 'build.config.tsx'), 'const ignored=<button/>;');
    const { report } = scanWithScope(root, manifest);
    expect(report.coverage.eligibleFiles).toBe(2);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]?.snippet).toContain('style={props}');
  });
  it('gives reproducible samples drawn from the full population in original JSON order', () => {
    const root = fixture('const view=<>' + '<button/>'.repeat(57) + '</>');
    const { report, scope } = scanWithScope(root, manifest);
    const html = renderReview(report, scope, 'abc');
    const data = JSON.parse(html.split('id="scan">')[1]!.split('</script>')[0]!);
    expect(data.sample).toEqual(sampleIndices(57, 'abc'));
    expect(data.sample).toEqual(
      Array.from({ length: 57 }, (_, i) => i)
        .sort((a, b) => {
          const hash = (i: number) =>
            createHash('sha256')
              .update('abc:' + i)
              .digest('hex');
          return hash(a).localeCompare(hash(b));
        })
        .slice(0, 50),
    );
    expect(new Set(data.sample).size).toBe(50);
    expect(data.tokenSample).toEqual([]);
    expect(sampleIndices(3, 'abc').length).toBe(3);
  });
  it('binds private worksheets to the full report and seed without changing scan JSON', () => {
    const cwd = fixture('const x=<button/>');
    const { report, scope } = scanWithScope(cwd, manifest);
    const key = (html: string) =>
      html.match(/name="dsconsume-report-key" content="([0-9a-f]{64})"/)?.[1];
    const first = key(renderReview(report, scope, 'one'));
    expect(first).toBeDefined();
    expect(key(renderReview(report, scope, 'one'))).toBe(first);
    expect(key(renderReview(report, scope, 'two'))).not.toBe(first);
    const remapped = { ...report, manifest: { ...report.manifest, sha256: 'f'.repeat(64) } };
    expect(key(renderReview(remapped, scope, 'one'))).not.toBe(first);
    expect(report).not.toHaveProperty('reportKey');
  });
  it('uses only the selected style branch, respects shadowing and reports the definition line', () => {
    const cwd = fixture(
      [
        "import {Button} from '@acme/ds';",
        "const styles={large:{width:'12px'},quiet:{color:'inherit'}} as const;",
        'const uncertain={large:{height:14},...other};',
        'function Child(styles:any) { return <Button style={styles.large}/> }',
        'const ui=<><Button style={styles.large}/><Button style={styles.quiet}/><Button style={uncertain.large}/></>;',
      ].join('\n'),
    );
    const { report } = scanWithScope(cwd, { ...manifest, tokens: {} });
    expect(report.findings.map((f) => f.kind === 'override' && f.severity)).toEqual([
      'medium',
      'high',
      'medium',
      'medium',
    ]);
    expect(report.findings[1]?.suggestion).toContain('line 2');
    if (report.schemaVersion !== '2.0.0') throw new Error('missing token results');
    expect(report.tokens.findings.map((f) => [f.line, f.value])).toEqual([[2, '12px']]);
  });
  it('flags possible non-production sites and role-specific controls without changing the manifest count', () => {
    const cwd = fixture(
      '// File used only for development and testing.\nconst x=<button role="menuitem"/>',
    );
    const { report, scope } = scanWithScope(cwd, manifest);
    expect(scope.suspect).toEqual([{ file: 'Page.tsx', count: 1 }]);
    expect(report.totals.rawEquivalents).toBe(1);
    expect(report.findings[0]?.suggestion).toContain('whether this file ships');
    expect(report.findings[0]?.suggestion).toContain('role="menuitem"');
    writeFileSync(join(cwd, '.dsconsumeignore'), 'Page.tsx\n');
    expect(scanWithScope(cwd, manifest).report.totals.adoption.value).toBeNull();
  });
  it('flags counted sites under an exact dev directory without excluding or reclassifying them', () => {
    const root = fixture('const page=<button/>');
    const paths = {
      'component/dev/Harness.tsx':
        "import {Button} from '@acme/ds'; const ui=<><button/><Button style={{padding:8}}/></>",
      'features/DEV/Control.tsx': "import {Button} from '@acme/ds'; const ui=<Button/>",
      'component/dev/Empty.tsx': 'const ui=<div/>',
      'component/device/Picker.tsx': 'const ui=<button/>',
      'component/developer/Settings.tsx': 'const ui=<button/>',
      'component/dev-tools/Control.tsx': 'const ui=<button/>',
      'dev.tsx': 'const ui=<button/>',
    };
    for (const [file, text] of Object.entries(paths)) {
      const target = join(root, file);
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(target, text);
    }
    const { report, scope } = scanWithScope(root, manifest);
    expect(report.coverage).toMatchObject({ eligibleFiles: 8, parsedFiles: 8 });
    expect(report.totals).toMatchObject({
      dsInstances: 2,
      rawEquivalents: 6,
      meaningfulOverrides: 1,
    });
    expect(scope.suspect).toEqual([
      { file: 'component/dev/Harness.tsx', count: 2 },
      { file: 'features/DEV/Control.tsx', count: 1 },
    ]);
    for (const finding of report.findings) {
      expect(finding.suggestion.includes('Check whether this file ships before acting.')).toBe(
        finding.file === 'component/dev/Harness.tsx',
      );
    }
    const warning = 'Check whether these counted paths ship before using the score.';
    expect(renderTerminal(report, 100, scope)).toContain(warning);
    expect(renderReview(report, scope)).toContain(warning);
    writeFileSync(join(root, '.dsconsumeignore'), 'component/dev/**\nfeatures/DEV/**\n');
    const excluded = scanWithScope(root, manifest);
    expect(excluded.scope.suspect).toEqual([]);
    expect(excluded.report.totals).toMatchObject({ dsInstances: 0, rawEquivalents: 5 });
  });

  it('isolates source markup and uses a hash for the only executable script', () => {
    const attack = '</script><script>window.injected=true</script>';
    const root = fixture('const view=<button title={"' + attack + '"}/>');
    const { report, scope } = scanWithScope(root, manifest);
    const html = renderReview(report, scope, attack);
    expect(html).not.toContain(attack);
    expect(
      JSON.parse(html.split('id="scan">')[1]!.split('</script>')[0]!).items[0].snippet,
    ).toContain(attack);
    expect(html.match(/<script>/g)).toHaveLength(1);
    const code = html.split('<script>')[1]!.split('</script>')[0]!;
    expect(html).toContain(
      "script-src 'sha256-" + createHash('sha256').update(code).digest('base64') + "'",
    );
    expect(html).toContain("default-src 'none'");
    expect(code).not.toMatch(/\.innerHTML|document\.write|fetch\(|localStorage|XMLHttpRequest/);
  });
  it('protects existing files and symlinks before writing either output', () => {
    const cwd = fixture('const x=<button/>');
    const { report, scope } = scanWithScope(cwd, manifest);
    const out = join(cwd, 'out.json');
    const file = join(cwd, 'review.html');
    const link = join(cwd, 'link.html');
    writeFileSync(file, '<h1>Keep</h1>');
    const html = renderReview(report, scope);
    expect(() => writeReport(out, report, { path: file, html })).toThrow();
    expect(readFileSync(file, 'utf8')).toBe('<h1>Keep</h1>');
    expect(existsSync(out)).toBe(false);
    symlinkSync(join(cwd, 'missing'), link);
    expect(() => writeReport(out, report, { path: link, html })).toThrow();
    expect(existsSync(out)).toBe(false);
  });
  it.each(['', ' \t\n'])(
    'preserves blank files (%j) through a linked directory before writing either output',
    (blank) => {
      const product = fixture(blank);
      const trial = fixture('const x=<button/>');
      const { report, scope } = scanWithScope(trial, manifest);
      const html = renderReview(report, scope);
      const linked = join(trial, 'linked');
      symlinkSync(product, linked, 'junction');

      const review = join(trial, 'review.html');
      expect(() => writeReport(join(linked, 'Page.tsx'), report, { path: review, html })).toThrow(
        /Cannot replace/,
      );
      expect(readFileSync(join(product, 'Page.tsx'), 'utf8')).toBe(blank);
      expect(existsSync(review)).toBe(false);

      const out = join(trial, 'out.json');
      writeFileSync(join(product, 'index.html'), blank);
      expect(() => writeReport(out, report, { path: join(linked, 'index.html'), html })).toThrow(
        /Cannot replace/,
      );
      expect(readFileSync(join(product, 'index.html'), 'utf8')).toBe(blank);
      expect(existsSync(out)).toBe(false);
    },
  );
  it('generates deterministic private files from the compiled CLI and checks conflicting paths', () => {
    const cwd = fixture('const view=<button/>');
    const args = [
      resolve('dist/cli.js'),
      'scan',
      '-m',
      resolve('fixtures/acme.json'),
      '--review',
      'review.html',
      '--seed',
      'trial',
    ];
    const first = successfulNode(args, cwd);
    expect(first).toContain('No listed DS component resolved');
    const path = join(cwd, 'review.html');
    const html = readFileSync(path, 'utf8');
    expect(html).toContain('"seed":"trial"');
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    successfulNode(args, cwd);
    expect(readFileSync(path, 'utf8')).toBe(html);
    const error = runNode([...args, '-o', './review.html'], cwd);
    expect(error.status).toBe(1);
    expect(error.stderr).toContain('separate .html file');
  }, 20_000);
});
