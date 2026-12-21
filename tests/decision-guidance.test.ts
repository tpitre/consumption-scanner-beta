import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { manifestSchema, type TokenOptions } from '../src/core/manifest.js';
import { renderTerminal } from '../src/reporters/terminal.js';
import { renderReview } from '../src/reporters/review.js';
import { scanWithScope } from '../src/scan.js';

function display(tags: string, packages: string[], entries: object[], tokens?: TokenOptions) {
  const dir = mkdtempSync(join(tmpdir(), 'decision-guidance-'));
  try {
    writeFileSync(
      join(dir, 'App.tsx'),
      "import {Button} from '@old/ui'; import {Button as Approved} from '@new/ui'; const view=<>" +
        tags +
        '</>',
    );
    writeFileSync(join(dir, 'catalog.css'), ':root{--accent:#f00}');
    const manifest = manifestSchema.parse({
      version: '1',
      packages,
      overrideProps: ['style'],
      components: entries,
      tokens,
    });
    const { report, scope } = scanWithScope(dir, manifest, 2, dir);
    return { report, scope, output: renderTerminal(report, 100, scope) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const button = { name: 'Button', export: 'Button', replaces: ['button'] };
const both = ['@old/ui', '@new/ui'];
const split = [
  { ...button, package: '@new/ui' },
  { name: 'Legacy', export: 'Button', package: '@old/ui', replaces: [] },
];
const caution = 'Use an alias if the name is taken.';
it('identifies the approved package even when Button is bound to the other library', () => {
  const { report, scope, output } = display(
    '<Button/><button role="switch"/><Approved style={{padding:8}}/>',
    both,
    split,
  );
  expect(report.totals).toMatchObject({
    dsInstances: 2,
    rawEquivalents: 1,
    meaningfulOverrides: 1,
  });
  expect(report.findings[0]!.suggestion).toContain('keyboard, focus and ARIA');
  expect(JSON.stringify(report)).not.toContain(caution);
  expect(output).toContain('Check the mapped export from @new/ui. ' + caution);
  expect(output.split(caution)).toHaveLength(2);
  expect(scope.replacementPackages).toEqual([{ component: 'Button', package: '@new/ui' }]);
});
it.each(['NewButton', 'constructor', '__proto__'])(
  'keeps the export distinct from the report label %s',
  (name) => {
    const { output } = display('<button/>', both, [{ ...split[0], name }]);
    expect(output).toContain('the Button export from @new/ui (reported as ' + name + ')');
    expect(output).toContain('Check the mapped export from @new/ui. ' + caution);
  },
);
it('does not invent a single target for pooled exports or a default import name', () => {
  const { output, scope } = display('<button/>', both, [
    { ...button, name: 'Shared', export: 'default' },
  ]);
  expect(output).toContain('the default export (reported as Shared)');
  expect(output).toContain('Verify the mapped export in @old/ui or @new/ui. ' + caution);
  expect(scope.replacementPackages).toBeUndefined();
});
it('names a single package without adding redundant review data', () => {
  const { output, scope } = display('<button/>', ['@new/ui'], [button]);
  expect(output).toContain('Check the mapped export from @new/ui. ' + caution);
  expect(scope.replacementPackages).toBeUndefined();
});
it('omits native advice when only override findings exist', () => {
  const { output, scope } = display('<Approved style={{padding:8}}/>', both, split);
  expect(output).not.toContain(caution);
  expect(scope.replacementPackages).toBeUndefined();
});
it.each([
  ['zero', '<div style={{padding:8,color:"var(--other)"}}/>', { source: 'catalog.css' }, 0],
  ['count only', '<div style={{padding:8}}/>', {}, null],
  ['empty', '<div/>', { source: 'catalog.css' }, null],
  ['positive', '<div style={{padding:8,color:"var(--accent)"}}/>', { source: 'catalog.css' }, 0.5],
] as const)('explains a measured token zero only (%s)', (_, tags, tokens, value) => {
  const { report, output } = display(tags, both, [], tokens);
  if (report.schemaVersion !== '2.0.0') throw Error('Expected token scan');
  expect(report.tokens.totals.tokenUsage.value).toBe(value);
  expect(
    output.includes(
      'No detected reference matched this catalog. Check catalog coverage and utility mappings',
    ),
  ).toBe(value === 0);
  expect(output).not.toContain(caution);
});

const choices = [
  { name: 'Choice', export: 'MenuItem', replaces: ['option'] },
  { name: 'Field', export: 'Select', replaces: ['select'] },
];

it.each([
  '<select><option value="7"/></select>',
  '<datalist><option value="7"/></datalist>',
  '<Approved native><optgroup><option value="7"/></optgroup></Approved>',
  '<option role="menuitem"/>',
  '<option role={mode}/>',
])('checks choice compatibility before recommending a child replacement in %s', (tags) => {
  const { report, output } = display(tags, ['@new/ui'], choices);
  const item = report.findings.find((f) => f.tag === 'option')!;
  expect(item.suggestion).toContain('MenuItem');
  if (tags.includes('role=')) expect(item.suggestion).toContain('keyboard, focus and ARIA');
  expect(item.suggestion).toContain('native <select>');
  expect(item.suggestion).toContain('<datalist>');
  expect(output).toContain(item.suggestion);
  expect(report.totals.rawEquivalents).toBe(tags.startsWith('<select>') ? 2 : 1);
});

it('checks the submitted value when replacing the whole select', () => {
  const { report, output } = display('<select multiple role="listbox"/>', ['@new/ui'], choices);
  const copy = report.findings[0]!.suggestion;
  expect(copy).toContain('listbox');
  expect(copy).toContain('option');
  expect(copy).toContain('submitted');
  expect(output).toContain(copy);
});

it('checks the rendered label target during native label and select replacements', () => {
  const { report, output } = display(
    '<label htmlFor="kind">Kind</label><select id="kind"><option value="a"/></select>' +
      '<label><Approved id="composite"/></label><button/>',
    ['@new/ui'],
    [...choices, button, { name: 'Label', export: 'Label', replaces: ['label'] }],
  );
  expect(report.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 5 });
  const labels = report.findings.filter((finding) => finding.tag === 'label');
  expect(labels).toHaveLength(2);
  for (const label of labels) {
    expect.soft(label.suggestion).toContain('rendered labelable control');
    expect.soft(label.suggestion).toContain('htmlFor');
    expect.soft(label.suggestion).toContain('accessible name and activation');
    expect.soft(output).toContain(label.suggestion);
  }
  const select = report.findings.find((finding) => finding.tag === 'select')!;
  expect.soft(select.suggestion).toContain('id or aria-labelledby');
  expect.soft(select.suggestion).toContain('accessible name');
  expect.soft(select.suggestion).toContain('submitted values');
  for (const other of report.findings.filter((finding) =>
    ['option', 'button'].includes(finding.tag),
  )) {
    expect.soft(other.suggestion).not.toContain('rendered labelable control');
    expect.soft(other.suggestion).not.toContain('id or aria-labelledby');
  }
});

const labelContextAdvice =
  'Check whether the component requires a form provider or field context and a field name before replacing the label.';

it.each([
  '<label htmlFor="choice">Choice</label><input id="choice"/>',
  '<label><input/>Choice</label>',
  '<label>Choice</label>',
])(
  'asks about required label field context without inferring the component contract %s',
  (tags) => {
    const { report, scope, output } = display(
      tags,
      ['@new/ui'],
      [{ name: 'Label', export: 'Label', replaces: ['label'] }],
    );
    expect(report.totals).toMatchObject({ dsInstances: 0, rawEquivalents: 1 });
    expect(report.findings[0]!.suggestion).toContain('rendered labelable control');
    expect(report.findings[0]!.suggestion).toContain(labelContextAdvice);
    expect(output).toContain(labelContextAdvice);
    expect(renderReview(report, scope)).toContain(labelContextAdvice);
  },
);

it('retains specific role cautions and unrelated native controls', () => {
  const { report } = display(
    '<label role="group"/><button/>',
    ['@new/ui'],
    [button, { name: 'Label', export: 'Label', replaces: ['label'] }],
  );
  expect(report.totals.rawEquivalents).toBe(2);
  expect(report.findings[0]!.suggestion).toContain('role="group"');
  expect(report.findings.every((f) => !f.suggestion.includes(labelContextAdvice))).toBe(true);
});

it.each([
  '<select onChange={event => setValue(event.target.value)}><option value="7"/></select>',
  '<Approved><select multiple role="listbox" onChange={handleChoice}/></Approved>',
  '<select role={mode} ref={selectRef}/>',
])('checks the callback and parent ref requirements of a mapped native select in %s', (tags) => {
  const { report, output } = display(tags, ['@new/ui'], [...choices, button]);
  const finding = report.findings.find((f) => f.tag === 'select')!;
  expect(finding.suggestion).toContain('change callback arguments');
  expect(finding.suggestion).toContain('parent ref requirements');
  expect(finding.suggestion).toContain('keyboard selection');
  expect(finding.suggestion).toContain('submitted values');
  expect(output).toContain(finding.suggestion);
  expect(report.totals.rawEquivalents).toBe(tags.includes('<option') ? 2 : 1);
  expect(report.totals.dsInstances).toBe(tags.includes('<Approved') ? 1 : 0);
  for (const neighbor of report.findings.filter((f) => f.tag !== 'select')) {
    expect(neighbor.suggestion).not.toContain('parent ref requirements');
  }
});

it('keeps mapped components, unmapped selects and native option neighbors out of whole-select advice', () => {
  const { report, output } = display(
    '<Approved/><select onChange={handleChoice}><option/></select><button/>',
    ['@new/ui'],
    [choices[0]!, button],
  );
  expect(report.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 2 });
  expect(report.findings.map((f) => f.tag)).toEqual(['option', 'button']);
  expect(output).not.toContain('change callback arguments');
  expect(output).not.toContain('parent ref requirements');
});

it('keeps an unrelated button free of choice advice', () => {
  const { output } = display('<button/>', ['@new/ui'], [...choices, button]);
  expect(output).toContain('Check type, disabled behavior, focus and handlers');
  expect(output).not.toContain('datalist');
});

const ordinaryButtonAdvice =
  'Consider the Button export from @new/ui for <button>. Check type, disabled behavior, focus and handlers before switching controls.';
const safeButton = 'Check type, disabled behavior, focus and handlers before switching controls.';
const stateGate =
  'Only consider the Button export from @new/ui for <button> if it preserves the accessible name and state behavior. ';

it.each([
  [
    '<button aria-current={selected ? "page" : undefined}/>',
    'Check the effective aria-current value. Preserve current-item state and styling where applicable. ',
  ],
  [
    '<button aria-pressed={false}/>',
    'Check the effective aria-pressed value. Preserve toggle state and feedback where applicable. ',
  ],
  [
    '<button aria-haspopup="dialog" aria-controls={target} aria-expanded={open}/>',
    'Check the effective aria-expanded, aria-haspopup, aria-controls values. Preserve expanded state and disclosed content, popup type and focus return, controlled-element relationship where applicable. ',
  ],
  [
    '<button aria-current={undefined} aria-current={state} {...props}/>',
    'Check the effective aria-current value. Preserve current-item state and styling where applicable. ',
  ],
  [
    '<button aria-haspopup="false"/>',
    'Check the effective aria-haspopup value. Preserve popup type and focus return where applicable. ',
  ],
])('qualifies a candidate with explicit state in %s', (tags, state) => {
  const { report, output } = display(tags, ['@new/ui'], [button]);
  expect(report.findings).toHaveLength(1);
  expect(report.findings[0]).toMatchObject({
    kind: 'raw',
    component: 'Button',
    tag: 'button',
    suggestion: state + stateGate + safeButton,
  });
  expect(output).toContain(state + stateGate + safeButton);
  expect(report.totals).toEqual(display('<button/>', ['@new/ui'], [button]).report.totals);
});

it.each([
  [
    '<button role="tab" aria-selected={active}/>',
    'This <button> has role="tab". Keep its keyboard, focus and ARIA behavior. ',
    'Check the effective aria-selected value. Preserve selection state and feedback where applicable. ',
    'Only consider the Button export from @new/ui if it supports that role and preserves the accessible name and state behavior.',
  ],
  [
    '<button role="radio" aria-checked={checked}/>',
    'This <button> has role="radio". Keep its keyboard, focus and ARIA behavior. ',
    'Check the effective aria-checked value. Preserve checked state and feedback where applicable. ',
    'Only consider the Button export from @new/ui if it supports that role and preserves the accessible name and state behavior.',
  ],
  [
    '<button role={role} aria-expanded={open}/>',
    'Check the effective role, keyboard, focus and ARIA behavior. ',
    'Check the effective aria-expanded value. Preserve expanded state and disclosed content where applicable. ',
    'Only consider the Button export from @new/ui if it preserves the accessible name, state behavior and effective role.',
  ],
])('preserves role-specific caution alongside state for %s', (tags, role, state, gate) => {
  const { report, output } = display(tags, ['@new/ui'], [button]);
  expect(report.findings[0]!.suggestion).toBe(role + state + gate);
  expect(output).toContain(role + state + gate);
  expect(report.totals.rawEquivalents).toBe(1);
});

it('retains position and style advice when a native button has written state', () => {
  const { report } = display(
    '<button aria-expanded={open} style={{position:"absolute", top:0}}/>',
    ['@new/ui'],
    [button],
  );
  expect(report.findings[0]!.suggestion).toBe(
    'Check the effective aria-expanded value. Preserve expanded state and disclosed content where applicable. ' +
      stateGate +
      'Verify that the component forwards the style prop, especially for positioned rows. ' +
      safeButton,
  );
  expect(report.totals.rawEquivalents).toBe(1);
});

it.each([
  '<button/>',
  '<button aria-label="Open" aria-disabled={locked}/>',
  '<button {...props}/>',
  '<button {...{"aria-current":"page"}}/>',
  '<button data-aria-expanded="true"/>',
])('does not infer a state contract from unrelated or spread-only syntax %s', (tags) => {
  const { report } = display(tags, ['@new/ui'], [button]);
  expect(report.findings[0]!.suggestion).toBe(ordinaryButtonAdvice);
  expect(report.totals.rawEquivalents).toBe(1);
});

it('leaves non-button native and mapped components on their original advice paths', () => {
  const { report } = display(
    '<a aria-current="page"/><Approved aria-pressed={true} style={{padding:8}}/>',
    ['@new/ui'],
    [button, { name: 'Link', export: 'Link', replaces: ['a'] }],
  );
  expect(report.findings.map((f) => f.suggestion)).toEqual([
    'Consider the Link export from @new/ui for <a>. Check routing, link destination and whether the component preserves custom styles. If the anchor has no destination or relies on a parent click handler, verify its intended role and avoid introducing a competing focus or navigation target.',
    'Check the Button API and theme for a supported replacement for the literal in style. Preserve required behavior and styling when no equivalent is verified.',
  ]);
  expect(report.totals).toMatchObject({
    dsInstances: 1,
    rawEquivalents: 1,
    meaningfulOverrides: 1,
  });
});

const linkEntries = [button, { name: 'Link', export: 'Link', replaces: ['a'] }];
const linkContextAdvice =
  'If the anchor has no destination or relies on a parent click handler, verify its intended role and avoid introducing a competing focus or navigation target.';

it.each([
  '<div onClick={openModal}><a><u>Update</u></a></div>',
  '<LocalTrigger><a>Update</a></LocalTrigger>',
  '<a href="/settings">Settings</a>',
  '<a {...props}>Update</a>',
])('asks about delegated link actions without inferring the effective destination %s', (tags) => {
  const { report, scope, output } = display(tags, ['@new/ui'], linkEntries);
  expect(report.totals).toMatchObject({ dsInstances: 0, rawEquivalents: 1 });
  expect(report.findings[0]!.suggestion).toContain('Check routing, link destination');
  expect(report.findings[0]!.suggestion).toContain(linkContextAdvice);
  expect(output).toContain(linkContextAdvice);
  expect(renderReview(report, scope)).toContain(linkContextAdvice);
});

it('preserves specific link role, parent and new tab checks and excludes unrelated controls', () => {
  const { report } = display(
    '<a role="button"/><Approved><a/></Approved><a target="_blank" href="/settings"/><button/>',
    ['@new/ui'],
    linkEntries,
  );
  expect(report.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 4 });
  expect(report.findings.map((f) => f.suggestion)).toEqual([
    'This <a> has role="button". Keep its keyboard, focus and ARIA behavior. Only consider the Link export from @new/ui if it supports that role.',
    'This link is inside <Approved>. Check whether the parent is interactive before considering the Link export from @new/ui. Preserve navigation with a single focus target.',
    'Consider the Link export from @new/ui for <a>. Keep the new tab and rel behavior. Check for a built-in external link icon before retaining a custom one.',
    ordinaryButtonAdvice,
  ]);
});

