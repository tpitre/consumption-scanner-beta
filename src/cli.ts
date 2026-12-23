#!/usr/bin/env node
import { basename, dirname, resolve } from 'node:path';
import { parseArgs, stripVTControlCharacters } from 'node:util';
import { runCompatibility } from './compatibility-command.js';
import { checkPath } from './core/paths.js';
import { runDemo } from './demo.js';
import { inspect, renderInventory } from './inspect.js';
import { readManifest } from './core/manifest.js';
import { renderReview } from './reporters/review.js';
import { writeReport } from './reporters/json.js';
import { renderTerminal } from './reporters/terminal.js';
import { scannerVersion, scanWithScope } from './scan.js';

const usage = [
  'dsconsume demo',
  '',
  'Create a new folder with a fictional product, its mapping and a local report.',
  '',
  'dsconsume inspect [directory] (--package <name> | --manifest <path>) [options]',
  'dsconsume scan [directory] --manifest <path> [options]',
  'dsconsume baseline [directory] --manifest <path> --out <new.json> [--staged]',
  'dsconsume check [directory] --manifest <path> --baseline <path> [--staged] [--json]',
  '',
  'Scan React source under directory (default .). Option paths are relative to the working directory, except the explicit directory scope option.',
  '      --package <name>    Inspect direct package and native JSX usage without scoring or writing files',
  '      --withheld          Print private JSON for all withheld compound openings (inspect -m only, no --limit)',
  '  -m, --manifest <path>   Required design system JSON manifest',
  '      --include-default-dir <path>  Allow an exact normally skipped source directory (scan-root relative, repeatable)',
  '      --tokens <file>     Add a JSON, CSS or SCSS token catalog (overrides tokens.source)',
  '  -o, --out <path>        JSON report (default dsconsume-report.json)',
  '      --sites <file.json> Write every counted JSX location to a new private file (scan only)',
  '      --review <html>     Also write an offline review with a seeded sample and feedback export',
  '      --seed <text>       Set the review sample seed (default dsconsume-01)',
  '      --depth <n>         Group directories by the first n segments (default 2)',
  '      --limit <n>         Number of findings to print (default 20, 0 for summary only)',
  '      --baseline <file>  Compare with a private baseline (check only)',
  '      --staged          Read the Git index at the repository root (baseline/check only)',
  '      --json            Emit the complete comparison as JSON (check only)',
  '      --version          Show the scanner version (use alone)',
  '  -h, --help              Show help',
].join('\n');

function int(value: string, name: string, min: number) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(+value) || +value < min) {
    throw new Error('--' + name + ' must be an integer of at least ' + min);
  }
  return +value;
}

