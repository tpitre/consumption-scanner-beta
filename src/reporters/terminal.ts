import type { Scope } from '../core/scope.js';
import type { Finding, Rate, Report, Summary, TokenFinding } from '../core/report.js';

export function percent(rate: Rate, kind?: 'parse'): string {
  if (rate.value === null) return 'Not computed (' + rate.reason + ')';
  if (rate.value === 0 || rate.value === 1) return rate.value * 100 + '%';
  const percentage = (rate.value * 100).toFixed(2);
  // Rounding must not put parse coverage on the wrong side of the review floor.
  if (kind === 'parse' && percentage === '95.00' && rate.value !== 0.95)
    return rate.value < 0.95 ? '<95%' : '>95%';
  if (percentage === '100.00') return '>99.99%';
  if (percentage === '0.00') return '<0.01%';
  return percentage + '%';
}

function table(rows: string[][]): string[] {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((row) => row[i]!.length)));
  return rows.map((row) =>
    row
      .map((cell, i) => (i === 0 ? cell.padEnd(widths[i]!) : cell.padStart(widths[i]!)))
      .join('  '),
  );
}
function row(name: string, counts: Summary): string[] {
  return [
    name,
    String(counts.dsInstances),
    String(counts.rawEquivalents),
    String(counts.meaningfulOverrides),
    percent(counts.adoption),
    percent(counts.overrideRate),
  ];
}
export function priority(finding: Finding | TokenFinding) {
  if ('property' in finding)
    return { exact: -1, near: 1.5, unmatched: 2.5, ghost: 0.5, primitive: 2.7 }[finding.kind];
  return finding.kind === 'raw' ? 1 : { high: 0, medium: 2, low: 3 }[finding.severity];
}

function findingLabel(f: Finding | TokenFinding) {
  if ('property' in f) return f.kind + ' · ' + f.property + ' · ' + f.value;
  if (f.kind === 'raw') return 'raw → ' + f.component;
  const mixed = f.overrides.some((o) => o.severity !== f.severity);
  const props = f.overrides.map((o) => (mixed ? o.prop + ' (' + o.severity + ')' : o.prop));
  return f.severity + ' · ' + f.component + ' · ' + props.join(', ');
}

