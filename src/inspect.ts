import { createHash } from 'node:crypto';
import { relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import {
  asChildExample,
  asChildSummary,
  detect,
  spreadExample,
  spreadSummary,
} from './adapters/react/detect.js';
import { compoundReferenceExamples } from './adapters/react/compound.js';
import { importHint, importOwner, importSource } from './adapters/react/imports.js';
import {
  aliasOnlySummary,
  aliasVersionSummary,
  npmAliases,
  rootMetadataAdvice,
} from './adapters/react/npm-alias.js';
import { createResolver, localModules, type CompoundRefusal } from './adapters/react/resolve.js';
import { styledWrappers, styledSummary, styledExamples } from './adapters/react/styled-wrappers.js';
import { parseSources } from './adapters/react/sources.js';
import { componentSubpath, manifestSchema, type Manifest } from './core/manifest.js';
import { valueChecker } from './adapters/react/parameter-scope.js';

type Row = { label: string; count: number; example: string };
type WithheldOpening = {
  file: string;
  line: number;
  column: number;
  component: string;
  reason: CompoundRefusal;
  writtenProps: string[];
  hasSpread: boolean;
};
function inventory() {
  const groups = new Map<string, Row>();
  return {
    add(label: string, example: string) {
      const entry = groups.get(label);
      if (entry) entry.count++;
      else groups.set(label, { label, example, count: 1 });
    },
    rows() {
      return [...groups.values()].sort(
        (a, b) => b.count - a.count || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0),
      );
    },
  };
}

