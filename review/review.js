'use strict';
const byId = (id) => document.getElementById(id);
const scan = JSON.parse(byId('scan').textContent);
const { scope, coverage, totals, tokens, items, order, sample, tokenSample } = scan;
const skipPackageHint = new Set(scope.skipPackageHint);
function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}
function rate({ value }, kind) {
  if (value === null) return '—';
  const rounded = (100 * value).toFixed(2);
  if (kind === 'parse' && rounded === '95.00' && value !== 0.95)
    return value < 0.95 ? '<95%' : '>95%';
  if (value < 1 && rounded === '100.00') return '>99.99%';
  if (value > 0 && rounded === '0.00') return '<0.01%';
  return Number(rounded) + '%';
}
function metric(label, result, description, kind) {
  const metric = element('div');
  metric.className = 'metric';
  metric.append(
    element('span', label),
    element('b', rate(result, kind)),
    element('small', result.reason ?? description),
  );
  byId('metrics').append(metric);
}
byId('packages').textContent = scan.packages.join(', ');
byId('version').textContent = 'v' + scan.scannerVersion;
if (scan.components.length) {
  metric(
    'Mapped adoption',
    totals.adoption,
    totals.dsInstances + ' system · ' + totals.rawEquivalents + ' native',
  );
  metric(
    'Override-free',
    totals.overrideRate,
    (scope.overrideLimit ? scope.overrideLimit + ' ' : '') +
      totals.meaningfulOverrides +
      (totals.meaningfulOverrides === 1 ? ' meaningful override' : ' meaningful overrides') +
      (totals.lowOnlyOverrides ? ' · ' + totals.lowOnlyOverrides + ' class only' : '') +
      (scope.overrideBasis ? '\n' + scope.overrideBasis : ''),
  );
}
if (tokens) {
  const t = tokens.totals;
  metric('Token usage', t.tokenUsage, t.tokenized + ' verified · ' + t.hardcoded + ' hardcoded');
}
function parseMetric(label, coverage) {
  metric(
    label,
    coverage.parseRate,
    coverage.parsedFiles + ' of ' + coverage.eligibleFiles + ' files',
    'parse',
  );
}
parseMetric('Source parsed', coverage);
if (tokens?.stylesheets.eligibleFiles) parseMetric('Styles parsed', tokens.stylesheets);
const [lead, ...notes] = scope.messages;
if (scan.components.length) {
  byId('counts').hidden = false;
  byId('countSummary').textContent =
    scan.components.length + (scan.components.length === 1 ? ' label' : ' labels');
  const rows = byId('countRows');
  for (const c of scan.components) {
    const row = element('tr');
    const label = element('th', c.component);
    label.scope = 'row';
    row.append(
      label,
      element('td', String(c.dsInstances)),
      element('td', String(c.rawEquivalents)),
    );
    rows.append(row);
  }
}
const outside = scope.outsideSystemImports;
const summary = [lead];
if (scan.components.length && outside) {
  summary.push(
    'Adoption excludes ' +
      outside +
      (outside === 1
        ? ' direct JSX use via a listed package path.'
        : ' direct JSX uses via listed package paths.'),
  );
  if (totals.adoption.value !== null)
    summary.push('Switching a caller to an unmapped export can leave adoption unchanged.');
}
const oneSidedMessage = scope.withoutNativeReplacement
  ? scope.withoutNativeReplacement +
    (scope.withoutNativeReplacement === 1
      ? ' counted DS site has no native replacement rule.'
      : ' counted DS sites have no native replacement rule.')
  : undefined;
if (oneSidedMessage) summary.push(oneSidedMessage);
if (scan.components.length)
  summary.push(
    'One JSX site can serve many callers. A higher score or a missing finding cannot prove a migration. Trace the original control in source. With native equivalents remaining, consolidating mapped sites into a shared component can lower adoption.',
    'Mapped JSX in alternative wrapper branches counts separately. A caller can switch branches or forward styling while both rates stay unchanged.',
  );
