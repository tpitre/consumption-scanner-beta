import { lstatSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import ignore from 'ignore';
import ts from 'typescript';
import { manifestSchema, type Manifest } from '../../core/manifest.js';
import type { PackageLookup } from './npm-alias.js';
import { matchPackageEntry, packageImport } from './private-imports.js';
import { compilerProjects, projectDirectory } from './projects.js';

type Metadata = {
  name?: unknown;
  workspaces?: unknown;
  main?: unknown;
  module?: unknown;
  exports?: unknown;
  imports?: unknown;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  optionalDependencies?: Record<string, unknown>;
  peerDependencies?: Record<string, unknown>;
};
type DependencyTarget = {
  directory: string;
  name: string;
  excludes?: (entry: string) => boolean;
};

export const dependencyFields = [
  'dependencies',
  'optionalDependencies',
  'devDependencies',
  'peerDependencies',
] as const;

// Prove a target is closed only when every choice is empty or null.
// A condition we don't know could select a path in the application.
function emptyTarget(value: unknown): boolean {
  const pending = [value];
  while (pending.length) {
    const node = pending.pop();
    if (node === null) continue;
    if (!node || typeof node !== 'object') return false;
    for (const branch of Object.values(node)) pending.push(branch);
  }
  return true;
}

// An absent or null exports field leaves legacy paths open. Main-entry
// shorthand exposes only the root. Do not guess which condition will run.
function exportExclusion(value: unknown): DependencyTarget['excludes'] {
  const rootOnly = (entry: string) => entry !== '.';
  if (typeof value === 'string') return rootOnly;
  if (!value || typeof value !== 'object') return;
  const keys = Object.keys(value);
  if (Array.isArray(value) || (keys.length && keys.every((key) => !key.startsWith('.'))))
    return emptyTarget(value) ? () => true : rootOnly;
  const map = value as Record<string, unknown>;
  // Mixed condition and subpath keys are invalid. Preserve the exact null
  // check without inferring further exclusions from malformed metadata.
  if (keys.some((key) => key !== '.' && !key.startsWith('./')))
    return (entry) => Object.hasOwn(map, entry) && map[entry] === null;
  return (entry) => {
    const selected = matchPackageEntry(map, entry, './');
    return !selected || emptyTarget(selected.target);
  };
}

function dependencyTarget(
  from: string,
  spec: string,
  readPackage: (file: string) => string | undefined,
): DependencyTarget | undefined {
  const path = /^(?:file|link):(.+)$/.exec(spec)?.[1];
  if (
    !path ||
    path !== path.trim() ||
    /^[~/]/.test(path) ||
    /[%?#:\\\x00-\x1f]|\.(?:tgz|tar(?:\.gz)?)\/?$/i.test(path)
  )
    return;
  // Leading parent steps are relative to the importer. A later parent step
  // could normalize away an intervening symlink or a missing directory.
  const tail = path.replace(/^(?:\.{1,2}\/+)*/, '');
  if (tail !== '..' && tail.split('/').includes('..')) return;
  const directory = join(from, path);
  const text = readPackage(join(directory, 'package.json'));
  if (!text) return;
  try {
    const pkg: Metadata | null = JSON.parse(text.replace(/^\uFEFF/, ''));
    const name = manifestSchema.shape.packages.element.safeParse(pkg?.name);
    if (name.success)
      return {
        directory,
        name: name.data,
        excludes: exportExclusion(pkg?.exports),
      };
  } catch {
    // Unreadable or invalid metadata cannot establish ownership.
  }
}

/** Follow an explicit facade only when all declarations select the same directory. */
export function localDependency(
  from: string,
  name: string,
  versions: Iterable<unknown>,
  readPackage: (file: string) => string | undefined,
) {
  const targets = new Map<string | undefined, DependencyTarget | undefined>();
  // A peer range or a second directory can make the selected package
  // ambiguous. Keep explicit exclusions even when we cannot pick a facade.
  const exclusions: ((entry: string) => boolean)[] = [];
  let foreign = false;
  for (const version of new Set(versions)) {
    if (typeof version !== 'string') continue;
    const target = dependencyTarget(from, version, readPackage);
    targets.set(target?.directory, target);
    if (target && target.name !== name) foreign = true;
    if (target?.excludes) exclusions.push(target.excludes);
  }
  if (!targets.size || (targets.size === 1 && targets.has(undefined))) return;
  return {
    foreign,
    blocks(entry: string) {
      return exclusions.some((excludes) => excludes(entry));
    },
    target: targets.size === 1 ? targets.values().next().value : undefined,
  };
}

function inside(root: string, file: string) {
  const path = relative(root, file);
  return (
    !isAbsolute(path) &&
    path !== '..' &&
    !path.startsWith('..' + sep) &&
    !path.split(sep).includes('node_modules')
  );
}

/** Read only package and compiler metadata under this root, including after symlink resolution. */
export function configFiles(root: string, sources = new Map<string, ts.SourceFile>()) {
  const real = ts.sys.realpath ?? ((file: string) => file);
  const canonical = real(root);
  const bounded = (file: string) => inside(root, file) && inside(canonical, real(file));
  const fileExists = (file: string) =>
    file.endsWith('.json') && bounded(file) && ts.sys.fileExists(file);
  const host: ts.ParseConfigHost = {
    useCaseSensitiveFileNames: true,
    fileExists,
    readFile: (file) => (fileExists(file) ? ts.sys.readFile(file) : undefined),
    readDirectory: () => [],
  };
  const probes = new Map<string, boolean>();
  function sourceExists(file: string) {
    if (!/\.(?:[jt]sx?|[cm][jt]s)$/i.test(file) || /\.d\.[cm]?ts$/i.test(file)) return false;
    if (!probes.has(file)) probes.set(file, bounded(file) && ts.sys.fileExists(file));
    return probes.get(file)!;
  }
  const directPath = (file: string) => relative(root, file) === relative(canonical, real(file));
  // An unbuilt output may be absent, but none of its existing ancestors may be a link.
  function ordinaryPath(file: string, allowMissing = false) {
    if (!inside(root, file)) return false;
    const parts = relative(root, file).split(sep);
    let current = root;
    for (const [index, part] of parts.entries()) {
      current = join(current, part);
      try {
        const stat = lstatSync(current);
        if (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) return false;
      } catch (error) {
        return allowMissing && (error as NodeJS.ErrnoException).code === 'ENOENT';
      }
    }
    return true;
  }
  return {
    ...host,
    sourceExists,
    directPath,
    ordinaryPath,
    optionsFor: compilerProjects(root, sources, host),
  };
}

function packagePath(dir: string, value: unknown) {
  if (
    typeof value !== 'string' ||
    !value ||
    value !== value.trim() ||
    isAbsolute(value) ||
    /[%?#:\\\x00-\x1f]/.test(value) ||
    value.split('/').includes('..')
  )
    return;
  const file = join(dir, value);
  return inside(dir, file) ? file : undefined;
}

/** A linked source project may expose generated JS in package exports before it is built. */
function emittedSourcePaths(
  dir: string,
  file: string,
  pkg: Metadata,
  config: ReturnType<typeof configFiles>,
) {
  const configFile = join(dir, 'tsconfig.json');
  if (!config.fileExists(configFile) || !config.directPath(configFile) || !config.directPath(file))
    return [];
  const json = ts.readConfigFile(configFile, config.readFile);
  if (json.error || !json.config || typeof json.config !== 'object') return [];
  // Only test the resolved source against project inclusion. Never enumerate the library or load its code.
  const project = (files: string[]) =>
    ts.parseJsonConfigFileContent(
      json.config,
      { ...config, readDirectory: projectDirectory(dir, files) },
      dir,
      {},
      configFile,
    );
  const parsed = project([file]);
  const { rootDir, outDir, noEmit, emitDeclarationOnly, outFile } = parsed.options;
  if (
    parsed.errors.length ||
    !rootDir ||
    !outDir ||
    noEmit ||
    emitDeclarationOnly ||
    outFile ||
    !inside(dir, rootDir) ||
    !inside(dir, outDir) ||
    inside(rootDir, outDir) ||
    inside(outDir, rootDir) ||
    !inside(rootDir, file)
  )
    return [];
  const input = parsed.fileNames.find((name) => normalize(name) === file);
  if (!input) return [];
  const outputs = ts
    .getOutputFileNames(parsed, input, !config.useCaseSensitiveFileNames)
    .map(normalize)
    .filter((name) => /\.(?:[cm]?js|jsx)$/.test(name) && inside(outDir, name));
  if (outputs.length !== 1) return [];

  // Dual-mode packages can declare a second output tree. Require the root export to explicitly
  // align main and module with the project's conventional emitted entry before projecting subpaths.
  const main = packagePath(dir, pkg.main);
  const module = packagePath(dir, pkg.module);
  const rootExport = (pkg.exports as Record<string, unknown> | undefined)?.['.'];
  if (
    main &&
    module &&
    rootExport &&
    typeof rootExport === 'object' &&
    !Array.isArray(rootExport)
  ) {
    const conditions = rootExport as Record<string, unknown>;
    const moduleDir = dirname(module);
    const rootSources = ['index.ts', 'index.tsx', 'index.js', 'index.jsx']
      .map((name) => join(rootDir, name))
      .filter((name) => config.sourceExists(name) && config.directPath(name));
    const rootProject = project(rootSources);
    const rootInputs = rootProject.fileNames.filter((name) =>
      rootSources.includes(normalize(name)),
    );
    const rootOutputs =
      !rootProject.errors.length && rootInputs.length === 1
        ? ts
            .getOutputFileNames(rootProject, rootInputs[0]!, !config.useCaseSensitiveFileNames)
            .map(normalize)
        : [];
    const types = packagePath(dir, conditions.types);
    if (
      types &&
      /\.d\.[cm]?ts$/.test(types) &&
      rootOutputs.includes(types) &&
      rootOutputs.includes(main) &&
      main === join(outDir, 'index.js') &&
      basename(module) === 'index.js' &&
      packagePath(dir, conditions.require) === main &&
      packagePath(dir, conditions.import) === module &&
      moduleDir !== dir &&
      !inside(rootDir, moduleDir) &&
      !inside(moduleDir, rootDir)
    )
      outputs.push(join(moduleDir, relative(outDir, outputs[0]!)));
  }
  return outputs;
}

// Match a package directory itself, never descendants of a matched workspace.
function workspaceMembership(root: string, metadata?: Metadata) {
  const field = metadata?.workspaces;
  const globs = Array.isArray(field) ? field : (field as { packages?: unknown })?.packages;
  const patterns = ignore({ ignorecase: false });
  if (Array.isArray(globs)) {
    for (const glob of globs) {
      if (typeof glob !== 'string') continue;
      const path = glob.replace(/^!?(?:\.\/)?/, '').replace(/\/+$/, '');
      if (path) patterns.add((glob.startsWith('!') ? '!' : '') + '/' + path + '/package.json');
    }
  }
  return (dir: string) =>
    dir === root ||
    patterns.ignores(relative(root, join(dir, 'package.json')).split(sep).join('/'));
}

export function workspaceModules(
  root: string,
  sources: Map<string, ts.SourceFile>,
  config: ReturnType<typeof configFiles>,
  manifest: Manifest,
  external: PackageLookup = (_from, specifier) => specifier,
  consumerOptions: ts.CompilerOptions[] = [],
) {
  const metadata = new Map<string, Metadata>();
  // A paths substitution may point at a directory excluded from discovery.
  // Let TypeScript consult its package.json, never its skipped source text.
  const contents = new Map<string, string | undefined>();
  function packageText(path: string) {
    if (!path.endsWith(sep + 'package.json')) return;
    if (!contents.has(path)) {
      const text = config.readFile(path);
      contents.set(path, text?.replace(/^\uFEFF/, ''));
    }
    return contents.get(path);
  }
  const seen = new Set<string>();
  const named = new Map<string, string | null>();
  for (const file of sources.keys()) {
    let dir = dirname(file);
    while (!seen.has(dir) && inside(root, dir)) {
      seen.add(dir);
      const path = join(dir, 'package.json');
      const text = packageText(path);
      if (text) {
        const data = ts.parseConfigFileTextToJson(path, text);
        if (!data.error && data.config && typeof data.config === 'object') {
          const pkg: Metadata = data.config;
          metadata.set(dir, pkg);
          if (typeof pkg.name === 'string') named.set(pkg.name, named.has(pkg.name) ? null : dir);
        }
      }
      if (dir === root) break;
      dir = dirname(dir);
    }
  }
  const member = workspaceMembership(root, metadata.get(root));
  function declaringPackage(from: string) {
    let dir = dirname(from);
    while (dir !== root && inside(root, dir) && !metadata.has(dir)) dir = dirname(dir);
    return dir;
  }
  function dependencySpecs(dir: string, name: string) {
    const pkg = metadata.get(dir);
    return dependencyFields.map((field) => pkg?.[field]?.[name]);
  }
  const localDependencies = new Map<string, ReturnType<typeof localDependency>>();
  function declaredLocal(dir: string, name: string) {
    const key = dir + '\0' + name;
    if (!localDependencies.has(key))
      localDependencies.set(
        key,
        localDependency(dir, name, dependencySpecs(dir, name), packageText),
      );
    return localDependencies.get(key);
  }
  function linked(from: string, name: string, target: string, kind: 'bare' | 'redirect') {
    const dir = declaringPackage(from);
    const versions = dependencySpecs(dir, name);
    // Do not invent a workspace installation over the importer's npm alias.
    // Actual paths/baseUrl targets still resolve first. If none resolves,
    // npmAliases handles the external target or refuses a conflicting alias.
    if (kind === 'bare' && versions.some((v) => typeof v === 'string' && v.startsWith('npm:')))
      return false;
    return (
      (member(dir) && member(target)) ||
      versions.some(
        (v) => typeof v === 'string' && /^workspace:(?:\*|\^|~|[~^]?\d[\w.+-]*)$/.test(v),
      )
    );
  }
  // Design system source is excluded from discovery. Validate a redirected
  // import against the package's public runtime entries using metadata only.
  const paths = new Set(manifest.packages);
  for (const c of manifest.components) {
    for (const path of [...(c.subpaths ?? []), ...(c.namedSubpaths ?? [])]) paths.add(path);
  }
  const entries = new Map<string, Map<string, string[]>>();
  function publicEntries(
    dir: string,
    name: string,
    text: string,
    options: ts.CompilerOptions,
    declaredOutput = false,
  ) {
    const key = [
      dir,
      options.configFilePath,
      options.module,
      options.moduleResolution,
      options.customConditions?.join('\0'),
      declaredOutput,
    ].join('\0');
    const cached = entries.get(key);
    if (cached) return cached;
    const result = new Map<string, string[]>();
    entries.set(key, result);
    const metadata = ts.parseConfigFileTextToJson(join(dir, 'package.json'), text)
      .config as Metadata;
    const virtual = join(root, 'node_modules', name);
    const packageFile = join(virtual, 'package.json');
    // Resolve the canonical package independently of the path override. A
    // permissive host here would resolve the alias back to the very same mock.
    const host: ts.ModuleResolutionHost = {
      fileExists(path) {
        if (!inside(virtual, path)) return false;
        return (
          normalize(path) === packageFile ||
          config.sourceExists(join(dir, relative(virtual, path))) ||
          (declaredOutput && /\.(?:[cm]?js|jsx)$/.test(path))
        );
      },
      readFile(path) {
        return normalize(path) === packageFile ? text : undefined;
      },
    };
    for (const id of paths) {
      if (id !== name && !id.startsWith(name + '/')) continue;
      // Without an exports map there is no declared subpath to project.
      if (
        declaredOutput &&
        metadata.exports === undefined &&
        (id !== name || typeof metadata.main !== 'string')
      )
        continue;
      const target = ts.resolveModuleName(
        id,
        join(root, 'index.ts'),
        {
          ...options,
          paths: undefined,
          baseUrl: undefined,
          rootDirs: undefined,
          resolvePackageJsonExports: true,
          preserveSymlinks: true,
        },
        host,
      ).resolvedModule;
      if (!target || !inside(virtual, target.resolvedFileName)) continue;
      const resolved = join(dir, relative(virtual, target.resolvedFileName));
      const ids = result.get(resolved) ?? [];
      ids.push(id);
      result.set(resolved, ids);
    }
    return result;
  }
  const ownerEntries = new Map<string, { source: string; output: string; dir: string }>();
  const owners = new Map<string, string>();
  const observed = new Set<string>();
  for (const mapping of manifest.workspaceSourceEntries ?? []) {
    const { entry } = mapping;
    const source = join(root, mapping.source);
    const output = join(root, mapping.output);
    const invalid = (reason: string): never => {
      throw new Error('Invalid workspaceSourceEntries mapping for ' + entry + ': ' + reason);
    };
    if (
      !config.sourceExists(source) ||
      !config.ordinaryPath(source) ||
      !config.ordinaryPath(output, true)
    )
      invalid(
        'source must be an existing regular file and output must have an ordinary file path (no links)',
      );
    function ownerDirectory(file: string) {
      let dir = dirname(file);
      while (inside(root, dir)) {
        const metadata = join(dir, 'package.json');
        // Missing metadata permits walking upward. Linked or nonregular metadata
        // could hide a closer package boundary and cannot establish ownership.
        if (!config.ordinaryPath(metadata, true))
          invalid('package metadata must be an ordinary path (no links)');
        if (config.fileExists(metadata) || dir === root) return dir;
        dir = dirname(dir);
      }
      return invalid('package must be inside the approved root');
    }
    const dir = ownerDirectory(source);
    const path = join(dir, 'package.json');
    const text = packageText(path);
    if (!text || !inside(dir, output) || ownerDirectory(output) !== dir)
      invalid('source and output must belong to the same declared package');
    const parsed = ts.parseConfigFileTextToJson(path, text!);
    const name = parsed.config?.name;
    if (
      parsed.error ||
      typeof name !== 'string' ||
      !manifest.packages.includes(name) ||
      (entry !== name && !entry.startsWith(name + '/'))
    )
      invalid('entry must be owned by the listed source package');
    if (
      (owners.has(name) && owners.get(name) !== dir) ||
      (named.has(name) && named.get(name) !== dir)
    )
      invalid('ambiguous workspace ownership');
    owners.set(name, dir);
    const options = consumerOptions.length
      ? consumerOptions
      : [
          {
            moduleResolution: ts.ModuleResolutionKind.Bundler,
            noDtsResolution: true,
            allowJs: true,
          },
        ];
    if (
      !options.some((option) =>
        publicEntries(dir, name, text!, option, true).get(output)?.includes(entry),
      )
    )
      invalid('output is not a selected declared runtime entry for this package');
    ownerEntries.set(entry, { source, output, dir });
  }
  function messages() {
    if (!ownerEntries.size) return [];
    return [
      'Owner-declared workspace source entries are enabled. Confirm the declared correspondence against the real build before interpreting counts or planning changes.',
      ...[...ownerEntries].map(
        ([entry, { source, output }]) =>
          entry +
          ' · ' +
          relative(root, source).split(sep).join('/') +
          ' → ' +
          relative(root, output).split(sep).join('/') +
          (observed.has(entry)
            ? ' · matched during module resolution'
            : ' · no matching source entry observed'),
      ),
    ];
  }
  const emittedEntries = new Map<string, string[]>();
  function entryPoint(
    from: string,
    file: string,
    specifier: string,
    options: ts.CompilerOptions,
    usage: 'written' | 'proposed',
  ) {
    let dir = dirname(file);
    while (inside(root, dir)) {
      const path = join(dir, 'package.json');
      const text = packageText(path);
      if (text !== undefined) {
        const parsed = ts.parseConfigFileTextToJson(path, text);
        const pkg: Metadata | undefined = parsed.config;
        const name = pkg?.name;
        if (parsed.error || !pkg || typeof name !== 'string' || !manifest.packages.includes(name))
          return null;
        const declared = publicEntries(dir, name, text, options);
        const ids = new Set(declared.get(file) ?? []);
        const explicit = new Set<string>();
        if (linked(from, name, dir, 'redirect') && config.directPath(path)) {
          const key = [
            file,
            options.configFilePath,
            options.module,
            options.moduleResolution,
            options.customConditions?.join('\0'),
          ].join('\0');
          if (!emittedEntries.has(key)) {
            const outputPaths = emittedSourcePaths(dir, file, pkg, config);
            const projected = outputPaths.length
              ? publicEntries(dir, name, text, options, true)
              : new Map<string, string[]>();
            emittedEntries.set(
              key,
              outputPaths.flatMap((output) => projected.get(output) ?? []),
            );
          }
          for (const id of emittedEntries.get(key)!) ids.add(id);
          const dependency = ownerEntries.size
            ? declaredLocal(declaringPackage(from), name)
            : undefined;
          if (!dependency || (!dependency.foreign && dependency.target?.directory === dir)) {
            for (const [id, owner] of ownerEntries) {
              if (
                owner.dir === dir &&
                owner.source === file &&
                publicEntries(dir, name, text, options, true).get(owner.output)?.includes(id)
              ) {
                ids.add(id);
                explicit.add(id);
              }
            }
          }
        }
        if (specifier === name || specifier.startsWith(name + '/')) {
          if (ids.has(specifier)) {
            if (usage === 'written' && explicit.has(specifier)) observed.add(specifier);
            return specifier;
          }
          // Preserve a canonical workspace root mapped to the conventional
          // src/index when the package names no runtime entry at all.
          if (
            specifier === name &&
            pkg?.exports === undefined &&
            pkg?.main === undefined &&
            ![...declared.values()].some((names) => names.includes(name)) &&
            /^src[/\\]index\.[jt]sx?$/.test(relative(dir, file))
          )
            return name;
          return null;
        }
        if (linked(from, name, dir, 'redirect') && ids.size === 1) {
          const id = [...ids][0]!;
          if (usage === 'written' && explicit.has(id)) observed.add(id);
          return id;
        }
        return null;
      }
      if (dir === root) break;
      dir = dirname(dir);
    }
    return null;
  }
  function localRoute(from: string, specifier: string) {
    const name = /^(?:@[\w.-]+\/)?[\w.-]+(?=\/|$)/.exec(specifier)?.[0];
    const dependency = name ? declaredLocal(declaringPackage(from), name) : undefined;
    const blockedEntry = name && dependency?.blocks('.' + specifier.slice(name.length));
    return { name, dependency, blockedEntry };
  }
  // These checks apply even if the referenced source isn't built yet.
  function localImportRisk(from: string, specifiers: string[]) {
    for (const specifier of specifiers) {
      const { dependency, blockedEntry } = localRoute(from, specifier);
      if (dependency?.foreign) return 'foreign';
      if (blockedEntry) return 'blocked';
    }
  }
  function resolve(
    from: string,
    specifier: string,
    options: ts.CompilerOptions,
    selected?: { path: string; text: string },
    usage: 'written' | 'proposed' = 'written',
  ) {
    // Let TypeScript apply paths, exports, conditions and extension substitution.
    // A verified local dependency can select a facade over an inferred workspace.
    const { name, dependency, blockedEntry } = localRoute(from, specifier);
    const resolveDeclared =
      name && dependency && (dependency.foreign || !manifest.packages.includes(name));
    // Retain the mapped external fallback for matching owners when the local
    // build is absent, unless the package's export map excludes the route.
    const blockFallback = resolveDeclared || blockedEntry;
    const workspace = name && named.get(name);
    const dir = resolveDeclared
      ? dependency.target?.directory
      : name && workspace && linked(from, name, workspace, 'bare')
        ? workspace
        : undefined;
    const virtual = name && dir ? join(root, 'node_modules', name) + sep : undefined;
    function local(file: string) {
      const path = normalize(file);
      return dir && virtual && path.startsWith(virtual)
        ? join(dir, path.slice(virtual.length))
        : path;
    }
    const relativeImport = specifier.startsWith('.');
    const redirect = !!(options.paths || options.baseUrl) && !relativeImport;
    // Resolve against existing local candidates in TypeScript's order. Hiding
    // an excluded or failed file here can incorrectly select a later barrel.
    // Probe existence and package metadata only. Source text stays excluded.
    const probeLocal =
      relativeImport || redirect || virtual !== undefined || selected !== undefined;
    const host: ts.ModuleResolutionHost = {
      fileExists(file) {
        const path = local(file);
        return (
          sources.has(path) ||
          contents.get(path) !== undefined ||
          (probeLocal && (config.sourceExists(path) || packageText(path) !== undefined))
        );
      },
      readFile(file) {
        const path = local(file);
        if (selected?.path === path) return selected.text;
        return sources.get(path)?.text ?? (probeLocal ? packageText(path) : contents.get(path));
      },
      realpath: local,
    };
    const target = ts.resolveModuleName(specifier, from, options, host).resolvedModule;
    // An unmatched path pattern or ordinary workspace install is not evidence
    // that the project redirects the proposed import.
    if (usage === 'proposed' && (!target || target.isExternalLibraryImport)) return;
    if (!target) return blockFallback || ownerEntries.has(specifier) ? null : undefined;
    const file = local(target.resolvedFileName);
    const source = sources.get(file);
    if (source) return source;
    // The presence of a paths config alone does not make a virtual install
    // a compiler redirect. A skipped facade entry cannot prove a re-export.
    if (blockFallback && target.isExternalLibraryImport) return null;
    return redirect ? entryPoint(from, file, specifier, options, usage) : null;
  }
  const lookup = (from: string, specifier: string, options: ts.CompilerOptions) => {
    if (!specifier.startsWith('#')) return resolve(from, specifier, options);
    if (options.paths || options.baseUrl) {
      const project = resolve(from, specifier, { ...options, resolvePackageJsonImports: false });
      if (project !== undefined) return project;
    }
    if (options.resolvePackageJsonImports === false) return null;
    const scope = declaringPackage(from);
    const pkg = metadata.get(scope);
    const target = packageImport(pkg?.imports, specifier, options.customConditions);
    if (!target) return null;
    const path = join(scope, 'package.json');
    if (!target.startsWith('./')) {
      const resolved = resolve(path, target, options);
      return resolved === undefined ? external(path, target) : resolved;
    }
    // Keep TypeScript's file substitution and source lookup, exposing only the
    // chosen relative target so an unavailable file cannot select an alternative.
    return (
      resolve(
        from,
        specifier,
        { ...options, paths: undefined, baseUrl: undefined },
        {
          path,
          text: JSON.stringify({ ...pkg, imports: { [specifier]: target } }),
        },
      ) ?? null
    );
  };
  function redirectsImport(from: string, specifier: string, options: ts.CompilerOptions) {
    const target = resolve(from, specifier, options, undefined, 'proposed');
    // A local facade might forward the export. Without a written binding
    // only a verified public entry establishes the requested route.
    return target !== undefined && target !== specifier;
  }
  return Object.assign(lookup, { messages, localImportRisk, redirectsImport });
}