const inputs = [
  { name: 'Checkbox', export: 'Checkbox', replaces: ['input[type=checkbox]'] },
  { name: 'Radio', export: 'Radio', replaces: ['input[type=radio]'] },
  { name: 'TextInput', export: 'TextInput', replaces: ['input[type=text]'] },
];
const labelAdvice =
  'This <input> is written directly inside a native <label>. Check whether the mapped component supplies its own label. If it does, use its label API and avoid nested labels. Preserve the accessible name, label activation, state and change-event contract. ';

it.each(['checkbox', 'radio', 'text'])(
  'checks label ownership for a direct native %s input',
  (type) => {
    const tags =
      '<label><input type="' + type + '" checked={selected} onChange={change}/>Choose</label>';
    const { report, output } = display(tags, ['@new/ui'], inputs);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]!.suggestion).toContain(labelAdvice);
    expect(output).toContain(labelAdvice);
    expect(report.totals).toEqual(
      display('<input type="' + type + '"/>', ['@new/ui'], inputs).report.totals,
    );
  },
);

const inputMigrationAdvice =
  'Check the rendered input type, forwarded ref, label association, controlled or default value, focus and autocomplete behavior. Verify change callback arguments, keyboard handlers, validation and submitted values.';

it.each(['text', 'checkbox', 'radio'])(
  'gives actionable native %s input migration advice',
  (type) => {
    const tags =
      '<input type="' + type + '" ref={ref} value={value} onChange={change} onKeyDown={keydown}/>';
    const { report, scope, output } = display(tags, ['@new/ui'], inputs);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]!.suggestion).toContain(inputMigrationAdvice);
    expect(output).toContain(inputMigrationAdvice);
    expect(renderReview(report, scope)).toContain(inputMigrationAdvice);
    expect(report.totals).toEqual(
      display('<input type="' + type + '"/>', ['@new/ui'], inputs).report.totals,
    );
  },
);

