import { dirname, join, normalize } from 'node:path';
import ts from 'typescript';
import { npmAliases, type PackageLookup } from './npm-alias.js';
import {
  access,
  bindingKey,
  constant,
  createReadCheck,
  erasedBindingDeclaration,
  internalImport,
  memberName,
  onlyJsxReads,
  outerExpression,
  unwrap,
} from './identity.js';
import { configFiles, workspaceModules } from './workspaces.js';
import { defaultExportPath, type Manifest } from '../../core/manifest.js';
import { changedCompounds, elementTypes, rememberCompoundCause } from './compound.js';
import { valueChecker } from './parameter-scope.js';

type Sources = Map<string, ts.SourceFile>;

/** Bind lexical names and expose syntactic diagnostics without loading the app's dependencies. */
export function createProgram(root: string, sources: Sources): ts.Program {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.Latest,
    module: ts.ModuleKind.ESNext,
    jsx: ts.JsxEmit.Preserve,
    allowJs: true,
    noEmit: true,
    noResolve: true,
    noLib: true,
    types: [],
  };
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    getCurrentDirectory: () => root,
    getSourceFile: (file) => sources.get(normalize(file)),
    fileExists: (file) => sources.has(normalize(file)),
    readFile: (file) => sources.get(normalize(file))?.text,
    // Follow only explicit imports/re-exports below, after failed parses have been removed.
    resolveModuleNameLiterals: (names) => names.map(() => ({ resolvedModule: undefined })),
  };
  return ts.createProgram([...sources.keys()], options, host);
}

export function localModules(
  root: string,
  sources: Sources,
  manifest: Manifest,
  external: PackageLookup = npmAliases(root, manifest.packages),
) {
  type Config = (source: string) => ts.CompilerOptions[];
  const configs = new Map<string, Config>();
  const configHost = configFiles(root, sources);

  // A monorepo may have different path aliases in each workspace.
  function config(dir: string): Config {
    const cached = configs.get(dir);
    if (cached) return cached;
    const file = ['tsconfig.json', 'jsconfig.json']
      .map((name) => join(dir, name))
      .find(configHost.fileExists);
    let options: Config = () => [{}];
    if (file) options = configHost.optionsFor(file);
    else if (dir !== root && dirname(dir) !== dir) options = config(dirname(dir));
    configs.set(dir, options);
    return options;
  }

  function runtimeOptions(options: ts.CompilerOptions): ts.CompilerOptions {
    return {
      ...options,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      // Resolve the implementation branch even if "types" points to TypeScript source.
      noDtsResolution: true,
      allowJs: true,
      jsx: ts.JsxEmit.Preserve,
    };
  }
  const consumerOptions = new Map<string, ts.CompilerOptions>();
  if (manifest.workspaceSourceEntries) {
    for (const file of sources.keys()) {
      for (const options of config(dirname(file))(file)) {
        consumerOptions.set(
          [options.configFilePath, options.module, options.customConditions?.join('\0')].join('\0'),
          runtimeOptions(options),
        );
      }
    }
  }
  const lookup = workspaceModules(root, sources, configHost, manifest, external, [
    ...consumerOptions.values(),
  ]);
  const modules = new Map<string, ReturnType<typeof lookup>>();

  function resolve(from: string, specifier: string, options: ts.CompilerOptions) {
    const key = [options.configFilePath, dirname(from), specifier].join('\0');
    if (!modules.has(key)) {
      const target = lookup(from, specifier, runtimeOptions(options));
      modules.set(key, target);
    }
    return modules.get(key);
  }

  const resolveModule = (from: string, specifier: string) => {
    // A source shared by multiple referenced projects must resolve consistently.
    const [first, ...others] = config(dirname(from))(from);
    const target = resolve(from, specifier, first!);
    return others.every((options) => resolve(from, specifier, options) === target) ? target : null;
  };
  // A proposed route must be safe in every owning project. Keep these
  // probes separate so only real imports can establish workspace use.
  const redirects = new Map<string, boolean>();
  function localImportRisk(from: string, specifiers: string[]) {
    const risk = lookup.localImportRisk(from, specifiers);
    if (risk) return risk;
    const dir = dirname(from);
    for (const options of config(dir)(from)) {
      if (!options.paths && !options.baseUrl) continue;
      for (const specifier of specifiers) {
        const key = [options.configFilePath, dir, specifier].join('\0');
        if (!redirects.has(key))
          redirects.set(key, lookup.redirectsImport(from, specifier, runtimeOptions(options)));
        if (redirects.get(key)) return 'redirect';
      }
    }
  }
  return Object.assign(resolveModule, { messages: lookup.messages, localImportRisk });
}