function main() {
  if (process.argv.length === 3 && process.argv[2] === '--version') {
    console.log(scannerVersion);
    return;
  }
  const { values, positionals, tokens } = parseArgs({
    tokens: true,
    allowPositionals: true,
    options: {
      package: { type: 'string' },
      baseline: { type: 'string' },
      staged: { type: 'boolean' },
      json: { type: 'boolean' },
      withheld: { type: 'boolean' },
      manifest: { type: 'string', short: 'm' },
      'include-default-dir': { type: 'string', multiple: true },
      tokens: { type: 'string' },
      out: { type: 'string', short: 'o' },
      review: { type: 'string' },
      sites: { type: 'string' },
      seed: { type: 'string' },
      depth: { type: 'string' },
      limit: { type: 'string', default: '20' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || !process.argv.slice(2).length) {
    console.log(usage);
    return;
  }
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    if (token.name === 'include-default-dir') continue;
    if (seen.has(token.name)) throw new Error('Specify --' + token.name + ' only once.');
    seen.add(token.name);
  }
  const [command, root = '.'] = positionals;
  if (command === 'demo') {
    if (positionals.length !== 1 || seen.size)
      throw new Error('Run dsconsume demo without paths or options.');
    runDemo();
    return;
  }
  if (command === 'baseline' || command === 'check') {
    if (
      positionals.length > 2 ||
      !values.manifest ||
      [values.package, values.withheld, values.review, values.sites, values.seed].some(
        (value) => value !== undefined,
      ) ||
      (command === 'baseline'
        ? !values.out ||
          values.baseline !== undefined ||
          values.json !== undefined ||
          seen.has('limit')
        : !values.baseline || values.out !== undefined)
    )
      throw new Error(
        command === 'baseline'
          ? 'baseline requires --manifest and a new --out JSON path. See --help.'
          : 'check requires --manifest and --baseline. See --help.',
      );
    runCompatibility(command, root, {
      manifest: values.manifest,
      baseline: values.baseline,
      out: values.out,
      tokens: values.tokens,
      included: values['include-default-dir'],
      depth: int(values.depth ?? '2', 'depth', 1),
      limit: int(values.limit, 'limit', 0),
      staged: values.staged,
      json: values.json,
    });
    return;
  }
  if (values.baseline !== undefined || values.staged !== undefined || values.json !== undefined)
    throw new Error(
      '--baseline, --staged and --json are compatibility workflow options. See --help.',
    );
  if (
    values.withheld &&
    (command !== 'inspect' || !values.manifest || values.package !== undefined || seen.has('limit'))
  )
    throw new Error('--withheld requires inspect with a manifest and no --limit');
  const limit = int(values.limit, 'limit', 0);
  if (command === 'inspect') {
    if (values.sites !== undefined)
      throw new Error('--sites requires scan with a component manifest');
    if (
      positionals.length > 2 ||
      (values.package === undefined) === (values.manifest === undefined) ||
      [values.tokens, values.out, values.depth, values.seed, values.review].some(
        (v) => v !== undefined,
      )
    )
      throw new Error(
        'inspect needs either --package or --manifest. Use --help for supported options.',
      );
    checkPath(root, 'directory');
    if (values.manifest !== undefined) checkPath(values.manifest, 'file');
    const result = inspect(
      root,
      values.package ?? readManifest(values.manifest!),
      values['include-default-dir'],
      values.withheld,
    );
    if (values.withheld) {
      // Preserve filename identity even in terminals that interpret controls.
      const json = JSON.stringify({ format: 1, scannerVersion, ...result.withheld }, null, 2);
      console.log(
        json.replace(
          /[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g,
          (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
        ),
      );
      return;
    }
    console.log(stripVTControlCharacters(renderInventory(result, limit)));
    return;
  }
  if (
    command !== 'scan' ||
    positionals.length > 2 ||
    !values.manifest ||
    values.package !== undefined
  )
    throw new Error(usage);
  values.out ??= 'dsconsume-report.json';
  const depth = int(values.depth ?? '2', 'depth', 1);
  checkPath(root, 'directory');
  for (const path of [values.manifest, values.tokens, values.out, values.review, values.sites]) {
    if (path !== undefined) checkPath(path, 'file');
  }
  const manifest = readManifest(values.manifest);
  if (values['include-default-dir'] !== undefined)
    manifest.includeDefaultDirectories = values['include-default-dir'];
  const manifestDir = dirname(resolve(values.tokens ?? values.manifest));
  if (values.tokens) manifest.tokens = { ...manifest.tokens, source: basename(values.tokens) };
  else if (manifest.tokens?.source) checkPath(manifest.tokens.source, 'file', manifestDir);
  if (values.seed !== undefined && !values.review) throw new Error('--seed requires --review');
  if (
    values.review !== undefined &&
    (!/\.html?$/i.test(values.review) || resolve(values.review) === resolve(values.out))
  )
    throw new Error('Use a separate .html file for --review');
  if (values.sites !== undefined && (!/\.json$/i.test(values.sites) || !manifest.components.length))
    throw new Error('--sites requires a new .json path and a component manifest');
  const { report, scope, inventory } = scanWithScope(
    root,
    manifest,
    depth,
    manifestDir,
    values.sites !== undefined,
  );
  const worksheet = values.review
    ? { path: values.review, html: renderReview(report, scope, values.seed) }
    : undefined;
  writeReport(values.out, report, worksheet, inventory && { path: values.sites!, inventory });
  console.log(
    stripVTControlCharacters(
      renderTerminal(report, limit, scope) +
        '\n\nJSON report  ' +
        values.out +
        (worksheet
          ? '\nLocal review ' +
            worksheet.path +
            '  ·  Contains source snippets. Keep both files private.'
          : ''),
    ),
  );
}

try {
  main();
} catch (error) {
  console.error(
    'dsconsume: ' +
      stripVTControlCharacters(error instanceof Error ? error.message : String(error)),
  );
  process.exitCode = 1;
}