it('keeps more specific role, textarea and button advice and excludes uncounted input', () => {
  const { report } = display(
    '<input type="checkbox" role="switch"/>' + '<input type={unknown}/><textarea/><button/>',
    ['@new/ui'],
    [...inputs, { name: 'TextArea', export: 'TextArea', replaces: ['textarea'] }, button],
  );
  expect(report.findings.map((finding) => finding.tag)).toEqual(['input', 'textarea', 'button']);
  expect(
    report.findings.every((finding) => !finding.suggestion.includes(inputMigrationAdvice)),
  ).toBe(true);
  expect(report.findings[0]!.suggestion).toContain('if it supports that role');
  expect(report.findings[1]!.suggestion).toContain('text selection');
  expect(report.findings[2]!.suggestion).toContain('disabled behavior');
});

it('retains role-specific advice for an input directly inside a native label', () => {
  const { report } = display(
    '<label><input type="checkbox" role="switch"/>Enable</label>',
    ['@new/ui'],
    inputs,
  );
  expect(report.findings[0]!.suggestion).toBe(
    labelAdvice +
      'This <input> has role="switch". Keep its keyboard, focus and ARIA behavior. Only consider the Checkbox export from @new/ui if it supports that role.',
  );
});

it('does not assert a direct native label for standalone, indirect, custom-label or uncounted inputs', () => {
  const { report } = display(
    '<input type="checkbox" id="x"/><label htmlFor="x">Separate</label>' +
      '<Label><input type="checkbox"/></Label>' +
      '<label><span><input type="checkbox"/></span></label>' +
      '<label><input type={unknown}/><button/></label>' +
      '<label><Approved/></label>',
    ['@new/ui'],
    [...inputs, button],
  );
  expect(report.findings.map((f) => f.tag)).toEqual(['input', 'input', 'input', 'button']);
  expect(report.findings.every((f) => !f.suggestion.includes(labelAdvice))).toBe(true);
  expect(report.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 4 });
});