if (scan.components.length && scan.packages.length > 1)
  summary.push(
    'Mapped adoption combines the listed packages. For a library-to-library migration, compare package-specific counts and trace wrapper callers.',
  );
if (totals.rawEquivalents)
  summary.push(
    'Native JSX may already use design system CSS. Review related tags together, including table rows and cells, before proposing React component replacements.',
  );
if (tokens && tokens.totals.tokenUsage.value !== null)
  summary.push(
    'Verified means the name matched the catalog. Check the provider, selector and theme. A literal can leave the denominator and raise usage without a new verified reference. A token rename can leave usage unchanged. Compare source locations, unresolved counts and effective values in each theme.',
  );
if (tokens?.totals.ghosts)
  summary.push(
    'Token usage excludes ' +
      tokens.totals.ghosts +
      (tokens.totals.ghosts === 1
        ? ' unresolved catalog reference.'
        : ' unresolved catalog references.') +
      ' Check local declarations and catalog alias dependencies before replacing references.',
  );
if (tokens?.totals.unverified)
  summary.push(
    'Token usage excludes ' +
      tokens.totals.unverified +
      (tokens.totals.unverified === 1 ? ' unverified reference.' : ' unverified references.') +
      ' Check catalog coverage before interpreting token usage.',
  );
if (tokens?.totals.tokenUsage.value === 0)
  summary.push(
    'No detected reference matched this catalog. Check catalog coverage and utility mappings before interpreting 0%.',
  );
const conciseScope = scan.components.length && !tokens;
const scopeIntro = outside ? 2 : 1;
byId('scopeLine').textContent = conciseScope
  ? [
      ...summary.slice(0, scopeIntro),
      'One JSX site can serve many callers. A higher score or a missing finding cannot prove a migration.',
    ]
      .filter(Boolean)
      .join(' ')
  : summary.join(' ');
const risks =
  [coverage, tokens?.stylesheets].some((c) => c?.failures.length) ||
  (scan.components.length && (!totals.dsInstances || !totals.rawEquivalents)) ||
  scope.suspect.length ||
  scope.otherExports[0]?.count >= Math.max(10, totals.dsInstances / 2);
byId('scope').open = Boolean(risks);
const listNotes = byId('notes');
if (conciseScope)
  for (const message of summary.slice(scopeIntro)) listNotes.append(element('div', message));
for (const message of notes)
  if (message !== oneSidedMessage) listNotes.append(element('div', message));