// undefined means no such export. null means a local or ambiguous binding hides it.
type Match =
  { component: string; origin: string | ts.Declaration; namespace?: boolean } | undefined | null;
export type ModuleMappings = Map<string, Map<string, string>>;
export type CompoundRefusal =
  'root may be changed or passed to other code' | 'binding could not be confirmed';

// A local const that captures a field does not hand out the registry.
// Require ordinary own data fields. A getter can return the entire object,
// and a method call can mutate its receiver. Keep style checks separate.
function componentAlias(expr: ts.Expression, checker: ts.TypeChecker) {
  // The read checker stops at brackets and grouped receivers. Follow one
  // selection from the receiver, never from an identifier used as the key.
  let value = outerExpression(expr);
  const selection = value.parent;
  if (ts.isExpression(selection) && access(selection) && selection.expression === value) {
    expr = selection;
    value = outerExpression(expr);
  }
  const alias = value.parent;
  if (!constant(alias) || alias.initializer !== value) return false;

  const direct = ts.isIdentifier(alias.name);
  if (direct && !access(expr)) return false;
  const base = access(expr) ? unwrap(expr.expression) : expr;
  if (!ts.isIdentifier(base)) return false;
  const owner = checker.getSymbolAtLocation(base)?.valueDeclaration;
  if (!owner || !constant(owner) || !ts.isIdentifier(owner.name)) return false;
  const object = unwrap(owner.initializer);
  if (!ts.isObjectLiteralExpression(object)) return false;

  const keys = new Set<string>();
  for (const p of object.properties) {
    if (!ts.isShorthandPropertyAssignment(p) && !ts.isPropertyAssignment(p)) return false;
    if (!ts.isIdentifier(p.name) && !ts.isStringLiteral(p.name)) return false;
    if (p.name.text === '__proto__' || keys.has(p.name.text)) return false;
    keys.add(p.name.text);
    if (ts.isPropertyAssignment(p)) {
      const field = unwrap(p.initializer);
      if (
        !ts.isIdentifier(field) &&
        !(
          access(field) &&
          memberName(field) !== undefined &&
          ts.isIdentifier(unwrap(field.expression))
        )
      )
        return false;
    }
  }
  if (access(expr)) {
    const key = memberName(expr);
    return direct && key !== undefined && keys.has(key);
  }
  return (
    ts.isObjectBindingPattern(alias.name) &&
    alias.name.elements.every((part) => {
      const key = bindingKey(part);
      return (
        !part.dotDotDotToken &&
        !part.initializer &&
        ts.isIdentifier(part.name) &&
        key !== undefined &&
        keys.has(key)
      );
    })
  );
}

// JSX props can retain and expose the whole registry through element aliases.
// Only expand the original JSX-only rule when JSX uses individual members.
const componentReads = createReadCheck(componentAlias, { membersOnly: true });
const directTagReads = createReadCheck(undefined, { directTagsOnly: true });