const resetAdvice =
  'Check the written defaultChecked prop and the effective controlled or uncontrolled state. If this control participates in a form, verify reset restores the native checked state, visible indicator and submitted value together. ';

it.each([
  '<label><input type="checkbox" defaultChecked/>Enable</label>',
  '<label><input type="checkbox" defaultChecked={false}/>Enable</label>',
  '<label><input defaultChecked={initial} {...props} type="checkbox"/>Enable</label>',
])('checks effective state and form reset for a written defaultChecked prop in %s', (tags) => {
  const { report, output } = display(tags, ['@new/ui'], inputs);
  expect(report.findings).toHaveLength(1);
  expect(report.findings[0]!.suggestion).toContain(labelAdvice + resetAdvice);
  expect(output).toContain(labelAdvice + resetAdvice);
  expect(report.totals).toEqual(
    display('<input type="checkbox"/>', ['@new/ui'], inputs).report.totals,
  );
});

it('retains reset advice with a standalone native radio and a written role', () => {
  const { report } = display(
    '<input type="radio" defaultChecked={initial} checked={selected} role="menuitemradio"/>',
    ['@new/ui'],
    inputs,
  );
  expect(report.findings[0]!.suggestion).toBe(
    resetAdvice +
      'This <input> has role="menuitemradio". Keep its keyboard, focus and ARIA behavior. Only consider the Radio export from @new/ui if it supports that role.',
  );
});