if (scan.components.length) {
  listNotes.append(
    element(
      'div',
      'Each JSX site counts once. Mapped JSX inside a wrapper counts at its definition, even if callers change. Class-only notes do not lower the override-free score.',
    ),
  );
  if (scope.overrideBasis)
    listNotes.append(
      element('div', 'Check className, spreads and unlisted props for other styling.'),
    );
  if (outside)
    listNotes.append(
      element(
        'div',
        'Compare direct uses with inspect -m on both revisions. Keep the manifest fixed.',
      ),
    );
  if (scope.suspect.length > 3)
    listNotes.append(
      element(
        'div',
        scope.suspect
          .slice(3)
          .map((e) => e.file)
          .join(', '),
      ),
    );
  const used = scan.components
    .filter((c) => c.rawEquivalents || c.meaningfulOverrides)
    .sort(
      (a, b) =>
        b.rawEquivalents - a.rawEquivalents || b.meaningfulOverrides - a.meaningfulOverrides,
    );
  if (used.length) {
    listNotes.append(element('strong', 'Components with native alternatives or overrides'));
    const list = element('ul');
    for (const c of used)
      list.append(
        element(
          'li',
          c.component +
            ' · ' +
            c.dsInstances +
            ' system · ' +
            c.rawEquivalents +
            ' native · ' +
            c.meaningfulOverrides +
            ' overrides',
        ),
      );
    listNotes.append(list);
  }
}
if (scope.otherExports.length) {
  const list = element('ul');
  for (const e of scope.otherExports.slice(0, 4))
    list.append(element('li', e.name + ' from ' + e.module + ' · ' + e.file + ':' + e.line));
  listNotes.append(element('strong', 'Check the other imports'), list);
}
if (scope.examples.length) {
  listNotes.append(element('strong', 'Examples outside the score'));
  const list = element('ul');
  for (const e of scope.examples)
    list.append(element('li', e.tag + ' · ' + e.reason + ' · ' + e.file + ':' + e.line));
  listNotes.append(list);
}
for (const c of [coverage, tokens?.stylesheets]) {
  if (c?.failures.length) {
    listNotes.append(element('strong', 'Files excluded after errors'));
    for (const e of c.failures.slice(0, 10))
      listNotes.append(element('div', e.file + ':' + e.line + ' · ' + e.message));
  }
}
const answers = items.map(() => ({}));
function group(f) {
  if (f.kind === 'override') return f.severity === 'low' ? 'classes' : 'overrides';
  return f.kind === 'raw' ? 'native' : 'tokens';
}
const queues = { all: order };
const picker = byId('queue');
function addQueue(id, name, indices) {
  if (!indices.length && id !== 'all') return;
  queues[id] = indices;
  const opt = element('option', name + ' (' + indices.length + ')');
  opt.value = id;
  picker.append(opt);
}
addQueue('all', 'All findings', order);
const followUps = { native: 'Native alternatives', overrides: 'Meaningful overrides' };
const sampleGroups = { ...followUps, classes: 'Class only' };
for (const [key, label] of Object.entries({
  ...sampleGroups,
  tokens: 'Token findings',
})) {
  addQueue(
    key,
    label,
    order.filter((i) => group(items[i]) === key),
  );
}
const componentIds = new Map();
for (const i of order) {
  const name = items[i].component;
  if (!name) continue;
  if (!componentIds.has(name)) componentIds.set(name, []);
  componentIds.get(name).push(i);
}
addQueue('sample', 'Component sample', sample);
addQueue('tokenSample', 'Token sample', tokenSample);
// Follow-up lists index existing findings. Never add positions to the random draw.
const drawn = new Set(sample);
for (const key of Object.keys(followUps)) {
  addQueue(
    'extra-' + key,
    key === 'native' ? 'Extra native sites' : 'Extra overrides',
    (queues[key] ?? []).filter((i) => !drawn.has(i)),
  );
}
const patterns = new Map();
for (const [n, repeat] of scope.repeated.entries()) {
  const id = 'style-' + n;
  const label = repeat.component + ' · ' + repeat.property + ' = ' + repeat.value;
  patterns.set(id, repeat);
  addQueue(
    id,
    label,
    repeat.members.map((m) => m.index),
  );
  if (n >= 3) continue;
  byId('repeated').hidden = false;
  const button = element('button', label + ' · ' + repeat.members.length + ' sites');
  button.onclick = () => {
    picker.value = id;
    changeQueue();
    picker.focus();
  };
  byId('patterns').append(button);
}
for (const [name, ids] of [...componentIds].sort((a, b) => b[1].length - a[1].length))
  addQueue('component-' + name, 'Only ' + name, ids);