export function registerManifestMappings(
  manifest: Manifest,
  register: (pkg: string, exported: string, component: string) => void,
) {
  for (const component of manifest.components) {
    if (component.includePackageRoot !== false) {
      for (const pkg of component.package ? [component.package] : manifest.packages) {
        register(pkg, component.export, component.name);
      }
    }
    for (const path of component.subpaths ?? [])
      register(path, defaultExportPath(component.export), component.name);
    for (const path of component.namedSubpaths ?? [])
      register(path, component.export, component.name);
  }
}

export function createResolver(
  root: string,
  sources: Sources,
  manifest: Manifest,
  program = createProgram(root, sources),
  external: PackageLookup = npmAliases(root, manifest.packages),
  local = localModules(root, sources, manifest, external),
  refused?: (
    tag: ts.JsxTagNameExpression,
    component: string,
    reason: CompoundRefusal,
    references?: ReadonlySet<ts.Expression>,
  ) => void,
): (tag: ts.JsxTagNameExpression) => string | undefined {
  const checker = valueChecker(program);
  const packages: ModuleMappings = new Map();
  const compoundPaths = new Map<string, Map<string, Set<string>>>();
  function register(pkg: string, exported: string, component: string) {
    if (!packages.has(pkg)) packages.set(pkg, new Map());
    const path = exported.split('.');
    packages.get(pkg)!.set(JSON.stringify(path), component);
    if (path.length === 1) return;
    if (!compoundPaths.has(pkg)) compoundPaths.set(pkg, new Map());
    const prefixes = compoundPaths.get(pkg)!;
    for (let length = 0; length <= path.length; length++) {
      const key = JSON.stringify(path.slice(0, length));
      if (!prefixes.has(key)) prefixes.set(key, new Set());
      prefixes.get(key)!.add(component);
    }
  }
  registerManifestMappings(manifest, register);
  const resolve = bindingResolver(checker, packages, external, local);
  if (!compoundPaths.size) return (tag) => resolve(tag, [])?.component;

  const leaves: ModuleMappings = new Map();
  for (const [pkg, mapped] of packages) {
    const prefixes = compoundPaths.get(pkg);
    if (!prefixes) continue;
    const terminalMembers = new Map(
      [...mapped].filter(
        ([key, label]) =>
          (JSON.parse(key) as string[]).length > 1 &&
          prefixes.get(key)?.size === 1 &&
          prefixes.get(key)?.has(label),
      ),
    );
    if (terminalMembers.size) leaves.set(pkg, terminalMembers);
  }
  const leaf = bindingResolver(checker, leaves, external, local, false, true);
  const styled = bindingResolver(
    checker,
    new Map([
      [
        'styled-components',
        new Map([
          ['["default"]', 'styled-components'],
          ['["styled"]', 'styled-components'],
        ]),
      ],
    ]),
    external,
    local,
    false,
    true,
  );
  // The direct styled-components template creates a new wrapper around a leaf.
  // Its target and hoisted statics can expose the original value, so only
  // allow a local const whose references are all direct JSX tags.
  function confinedStyledMember(value: ts.Expression) {
    const call = value.parent;
    if (
      !ts.isCallExpression(call) ||
      call.questionDotToken ||
      call.arguments.length !== 1 ||
      call.arguments[0] !== value ||
      !leaf(value, []) ||
      !styled(call.expression, [])
    )
      return false;
    const tag = outerExpression(call);
    const template = tag.parent;
    if (!ts.isTaggedTemplateExpression(template) || template.tag !== tag) return false;
    const init = outerExpression(template);
    const declaration = init.parent;
    return (
      constant(declaration) &&
      declaration.initializer === init &&
      directTagReads(declaration, checker)
    );
  }

  // A write or escape through any known member invalidates credit for the
  // declared compound root. Empty paths identify module namespace objects.
  const guards: ModuleMappings = new Map();
  const related = new Map<string, Set<string>>();
  for (const [pkg, prefixes] of compoundPaths) {
    const mapping = new Map<string, string>();
    guards.set(pkg, mapping);
    for (const [key, labels] of prefixes) {
      const path: string[] = JSON.parse(key);
      const rootLabels = path.length ? prefixes.get(JSON.stringify(path.slice(0, 1)))! : labels;
      mapping.set(key, JSON.stringify([...rootLabels].sort()));
      if (path.length === 1) {
        for (const label of rootLabels) {
          if (!related.has(label)) related.set(label, new Set());
          for (const sibling of rootLabels) related.get(label)!.add(sibling);
        }
      }
    }
  }
  const provenance = bindingResolver(checker, guards, external, local, true, false, {
    retainedTypes: elementTypes(checker),
  });
  const directCauses = changedCompounds(
    sources.values(),
    checker,
    (node, path = []) => {
      const match = provenance(node, path);
      return match
        ? { components: JSON.parse(match.component) as string[], namespace: !!match.namespace }
        : undefined;
    },
    componentReads,
    confinedStyledMember,
  );
  // Explicit alternative entry points for one member can alias the same
  // receiver. Propagate uncertainty to all declared siblings, even when
  // another member is only mapped at one of the entry points.
  const unsafe = new Map<string, Set<ts.Expression>>();
  for (const [label, references] of directCauses) {
    const affected = new Set([label]);
    for (const member of affected)
      for (const sibling of related.get(member) ?? []) affected.add(sibling);
    for (const member of affected)
      for (const reference of references) rememberCompoundCause(unsafe, member, reference);
  }
  // An unverified competing external star might export the same root.
  // The permissive pass above catches possible escapes through that alias;
  // credit additionally requires the conservative binding to agree.
  const confirmed = bindingResolver(checker, guards, external, local, true, true);
  return (tag) => {
    const component = resolve(tag, [])?.component;
    if (component === undefined) return;
    if (!related.has(component)) return component;
    const references = unsafe.get(component);
    if (references) {
      refused?.(tag, component, 'root may be changed or passed to other code', references);
      return;
    }
    const match = confirmed(tag, []);
    if (match && (JSON.parse(match.component) as string[]).includes(component)) return component;
    refused?.(tag, component, 'binding could not be confirmed');
  };
}