it('does not infer defaultChecked through spread-only syntax, unrelated props or system components', () => {
  const { report } = display(
    '<input type="checkbox" checked={selected}/>' +
      '<input {...{defaultChecked:true}} type="checkbox"/>' +
      '<input type="checkbox" data-defaultChecked="true"/>' +
      '<input type="text" defaultValue="name"/>' +
      '<input type={dynamic} defaultChecked/>' +
      '<Approved defaultChecked/>',
    ['@new/ui'],
    [...inputs, button],
  );
  expect(report.findings.map((f) => f.component)).toEqual([
    'Checkbox',
    'Checkbox',
    'Checkbox',
    'TextInput',
  ]);
  expect(report.findings.every((f) => !f.suggestion.includes(resetAdvice))).toBe(true);
  expect(report.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 4 });
});

const lists = [
  { name: 'List', export: 'List', replaces: ['ul', 'ol'] },
  { name: 'ListItem', export: 'ListItem', replaces: ['li'] },
];

it('checks the rendered list structure and nested controls before migrating native lists', () => {
  const { report, output } = display(
    '<p><ul><li>One</li></ul></p><ol><li><input type="checkbox"/></li></ol><Approved/>',
    ['@new/ui'],
    [...lists, button],
  );
  expect(report.totals).toMatchObject({
    dsInstances: 1,
    rawEquivalents: 4,
    meaningfulOverrides: 0,
  });
  const byTag = (tag: string) => report.findings.filter((finding) => finding.tag === tag);
  for (const tag of ['ul', 'ol']) {
    expect
      .soft(byTag(tag)[0]?.suggestion)
      .toContain(
        'Check that the rendered parent permits a list and the component preserves the correct list type and direct list-item children.',
      );
  }
  for (const finding of byTag('li')) {
    expect
      .soft(finding.suggestion)
      .toContain(
        'Verify the rendered parent and list-item structure without nesting interactive controls.',
      );
    expect(finding.suggestion).toContain('forwarded props and keyboard focus');
  }
  expect.soft(output).toContain('direct list-item children');
  expect.soft(output).toContain('without nesting interactive controls');
});

