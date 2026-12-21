import type ts from 'typescript';
import { importHint, importOwner, importSource } from '../adapters/react/imports.js';
import type { localModules } from '../adapters/react/resolve.js';
import type { AliasLookup } from '../adapters/react/npm-alias.js';
import type { Manifest } from './manifest.js';
import type { Report } from './report.js';
import type { Declaration } from '../adapters/react/style-evidence.js';

type RepeatedStyle = {
  component: string;
  property: string;
  value: string;
  files: number;
  members: { index: number; line: number; prop: string }[];
};

/** Group existing findings for review. A shared declaration used several
 * times in one file is insufficient evidence of a cross-file pattern. */
export function styleGroups() {
  const groups = new Map<string, RepeatedStyle & { sources: Set<string> }>();
  return {
    add(component: string, file: string, index: number, declarations: Declaration[]) {
      for (const { property, value, prop, line } of declarations) {
        const key = JSON.stringify([component, property, value]);
        let group = groups.get(key);
        if (!group) {
          group = { component, property, value, files: 0, members: [], sources: new Set() };
          groups.set(key, group);
        }
        if (group.members.at(-1)?.index === index) continue;
        group.sources.add(file);
        group.members.push({ index, line, prop });
      }
    },
    repeated(): RepeatedStyle[] {
      return [...groups.values()]
        .filter((g) => g.sources.size > 1)
        .map(({ sources, ...group }) => ({ ...group, files: sources.size }))
        .sort((a, b) => b.files - a.files || b.members.length - a.members.length);
    },
  };
}

export type Scope = {
  overrideLimit?: string;
  overrideBasis?: string;
  // Finding indices, since identical components can have different package owners.
  skipPackageHint?: number[];
  replacementPackages?: { component: string; package: string }[];
  repeated: RepeatedStyle[];
  jsxSites: number;
  nativeSites: number;
  ambiguous: number;
  outsideComponents: number;
  outsideSystemImports: number;
  redirectedImports?: number;
  withoutNativeReplacement?: number;
  otherExports: { module: string; name: string; count: number; file: string; line: number }[];
  suspect: { file: string; count: number }[];
  examples: { file: string; line: number; tag: string; reason: string }[];
  messages: string[];
};

export function createScope(): Scope {
  return {
    repeated: [],
    jsxSites: 0,
    nativeSites: 0,
    ambiguous: 0,
    outsideComponents: 0,
    outsideSystemImports: 0,
    otherExports: [],
    suspect: [],
    examples: [],
    messages: [],
  };
}

/** Inventory unscored sites separately. A tag outside the denominator is not drift. */
export function scopeObserver(
  scope: Scope,
  manifest: Manifest,
  checker: ts.TypeChecker,
  file: string,
  external: AliasLookup,
  local: ReturnType<typeof localModules>,
) {
  return (tag: ts.JsxTagNameExpression, native: boolean, counted: boolean, ambiguous: boolean) => {
    scope.jsxSites++;
    if (native) scope.nativeSites++;
    const source = native ? undefined : importSource(tag, checker);
    if (source && manifest.components.length)
      external.observeWrittenUse(tag.getSourceFile().fileName, source.module);
    if (counted) return;
    let reason: string;
    if (native) {
      if (!ambiguous) return;
      scope.ambiguous++;
      reason = 'Dynamic or competing native mappings';
    } else {
      scope.outsideComponents++;
      if (!source) return;
      const { name } = source;
      const from = tag.getSourceFile().fileName;
      const lookup = () => local(from, source.module);
      const module = importOwner(source.module, () => external(from, source.module), lookup);
      if (module === null) return;
      const hint = importHint(module, name, manifest, lookup);
      if (hint === 'redirect') {
        scope.redirectedImports = (scope.redirectedImports ?? 0) + 1;
        reason = 'Local or blocked package path ' + source.module;
      } else if (hint === 'listed') {
        scope.outsideSystemImports++;
        reason = 'Uncounted import from ' + module;
      } else {
        if (hint === 'same-name' && name) {
          const row = scope.otherExports.find((e) => e.module === module && e.name === name);
          if (row) row.count++;
          else
            scope.otherExports.push({
              name,
              module,
              count: 1,
              file,
              line: tag.getSourceFile().getLineAndCharacterOfPosition(tag.getStart()).line + 1,
            });
        }
        return;
      }
    }
    if (
      scope.examples.length < 8 &&
      !scope.examples.some((e) => e.tag === tag.getText() && e.reason === reason)
    ) {
      const line = tag.getSourceFile().getLineAndCharacterOfPosition(tag.getStart()).line + 1;
      scope.examples.push({ tag: tag.getText(), file, line, reason });
    }
  };
}

