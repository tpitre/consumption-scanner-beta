import type { compareBaseline, SourceSelection } from '../core/compatibility.js';
import { percent } from './terminal.js';

type Comparison = ReturnType<typeof compareBaseline>;

function selection(input: SourceSelection) {
  return input.kind === 'git-index' ? 'Git index ' + input.tree.slice(0, 12) : 'Working tree';
}

export function renderComparison(comparison: Comparison, limit: number) {
  const { before, after, changes } = comparison;
  const lines = [
    'Design system consumption · baseline check',
    'Report only. Findings do not block commits.',
    'Baseline: ' + selection(comparison.selection.baseline),
    'Current:  ' + selection(comparison.selection.current),
    'Source parsed: ' +
      before.coverage.parsedFiles +
      '/' +
      before.coverage.eligibleFiles +
      ' → ' +
      after.coverage.parsedFiles +
      '/' +
      after.coverage.eligibleFiles,
  ];
  if (!changes) {
    lines.push(
      '',
      'Comparison unavailable (' + comparison.status + ').',
      ...comparison.reasons.map((reason) => '  ' + reason),
      'No drift assessment is available. Review the inputs and scope.',
    );
    return lines.join('\n');
  }
  const row = (name: string, old: string | number, now: string | number) =>
    lines.push(name.padEnd(36) + String(old) + ' → ' + String(now));
  lines.push('');
  row('Mapped adoption', percent(before.totals.adoption), percent(after.totals.adoption));
  row(
    'Override-free usage',
    percent(before.totals.overrideRate),
    percent(after.totals.overrideRate),
  );
  row('Library component sites', before.totals.dsInstances, after.totals.dsInstances);
  row('Native alternatives', before.totals.rawEquivalents, after.totals.rawEquivalents);
  row('Meaningful overrides', before.totals.meaningfulOverrides, after.totals.meaningfulOverrides);
  row('Class-only findings', before.totals.lowOnlyOverrides, after.totals.lowOnlyOverrides);
  row(
    'Unlisted direct package sites',
    before.scope.outsideSystemImports,
    after.scope.outsideSystemImports,
  );
  row(
    'Local or blocked package sites',
    before.scope.redirectedImports,
    after.scope.redirectedImports,
  );
  row('Ambiguous native sites', before.scope.ambiguous, after.scope.ambiguous);
  if (before.tokens && after.tokens) {
    row(
      'Token usage',
      percent(before.tokens.totals.tokenUsage),
      percent(after.tokens.totals.tokenUsage),
    );
    row('Hardcoded token values', before.tokens.totals.hardcoded, after.tokens.totals.hardcoded);
    row('Unresolved token references', before.tokens.totals.ghosts, after.tokens.totals.ghosts);
    row(
      'Unverified token references',
      before.tokens.totals.unverified,
      after.tokens.totals.unverified,
    );
  }
  lines.push(
    '',
    `Observed component findings: ${changes.findings.added.length} added · ${changes.findings.removed.length} no longer matched · ${changes.findings.relocated} matched at different coordinates`,
  );
  if (changes.tokens)
    lines.push(
      `Observed token findings: ${changes.tokens.added.length} added · ${changes.tokens.removed.length} no longer matched · ${changes.tokens.relocated} matched at different coordinates`,
    );
  lines.push(
    `Counted JSX locations: ${changes.sites.added.length} added · ${changes.sites.removed.length} no longer counted at those coordinates`,
    `Eligible source files: ${changes.files.source.added.length} added · ${changes.files.source.removed.length} removed from scope`,
    `Discovered stylesheets: ${changes.files.discoveredStylesheets.added.length} added · ${changes.files.discoveredStylesheets.removed.length} removed from scope`,
  );
  const introduced = [
    ...changes.findings.added.map((f) => ({
      ...f,
      label:
        f.kind === 'raw'
          ? 'Native alternative for ' + f.component
          : (f.severity === 'low' ? 'Class-only note on ' : 'Style override on ') + f.component,
    })),
    ...(changes.tokens?.added ?? []).map((f) => ({
      ...f,
      label: 'Token ' + f.kind + ' · ' + f.property,
    })),
  ];
  if (introduced.length && limit) {
    lines.push('', 'Newly observed findings to review:');
    for (const row of introduced.slice(0, limit))
      lines.push('  ' + row.file + ':' + row.line + ':' + row.column + '  ' + row.label);
    if (introduced.length > limit)
      lines.push('  ' + (introduced.length - limit) + ' more. Use --json for all comparison rows.');
  }
  if (changes.parsedSourceChanged) lines.push('', 'Parsed JavaScript/TypeScript text changed.');
  lines.push(
    '',
    'Check the source, imports and behavior. Equal scores, moved locations or disappearing findings cannot establish a successful migration or rule compliance. Keep this output private.',
  );
  return lines.join('\n');
}