it('preserves explicit and uncertain role advice and unrelated native controls', () => {
  const { report, output } = display(
    '<ul role="menu"><li role="menuitem"/></ul><ol role={mode}/><li role="listitem" {...unknown}/><button/>',
    ['@new/ui'],
    [...lists, button],
  );
  expect(report.totals).toMatchObject({ dsInstances: 0, rawEquivalents: 5 });
  expect(report.findings[0]?.suggestion).toContain('role="menu"');
  expect(report.findings[1]?.suggestion).toContain('role="menuitem"');
  expect(report.findings[2]?.suggestion).toContain('Check the effective role');
  expect(report.findings[3]?.suggestion).toContain('Check the effective role');
  expect(report.findings[4]?.suggestion).toBe(
    'Consider the Button export from @new/ui for <button>. Check type, disabled behavior, focus and handlers before switching controls.',
  );
  expect(output).not.toContain('direct list-item children');
  expect(output).not.toContain('without nesting interactive controls');
});

const form = { name: 'Form', export: 'Form', replaces: ['form'] };
const formAdvice =
  'Check the rendered form, action, method, encoding, ID or ref, submitted fields, validation and programmatic submission before switching. Check whether the component changes validation defaults.';

it('checks the native submission and validation contract before replacing a form', () => {
  const { report, output } = display(
    '<form id="logout" action={endpoint} method="post"><input type="hidden" name="then" value={destination}/></form>' +
      '<form><input required/></form><Approved/>',
    ['@new/ui'],
    [form, button],
  );
  expect(report.totals).toMatchObject({
    dsInstances: 1,
    rawEquivalents: 2,
    meaningfulOverrides: 0,
  });
  expect(report.findings.map((f) => f.tag)).toEqual(['form', 'form']);
  for (const finding of report.findings) expect.soft(finding.suggestion).toContain(formAdvice);
  expect.soft(output).toContain(formAdvice);
});

