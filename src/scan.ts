import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import {
  asChildExample,
  asChildSummary,
  detect,
  spreadExample,
  spreadSummary,
  type ButtonStateAttribute,
  type Observation,
} from './adapters/react/detect.js';
import { compoundReferenceExamples } from './adapters/react/compound.js';
import { parseSources } from './adapters/react/sources.js';
import { createResolver, localModules, type CompoundRefusal } from './adapters/react/resolve.js';
import { styledWrappers, styledSummary, styledExamples } from './adapters/react/styled-wrappers.js';
import {
  aliasOnlySummary,
  aliasVersionSummary,
  npmAliases,
  rootMetadataAdvice,
} from './adapters/react/npm-alias.js';
import { manifestSchema, type Manifest } from './core/manifest.js';
import { type Finding, type Report, reportSchema, reportV2Schema } from './core/report.js';
import { createScope, describeScope, scopeObserver, styleGroups } from './core/scope.js';
import { scanTokens } from './tokens/scan.js';
import { emptyCounts, score, type Counts } from './core/score.js';
import { valueChecker } from './adapters/react/parameter-scope.js';

export const { version: scannerVersion } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

const buttonStateDetails: Record<ButtonStateAttribute, string> = {
  'aria-current': 'current-item state and styling',
  'aria-pressed': 'toggle state and feedback',
  'aria-expanded': 'expanded state and disclosed content',
  'aria-haspopup': 'popup type and focus return',
  'aria-controls': 'controlled-element relationship',
  'aria-selected': 'selection state and feedback',
  'aria-checked': 'checked state and feedback',
};

