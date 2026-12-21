import { dirname, join, relative, sep } from 'node:path';
import { configFiles, dependencyFields, localDependency } from './workspaces.js';

export type PackageLookup = (from: string, specifier: string) => string | null;

type Alias = { target: string | null; spec: string | null };
type Dependency = { name: string; target: string; spec: string; selector: string; alias: boolean };
type Owner = {
  file: string;
  aliases: Map<string, Alias>;
  uncertainImports: Set<string>;
  dependencies: Map<string, Dependency>;
  groups: Map<string, Dependency[]>;
};

export const aliasVersionSummary =
  'Mappings group by canonical package name and cannot distinguish migration between these dependency declarations.';
export const aliasOnlySummary = 'The manifest lists an npm alias without its canonical target.';
export const rootMetadataAdvice =
  'Package metadata above the scan root is outside this measurement. For a dependency declared higher up, choose an approved product root containing the declaration and narrow source discovery with .dsconsumeignore.';

export type AliasLookup = PackageLookup & {
  uncertainImport(from: string, candidates: string[]): boolean;
  observeWrittenUse(from: string, specifier: string): void;
  usageMessages(): { groups: string[]; aliasOnly: string[]; declarationWarning?: string };
};

const npmTarget = /^npm:((?:@[\w.-]+\/)?[\w.-]+)(?:@([^/@\x00-\x1f]+))?$/;
function dependencyName(specifier: string) {
  return /^(?:@[\w.-]+\/)?[\w.-]+(?=\/|$)/.exec(specifier)?.[0];
}

function dependencyDeclarations(pkg: unknown) {
  const declared = new Map<string, Set<string>>();
  if (!pkg || typeof pkg !== 'object') return declared;
  for (const field of dependencyFields) {
    const dependencies = (pkg as Record<string, unknown>)[field];
    if (!dependencies || typeof dependencies !== 'object') continue;
    for (const [name, spec] of Object.entries(dependencies)) {
      if (typeof spec !== 'string') continue;
      if (!declared.has(name)) declared.set(name, new Set());
      declared.get(name)!.add(spec);
    }
  }
  return declared;
}

function aliases(text: string, suppressLocal?: (name: string, specs: Set<string>) => boolean) {
  const pkg = JSON.parse(text.replace(/^\uFEFF/, ''));
  const result = new Map<string, Alias>();
  const uncertainImports = new Set<string>();
  // A contradictory declaration is not reliable evidence of package identity.
  const declared = dependencyDeclarations(pkg);
  for (const [name, specs] of declared) {
    if (suppressLocal?.(name, specs)) {
      result.set(name, { target: null, spec: null });
      continue;
    }
    const redirects = [...specs].filter((s) => s.startsWith('npm:'));
    if (!redirects.length) continue;
    // Different ranges in peer and dev dependencies can name the same target.
    // Only package identity determines credit. A plain range names the key.
    const targets = new Set(redirects.map((spec) => npmTarget.exec(spec)?.[1]));
    if (redirects.length !== specs.size) targets.add(name);
    const target = targets.size === 1 ? ([...targets][0] ?? null) : null;
    // Advice only. A redirected key can point elsewhere, and an alias
    // does not install its target under the target's canonical name.
    if (target !== name) uncertainImports.add(name);
    for (const candidate of targets)
      if (candidate && !declared.has(candidate)) uncertainImports.add(candidate);
    result.set(name, { target, spec: redirects.join(' or ') });
  }
  const dependencies = new Map<string, Dependency>();
  for (const [name, specs] of declared) {
    // A single declaration can identify a written dependency name and its
    // selector. Avoid interpreting conflicting specs or local protocols.
    if (specs.size !== 1 || dependencyName(name) !== name || name.startsWith('.')) continue;
    const [spec] = specs;
    const redirect = result.get(name);
    const target = spec && npmTarget.exec(spec);
    if (spec && redirect?.target && target) {
      dependencies.set(name, {
        name,
        target: redirect.target,
        spec,
        selector: target[2] ?? 'latest',
        alias: true,
      });
    } else if (!redirect && spec && /^[\w*^~<>=|][\w.*^~<>=| -]*$/.test(spec)) {
      dependencies.set(name, { name, target: name, spec, selector: spec, alias: false });
    }
  }
  return { aliases: result, dependencies, uncertainImports };
}

/** Honor npm aliases in the importing package. Draft inventory also omits
 * verified local replacements because it does not resolve project paths. */
