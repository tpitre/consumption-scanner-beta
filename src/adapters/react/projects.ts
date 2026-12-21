import { basename, dirname, normalize, relative, resolve, sep } from 'node:path';
import ignore from 'ignore';
import ts from 'typescript';

/** Match include/exclude against discovered files only. Never walk a path supplied by a config. */
export function projectDirectory(
  root: string,
  sources: Iterable<string>,
): ts.ParseConfigHost['readDirectory'] {
  const paths = [...sources].map((file) => ({
    file,
    path: relative(root, file).split(sep).join('/'),
  }));
  return (dir, extensions, excludes, includes) => {
    function patterns(globs: readonly string[] = [], filesOnly = false) {
      const rules = ignore({ ignorecase: false });
      for (const glob of globs) {
        let pattern = relative(root, resolve(dir, glob)).split(sep).join('/') || '**/*';
        if (filesOnly) {
          // A bare directory includes descendants. A wildcard like src/* must
          // match the file itself, not an ancestor that would also include it.
          if (!/[.*?]/.test(basename(pattern))) pattern += '/**/*';
          pattern += '/\0';
        }
        rules.add({ pattern: '/' + pattern.replaceAll('[', '\\[') });
      }
      return rules;
    }
    const include = patterns(includes, true);
    const exclude = patterns(excludes);
    return (
      paths
        .filter(
          ({ path }) =>
            extensions.some((ext) => path.endsWith(ext)) &&
            include.ignores(path + '/\0') &&
            !exclude.ignores(path),
        )
        // The compiler's emission helpers compare normalized slash-separated inputs.
        .map(({ file }) => file.split(sep).join('/'))
    );
  };
}

/** A solution tsconfig can reference separate application and tooling projects in the same directory. */
export function compilerProjects(
  root: string,
  sources: Map<string, ts.SourceFile>,
  host: ts.ParseConfigHost,
) {
  const projects = new Map<string, ts.ParsedCommandLine | undefined>();
  let readDirectory: ts.ParseConfigHost['readDirectory'] | undefined;
  function load(file: string, referenced: boolean) {
    // A nearest config provides defaults without enumerating its files, while
    // a reference to the same config also needs its explicit project members.
    const key = referenced ? 'ref:' + file : file;
    if (projects.has(key)) return projects.get(key);
    projects.set(key, undefined);
    if (!host.fileExists(file)) return;
    const json = ts.readConfigFile(file, host.readFile);
    if (json.error || !json.config || typeof json.config !== 'object') return;
    const parsed = ts.parseJsonConfigFileContent(
      json.config,
      referenced
        ? { ...host, readDirectory: (readDirectory ??= projectDirectory(root, sources.keys())) }
        : host,
      dirname(file),
      {},
      file,
    );
    // TS defers validation of path substitution lists until type-checking.
    const paths = parsed.options.paths;
    if (paths) {
      for (const [name, values] of Object.entries(paths)) {
        if (!Array.isArray(values) || !values.every((value) => typeof value === 'string'))
          delete paths[name];
      }
    }
    projects.set(key, parsed);
    return parsed;
  }

  return (file: string) => {
    const project = load(file, false);
    const base = [project?.options ?? {}];
    const owners = new Map<string, ts.CompilerOptions[]>();
    const seen = new Set([file]);
    const queue = [...(project?.projectReferences ?? [])];
    for (const ref of queue) {
      const path = normalize(ts.resolveProjectReferencePath(ref));
      if (seen.has(path)) continue;
      seen.add(path);
      const child = load(path, true);
      if (!child) continue;
      for (const childRef of child.projectReferences ?? []) queue.push(childRef);
      for (const source of child.fileNames) {
        const name = normalize(source);
        if (!sources.has(name)) continue;
        if (!owners.has(name)) owners.set(name, []);
        owners.get(name)!.push(child.options);
      }
    }
    return (source: string) => owners.get(source) ?? base;
  };
}