/** Source inventory for choosing and auditing an explicit manifest. No inference or adoption rate. */
export function inspect(
  directory: string,
  input: Manifest | string,
  includeDefaultDirectories?: string[],
  collectWithheld = false,
) {
  const draft = typeof input === 'string';
  if (draft && collectWithheld) throw new Error('--withheld requires inspect with a manifest');
  if (draft && !manifestSchema.shape.packages.element.safeParse(input).success)
    throw new Error('Use an npm package name for --package, such as @team/ui');
  // Never load token catalogs or stylesheets during a JSX mapping check.
  const manifest: Manifest =
    typeof input === 'string'
      ? { version: 'inventory', packages: [input], components: [], overrideProps: [] }
      : { ...input, tokens: undefined };
  if (includeDefaultDirectories !== undefined)
    manifest.includeDefaultDirectories = includeDefaultDirectories;
  const root = resolve(directory);
  const { program, sources, coverage, includedDirectories } = parseSources(root, manifest);
  const checker = valueChecker(program);
  const aliases = new Set<string>();
  const external = npmAliases(root, manifest.packages, aliases, draft);
  const local = draft ? undefined : localModules(root, sources, manifest, external);
  const compoundRefusals = inventory();
  const compoundReferences = compoundReferenceExamples(root);
  const digest = collectWithheld ? createHash('sha256') : undefined;
  const sites: WithheldOpening[] = [];
  const resolveTag = draft
    ? () => undefined
    : createResolver(
        root,
        sources,
        manifest,
        program,
        external,
        local,
        (tag, component, reason, references) => {
          const source = tag.getSourceFile();
          const file = relative(root, source.fileName).split(sep).join('/');
          const opening = tag.parent;
          const start = source.getLineAndCharacterOfPosition(opening.getStart(source));
          const line = start.line + 1;
          if (collectWithheld) {
            if (!ts.isJsxOpeningElement(opening) && !ts.isJsxSelfClosingElement(opening))
              throw new Error('Expected a JSX opening for a withheld member');
            // Written names are inspection leads. A spread can change a value
            // and an empty prop might have no effect. Never score these rows.
            const attributes = opening.attributes.properties;
            const names = new Set(
              attributes.filter(ts.isJsxAttribute).map((a) => a.name.getText(source)),
            );
            sites.push({
              file,
              line,
              column: start.character + 1,
              component,
              reason,
              writtenProps: manifest.overrideProps.filter((name) => names.has(name)),
              hasSpread: attributes.some(ts.isJsxSpreadAttribute),
            });
          }
          compoundRefusals.add(
            component + ' · ' + reason,
            file + ':' + line + '  <' + tag.getText() + '>',
          );
          compoundReferences.add(component, references);
        },
      );
  const system = inventory(),
    native = inventory(),
    outside = inventory(),
    redirects = inventory(),
    otherExports = inventory(),
    namedSubpaths = inventory(),
    raw = inventory();
  const seen = new Set<string>();
  const compositions: string[] = [];
  const spreads: string[] = [];
  let jsx = 0;
  for (const source of sources.values()) {
    const file = relative(root, source.fileName).split(sep).join('/');
    digest?.update(JSON.stringify([file, source.text]) + '\n');
    const matches = detect(source, manifest, resolveTag, (tag, isNative, counted) => {
      jsx++;
      const direct = !isNative ? importSource(tag, checker) : undefined;
      if (direct) external.observeWrittenUse(source.fileName, direct.module);
      if (counted) return;
      if (!isNative && !direct) return;
      const line = source.getLineAndCharacterOfPosition(tag.parent.getStart(source)).line + 1;
      const example = file + ':' + line + '  <' + tag.getText() + '>';
      if (isNative) native.add(tag.getText(), example);
      else if (direct) {
        const lookup = local && (() => local(source.fileName, direct.module));
        const pkg = importOwner(
          direct.module,
          () => external(source.fileName, direct.module),
          lookup,
        );
        if (pkg === null) return;
        const label = pkg + ' · ' + direct.exportPath;
        const hint = importHint(pkg, direct.name, manifest, lookup);
        if (hint === 'redirect') {
          redirects.add(direct.module + ' · ' + direct.exportPath, example);
          return;
        }
        if (hint !== 'listed') {
          if (hint === 'same-name') otherExports.add(label, example);
          return;
        }
        outside.add(label, example);
        // A path redirected to local source cannot be fixed by a subpath mapping.
        if (!lookup || !direct.name || pkg.includes('*')) return;
        const target = lookup();
        if (target !== undefined && !(direct.module.startsWith('#') && target === pkg)) return;
        const matches = manifest.components.filter(
          (c) =>
            c.export === direct.name &&
            componentSubpath(c.package ? [c.package] : manifest.packages, pkg),
        );
        // Multiple labels can intentionally describe distinct public routes.
        // An uncounted path alone cannot determine which API it represents.
        const match = matches.length === 1 ? matches[0] : undefined;
        if (match && !match.namedSubpaths?.includes(pkg))
          namedSubpaths.add(
            label + (match.name === direct.name ? '' : ' → ' + match.name),
            example,
          );
      }
    });
    for (const site of matches) {
      const composition = asChildExample(file, site);
      if (composition) compositions.push(composition);
      const spread = spreadExample(file, site);
      if (spread) spreads.push(spread);
      const dest = site.kind === 'ds' ? system : raw;
      dest.add(site.component, file + ':' + site.line + '  <' + site.tag + '>');
      if (site.kind === 'ds') seen.add(site.component);
    }
  }
  return {
    packages: manifest.packages,
    coverage,
    includedDirectories,
    draft,
    jsx,
    aliases: [...aliases],
    aliasUsage: external.usageMessages(),
    system: system.rows(),
    raw: raw.rows(),
    outside: outside.rows(),
    redirects: redirects.rows(),
    otherExports: otherExports.rows(),
    namedSubpaths: namedSubpaths.rows(),
    compoundRefusals: compoundRefusals.rows(),
    ...(digest
      ? {
          withheld: {
            coverage: { eligibleFiles: coverage.eligibleFiles, parsedFiles: coverage.parsedFiles },
            parsedSourceSha256: digest.digest('hex'),
            sites,
          },
        }
      : {}),
    compoundReferences: compoundReferences.rows(),
    compositions,
    spreads,
    styled: local ? styledWrappers(root, sources.values(), manifest, checker, external, local) : [],
    workspaceSourceMessages: local?.messages() ?? [],
    native: native.rows(),
    unseen: manifest.components.filter((c) => !seen.has(c.name)).map((c) => c.name),
  };
}