function nativeAdvice(site: Observation, target: string) {
  const { tag, role, buttonStates } = site;
  const stateAdvice = buttonStates?.length
    ? 'Check the effective ' +
      buttonStates.join(', ') +
      (buttonStates.length === 1 ? ' value. ' : ' values. ') +
      'Preserve ' +
      buttonStates.map((attribute) => buttonStateDetails[attribute]).join(', ') +
      ' where applicable. '
    : '';
  if (tag === 'option' || tag === 'select' || tag === 'dialog') {
    const roleCheck = site.uncertainRole
      ? ' Check the effective role, keyboard, focus and ARIA behavior.'
      : role
        ? ' Preserve the keyboard, focus and ARIA behavior for role="' + role + '".'
        : '';
    if (tag === 'dialog')
      return (
        'Consider ' +
        target +
        ' for <dialog>. Check how it opens and closes, including any ref calls. Verify its accessible name, focus on open and close, and whether it blocks the page behind it. Test dismissal and successful completion separately.' +
        roleCheck
      );
    const advice =
      tag === 'option'
        ? 'Keep <option> elements in a native <select> or <datalist>. Check what the parent accepts before considering ' +
          target +
          '.'
        : 'Before switching to ' +
          target +
          ', check which option elements it accepts. Check the rendered label association, including a forwarded id or aria-labelledby where used, and verify its accessible name. Verify keyboard selection, change callback arguments, parent ref requirements and submitted values.';
    return advice + roleCheck;
  }
  if (site.uncertainRole)
    return (
      'Check the effective role, keyboard, focus and ARIA behavior' +
      (stateAdvice
        ? '. ' +
          stateAdvice +
          'Only consider ' +
          target +
          ' if it preserves the accessible name, state behavior and effective role.'
        : ' before considering ' + target + '.')
    );
  if (role)
    return (
      'This <' +
      tag +
      '> has role="' +
      role +
      '". Keep its keyboard, focus and ARIA behavior. ' +
      stateAdvice +
      'Only consider ' +
      target +
      ' if it supports that role' +
      (stateAdvice ? ' and preserves the accessible name and state behavior.' : '.')
    );
  if (site.buttonParent)
    return (
      'This link is inside <' +
      site.buttonParent +
      '>. Check whether the parent is interactive before considering ' +
      target +
      '. Preserve navigation with a single focus target.'
    );
  const prefix = 'Consider ' + target + ' for <' + tag + '>. ';
  switch (tag) {
    case 'a':
      return (
        prefix +
        (site.newTab
          ? 'Keep the new tab and rel behavior. Check for a built-in external link icon before retaining a custom one.'
          : 'Check routing, link destination and whether the component preserves custom styles. If the anchor has no destination or relies on a parent click handler, verify its intended role and avoid introducing a competing focus or navigation target.')
      );
    case 'ul':
    case 'ol':
      return (
        prefix +
        'Check that the rendered parent permits a list and the component preserves the correct list type and direct list-item children. Preserve keyboard and focus behavior without nesting interactive controls.'
      );
    case 'li':
      return (
        prefix +
        'Check list or option semantics, forwarded props and keyboard focus before changing the renderer. Verify the rendered parent and list-item structure without nesting interactive controls.'
      );
    case 'form':
      return (
        prefix +
        'Check the rendered form, action, method, encoding, ID or ref, submitted fields, validation and programmatic submission before switching. Check whether the component changes validation defaults.'
      );
    case 'input':
      return (
        prefix +
        'Check the rendered input type, forwarded ref, label association, controlled or default value, focus and autocomplete behavior. Verify change callback arguments, keyboard handlers, validation and submitted values.' +
        (site.numericInput
          ? ' Check string versus numeric values, blank or unparseable input, min/max and step. Verify blur behavior and whether pointer steppers and keyboard actions enforce the same bounds.'
          : '')
      );
    case 'textarea':
      return (
        prefix +
        'Check the DOM ref, text selection, keyboard handling and change event contract before switching controls.'
      );
    case 'button':
      return (
        (stateAdvice
          ? stateAdvice +
            'Only consider ' +
            target +
            ' for <button> if it preserves the accessible name and state behavior. '
          : prefix) +
        (site.styledButton
          ? 'Verify that the component forwards the style prop, especially for positioned rows. '
          : '') +
        'Check type, disabled behavior, focus and handlers before switching controls.'
      );
    case 'label':
      return (
        prefix +
        'Verify the label association by checking that htmlFor matches the id of the rendered labelable control or that the label wraps the intended control. Check its accessible name and activation, focus, label nesting and where classes are applied. Check whether the component requires a form provider or field context and a field name before replacing the label.'
      );
    default:
      return prefix + 'Preserve its semantics, handlers and any required props.';
  }
}