// Never show a partial list as the entire policy, or infer it from the findings.
function overrideBasis(props: string[]) {
  if (props.length > 5 || props.join(', ').length > 50)
    return 'Only explicit props listed in overrideProps can lower this score.';
  if (props.length === 1) return 'Only an explicit ' + props[0] + ' prop can lower this score.';
  return (
    'Only explicit ' +
    props.slice(0, -1).join(', ') +
    ' or ' +
    props.at(-1) +
    ' props can lower this score.'
  );
}

export function describeScope(scope: Scope, report: Report, manifest: Manifest) {
  const { totals, coverage } = report;
  // Only restricted mappings in a multi-package report need extra display data.
  if (manifest.packages.length > 1 && totals.rawEquivalents) {
    const raw = new Set(report.components.filter((c) => c.rawEquivalents).map((c) => c.component));
    const mappings = manifest.components.flatMap((c) =>
      c.package && raw.has(c.name) ? [{ component: c.name, package: c.package }] : [],
    );
    if (mappings.length) scope.replacementPackages = mappings;
  }
  const messages = scope.messages;
  const count = totals.dsInstances + totals.rawEquivalents;
  if (coverage.eligibleFiles === 0 && manifest.components.length)
    messages.push('No product files found. Check the scan root, package name and ignore rules.');
  else if ((coverage.parseRate.value ?? 1) < 0.95)
    messages.push('Below 95% parse coverage. Resolve file errors before using these scores.');
  if (!manifest.components.length) {
    messages.push('Token-only scan. Component usage was not assessed.');
    return;
  }
  // Only className can produce a note without affecting the override-free rate.
  if (totals.dsInstances) {
    const scored = manifest.overrideProps.filter((prop) => prop !== 'className');
    if (scored.length) scope.overrideBasis = overrideBasis(scored);
    else
      scope.overrideLimit =
        (manifest.overrideProps.length
          ? 'Only className is checked.'
          : 'No override props are checked.') + ' With these settings, this score is always 100%.';
  }
  messages.push(
    count +
      ' of ' +
      scope.jsxSites +
      ' JSX sites in scope. ' +
      scope.outsideComponents +
      (scope.outsideComponents === 1
        ? ' other component site and '
        : ' other component sites and ') +
      (scope.nativeSites - totals.rawEquivalents) +
      (scope.nativeSites - totals.rawEquivalents === 1
        ? ' native site excluded.'
        : ' native sites excluded.'),
  );
  if (coverage.eligibleFiles && !totals.dsInstances)
    messages.push(
      'No listed DS component resolved. Verify import paths and the manifest before interpreting adoption.',
    );
  if (scope.outsideSystemImports)
    messages.push(
      scope.outsideSystemImports +
        (scope.outsideSystemImports === 1
          ? ' uncounted JSX site imports'
          : ' uncounted JSX sites import') +
        ' directly from a listed package or subpath. Review the manifest.',
    );
  if (scope.redirectedImports)
    messages.push(
      scope.redirectedImports +
        (scope.redirectedImports === 1 ? ' uncounted JSX site has' : ' uncounted JSX sites have') +
        ' a local or blocked package path. Run inspect -m and check redirects and exclusions.',
    );
  if (scope.otherExports.length) {
    scope.otherExports.sort((a, b) => b.count - a.count);
    const top = scope.otherExports
      .slice(0, 4)
      .map((e) => e.count + ' × ' + e.name + ' from ' + e.module)
      .join(', ');
    messages.push(
      'Same export names outside the manifest include ' +
        top +
        '. Check local import aliases and other libraries.',
    );
  }
  if (scope.suspect.length)
    messages.push(
      'Check whether these counted paths ship before using the score. Review .dsconsumeignore for ' +
        scope.suspect
          .slice(0, 3)
          .map((e) => e.file + ' (' + e.count + ')')
          .join(', ') +
        '.',
    );
  if (scope.ambiguous)
    messages.push(
      'Skipped ' +
        scope.ambiguous +
        ' ambiguous or dynamic native ' +
        (scope.ambiguous === 1 ? 'match.' : 'matches.'),
    );
  if (count && !totals.rawEquivalents)
    messages.push(
      'No mapped native alternatives found. Check replacement rules and local wrappers before interpreting 100%.',
    );
  const noReplacement = new Set(
    manifest.components.filter((c) => !c.replaces.length).map((c) => c.name),
  );
  const oneSided = report.components.reduce(
    (n, c) => n + (noReplacement.has(c.component) ? c.dsInstances : 0),
    0,
  );
  if (oneSided) {
    scope.withoutNativeReplacement = oneSided;
    messages.push(
      oneSided +
        (oneSided === 1 ? ' counted DS site has' : ' counted DS sites have') +
        ' no native replacement rule.',
    );
  }
  if (count > 0 && count < 10)
    messages.push(
      'Fewer than 10 eligible sites. Inspect individual uses before comparing percentages.',
    );
}