const title = (f) => {
  if (f.kind === 'raw') return '<' + f.tag + '> → ' + f.component;
  if (f.kind === 'override') {
    const mixed = f.overrides.some((o) => o.severity !== f.severity);
    return (
      f.component +
      ' · ' +
      f.overrides.map((o) => (mixed ? o.prop + ' (' + o.severity + ')' : o.prop)).join(', ')
    );
  }
  return f.property + ' · ' + f.value;
};
const labels = {
  raw: 'Native alternative',
  high: 'High override',
  medium: 'Medium override',
  low: 'Class only',
  exact: 'Exact token match',
  near: 'Near token match',
  unmatched: 'Unmatched literal',
  primitive: 'Primitive token',
  ghost: 'Unresolved catalog reference',
};
let position = 0;
const pageSize = 50;
const pages = byId('page');
pages.onchange = () => show(Number(pages.value));
let indices = order;
const complete = (i) => Boolean(answers[i].correct && answers[i].action);
function rowStatus(i) {
  if (complete(i)) return 'Reviewed';
  const a = answers[i];
  return a.correct || a.action || a.note ? 'Started' : '';
}
function markRow(i) {
  const line = byId('list').querySelector('[aria-current=true] b');
  if (line) line.textContent = rowStatus(i);
}
function counts() {
  const done = indices.filter(complete).length;
  byId('progress').textContent = done + ' of ' + indices.length + ' reviewed in this list';
  byId('advance').disabled = done === indices.length;
  byId('advance').textContent = done === indices.length ? 'List complete' : 'Next unreviewed →';
}
function mark() {
  const i = indices[position];
  if (i === undefined) return;
  const response = answers[i];
  const answered = response.action || response.correct;
  byId('privateNote').value = response.note ?? '';
  byId('clear').disabled = !answered;
  markRow(i);
  for (const radio of document.querySelectorAll('fieldset input'))
    radio.checked = response[radio.name] === radio.value;
  counts();
}
function show(next) {
  position = next;
  const i = indices[position];
  const finding = items[i];
  byId('prev').disabled = position <= 0;
  byId('next').disabled = position >= indices.length - 1;
  byId('detail').hidden = !finding;
  byId('empty').hidden = Boolean(finding);
  byId('skipList').hidden = !finding;
  const list = byId('list');
  list.replaceChildren();
  counts();
  if (!finding) {
    byId('number').textContent = '0 findings';
    return;
  }
  // Only mount nearby rows, keeping large source trees responsive.
  const start = Math.floor(position / pageSize) * pageSize;
  pages.value = String(start);
  for (let n = start; n < Math.min(indices.length, start + pageSize); n++) {
    const index = indices[n];
    const f = items[index];
    const row = element('button');
    row.setAttribute('aria-current', String(position === n));
    const location = element('small');
    location.append(element('span', f.file.split('/').pop()), ':' + f.line + ':' + f.column);
    row.append(element('b', rowStatus(index)), element('span', n + 1 + '. ' + title(f)), location);
    row.onclick = () => {
      show(n);
      const selected = list.querySelector('[aria-current=true]');
      selected.focus({ preventScroll: true });
      selected.scrollIntoView({ block: 'nearest' });
    };
    list.append(row);
  }
  byId('number').textContent =
    position +
    1 +
    ' / ' +
    indices.length +
    '  ·  ' +
    labels[finding.severity ?? finding.kind] +
    (picker.value !== 'sample' && drawn.has(i) ? ' · In component sample' : '');
  byId('topic').textContent = title(finding);
  byId('location').textContent = finding.file + ':' + finding.line + ':' + finding.column;
  byId('source').textContent = finding.snippet;
  const repeat = patterns.get(picker.value);
  const line = byId('declaration');
  line.hidden = !repeat;
  if (repeat) {
    const member = repeat.members[position];
    line.textContent =
      repeat.property +
      ' = ' +
      repeat.value +
      ' via ' +
      member.prop +
      ' · declaration on line ' +
      member.line +
      ' of this file';
  }
  const hint = byId('hint');
  hint.textContent = finding.suggestion;
  if (finding.kind === 'override' && finding.severity === 'medium')
    hint.textContent +=
      ' Keep the existing styles unless the replacement looks and works the same across sizes and states.';
  if (finding.kind === 'raw' && !skipPackageHint.has(i)) {
    const target =
      scan.packages.length === 1
        ? scan.packages[0]
        : scope.replacementPackages?.find((m) => m.component === finding.component)?.package;
    const advice = target
      ? 'Check the mapped export from ' + target
      : 'Verify the mapped export in ' + scan.packages.join(' or ');
    hint.textContent += ' ' + advice + '. Use an alias if the name is taken.';
  }
  mark();
  // The detail text determines the height of the adjacent scrolling list.
  const selected = list.querySelector('[aria-current=true]');
  const offset = selected.getBoundingClientRect().top - list.getBoundingClientRect().top;
  if (offset < 0 || offset + selected.offsetHeight > list.clientHeight)
    list.scrollTop += offset - list.clientHeight / 2;
}
function representation(key, size) {
  const total = queues[key]?.length ?? 0;
  return total ? size + ' of ' + total + ' drawn' : 'None in report';
}
let returnPosition = 0;
function queueLink(id, label) {
  const button = element('button', label);
  button.setAttribute('data-queue', id);
  button.onclick = () => {
    picker.value = id;
    changeQueue();
    picker.focus();
  };
  return button;
}
function sampleGuide(guide) {
  const section = element('div');
  section.className = 'sampleCoverage';
  for (const [key, label] of Object.entries(followUps)) {
    const count = sample.filter((i) => group(items[i]) === key).length;
    const row = element('div');
    row.append(element('strong', label), element('span', representation(key, count)));
    section.append(row);
  }
  if (queues['extra-native'] || queues['extra-overrides']) {
    section.append(element('p', 'Optional checks outside the sample'));
    for (const [key, label] of Object.entries(followUps)) {
      const id = 'extra-' + key;
      if (queues[id]) section.append(queueLink(id, label + ' (' + queues[id].length + ')'));
    }
  }
  guide.append(section);
}
function changeQueue() {
  if (indices === sample) returnPosition = position;
  const leavingExtra = indices === queues['extra-native'] || indices === queues['extra-overrides'];
  indices = queues[picker.value];
  for (const button of byId('opportunityOptions').children)
    button.setAttribute('aria-pressed', String(button.dataset.choice === picker.value));
  pages.replaceChildren();
  pages.hidden = indices.length <= pageSize;
  for (let n = 0; n < indices.length; n += pageSize) {
    const option = element(
      'option',
      'Findings ' + (n + 1) + '–' + Math.min(indices.length, n + pageSize),
    );
    option.value = String(n);
    pages.append(option);
  }
  const isSample = ['sample', 'tokenSample'].includes(picker.value);
  const repeat = patterns.get(picker.value);
  for (const [n, button] of [...byId('patterns').children].entries())
    button.setAttribute('aria-pressed', String(picker.value === 'style-' + n));
  const guide = byId('guide');
  guide.textContent = repeat
    ? 'Same declaration in ' +
      repeat.files +
      ' files. Check if a shared option would help. These are existing findings. Grouping leaves scores unchanged.'
    : isSample
      ? (indices.length < 50
          ? 'All available findings in random order. Too few for the 50-finding check. '
          : 'Random draw without replacement. Verify each against source. ') +
        'Seed ' +
        scan.seed
      : picker.value === 'classes'
        ? 'Inspect the CSS. A class can be for layout alone.'
        : 'Check the file and its imports. Judge accuracy and usefulness separately.';
  if (picker.value === 'sample') sampleGuide(guide);
  if (picker.value.startsWith('extra-')) {
    guide.textContent =
      'These findings are outside the component sample. Your answers count in the full review only.';
    guide.append(queueLink('sample', 'Back to component sample'));
  }
  byId('list').scrollTop = 0;
  show(leavingExtra && picker.value === 'sample' ? returnPosition : 0);
}
picker.onchange = changeQueue;
byId('skipList').onclick = () => byId('number').focus();
function step(event, delta) {
  show(position + delta);
  // Keep keyboard focus in the review when the button just used becomes disabled.
  if (event.detail === 0 && event.currentTarget.disabled) byId('number').focus();
}
byId('prev').onclick = (event) => step(event, -1);
byId('next').onclick = (event) => step(event, 1);
byId('advance').onclick = () => {
  for (let offset = 1; offset <= indices.length; offset++) {
    const n = (position + offset) % indices.length;
    if (!complete(indices[n])) {
      show(n);
      if (byId('number').getBoundingClientRect().top < 0) byId('inspector').scrollIntoView();
      break;
    }
  }
};
byId('clear').onclick = (event) => {
  const answer = answers[indices[position]];
  delete answer.action;
  delete answer.correct;
  mark();
  if (event.detail === 0) byId('correct').querySelector('input').focus();
};
for (const radio of document.querySelectorAll('fieldset input')) {
  radio.onchange = () => {
    answers[indices[position]][radio.name] = radio.value;
    mark();
  };
}
changeQueue();