export function renderInventory(data: ReturnType<typeof inspect>, limit: number) {
  const { coverage, draft } = data;
  const lines = [
    'JSX inventory  ·  ' + data.packages.join(', ') + '  ·  no scoring',
    'Parsed ' +
      coverage.parsedFiles +
      '/' +
      coverage.eligibleFiles +
      ' source files  ·  ' +
      data.jsx +
      ' JSX sites',
  ];
  if (coverage.failures.length)
    lines.push(
      'Partial inventory. Check the following parse failures.',
      ...coverage.failures.slice(0, 5).map((e) => e.file + ':' + e.line + '  ' + e.message),
    );
  if (data.includedDirectories.length)
    lines.push(
      'Explicitly included normally skipped source directories  ·  ' +
        data.includedDirectories.join(' | '),
      'Keep these paths and other scope settings fixed when comparing runs.',
    );
  lines.push(...data.workspaceSourceMessages);
  for (const alias of data.aliases) lines.push('Declared npm alias  ' + alias);
  if (data.aliasUsage.groups.length) lines.push(aliasVersionSummary);
  if (data.aliasUsage.aliasOnly.length) lines.push(aliasOnlySummary);
  if (data.aliasUsage.declarationWarning) lines.push(data.aliasUsage.declarationWarning);
  const aliasUsage = [...data.aliasUsage.groups, ...data.aliasUsage.aliasOnly];
  lines.push(...aliasUsage.slice(0, limit));
  if (aliasUsage.length > limit)
    lines.push(
      '  ' +
        (aliasUsage.length - limit) +
        ' more dependency-name groups. Increase --limit to see more.',
    );
  function section(title: string, rows: Row[], singular = false) {
    const total = rows.reduce((n, r) => n + r.count, 0);
    lines.push('', title + '  ·  ' + total + (singular && total === 1 ? ' site' : ' sites'));
    const shown = rows.slice(0, limit);
    const width = shown.reduce((n, r) => Math.max(n, r.label.length), 0);
    for (const row of shown)
      lines.push(
        String(row.count).padStart(6) + '  ' + row.label.padEnd(width) + '  ' + row.example,
      );
    if (rows.length > limit)
      lines.push('  ' + (rows.length - limit) + ' more groups. Increase --limit to see more.');
  }
  if (!draft) {
    section('Resolved system components', data.system);
    section('Mapped native alternatives', data.raw);
    if (data.unseen.length)
      lines.push(
        'No resolved system use for ' +
          data.unseen.join(', ') +
          '. Verify package, export and subpaths.',
      );
    if (data.namedSubpaths.length)
      lines.push(
        '',
        'Uncounted named exports matching mapped names. Verify each path before adding it to namedSubpaths.',
        ...data.namedSubpaths.map(
          (r) => '  ' + r.count + '  ' + r.label + (limit ? '  ' + r.example : ''),
        ),
      );
  }
  section(
    draft ? 'Direct package imports used in JSX' : 'Outside the mapping · direct package imports',
    data.outside,
  );
  if (data.redirects.length) {
    section('Local or blocked package paths', data.redirects);
    lines.push(
      'Check these imports in source, project paths and exclusions before changing the manifest.',
    );
  }
  if (data.compoundRefusals.length) {
    section('Mapped compound paths withheld', data.compoundRefusals, true);
    lines.push(
      'Check the compound root and its aliases in source before attributing these member sites.',
    );
    if (data.compoundReferences.length) {
      lines.push(
        '',
        'Possible compound root references (examples)',
        ...data.compoundReferences.slice(0, limit).map((reference) => '  ' + reference),
      );
      if (data.compoundReferences.length > limit)
        lines.push(
          '  ' +
            (data.compoundReferences.length - limit) +
            ' more example locations. Increase --limit to see more.',
        );
      lines.push(
        '  Check whether these references can change or expose the root. Examples are limited per mapped member.',
      );
    }
  }
  if (data.styled.length) {
    lines.push(
      '',
      styledSummary(data.styled),
      ...styledExamples(data.styled, limit).map((example) => '  ' + example),
    );
    if (data.styled.length > limit)
      lines.push(
        '  ' + (data.styled.length - limit) + ' more definitions. Increase --limit to see more.',
      );
    lines.push(
      '  Check the original base, styling, caller and forwarded behavior in source. Linked callers are a static subset.',
    );
  }
  for (const [examples, summary] of [
    [data.compositions, asChildSummary],
    [data.spreads, spreadSummary],
  ] as const) {
    if (!examples.length) continue;
    lines.push(
      '',
      summary(examples.length),
      ...examples.slice(0, limit).map((example) => '  ' + example),
    );
    if (examples.length > limit)
      lines.push('  ' + (examples.length - limit) + ' more sites. Increase --limit to see more.');
  }
  section(draft ? 'Native tags' : 'Outside the mapping · native tags', data.native);
  if (!draft && data.otherExports.length) {
    section('Same export names in other modules', data.otherExports);
    lines.push(
      'Uncounted name matches only. Check local aliases and other libraries before changing the manifest.',
    );
  }
  if (
    !data.outside.length &&
    !data.system.length &&
    !data.styled.length &&
    !data.compoundRefusals.length
  ) {
    lines.push(
      data.redirects.length
        ? 'No resolved listed-package JSX uses. Review the unresolved paths above before interpreting adoption.'
        : 'No package uses found. Check the root, package name, aliases and local re-exports.',
    );
    if (data.jsx && !data.aliases.length && !data.redirects.length) lines.push(rootMetadataAdvice);
  }
  lines.push(
    '',
    'Direct imports are grouped by module and export, including default and compound names. Aliases are grouped under their declared npm targets. Local barrels and wrappers can hide uses.',
  );
  if (draft)
    lines.push('This inventory skips project path resolution. Check redirects with inspect -m.');
  return lines.join('\n');
}