function findingFor(
  file: string,
  site: Observation,
  exportDescription?: string,
): Finding | undefined {
  const { line, column, tag, snippet, component, overrides } = site;
  const evidence = { file, line, column, tag, snippet, component };
  if (site.kind === 'raw')
    return {
      ...evidence,
      kind: 'raw',
      suggestion:
        (site.composedBy
          ? 'This native JSX element is a direct child of mapped <' +
            site.composedBy +
            '> with a written true asChild prop. Check the library composition contract and forwarded ref, props and handlers before proposing a separate replacement. ' +
            'Only consider a separate replacement if those checks justify it. '
          : '') +
        (site.writtenButtonForm
          ? 'Check the rendered button’s form owner against the intended form ID. ' +
            (site.writtenButtonForm === 'formAndRef'
              ? 'Verify the ref reaches the button. Test any programmatic click and check which form submits and how many times. '
              : '')
          : '') +
        (site.nativeLabelParent
          ? 'This <input> is written directly inside a native <label>. Check whether the mapped component supplies its own label. If it does, use its label API and avoid nested labels. ' +
            'Preserve the accessible name, label activation, state and change-event contract. '
          : '') +
        (site.writtenDefaultChecked
          ? 'Check the written defaultChecked prop and the effective controlled or uncontrolled state. If this control participates in a form, verify reset restores the native checked state, visible indicator and submitted value together. '
          : '') +
        nativeAdvice(site, exportDescription ?? 'the mapped ' + component + ' export'),
    };
  const control = exportDescription ? tag : component;
  if (!overrides.length) return;
  const severity = overrides.some((o) => o.severity === 'high')
    ? 'high'
    : overrides.some((o) => o.severity === 'medium')
      ? 'medium'
      : 'low';
  const high = overrides.filter((o) => o.severity === 'high').map((o) => o.prop);
  const medium = overrides.filter((o) => o.severity === 'medium').map((o) => o.prop);
  const origins = site.styleOrigins?.map((o) => o.prop + ' at line ' + o.line);
  let suggestion: string;
  if (severity === 'high') {
    const source = origins?.length ? 'Check the local ' + origins.join(' and ') + '. ' : '';
    const literals = high.length === 1 ? 'literal' : 'literals';
    suggestion =
      source +
      'Check the ' +
      control +
      ' API and theme for a supported replacement for the ' +
      literals +
      ' in ' +
      high.join(', ') +
      '. Preserve required behavior and styling when no equivalent is verified.';
    if (medium.length)
      suggestion += ' Review ' + medium.join(', ') + ' separately for a variant or layout prop.';
  } else if (severity === 'medium') {
    suggestion =
      'Check the ' +
      control +
      ' API for a variant or layout prop that can replace ' +
      medium.join(', ') +
      '.';
  } else {
    suggestion =
      'Check whether className changes ' + control + ' styling. Keep layout-only classes.';
  }
  return { ...evidence, kind: 'override', overrides, severity, suggestion };
}

function accumulate(counts: Counts, finding?: Finding) {
  if (finding?.kind === 'raw') {
    counts.rawEquivalents++;
  } else {
    counts.dsInstances++;
    if (finding?.kind === 'override') {
      if (finding.severity === 'low') counts.lowOnlyOverrides++;
      else counts.meaningfulOverrides++;
    }
  }
}

export type SiteInventory = {
  parsedSourceSha256: string;
  sites: {
    file: string;
    line: number;
    column: number;
    kind: Observation['kind'];
    component: string;
    findingNumber: number | null;
  }[];
};

