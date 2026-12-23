import { lstatSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { parseJsonInput } from './json-input.js';
import { anyReportSchema, type Coverage, type Finding, type TokenFinding } from './report.js';
import { emptyCounts, score, type Counts } from './score.js';
import type { Scope } from './scope.js';
import type { scanWithScope } from '../scan.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.int().nonnegative();
const filePath = z
  .string()
  .min(1)
  .refine((file) => file.split('/').every((part) => part && part !== '.' && part !== '..'));
const coordinate = { file: filePath, line: z.int().positive(), column: z.int().positive() };
const site = z.strictObject({
  ...coordinate,
  kind: z.enum(['ds', 'raw']),
  component: z.string(),
  findingNumber: z.int().positive().nullable(),
});
const sourceSelection = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('working-tree') }),
  z.strictObject({
    kind: z.literal('git-index'),
    tree: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  }),
]);
export type SourceSelection = z.infer<typeof sourceSelection>;
const baselineSchema = z.strictObject({
  format: z.literal('dsconsume-baseline-1'),
  selection: sourceSelection,
  report: anyReportSchema,
  scope: z.strictObject({
    jsxSites: count,
    nativeSites: count,
    outsideComponents: count,
    outsideSystemImports: count,
    redirectedImports: count,
    ambiguous: count,
  }),
  inventory: z.strictObject({ parsedSourceSha256: hash, sites: z.array(site) }),
  discovery: z.strictObject({
    ignoreSha256: hash.nullable(),
    sourceFiles: z.array(filePath),
    discoveredStylesheets: z.array(filePath),
  }),
});
export type Baseline = z.infer<typeof baselineSchema>;
type Site = z.infer<typeof site>;
type Location = Pick<Site, 'file' | 'line' | 'column'>;

function scopeCounts(scope: Scope) {
  return {
    jsxSites: scope.jsxSites,
    nativeSites: scope.nativeSites,
    outsideComponents: scope.outsideComponents,
    outsideSystemImports: scope.outsideSystemImports,
    redirectedImports: scope.redirectedImports ?? 0,
    ambiguous: scope.ambiguous,
  };
}

export function captureBaseline(
  scan: ReturnType<typeof scanWithScope>,
  selection: SourceSelection,
): Baseline {
  if (!scan.inventory || !scan.discovery)
    throw new Error('Comparison requires a counted-site inventory.');
  return validateBaseline(
    baselineSchema.parse({
      format: 'dsconsume-baseline-1',
      selection,
      report: scan.report,
      scope: scopeCounts(scan.scope),
      inventory: scan.inventory,
      discovery: scan.discovery,
    }),
  );
}

function invalid(message: string): never {
  throw new Error('Invalid baseline data: ' + message);
}

function locationKey(row: Location) {
  return JSON.stringify([row.file, row.line, row.column]);
}

function validateCoverage(coverage: Coverage, files: string[], exact: boolean) {
  const eligible = new Set(files);
  const failures = new Set(coverage.failures.map((failure) => failure.file));
  if (
    eligible.size !== files.length ||
    (exact ? files.length !== coverage.eligibleFiles : files.length < coverage.eligibleFiles) ||
    failures.size !== coverage.failures.length ||
    [...failures].some((file) => !eligible.has(file)) ||
    coverage.parsedFiles + failures.size !== coverage.eligibleFiles ||
    coverage.parseRate.value !==
      (coverage.eligibleFiles ? coverage.parsedFiles / coverage.eligibleFiles : null)
  )
    invalid('file eligibility and parse coverage do not reconcile.');
  return new Set(files.filter((file) => !failures.has(file)));
}

