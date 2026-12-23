import { basename, dirname, join, relative, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import {
  captureBaseline,
  compareBaseline,
  incomplete,
  readBaseline,
  type SourceSelection,
} from './core/compatibility.js';
import { withGitIndex, within } from './core/git-index.js';
import { readManifest } from './core/manifest.js';
import { checkPath } from './core/paths.js';
import { renderComparison } from './reporters/compatibility.js';
import { writeBaselineFile } from './reporters/json.js';
import { scanWithScope } from './scan.js';

type Options = {
  manifest: string;
  baseline?: string;
  out?: string;
  tokens?: string;
  included?: string[];
  depth: number;
  limit: number;
  staged?: boolean;
  json?: boolean;
};

export function runCompatibility(
  command: 'baseline' | 'check',
  directory: string,
  options: Options,
) {
  checkPath(directory, 'directory');
  for (const path of [options.manifest, options.baseline, options.out, options.tokens]) {
    if (path !== undefined) checkPath(path, 'file');
  }
  const root = resolve(directory);
  const prior = command === 'check' ? readBaseline(options.baseline!) : undefined;
  function capture(scanRoot: string, selection: SourceSelection) {
    function input(path: string) {
      const file = resolve(path);
      if (selection.kind === 'working-tree') return file;
      if (!within(root, file))
        throw new Error(
          '--staged requires the manifest and token catalog inside the Git repository.',
        );
      return join(scanRoot, relative(root, file));
    }
    const manifestPath = input(options.manifest);
    const manifest = readManifest(manifestPath);
    if (options.included !== undefined) manifest.includeDefaultDirectories = options.included;
    const tokenPath = options.tokens === undefined ? undefined : input(options.tokens);
    const manifestDir = dirname(tokenPath ?? manifestPath);
    if (tokenPath) manifest.tokens = { ...manifest.tokens, source: basename(tokenPath) };
    else if (manifest.tokens?.source) {
      checkPath(manifest.tokens.source, 'file', manifestDir);
      if (
        selection.kind === 'git-index' &&
        !within(scanRoot, resolve(manifestDir, manifest.tokens.source))
      )
        throw new Error('--staged requires the token catalog inside the Git repository.');
    }
    return captureBaseline(
      scanWithScope(scanRoot, manifest, options.depth, manifestDir, true),
      selection,
    );
  }
  const current = options.staged
    ? withGitIndex(root, (snapshot, tree) => capture(snapshot, { kind: 'git-index', tree }))
    : capture(root, { kind: 'working-tree' });
  if (command === 'baseline') {
    const reasons = incomplete(current);
    if (reasons.length)
      throw new Error(
        'Cannot capture a complete baseline: ' +
          reasons.join('; ') +
          '. Review a normal scan first.',
      );
    if (!/\.json$/i.test(options.out!)) throw new Error('Use a new .json file for the baseline.');
    writeBaselineFile(options.out!, JSON.stringify(current, null, 2) + '\n');
    console.log(
      stripVTControlCharacters(
        'Captured private baseline ' +
          options.out! +
          '\nKeep it with the approved revision and mapping. It contains source snippets and relative paths.',
      ),
    );
    return;
  }
  const comparison = compareBaseline(prior!, current);
  const output = options.json
    ? JSON.stringify(comparison, null, 2).replace(
        /[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g,
        (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
      )
    : stripVTControlCharacters(renderComparison(comparison, options.limit));
  console.log(output);
}
