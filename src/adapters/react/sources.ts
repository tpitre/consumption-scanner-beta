import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ignore from 'ignore';
import ts from 'typescript';
import type { Manifest } from '../../core/manifest.js';
import type { Coverage } from '../../core/report.js';
import { rate } from '../../core/score.js';
import { createProgram } from './resolve.js';

// Some products use conventional test directory names for production source.
// Dependency, generated and tooling directories are never eligible for opt-in.
const sourceDirectoryExclusions = new Set([
  'tests',
  'test',
  'stories',
  'fixtures',
  'mocks',
  '__fixtures__',
  '__tests__',
  '__stories__',
  '__mocks__',
  'e2e',
  'cypress',
]);
const skippedDirectories = new Set([
  '.git',
  '.next',
  '.nuxt',
  '.turbo',
  '.yarn',
  '.cache',
  '.output',
  '.storybook',
  'build',
  'dist',
  'out',
  'coverage',
  'node_modules',
  'vendor',
  'storybook-static',
  'generated',
  '__generated__',
  ...sourceDirectoryExclusions,
]);
const skippedFile =
  /(?:(?:^|\.)(?:d|test|spec|stories|story|fixture|fixtures|generated|min|mock)|\.config)\.(?:[jt]sx?|mjs|mts|s?css)$/i;
const stylesheet = /\.(?:css|scss)$/i;
const sourceFile = /\.(?:[jt]sx?|mjs|mts)$/i;

function isSystemPackage(dir: string, manifest: Manifest): boolean {
  const file = join(dir, 'package.json');
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
  const data = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  return manifest.packages.includes(data?.name);
}

function explicitDirectories(root: string, manifest: Manifest, rules: ReturnType<typeof ignore>) {
  const paths = (manifest.includeDefaultDirectories ?? []).map((input) => {
    const path = input.replaceAll('\\', '/').replace(/\/+$/, '');
    const parts = path.split('/');
    if (
      /[:\u0000-\u001f\u007f]/.test(path) ||
      parts.some((part) => !part || part === '.' || part === '..')
    )
      throw new Error(
        'Include directories using exact scan-root relative paths without . or .. segments.',
      );
    if (!sourceDirectoryExclusions.has(parts.at(-1)!))
      throw new Error('Include an exact default-excluded source directory such as src/e2e.');
    return path;
  });
  const included = new Set(paths.sort());
  if (included.size && isSystemPackage(root, manifest))
    throw new Error('Cannot include a directory in a listed design system package.');

  for (const path of included) {
    let relative = '';
    for (const part of path.split('/')) {
      relative = relative ? relative + '/' + part : part;
      if (skippedDirectories.has(part) && !included.has(relative)) {
        if (!sourceDirectoryExclusions.has(part))
          throw new Error('Cannot include a directory under a protected path: ' + relative);
        throw new Error('Also explicitly include the default-excluded ancestor ' + relative + '.');
      }
      if (rules.ignores(relative + '/'))
        throw new Error('Included directory remains excluded by .dsconsumeignore: ' + relative);
      const absolute = join(root, relative);
      if (!lstatSync(absolute, { throwIfNoEntry: false })?.isDirectory())
        throw new Error('Included path must be an existing ordinary directory: ' + relative);
      if (isSystemPackage(absolute, manifest))
        throw new Error(
          'Cannot include a directory in a listed design system package: ' + relative,
        );
    }
  }
  return included;
}

function discover(root: string, manifest: Manifest) {
  const sheets: string[] = [];
  const rules = ignore({ ignorecase: false });
  const ignoreFile = join(root, '.dsconsumeignore');
  const ignoreBytes = lstatSync(ignoreFile, { throwIfNoEntry: false })?.isFile()
    ? readFileSync(ignoreFile)
    : undefined;
  if (ignoreBytes) rules.add(ignoreBytes.toString('utf8'));
  const ignoreSha256 = ignoreBytes ? createHash('sha256').update(ignoreBytes).digest('hex') : null;
  const included = explicitDirectories(root, manifest, rules);
  const visited = new Set<string>();
  const files: string[] = [];
  function walk(relative: string) {
    const dir = join(root, relative);
    if (isSystemPackage(dir, manifest)) return;
    if (included.has(relative)) visited.add(relative);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        if (
          (!skippedDirectories.has(entry.name) || included.has(path)) &&
          !rules.ignores(path + '/')
        )
          walk(path);
      } else if (
        entry.isFile() &&
        (sourceFile.test(entry.name) || (manifest.tokens && stylesheet.test(entry.name))) &&
        !skippedFile.test(entry.name) &&
        !rules.ignores(path)
      ) {
        (stylesheet.test(entry.name) ? sheets : files).push(path);
      }
    }
  }
  walk('');
  for (const path of included) {
    if (!visited.has(path))
      throw new Error(
        'No exact eligible directory matched ' + path + '. Check its spelling and exclusions.',
      );
  }
  return {
    files: files.sort(),
    sheets: sheets.sort(),
    includedDirectories: [...included],
    ignoreSha256,
  };
}

/** Parse only eligible source, and keep invalid files out of scoring and barrel resolution. */
export function parseSources(root: string, manifest: Manifest) {
  const { files, sheets, includedDirectories, ignoreSha256 } = discover(root, manifest);
  const sources = new Map<string, ts.SourceFile>();
  const failures: Coverage['failures'] = [];
  for (const file of files) {
    const absolute = join(root, file);
    try {
      const text = readFileSync(absolute, 'utf8');
      const source = ts.createSourceFile(absolute, text, ts.ScriptTarget.Latest, true);
      sources.set(absolute, source);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      failures.push({ file, line: 1, column: 1, message: code ?? 'Unable to parse file' });
    }
  }
  const program = createProgram(root, sources);
  for (const file of files) {
    const absolute = join(root, file);
    const source = sources.get(absolute);
    if (!source) continue;
    const diagnostic = program.getSyntacticDiagnostics(source)[0];
    if (diagnostic) {
      const { line, character } = source.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
      failures.push({
        file,
        line: line + 1,
        column: character + 1,
        message: ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '),
      });
      sources.delete(absolute);
    }
  }
  const coverage: Coverage = {
    eligibleFiles: files.length,
    parsedFiles: sources.size,
    parseRate: rate(sources.size, files.length, 'No eligible source files'),
    failures,
  };
  return { sources, program, coverage, sheets, includedDirectories, files, ignoreSha256 };
}