function validateBaseline(baseline: Baseline) {
  const { report, scope, inventory, discovery } = baseline;
  const parsed = validateCoverage(report.coverage, discovery.sourceFiles, true);
  const sheets = validateCoverage(
    report.schemaVersion === '2.0.0'
      ? report.tokens.stylesheets
      : {
          eligibleFiles: 0,
          parsedFiles: 0,
          parseRate: { value: null, reason: 'No stylesheets' },
          failures: [],
        },
    discovery.discoveredStylesheets,
    false,
  );
  const counts = emptyCounts();
  const components = new Map(report.components.map((entry) => [entry.component, emptyCounts()]));
  const directories = new Map(report.directories.map((entry) => [entry.directory, emptyCounts()]));
  const directoryFor = (file: string) =>
    file.split('/').slice(0, -1).slice(0, report.directoryDepth).join('/') || '.';
  const expectedDirectories = new Set([...parsed].map(directoryFor));
  if (
    expectedDirectories.size !== directories.size ||
    [...expectedDirectories].some((name) => !directories.has(name))
  )
    invalid('parsed files and directories do not reconcile.');
  if (
    components.size !== report.components.length ||
    directories.size !== report.directories.length
  )
    invalid('duplicate component or directory count.');
  const locations = new Set<string>();
  const findings = new Set<number>();
  function add(target: Counts, row: Site, finding?: Finding) {
    if (row.kind === 'raw') target.rawEquivalents++;
    else {
      target.dsInstances++;
      if (finding?.kind === 'override') {
        if (finding.severity === 'low') target.lowOnlyOverrides++;
        else target.meaningfulOverrides++;
      }
    }
  }
  for (const row of inventory.sites) {
    const key = locationKey(row);
    const component = components.get(row.component);
    const directory = directories.get(directoryFor(row.file));
    if (!parsed.has(row.file) || locations.has(key) || !component || !directory)
      invalid('counted site is duplicated or outside its parsed file, component or directory.');
    locations.add(key);
    const number = row.findingNumber;
    const finding = number === null ? undefined : report.findings[number - 1];
    if (number !== null) {
      if (
        !finding ||
        findings.has(number) ||
        locationKey(finding) !== key ||
        finding.component !== row.component ||
        (finding.kind === 'raw') !== (row.kind === 'raw')
      )
        invalid('counted site does not match its finding.');
      findings.add(number);
    } else if (row.kind === 'raw') invalid('native site has no finding.');
    add(counts, row, finding);
    add(component, row, finding);
    add(directory, row, finding);
  }
  function same(expected: Counts, actual: ReturnType<typeof score>) {
    const metrics = score(expected);
    return (Object.keys(metrics) as (keyof typeof metrics)[]).every(
      (key) => JSON.stringify(metrics[key]) === JSON.stringify(actual[key]),
    );
  }
  if (
    findings.size !== report.findings.length ||
    !same(counts, report.totals) ||
    report.components.some((entry) => !same(components.get(entry.component)!, entry)) ||
    report.directories.some((entry) => !same(directories.get(entry.directory)!, entry)) ||
    scope.jsxSites !== report.totals.dsInstances + scope.nativeSites + scope.outsideComponents ||
    report.totals.rawEquivalents > scope.nativeSites
  )
    invalid('counted sites, findings and totals do not reconcile.');
  if (report.schemaVersion === '2.0.0') {
    const { tokens } = report;
    const observed = tokens.findings;
    const totals = tokens.totals;
    const denominator = totals.tokenized + totals.hardcoded;
    const expectedUsage = tokens.catalog && denominator ? totals.tokenized / denominator : null;
    const countKind = (kind: TokenFinding['kind']) =>
      observed.filter((f) => f.kind === kind).length;
    if (
      [...observed, ...tokens.references].some((f) => !parsed.has(f.file) && !sheets.has(f.file)) ||
      totals.exact !== countKind('exact') ||
      totals.near !== countKind('near') ||
      totals.unmatched !== countKind('unmatched') ||
      totals.ghosts !== countKind('ghost') ||
      totals.primitives !== countKind('primitive') ||
      totals.tokenUsage.value !== expectedUsage ||
      totals.tokenized !== tokens.references.filter((r) => r.verified).length ||
      totals.unverified !== tokens.references.filter((r) => !r.verified).length ||
      totals.hardcoded !== totals.exact + totals.near + totals.unmatched
    )
      invalid('token findings, references and totals do not reconcile.');
  }
  return baseline;
}

export function readBaseline(path: string) {
  if (!lstatSync(path).isFile()) throw new Error('Use an ordinary baseline file.');
  const value = parseJsonInput(readFileSync(path, 'utf8'), 'baseline');
  const parsed = baselineSchema.safeParse(value);
  if (!parsed.success)
    throw new Error('Invalid baseline file. Capture one with dsconsume baseline.');
  return validateBaseline(parsed.data);
}

export function incomplete(baseline: Baseline): string[] {
  const { report } = baseline;
  const sheets = report.schemaVersion === '2.0.0' ? report.tokens.stylesheets : undefined;
  const reasons: string[] = [];
  if (report.coverage.parsedFiles !== report.coverage.eligibleFiles)
    reasons.push('some eligible source files failed to parse');
  if (sheets && sheets.parsedFiles !== sheets.eligibleFiles)
    reasons.push('some eligible stylesheets failed to parse');
  if (!report.coverage.eligibleFiles && (!sheets?.eligibleFiles || report.components.length))
    reasons.push('no eligible source files for the configured measurement');
  return reasons;
}

function summary(baseline: Baseline) {
  const { report, scope } = baseline;
  return {
    scannerVersion: report.scannerVersion,
    schemaVersion: report.schemaVersion,
    scoringVersion: report.scoringVersion,
    manifest: report.manifest,
    directoryDepth: report.directoryDepth,
    ignoreSha256: baseline.discovery.ignoreSha256,
    parsedSourceSha256: baseline.inventory.parsedSourceSha256,
    coverage: report.coverage,
    totals: report.totals,
    scope,
    components: report.components,
    directories: report.directories,
    ...(report.schemaVersion === '2.0.0'
      ? {
          tokens: {
            catalog: report.tokens.catalog,
            totals: report.tokens.totals,
            stylesheets: report.tokens.stylesheets,
          },
        }
      : {}),
  };
}

// Subtract multisets, retaining occurrences rather than collapsing duplicate
// evidence. First match exact locations, then the remaining same-file evidence.
function subtract<T>(left: T[], right: T[], key: (item: T) => string): T[] {
  const available = new Map<string, number>();
  for (const item of right) {
    const k = key(item);
    available.set(k, (available.get(k) ?? 0) + 1);
  }
  return left.filter((item) => {
    const k = key(item);
    const remaining = available.get(k) ?? 0;
    if (!remaining) return true;
    available.set(k, remaining - 1);
    return false;
  });
}