export function bindingResolver(
  checker: ts.TypeChecker,
  packages: ModuleMappings,
  external: PackageLookup,
  local: ReturnType<typeof localModules>,
  namespaces = false,
  strictUnknownExports = false,
  supplement?: {
    retainedTypes?: ReturnType<typeof elementTypes>;
    externalExport?: (pkg: string, path: string[]) => string | undefined;
    expressions?: ReadonlyMap<ts.Node, string>;
  },
) {
  function fromModule(
    specifier: ts.Expression | undefined,
    path: string[],
    stars?: Set<ts.SourceFile>,
  ): Match {
    const [name, ...members] = path;
    if (!specifier || !ts.isStringLiteral(specifier) || (!name && !namespaces)) return;
    // A source alias can redirect even an exact package name to a local mock.
    const file = local(specifier.getSourceFile().fileName, specifier.text);
    if (file === null) return null;
    if (!file || typeof file === 'string') {
      // A validated paths target already identifies the public module. An
      // unresolved external import still goes through its declaring package.
      const pkg = file ?? external(specifier.getSourceFile().fileName, specifier.text);
      if (pkg === null) return null;
      const component =
        packages.get(pkg)?.get(JSON.stringify(path)) ?? supplement?.externalExport?.(pkg, path);
      return component === undefined
        ? strictUnknownExports
          ? null
          : undefined
        : { component, origin: JSON.stringify([pkg, ...path]), namespace: !name };
    }
    if (!name) return namespaceExports(file, stars);
    const exports = checker.getSymbolAtLocation(file)?.exports;
    const declared = exports?.get(ts.escapeLeadingUnderscores(name));
    // A named value from another library still claims this export when its
    // implementation is unavailable. It can conflict with a second star export.
    if (
      declared &&
      !declared.declarations?.every(
        (node) =>
          ts.isTypeOnlyImportOrExportDeclaration(node) || erasedBindingDeclaration(node, checker),
      )
    )
      return binding(declared, members) ?? null;
    if (name === 'default') return; // export * never forwards a default.
    // A star preserves the requested name. Traverse a given file once per
    // star graph so dense cycles cannot multiply the amount of work.
    const seen = stars ?? new Set<ts.SourceFile>();
    if (seen.has(file)) return;
    seen.add(file);
    let match: Match;
    for (const statement of file.statements) {
      if (!ts.isExportDeclaration(statement) || statement.exportClause || statement.isTypeOnly)
        continue;
      const next = fromModule(statement.moduleSpecifier, path, seen);
      if (next === undefined) continue;
      // Equal manifest labels can still represent distinct ESM bindings.
      if (
        match !== undefined &&
        (next === null ||
          match === null ||
          match.origin !== next.origin ||
          match.component !== next.component)
      )
        return null;
      match = next;
    }
    return match;
  }

  // A namespace can retain any of its publicly forwarded compound roots.
  // For guards alone, collect the possible roots from a local barrel, even
  // when a caller hands out the namespace rather than selecting one member.
  function namespaceExports(file: ts.SourceFile, visited = new Set<ts.SourceFile>()): Match {
    if (visited.has(file)) return;
    visited.add(file);
    const labels = new Set<string>();
    const collect = (match: Match) => {
      if (match) for (const label of JSON.parse(match.component) as string[]) labels.add(label);
    };
    const exports = checker.getSymbolAtLocation(file)?.exports;
    for (const symbol of exports?.values() ?? []) collect(binding(symbol, []));
    for (const statement of file.statements) {
      if (ts.isExportDeclaration(statement) && !statement.exportClause && !statement.isTypeOnly)
        collect(fromModule(statement.moduleSpecifier, [], visited));
    }
    return labels.size
      ? { component: JSON.stringify([...labels].sort()), origin: file.fileName, namespace: true }
      : undefined;
  }

  function binding(symbol: ts.Symbol | undefined, path: string[]): Match {
    // TypeScript may merge a value import with a type of the same name.
    const declarations = symbol?.declarations?.filter(
      (d) => !ts.isTypeOnlyImportOrExportDeclaration(d) && !erasedBindingDeclaration(d, checker),
    );
    if (declarations?.length !== 1) return null;
    return follow(declarations[0]!, path);
  }

  const cache = new Map<ts.Declaration, Map<string, Match>>();
  const active = new Set<ts.Declaration>();
  const activeElements = new Set<ts.Node>();
  let cycles = 0;
  function follow(node: ts.Declaration, path: string[]): Match {
    if (ts.isTypeOnlyImportOrExportDeclaration(node)) return;
    if (active.has(node)) {
      cycles++;
      return;
    }
    const before = cycles;
    const key = JSON.stringify(path);
    const matches = cache.get(node) ?? new Map<string, Match>();
    if (matches.has(key)) return matches.get(key);
    active.add(node);
    const value = lookup(node, path);
    // A local capture or namespace declaration has its own binding even if
    // the value matches another export. Explicit re-exports keep the origin.
    const ownsBinding =
      ts.isVariableDeclaration(node) ||
      ts.isImportEqualsDeclaration(node) ||
      ts.isBindingElement(node) ||
      ts.isExportAssignment(node) ||
      ts.isNamespaceImport(node) ||
      ts.isNamespaceExport(node);
    const result = value && ownsBinding ? { ...value, origin: node } : value;
    active.delete(node);
    // A partial result from a cycle depends on where traversal started.
    if (cycles !== before) return result;
    matches.set(key, result);
    cache.set(node, matches);
    return result;
  }

  function lookup(node: ts.Declaration, path: string[]): Match {
    if (constant(node)) {
      const init = unwrap(node.initializer);
      if (path.length && ts.isObjectLiteralExpression(init)) {
        if (!onlyJsxReads(node, checker) && !componentReads(node, checker)) return null;
        const [key, ...rest] = path;
        for (let i = init.properties.length - 1; i >= 0; i--) {
          const prop = init.properties[i]!;
          if (ts.isSpreadAssignment(prop) || ts.isComputedPropertyName(prop.name)) return null;
          if (prop.name.text !== key) continue;
          if (ts.isShorthandPropertyAssignment(prop))
            return binding(checker.getShorthandAssignmentValueSymbol(prop), rest);
          return ts.isPropertyAssignment(prop) ? reference(prop.initializer, rest) : null;
        }
        return null;
      }
      return reference(init, path);
    }
    if (
      ts.isBindingElement(node) &&
      ts.isObjectBindingPattern(node.parent) &&
      constant(node.parent.parent) &&
      !node.dotDotDotToken &&
      !node.initializer
    ) {
      const key = bindingKey(node);
      if (key !== undefined) return reference(node.parent.parent.initializer, [key, ...path]);
    }
    if (ts.isImportEqualsDeclaration(node)) {
      const alias = internalImport(node);
      return alias ? reference(alias.base, [...alias.path, ...path]) : null;
    }
    if (ts.isImportClause(node))
      return fromModule(node.parent.moduleSpecifier, ['default', ...path]);
    if (ts.isNamespaceImport(node)) return fromModule(node.parent.parent.moduleSpecifier, path);
    if (ts.isNamespaceExport(node)) return fromModule(node.parent.moduleSpecifier, path);
    if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) {
      const specifier = ts.isImportSpecifier(node)
        ? node.parent.parent.parent.moduleSpecifier
        : node.parent.parent.moduleSpecifier;
      if (!specifier && ts.isExportSpecifier(node)) {
        return binding(checker.getExportSpecifierLocalTargetSymbol(node), path);
      }
      return fromModule(specifier, [(node.propertyName ?? node.name).text, ...path]);
    }
    if (ts.isExportAssignment(node) && !node.isExportEquals)
      return reference(node.expression, path);
    return null;
  }

  function reference(base: ts.Node, path: string[]): Match {
    const members = [...path];
    if (ts.isExpression(base)) base = unwrap(base);
    while (ts.isPropertyAccessExpression(base) || ts.isElementAccessExpression(base)) {
      const key = memberName(base);
      if (key === undefined) return null;
      members.unshift(key);
      base = unwrap(base.expression);
    }
    // React stores the tag itself in element.type. Follow it only in the
    // mutation guard. This route must never introduce new scored aliases.
    if (
      supplement?.retainedTypes &&
      (ts.isCallExpression(base) ||
        ts.isJsxSelfClosingElement(base) ||
        ts.isJsxElement(base) ||
        ts.isJsxFragment(base))
    ) {
      const retained = supplement.retainedTypes(base, members);
      if (!retained) return null;
      // In incomplete code a returned tag can itself come from reading
      // this element's type. Don't cache a partial answer from that cycle.
      if (activeElements.has(base)) {
        cycles++;
        return;
      }
      activeElements.add(base);
      const labels = new Set<string>();
      for (const tag of retained.tags) {
        const match = reference(tag, retained.members);
        if (match) for (const label of JSON.parse(match.component) as string[]) labels.add(label);
      }
      activeElements.delete(base);
      return labels.size
        ? { component: JSON.stringify([...labels].sort()), origin: base.getSourceFile().fileName }
        : null;
    }
    const expression = !members.length && supplement?.expressions?.get(base);
    if (expression) return { component: expression, origin: base.getSourceFile().fileName };
    if (!ts.isIdentifier(base)) return null;
    const symbol = ts.isShorthandPropertyAssignment(base.parent)
      ? checker.getShorthandAssignmentValueSymbol(base.parent)
      : checker.getSymbolAtLocation(base);
    return binding(symbol, members);
  }

  return reference;
}