// Use the existing report queues. No new findings, scoring or sample selection.
const choices = [
  {
    id: 'native',
    count: totals.rawEquivalents,
    label: 'Native alternatives',
    action: 'Check which controls could move to the library.',
  },
  {
    id: 'overrides',
    count: totals.meaningfulOverrides,
    label: 'Meaningful overrides',
    action: 'Find custom styles worth reviewing.',
  },
  {
    id: 'style-0',
    count: scope.repeated.length,
    label: 'Repeated style groups',
    action: 'Open the largest repeated group.',
  },
];
const opportunities = byId('opportunities');
if (scan.components.length) {
  opportunities.hidden = false;
  for (const choice of choices) {
    const button = element('button');
    button.type = 'button';
    button.className = 'opportunity';
    button.dataset.choice = choice.id;
    button.id = choice.id;
    button.setAttribute('aria-pressed', 'false');
    button.disabled = !queues[choice.id]?.length;
    const title = element('span', choice.label);
    title.className = 'opportunity-label';
    const action = element('span', choice.action);
    action.className = 'opportunity-action';
    button.append(element('strong', String(choice.count)), title, action);
    button.addEventListener('click', () => {
      picker.value = choice.id;
      changeQueue();
      picker.focus();
      picker.scrollIntoView({ block: 'center' });
    });
    byId('opportunityOptions').append(button);
    if (location.hash === '#' + choice.id && !button.disabled) {
      picker.value = choice.id;
      changeQueue();
      requestAnimationFrame(() => picker.scrollIntoView({ block: 'center' }));
    }
  }
}