function evidenceChanges<T extends Location, U>(
  before: T[],
  after: T[],
  signature: (row: T) => string,
  display: (row: T) => U,
) {
  const exact = (row: T) => JSON.stringify([signature(row), locationKey(row)]);
  const earlier = subtract(before, after, exact);
  const later = subtract(after, before, exact);
  const removed = subtract(earlier, later, signature);
  const added = subtract(later, earlier, signature);
  return {
    added: added.map(display),
    removed: removed.map(display),
    relocated: earlier.length - removed.length,
  };
}

function findingSignature(row: Finding) {
  return JSON.stringify([
    row.file,
    row.kind,
    row.component,
    row.tag,
    row.snippet,
    ...(row.kind === 'override' ? [row.severity, row.overrides] : []),
  ]);
}
function position({ file, line, column }: Location) {
  return { file, line, column };
}
function findingDisplay(row: Finding) {
  return {
    ...position(row),
    kind: row.kind,
    component: row.component,
    tag: row.tag,
    ...(row.kind === 'override' ? { severity: row.severity, overrides: row.overrides } : {}),
  };
}
function tokenSignature(row: TokenFinding) {
  return JSON.stringify([
    row.file,
    row.kind,
    row.context,
    row.property,
    row.value,
    row.category,
    row.token,
    row.tokenValue,
    row.alternatives,
    row.deltaE,
    row.snippet,
  ]);
}
function tokenDisplay(row: TokenFinding) {
  return {
    ...position(row),
    kind: row.kind,
    property: row.property,
    context: row.context,
    value: row.value,
  };
}
function fileChanges(before: string[], after: string[]) {
  const earlier = new Set(before),
    later = new Set(after);
  return {
    added: after.filter((file) => !earlier.has(file)),
    removed: before.filter((file) => !later.has(file)),
  };
}
function siteDisplay(row: Site) {
  return { ...position(row), kind: row.kind, component: row.component };
}
function changeCounts(baseline: Baseline, current: Baseline) {
  const earlier = baseline.inventory.sites,
    later = current.inventory.sites;
  const key = (row: Site) => JSON.stringify(siteDisplay(row));
  const before = baseline.report,
    after = current.report;
  return {
    parsedSourceChanged:
      baseline.inventory.parsedSourceSha256 !== current.inventory.parsedSourceSha256,
    files: {
      source: fileChanges(baseline.discovery.sourceFiles, current.discovery.sourceFiles),
      discoveredStylesheets: fileChanges(
        baseline.discovery.discoveredStylesheets,
        current.discovery.discoveredStylesheets,
      ),
    },
    findings: evidenceChanges(before.findings, after.findings, findingSignature, findingDisplay),
    sites: {
      added: subtract(later, earlier, key).map(siteDisplay),
      removed: subtract(earlier, later, key).map(siteDisplay),
    },
    tokens:
      before.schemaVersion === '2.0.0' && after.schemaVersion === '2.0.0'
        ? evidenceChanges(
            before.tokens.findings,
            after.tokens.findings,
            tokenSignature,
            tokenDisplay,
          )
        : null,
  };
}

export function compareBaseline(baseline: Baseline, current: Baseline) {
  const before = baseline.report,
    after = current.report;
  const differences: string[] = [];
  if (before.scannerVersion !== after.scannerVersion)
    differences.push('Scanner versions differ. Capture the approved revision with this version.');
  if (
    before.schemaVersion !== after.schemaVersion ||
    before.scoringVersion !== after.scoringVersion
  )
    differences.push('Report or scoring versions differ.');
  if (before.manifest.sha256 !== after.manifest.sha256)
    differences.push('Component mapping or manifest options differ.');
  if (before.directoryDepth !== after.directoryDepth)
    differences.push('Directory grouping depth differs.');
  if (baseline.discovery.ignoreSha256 !== current.discovery.ignoreSha256)
    differences.push(
      '.dsconsumeignore differs. Review the scope and capture an intentional new baseline.',
    );
  if (
    before.schemaVersion === '2.0.0' &&
    after.schemaVersion === '2.0.0' &&
    before.tokens.catalog?.sha256 !== after.tokens.catalog?.sha256
  )
    differences.push('Token catalog differs.');
  const incompleteReasons = [
    ...incomplete(baseline).map((reason) => 'Baseline: ' + reason + '.'),
    ...incomplete(current).map((reason) => 'Current scan: ' + reason + '.'),
  ];
  const status = differences.length
    ? 'incompatible'
    : incompleteReasons.length
      ? 'incomplete'
      : 'compared';
  return {
    format: 'dsconsume-comparison-1' as const,
    status,
    selection: { baseline: baseline.selection, current: current.selection },
    reasons: [...differences, ...incompleteReasons],
    before: summary(baseline),
    after: summary(current),
    changes: status === 'compared' ? changeCounts(baseline, current) : null,
  };
}