export function npmAliases(
  root: string,
  packages: string[],
  notes?: Set<string>,
  draft = false,
): AliasLookup {
  const config = configFiles(root);
  const cache = new Map<string, Owner>();
  function nearest(dir: string): Owner {
    const hit = cache.get(dir);
    if (hit) return hit;
    const path = join(dir, 'package.json');
    let found: Owner = {
      file: '',
      aliases: new Map(),
      dependencies: new Map(),
      groups: new Map(),
      uncertainImports: new Set(),
    };
    if (config.fileExists(path)) {
      const text = config.readFile(path);
      if (text) {
        const metadata = aliases(
          text,
          draft
            ? (name, specs) => localDependency(dir, name, specs, config.readFile)?.foreign === true
            : undefined,
        );
        const groups = new Map<string, Dependency[]>();
        for (const dependency of metadata.dependencies.values()) {
          const group = groups.get(dependency.target) ?? [];
          group.push(dependency);
          groups.set(dependency.target, group);
        }
        for (const [target, group] of groups) {
          if (
            !group.some((d) => d.alias) ||
            new Set(group.map((d) => d.selector)).size < 2 ||
            !(packages.includes(target) || group.some((d) => packages.includes(d.name)))
          )
            groups.delete(target);
          else group.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        }
        found = { file: relative(root, path).split(sep).join('/'), ...metadata, groups };
      }
    } else if (dir !== root && dirname(dir) !== dir) found = nearest(dirname(dir));
    cache.set(dir, found);
    return found;
  }
  // Consult only the importing package. A suggested import is not a
  // written use and must not produce alias usage messages or counts.
  function uncertainImport(from: string, candidates: string[]) {
    let owner: Owner;
    try {
      owner = nearest(dirname(from));
    } catch (error) {
      // Linked metadata may have bypassed discovery's regular-file check.
      if (error instanceof SyntaxError) return true;
      throw error;
    }
    return candidates.some((name) => owner.uncertainImports.has(name));
  }
  const lookup: PackageLookup = (from, specifier) => {
    const name = dependencyName(specifier);
    if (!name || name.startsWith('.')) return specifier;
    const alias = nearest(dirname(from)).aliases.get(name);
    if (!alias) return specifier;
    if (alias.spec === null) return null;
    if (!alias.target) {
      notes?.add(name + ' → invalid or conflicting targets, excluded');
      return null;
    }
    if (packages.includes(name) || packages.includes(alias.target)) {
      notes?.add(name + ' → ' + alias.spec);
    }
    return alias.target + specifier.slice(name.length);
  };
  const observed = new Map<string, { owner: Owner; target: string; counts: Map<string, number> }>();
  const aliasOnly = new Set<string>();
  const declarations = new Map<string, ReadonlySet<string>>();
  const undeclared = new Map<string, number>();
  // Package declarations in ancestors may supply dependencies to a workspace.
  // This is a display check only, and uses the same bounded metadata access.
  function declaredInScope(dir: string): ReadonlySet<string> {
    const cached = declarations.get(dir);
    if (cached) return cached;
    let names =
      dir === root || dirname(dir) === dir ? new Set<string>() : declaredInScope(dirname(dir));
    const text = config.readFile(join(dir, 'package.json'));
    if (text) {
      try {
        const pkg = JSON.parse(text.replace(/^\uFEFF/, ''));
        const declared = [...dependencyDeclarations(pkg).keys()];
        if (typeof pkg?.name === 'string') declared.push(pkg.name);
        if (declared.length) names = new Set([...names, ...declared]);
      } catch {
        // Malformed metadata cannot establish a declaration.
      }
    }
    declarations.set(dir, names);
    return names;
  }
  function observeWrittenUse(from: string, specifier: string) {
    const name = dependencyName(specifier);
    if (!name || name.startsWith('.')) return;
    if (packages.includes(name) && !declaredInScope(dirname(from)).has(name))
      undeclared.set(name, (undeclared.get(name) ?? 0) + 1);
    const owner = nearest(dirname(from));
    const dependency = owner.dependencies.get(name);
    if (!dependency) return;
    const { target, alias } = dependency;
    if (alias && target !== name && packages.includes(name) && !packages.includes(target))
      aliasOnly.add(
        'Listed alias ' +
          name +
          ' in ' +
          owner.file +
          ' declares npm target ' +
          target +
          '. Use the canonical package name for package-wide measurement and check the actual dependency instance separately.',
      );
    if (!owner.groups.has(target)) return;
    const key = JSON.stringify([owner.file, target]);
    let group = observed.get(key);
    if (!group) {
      group = { owner, target, counts: new Map() };
      observed.set(key, group);
    }
    group.counts.set(name, (group.counts.get(name) ?? 0) + 1);
  }
  function usageMessages() {
    const groups = [...observed.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(
        ([, { owner, target, counts }]) =>
          'Direct dependency-name JSX uses for ' +
          target +
          ' in ' +
          owner.file +
          ': ' +
          owner.groups
            .get(target)!
            .map((d) => d.name + ' (' + d.spec + ') · ' + (counts.get(d.name) ?? 0))
            .join('; ') +
          '. Written import names only. Check installed versions, local redirects and indirect callers before using these counts.',
      );
    const count = [...undeclared.values()].reduce((sum, value) => sum + value, 0);
    const declarationWarning = count
      ? 'No matching in-scope package name or dependency declaration for ' +
        count +
        (count === 1 ? ' direct listed JSX site (' : ' direct listed JSX sites (') +
        [...undeclared.keys()]
          .sort()
          .map((name) => name + ': ' + undeclared.get(name))
          .join(', ') +
        '). Check the owning package.json and compiler paths before relying on these counts.'
      : undefined;
    return { groups, aliasOnly: [...aliasOnly].sort(), declarationWarning };
  }
  return Object.assign(lookup, { uncertainImport, observeWrittenUse, usageMessages });
}