it('retains role-specific native form advice and skips unmatched tags', () => {
  const { report, output } = display(
    '<form role="search"/><form role={mode}/><button/><Approved/>',
    ['@new/ui'],
    [form, button],
  );
  expect(report.totals).toMatchObject({ dsInstances: 1, rawEquivalents: 3 });
  expect(report.findings[0]?.suggestion).toContain('role="search"');
  expect(report.findings[1]?.suggestion).toContain('Check the effective role');
  expect(report.findings[2]?.suggestion).toBe(
    'Consider the Button export from @new/ui for <button>. Check type, disabled behavior, focus and handlers before switching controls.',
  );
  expect(output).not.toContain(formAdvice);
  expect(display('<form><input required/></form>', ['@new/ui'], [button]).report.findings).toEqual(
    [],
  );
});

const numericAdvice =
  'Check string versus numeric values, blank or unparseable input, min/max and step. Verify blur behavior and whether pointer steppers and keyboard actions enforce the same bounds.';

it.each([
  '<input type="number"/>',
  '<input type="numb&#101;r"/>',
  '<input type="NUMBER"/>',
  '<input type={"number" as const}/>',
  '<input {...props} type="number"/>',
  '<input type="number" {...{ disabled: true }}/>',
])('checks numeric value and stepping semantics for %s', (tags) => {
  const { report, scope, output } = display(
    tags,
    ['@new/ui'],
    [{ name: 'Field', export: 'Input', replaces: ['input'] }],
  );
  expect(report.totals).toMatchObject({ dsInstances: 0, rawEquivalents: 1 });
  expect(report.findings[0]!.suggestion).toContain(numericAdvice);
  expect(output).toContain(numericAdvice);
  expect(renderReview(report, scope)).toContain(numericAdvice);
});

it.each([
  '<input/>',
  '<input type="text"/>',
  '<input type="checkbox"/>',
  '<input type={kind}/>',
  '<input type="number" {...props}/>',
  '<input type="number" {...{ type: "text" }}/>',
  '<input type="number" type="text"/>',
  '<input type="number" role="spinbutton"/>',
  '<input type="number" role={role}/>',
])('keeps ordinary and role-specific guidance for %s', (tags) => {
  const { report, scope, output } = display(
    tags,
    ['@new/ui'],
    [{ name: 'Field', export: 'Input', replaces: ['input'] }],
  );
  expect(report.totals).toMatchObject({ dsInstances: 0, rawEquivalents: 1 });
  expect(report.findings[0]!.suggestion).not.toContain(numericAdvice);
  expect(output).not.toContain(numericAdvice);
  expect(renderReview(report, scope)).not.toContain(numericAdvice);
});

it('does not apply native numeric guidance to a mapped component override', () => {
  const { report, output } = display('<Approved type="number" style={{padding:8}}/>', both, split);
  expect(report.totals).toMatchObject({
    dsInstances: 1,
    rawEquivalents: 0,
    meaningfulOverrides: 1,
  });
  expect(report.findings[0]!.suggestion).not.toContain(numericAdvice);
  expect(output).not.toContain(numericAdvice);
});