byId('privateNote').oninput = (event) => {
  const i = indices[position];
  answers[i].note = event.target.value;
  markRow(i);
};

// The aggregate download omits individual answers and private notes. Sample groups overlap.
function tally(ids) {
  const result = {
    size: ids.length,
    complete: ids.filter(complete).length,
    confirmedChangeOrGap: ids.filter(
      (id) => answers[id].correct === 'yes' && ['change', 'gap'].includes(answers[id].action),
    ).length,
    correct: { yes: 0, no: 0, unsure: 0, unanswered: 0 },
    action: { change: 0, gap: 0, keep: 0, investigate: 0, noise: 0, unanswered: 0 },
  };
  for (const id of ids) {
    for (const key of ['correct', 'action']) result[key][answers[id][key] ?? 'unanswered']++;
  }
  return result;
}
function showSampleReview(output) {
  const panel = byId('sampleReview');
  panel.replaceChildren();
  const draw = output.componentSample;
  const { native, overrides } = output.componentSampleByGroup;
  const note = (message) => panel.append(element('div', message));
  if (coverage.parseRate.value === null) note('No eligible source files.');
  else if (coverage.parseRate.value < 0.95)
    note('Below 95% source parsing. Check exclusions first.');
  if (scan.components.length) {
    panel.append(
      element(
        'strong',
        'Component sample · ' + draw.complete + ' of ' + draw.size + ' with both answers',
      ),
    );
    note(
      draw.correct.yes +
        ' of ' +
        draw.size +
        ' correct · ' +
        draw.correct.no +
        ' incorrect · ' +
        draw.correct.unsure +
        ' unsure · ' +
        draw.correct.unanswered +
        ' unanswered',
    );
    const breakdown = element('dl');
    for (const [key, label] of Object.entries(sampleGroups)) {
      const bucket = output.componentSampleByGroup[key];
      const value = element(
        'dd',
        bucket.size ? bucket.correct.yes + ' of ' + bucket.size + ' correct' : '',
      );
      value.append(element('span', representation(key, bucket.size)));
      breakdown.append(element('dt', label), value);
    }
    panel.append(breakdown);
    if (queues['extra-native'] || queues['extra-overrides'])
      note(
        'Use Component sample to check other native alternatives and meaningful overrides separately. Extra answers stay outside this draw.',
      );
    const scored = native.size + overrides.size;
    if (draw.size < 50) note('Too few findings for the 50-finding check.');
    else if (draw.complete < 50) note('Partial review. Finish both answers for all 50.');
    else {
      note(
        draw.correct.yes < 45
          ? 'Below the 45 of 50 accuracy minimum.'
          : 'Check the source worksheet before using this result.',
      );
      if (scored)
        note(
          native.correct.yes +
            overrides.correct.yes +
            ' of ' +
            scored +
            ' correct on findings that affect scores. Check these separately.',
        );
      else note('This draw has only class notes. It cannot validate score-affecting findings.');
    }
    note(
      output.reviewer === 'independentHuman'
        ? 'Reviewer type is self-reported. Verify independence separately.'
        : 'Independent human review required for the accuracy check.',
    );
  }
  if (tokens) {
    const t = output.tokenSample;
    panel.append(
      element('strong', 'Token sample · ' + t.complete + ' of ' + t.size + ' with both answers'),
    );
    note(t.correct.yes + ' of ' + t.size + ' correct. Kept separate from component accuracy.');
  }
  if (output.support === 'example')
    note('A prepared example cannot establish setup time or team value.');
  if (output.support === 'assisted') note('Record this as an assisted setup.');
}
function preview() {
  const groups = {};
  for (const key of ['native', 'overrides', 'classes', 'tokens'])
    groups[key] = tally(queues[key] ?? []);
  const output = {
    format: 3,
    scannerVersion: scan.scannerVersion,
    reviewer: reviewer.value,
    effort: byId('effort').value,
    support: byId('support').value,
    outcome: byId('outcome').value,
    all: tally(order),
    groups,
    componentSample: tally(sample),
    componentSampleByGroup: Object.fromEntries(
      Object.keys(sampleGroups).map((key) => [
        key,
        tally(sample.filter((id) => group(items[id]) === key)),
      ]),
    ),
    tokenSample: tally(tokenSample),
  };
  showSampleReview(output);
  byId('preview').textContent = JSON.stringify(output, null, 2);
}
const dialog = document.querySelector('dialog');
const reviewer = byId('reviewer');
const nonIndependent = () => ['author', 'assistedHuman', 'automated'].includes(reviewer.value);
// Allow keyboard movement between these three choices until the first save or close.
// A disclosed role cannot be cleared or promoted through the unanswered option.
reviewer.onchange = () => {
  if (nonIndependent()) {
    for (const option of reviewer.options) {
      if (['unknown', 'independentHuman'].includes(option.value)) option.disabled = true;
    }
  }
};
function lockReviewer() {
  if (nonIndependent()) reviewer.disabled = true;
}
dialog.onclose = lockReviewer;
byId('export').onclick = () => {
  preview();
  dialog.showModal();
};
dialog.onchange = preview;
function downloadJSON(filename, content) {
  const link = element('a');
  link.href = URL.createObjectURL(new Blob([content + '\n'], { type: 'application/json' }));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
byId('download').onclick = () => {
  lockReviewer();
  preview();
  downloadJSON('dsconsume-feedback.json', byId('preview').textContent);
};