export function scanWithScope(
  directory: string,
  manifest: Manifest,
  directoryDepth = 2,
  manifestDir = process.cwd(),
  collectSites = false,
) {
  const scope = createScope();
  const root = resolve(directory);
  const { sources, program, coverage, sheets, includedDirectories, files, ignoreSha256 } =
    parseSources(root, manifest);
  const checker = valueChecker(program);
  const effectiveManifest = includedDirectories.length
    ? manifestSchema.parse({ ...manifest, includeDefaultDirectories: includedDirectories })
    : manifest;
  const aliases = new Set<string>();
  const external = npmAliases(root, manifest.packages, aliases);
  const modules = localModules(root, sources, manifest, external);
  const compoundRefusals = new Map<CompoundRefusal, { count: number; examples: string[] }>();
  const compoundReferences = compoundReferenceExamples(root);
  const resolveTag = createResolver(
    root,
    sources,
    manifest,
    program,
    external,
    modules,
    (tag, component, reason, references) => {
      const entry = compoundRefusals.get(reason) ?? { count: 0, examples: [] };
      entry.count++;
      if (entry.examples.length < 3) {
        const source = tag.getSourceFile();
        const file = relative(root, source.fileName).split(sep).join('/');
        const line = source.getLineAndCharacterOfPosition(tag.parent.getStart(source)).line + 1;
        entry.examples.push(file + ':' + line + ' (' + component + ')');
      }
      compoundRefusals.set(reason, entry);
      compoundReferences.add(component, references);
    },
  );
  const totals = emptyCounts();
  const components = new Map(manifest.components.map((c) => [c.name, emptyCounts()]));
  // Labels can distinguish equal export names across packages. A label
  // alone is not a JSX binding or an API name.
  const descriptions = new Map<string, string>();
  const routes = new Map<
    string,
    {
      packages: string[];
      subpathOnly: boolean;
      mixed: boolean;
      hasDefault: boolean;
      imports: string[];
    }
  >();
  for (const entry of manifest.components) {
    const subpathOnly = entry.includePackageRoot === false;
    const paths = [...(entry.namedSubpaths ?? []), ...(entry.subpaths ?? [])];
    const packages = entry.package ? [entry.package] : manifest.packages;
    routes.set(entry.name, {
      packages: subpathOnly
        ? packages.filter((pkg) => paths.some((path) => path.startsWith(pkg + '/')))
        : packages,
      subpathOnly,
      mixed: !subpathOnly && paths.length > 0,
      hasDefault: !!entry.subpaths?.length,
      imports: subpathOnly ? paths : packages,
    });
    const [rootExport, ...members] = entry.export.split('.');
    const intrinsic = !members.length && /^[a-z]/.test(rootExport!) && rootExport !== 'default';
    if (subpathOnly) {
      const named = (entry.namedSubpaths ?? []).map(
        (path) =>
          'the ' + entry.export + (members.length ? ' member' : ' export') + ' from ' + path,
      );
      const defaults = (entry.subpaths ?? []).map(
        (path) =>
          'the ' +
          (members.length
            ? members.join('.') + ' member of the default export'
            : 'default export') +
          ' from ' +
          path,
      );
      descriptions.set(
        entry.name,
        [...named, ...defaults].join(' or ') +
          ' (reported as ' +
          entry.name +
          (intrinsic ? ', use a capitalized alias in JSX)' : ')'),
      );
      continue;
    }
    if (entry.name === entry.export && entry.export !== 'default' && !intrinsic) continue;
    const pkg =
      entry.package ?? (manifest.packages.length === 1 ? manifest.packages[0] : undefined);
    descriptions.set(
      entry.name,
      'the ' +
        (members.length
          ? rootExport === 'default'
            ? members.join('.') + ' member of the default export'
            : entry.export + ' member'
          : entry.export + ' export') +
        (pkg ? ' from ' + pkg : '') +
        ' (reported as ' +
        entry.name +
        (intrinsic ? ', use a capitalized alias in JSX)' : ')'),
    );
  }
  const directories = new Map<string, Counts>();
  const findings: Finding[] = [];
  const styles = styleGroups();
  const compositions: string[] = [];
  const spreads: string[] = [];
  // Capture only the visits that feed the denominator. Never include this in the review payload.
  const digest = collectSites ? createHash('sha256') : undefined;
  const countedSites: SiteInventory['sites'] = [];

  for (const source of sources.values()) {
    const file = relative(root, source.fileName).split(sep).join('/');
    digest?.update(JSON.stringify([file, source.text]) + '\n');
    const directory = file.split('/').slice(0, -1).slice(0, directoryDepth).join('/') || '.';
    const local = directories.get(directory) ?? emptyCounts();
    directories.set(directory, local);
    const checkScope =
      /(?:^|\/)dev\//i.test(file) ||
      /(?:^|\/)[^/]+[.-](?:tests?|stories|fixtures?|demo)(?:\/|$)/i.test(file) ||
      /^\s*(?:\/\/|\/\*)[^\n]*(?:only for (?:development|test)|(?:development|testing|test) only\b)/i.test(
        source.text.slice(0, 300),
      );
    const sites = detect(
      source,
      manifest,
      resolveTag,
      scopeObserver(scope, manifest, checker, file, external, modules),
      checker,
    );
    if (checkScope && sites.length) scope.suspect.push({ file, count: sites.length });
    for (const site of sites) {
      const composition = asChildExample(file, site);
      if (composition) compositions.push(composition);
      const spread = spreadExample(file, site);
      if (spread) spreads.push(spread);
      const route = site.kind === 'raw' ? routes.get(site.component) : undefined;
      const localRisk = route && modules.localImportRisk(source.fileName, route.imports);
      const uncertain =
        localRisk || (route && external.uncertainImport(source.fileName, route.packages));
      // A matching export name can still be an alias or a shadowed local at this site.
      const description =
        uncertain || route?.mixed
          ? 'the mapped component (reported as ' + site.component + ')'
          : (descriptions.get(site.component) ??
            (route?.packages.length === 1
              ? 'the ' + site.component + ' export from ' + route.packages[0]
              : undefined));
      const finding = findingFor(file, site, description);
      if (finding && uncertain) {
        const warning =
          localRisk === 'foreign'
            ? 'A local dependency points to a different package. Check the owning package.json and trace the export before choosing an import.'
            : localRisk === 'blocked'
              ? 'The export map in a local package.json blocks a mapped import. Verify which entry the application can use before switching.'
              : localRisk === 'redirect'
                ? 'The project paths can redirect a mapped import to local code. Trace the export in the application build before switching.'
                : 'The mapped package name may not resolve to the intended library. Check npm aliases in the owning package.json and verify installed versions and exports before choosing an import.';
        finding.suggestion = warning + ' ' + finding.suggestion;
      } else if (finding && route?.mixed) {
        finding.suggestion +=
          ' Check the import from ' +
          route.packages.join(' or ') +
          '. A subpath can work even when the package root lacks this export. Verify the named or default import and use an alias if needed.';
      } else if (finding && route?.subpathOnly && route.hasDefault) {
        finding.suggestion += ' Confirm that the default export is the intended component.';
      }
      if (finding && checkScope)
        finding.suggestion = 'Check whether this file ships before acting. ' + finding.suggestion;
      if (finding) {
        if (uncertain || route?.subpathOnly || route?.mixed)
          (scope.skipPackageHint ??= []).push(findings.length);
        if (site.declarations) styles.add(site.component, file, findings.length, site.declarations);
        findings.push(finding);
      }
      if (collectSites)
        countedSites.push({
          file,
          line: site.line,
          column: site.column,
          kind: site.kind,
          component: site.component,
          findingNumber: finding ? findings.length : null,
        });
      accumulate(totals, finding);
      accumulate(local, finding);
      accumulate(components.get(site.component)!, finding);
    }
  }

  const base = reportSchema.parse({
    schemaVersion: '1.0.0',
    scoringVersion: '1.0.0',
    scannerVersion,
    manifest: {
      version: manifest.version,
      packages: manifest.packages,
      sha256: createHash('sha256').update(JSON.stringify(effectiveManifest)).digest('hex'),
    },
    coverage,
    totals: score(totals),
    directoryDepth,
    directories: [...directories].map(([directory, counts]) => ({ directory, ...score(counts) })),
    components: [...components].map(([component, counts]) => ({ component, ...score(counts) })),
    findings,
  });
  scope.repeated = styles.repeated();
  describeScope(scope, base, manifest);
  if (includedDirectories.length) {
    scope.messages[0] +=
      ' Explicitly included ' +
      includedDirectories.length +
      ' normally skipped source ' +
      (includedDirectories.length === 1 ? 'directory' : 'directories') +
      '. Keep these paths and other scope settings fixed when comparing runs.';
    scope.messages.push('Explicitly included directories · ' + includedDirectories.join(' | '));
  }
  for (const [reason, { count, examples }] of compoundRefusals) {
    scope.messages[0] +=
      ' ' +
      count +
      ' mapped compound JSX ' +
      (count === 1 ? 'site was excluded because its ' : 'sites were excluded because their ') +
      reason +
      '.';
    scope.messages.push('Check compound sources and aliases: ' + examples.join(', ') + '.');
  }
  const references = compoundReferences.rows();
  if (references.length) {
    scope.messages.push(
      'Possible compound root references (examples): ' +
        references.slice(0, 6).join(', ') +
        '. Check whether each can change or expose the root. Examples are limited per mapped member.',
    );
    if (references.length > 6)
      scope.messages.push('Run inspect -m with a larger --limit for more example locations.');
  }
  if (manifest.components.length) {
    const styled = styledWrappers(root, sources.values(), manifest, checker, external, modules);
    if (styled.length) {
      scope.messages[0] += ' ' + styledSummary(styled);
      scope.messages.push(
        'Styled base and caller examples: ' +
          styledExamples(styled, 4).join(' | ') +
          '. Check the original base, styling, caller and forwarded behavior in source. Linked callers are a static subset. Run inspect -m for more definitions.',
      );
    }
  }
  if (compositions.length) {
    scope.messages[0] += ' ' + asChildSummary(compositions.length);
    scope.messages.push(
      'Composition examples: ' +
        compositions.slice(0, 4).join(' | ') +
        '. Run inspect -m for more locations.',
    );
  }
  if (spreads.length) {
    scope.messages[0] += ' ' + spreadSummary(spreads.length);
    scope.messages.push(
      'Inline spread examples: ' +
        spreads.slice(0, 4).join(' | ') +
        (spreads.length > 4 ? '. Run inspect -m for more locations.' : '.'),
    );
  }
  if (aliases.size)
    scope.messages.push(
      'Declared npm aliases include ' +
        [...aliases].slice(0, 5).join(', ') +
        '. Confirm supported versions with the system owner.',
    );
  const aliasUsage = external.usageMessages();
  if (aliasUsage.groups.length) scope.messages[0] += ' ' + aliasVersionSummary;
  if (aliasUsage.aliasOnly.length) scope.messages[0] += ' ' + aliasOnlySummary;
  if (aliasUsage.declarationWarning) scope.messages[0] += ' ' + aliasUsage.declarationWarning;
  const aliasMessages = [...aliasUsage.groups, ...aliasUsage.aliasOnly];
  scope.messages.push(...aliasMessages.slice(0, 4));
  if (aliasMessages.length > 4)
    scope.messages.push('Run inspect -m with a larger --limit for more dependency-name groups.');
  if (
    !base.totals.dsInstances &&
    scope.otherExports.length &&
    !scope.outsideSystemImports &&
    !scope.redirectedImports &&
    !aliases.size
  )
    scope.messages.push(rootMetadataAdvice);
  const inventory = digest && { parsedSourceSha256: digest.digest('hex'), sites: countedSites };
  const workspaceSourceMessages = modules.messages();
  if (workspaceSourceMessages.length) {
    scope.messages[0] += ' ' + workspaceSourceMessages[0];
    scope.messages.push(...workspaceSourceMessages.slice(1));
  }
  const discovery = collectSites
    ? { sourceFiles: files, discoveredStylesheets: sheets, ignoreSha256 }
    : undefined;
  if (!manifest.tokens) return { report: base, scope, inventory, discovery };
  const tokens = scanTokens(
    root,
    manifest,
    manifest.tokens,
    manifestDir,
    directoryDepth,
    sources,
    checker,
    sheets,
    external,
    modules,
    (warning) => {
      // Keep exclusions visible even when the review's scope details are closed.
      scope.messages[0] += ' ' + warning;
    },
  );
  const report = reportV2Schema.parse({
    ...base,
    schemaVersion: '2.0.0',
    scoringVersion: '2.0.0',
    tokens,
  });
  if ((tokens.stylesheets.parseRate.value ?? 1) < 0.95)
    scope.messages.push(
      'Below 95% stylesheet parse coverage. Check failures before interpreting token usage.',
    );
  if (tokens.totals.unverified)
    scope.messages.push(
      tokens.totals.unverified +
        (tokens.totals.unverified === 1
          ? ' unverified token reference is'
          : ' unverified token references are') +
        ' outside the token score.',
    );
  return { report, scope, inventory, discovery };
}

export function scan(...args: Parameters<typeof scanWithScope>): Report {
  return scanWithScope(...args).report;
}