export function renderTerminal(report: Report, limit: number, scope?: Scope): string {
  const { totals, coverage, findings } = report;
  const lines = [
    'Design system consumption  ·  ' +
      report.manifest.packages.join(', ') +
      '  ·  manifest ' +
      report.manifest.version,
    'Parsed ' +
      coverage.parsedFiles +
      '/' +
      coverage.eligibleFiles +
      ' files  ·  ' +
      percent(coverage.parseRate, 'parse'),
    '',
    'Mapped adoption     ' +
      percent(totals.adoption) +
      '  (' +
      totals.dsInstances +
      ' DS, ' +
      totals.rawEquivalents +
      ' raw)',
    'Override-free usage ' +
      percent(totals.overrideRate) +
      '  (' +
      totals.meaningfulOverrides +
      (totals.meaningfulOverrides === 1 ? ' meaningful override, ' : ' meaningful overrides, ') +
      totals.lowOnlyOverrides +
      ' low only)',
  ];
  if (scope) {
    if (scope.overrideLimit) lines.push('  ' + scope.overrideLimit);
    if (scope.overrideBasis)
      lines.push(
        '  ' + scope.overrideBasis,
        '  Check className, spreads and unlisted props for other styling.',
      );
    lines.push('', ...scope.messages.map((message) => '  ' + message));
    if (report.components.length)
      lines.push(
        '  One JSX site can serve many callers. A higher score or a missing finding cannot prove a migration. Trace the original control in source. With native equivalents remaining, consolidating mapped sites into a shared component can lower adoption.',
        '  Mapped JSX in alternative wrapper branches counts separately. A caller can switch branches or forward styling while both rates stay unchanged.',
      );
    if (report.components.length && report.manifest.packages.length > 1)
      lines.push(
        '  Mapped adoption combines the listed packages. For a library-to-library migration, compare package-specific counts and trace wrapper callers.',
      );
    if (totals.rawEquivalents)
      lines.push(
        '  Native JSX may already use design system CSS. Review related tags together, including table rows and cells, before proposing React component replacements.',
      );
    if (report.components.length && scope.outsideSystemImports && totals.adoption.value !== null)
      lines.push(
        '  Switching a caller to an unmapped export can leave adoption unchanged. Compare direct uses with inspect -m.',
      );
    lines.push('');
  }
  const tokens = report.schemaVersion === '2.0.0' ? report.tokens : undefined;
  if (tokens) {
    const t = tokens.totals;
    lines.push(
      'Token usage         ' +
        percent(t.tokenUsage) +
        '  (' +
        t.tokenized +
        ' verified, ' +
        t.hardcoded +
        ' hardcoded)',
      '  ' + t.exact + ' exact matches · ' + t.near + ' near · ' + t.unmatched + ' unmatched',
      '  ' +
        t.ghosts +
        ' unresolved catalog · ' +
        t.primitives +
        ' primitive · ' +
        t.unverified +
        ' unverified',
    );
    if (t.tokenUsage.value !== null)
      lines.push(
        '  Verified means the name matched the catalog. Check the provider, selector and theme. A literal can leave the denominator and raise usage without a new verified reference. A token rename can leave usage unchanged. Compare source locations, unresolved counts and effective values in each theme.',
      );
    if (t.ghosts)
      lines.push(
        '  Unresolved catalog references may be local variables, incomplete aliases or unknown names. Check the effective theme and source before replacing them.',
      );
    if (t.tokenUsage.value === 0)
      lines.push(
        '  No detected reference matched this catalog. Check catalog coverage and utility mappings before interpreting 0%.',
      );
    const css = tokens.stylesheets;
    if (css.eligibleFiles)
      lines.push(
        'Stylesheets parsed  ' +
          css.parsedFiles +
          '/' +
          css.eligibleFiles +
          '  ·  ' +
          percent(css.parseRate, 'parse'),
      );
    for (const issue of css.failures.slice(0, 5))
      lines.push('  ' + issue.file + ':' + issue.line + ':' + issue.column + '  ' + issue.message);
    if (tokens.categories.length) {
      const empty = tokens.categories.find((c) => c.tokenUsage.value === null);
      lines.push(
        '',
        ...table([
          ['Category', 'Verified', 'Hardcoded', 'Exact', 'Unresolved', 'Unverified', 'Usage'],
          ...tokens.categories.map((c) => [
            c.category,
            String(c.tokenized),
            String(c.hardcoded),
            String(c.exact),
            String(c.ghosts),
            String(c.unverified),
            c.tokenUsage.value === null ? '—' : percent(c.tokenUsage),
          ]),
        ]),
      );
      if (empty) lines.push('—  ' + percent(empty.tokenUsage));
    }
  }
  if (coverage.failures.length) {
    lines.push('', 'Partial scan. Excluded ' + coverage.failures.length + ' files with errors.');
    for (const failure of coverage.failures.slice(0, 5)) {
      lines.push(
        '  ' + failure.file + ':' + failure.line + ':' + failure.column + '  ' + failure.message,
      );
    }
  }
  const headings = ['DS', 'Raw', 'Overridden', 'Adoption', 'Override-free'];
  const used = report.components.filter((c) => c.dsInstances + c.rawEquivalents > 0);
  if (used.length) {
    used.sort(
      (a, b) =>
        b.rawEquivalents - a.rawEquivalents ||
        b.meaningfulOverrides - a.meaningfulOverrides ||
        b.dsInstances - a.dsInstances,
    );
    lines.push('', ...table([['Component', ...headings], ...used.map((c) => row(c.component, c))]));
  }
  const groups = report.directories.filter((c) => c.dsInstances + c.rawEquivalents > 0);
  if (groups.length) {
    const tokenRates = new Map(tokens?.directories.map((c) => [c.directory, c.tokenUsage]));
    if (tokens)
      lines.push(
        '',
        ...table([
          ['Directory', ...headings, 'Tokens'],
          ...groups.map((c) => {
            const value = tokenRates.get(c.directory);
            return [...row(c.directory, c), value?.value != null ? percent(value) : '—'];
          }),
        ]),
      );
    else
      lines.push(
        '',
        ...table([['Directory', ...headings], ...groups.map((c) => row(c.directory, c))]),
      );
    if (tokens && groups.some((c) => tokenRates.get(c.directory)?.value == null))
      lines.push(
        '—  ' +
          (tokens.catalog
            ? 'No scorable style values in this directory'
            : 'No token catalog supplied'),
      );
  }
  const additional = tokens?.directories.filter(
    (d) => !groups.some((g) => g.directory === d.directory),
  );
  if (additional?.length)
    lines.push(
      '',
      ...table([
        ['Style directory', 'Verified', 'Hardcoded', 'Usage'],
        ...additional.map((d) => [
          d.directory,
          String(d.tokenized),
          String(d.hardcoded),
          percent(d.tokenUsage),
        ]),
      ]),
    );
  if (scope?.repeated.length && limit > 0) {
    lines.push('', 'Repeated style declarations · review together, scores unchanged');
    for (const group of scope.repeated.slice(0, Math.min(3, limit))) {
      const first = group.members[0]!;
      lines.push(
        '  ' +
          group.component +
          ' · ' +
          group.property +
          ' = ' +
          group.value +
          ' · ' +
          group.members.length +
          ' sites in ' +
          group.files +
          ' files · ' +
          findings[first.index]!.file +
          ':' +
          first.line,
      );
    }
  }
  const combined = [...findings, ...(tokens?.findings ?? [])];
  lines.push(
    '',
    combined.length +
      (combined.length === 1 ? ' finding' : ' findings') +
      (limit < combined.length ? '  ·  showing ' + limit : ''),
  );
  if (totals.lowOnlyOverrides)
    lines.push(
      '  ' +
        totals.lowOnlyOverrides +
        (totals.lowOnlyOverrides === 1 ? ' class-only note.' : ' class-only notes.') +
        ' Check CSS for styling changes. Class names alone do not lower the score.',
    );
  const shown = combined.sort((a, b) => priority(a) - priority(b)).slice(0, limit);
  if (shown.some((f) => f.kind === 'override' && f.severity === 'medium'))
    lines.push(
      '  Medium overrides can be intentional. Keep the existing styles unless the replacement looks and works the same across sizes and states.',
    );
  const skipPackageHint = new Set(scope?.skipPackageHint?.map((i) => findings[i]));
  for (const f of shown) {
    const label = findingLabel(f);
    lines.push(
      '',
      f.file + ':' + f.line + ':' + f.column + '  ' + label,
      '  ' + f.snippet,
      '  ' + f.suggestion,
    );
    if (f.kind === 'raw' && scope && !skipPackageHint.has(f)) {
      const packages = report.manifest.packages;
      const target =
        packages.length === 1
          ? packages[0]
          : scope.replacementPackages?.find((m) => m.component === f.component)?.package;
      const advice = target
        ? 'Check the mapped export from ' + target
        : 'Verify the mapped export in ' + packages.join(' or ');
      lines.push('  ' + advice + '. Use an alias if the name is taken.');
    }
  }
  return lines.join('\n');
}
