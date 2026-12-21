import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, relative, resolve, sep } from 'node:path';
import parse from 'postcss-value-parser';
import type ts from 'typescript';
import { cssStyles } from '../adapters/css/styles.js';
import { muiSxTarget, reactStyles } from '../adapters/react/styles.js';
import type { PackageLookup } from '../adapters/react/npm-alias.js';
import type { localModules } from '../adapters/react/resolve.js';
import { utilityStyles } from '../adapters/react/utilities.js';
import type { Manifest, TokenOptions } from '../core/manifest.js';
import type {
  Coverage,
  TokenFinding,
  TokenReference,
  TokenReport,
  TokenSummary,
} from '../core/report.js';
import { rate } from '../core/score.js';
import { parseCatalog } from './catalog.js';
import type { Category, StyleValue } from './types.js';
import { parts } from './values.js';

type Counts = Omit<TokenSummary, 'tokenUsage'>;
function empty(): Counts {
  return {
    tokenized: 0,
    hardcoded: 0,
    exact: 0,
    near: 0,
    unmatched: 0,
    ghosts: 0,
    primitives: 0,
    unverified: 0,
  };
}

// A line-height and font-size can have identical units and different purposes.
function compatible(style: StyleValue, offset: number, name: string) {
  const role = /(?:fontsize|lineheight|letterspacing|fontweight)/.exec(
    name.replace(/[-._]/g, '').toLowerCase(),
  )?.[0];
  if (!role) return true;
  const property = style.property.replaceAll('-', '').toLowerCase();
  if (property !== 'font') return role === property;

  // An explicit slash separates size from line height. Ignore slashes and
  // numbers in functions or family strings, even for a matching token.
  const nodes = parse(style.value).nodes.filter((n) => n.type !== 'space' && n.type !== 'comment');
  const index = nodes.findIndex(
    (n) => n.sourceIndex === offset - style.offset && n.type === 'word',
  );
  if (index < 0) return false;
  const slash = nodes.findIndex((n) => n.type === 'div' && n.value === '/');
  if (slash >= 0 && index > slash) return index === slash + 1 && role === 'lineheight';
  const dimension = parse.unit(nodes[index]!.value);
  if (!dimension) return false;
  if (dimension.unit === '') return role === 'fontweight' && Number(dimension.number) <= 1000;
  return role === 'fontsize' && (slash < 0 || index === slash - 1);
}

function spelling(name: string, mui: boolean, style: StyleValue) {
  if (name.startsWith('--')) return { label: 'var(' + name + ')' };
  if (!mui || style.context === 'css' || style.context === 'scss' || style.context === 'className')
    return { label: name };
  const scale = /^spacing\.(\d+(?:\.\d+)?)$/.exec(name)?.[1];
  // A zero spacing factor is excluded even when a custom catalog names it.
  if (scale && Number(scale) > 0 && String(Number(scale)) === scale)
    return { label: 'theme.spacing(' + scale + ')', needsTheme: true };
  if (/^(?:typography|palette|dimensions|shape|transitions|zIndex)\./.test(name)) {
    // Numeric shades and custom keys need bracket access. Keep the key verbatim.
    const path = name
      .split('.')
      .map((key) => (/^[a-zA-Z_$][\w$]*$/.test(key) ? '.' + key : '[' + JSON.stringify(key) + ']'));
    return { label: 'theme' + path.join(''), needsTheme: true };
  }
  return { label: name };
}

function loadCatalog(path: string, options: TokenOptions) {
  const format = extname(path).slice(1).toLowerCase();
  if (format !== 'json' && format !== 'css' && format !== 'scss')
    throw new Error('Token source must be a .json, .css or .scss file');
  const text = readFileSync(path, 'utf8');
  const catalog = parseCatalog(text, format, options.primitives);
  return { catalog, sha256: createHash('sha256').update(text).digest('hex') };
}

// Compare files, not spellings or contents. A catalog reached through a
// different root, directory link or hard link cannot count its own examples.
function catalogMatcher(path: string) {
  const catalog = statSync(path, { bigint: true });
  return (file: string) => {
    if (file === path) return true;
    const sheet = statSync(file, { bigint: true });
    if (!catalog.ino || !sheet.ino) return realpathSync.native(file) === realpathSync.native(path);
    return sheet.ino === catalog.ino && sheet.dev === catalog.dev;
  };
}

function unresolvedAdvice(
  name: string,
  declared: string | undefined,
  localLine: number | undefined,
) {
  if (name.startsWith('$') && localLine !== undefined)
    return (
      (declared
        ? declared +
          ' is declared in the supplied catalog but its alias chain could not be resolved. '
        : '') +
      'A declaration of ' +
      name +
      ' appears in this stylesheet at line ' +
      localLine +
      '. Check Sass scope, assignments and compiled values before replacing it.'
    );
  if (declared) {
    const local =
      localLine !== undefined
        ? ' It is also declared in this stylesheet at line ' + localLine + '.'
        : '';
    return (
      declared +
      ' is declared in the supplied catalog but its alias chain could not be resolved.' +
      local +
      ' Check the alias targets, effective selector, theme and fallback before replacing it.'
    );
  }
  if (localLine !== undefined)
    return (
      name +
      ' is declared in this stylesheet at line ' +
      localLine +
      '. Check the effective selector and cascade, and whether this is an intentional local variable or a catalog gap before replacing it.'
    );
  return (
    'Check whether ' +
    name +
    ' is a catalog gap, an intentional local reference or a typo before replacing it.'
  );
}

function locator(text: string) {
  const lines = text.split('\n');
  const starts = [0];
  for (const line of lines) starts.push(starts.at(-1)! + line.length + 1);
  return (offset: number) => {
    let lo = 0,
      hi = lines.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid;
    }
    const column = offset - starts[lo]!;
    const start = Math.max(0, column - 90);
    const snippet = lines[lo]!.slice(start, start + 240).trim();
    return { line: lo + 1, column: column + 1, snippet };
  };
}

export function scanTokens(
  root: string,
  manifest: Manifest,
  options: TokenOptions,
  manifestDir: string,
  depth: number,
  sources: Map<string, ts.SourceFile>,
  checker: ts.TypeChecker,
  sheets: string[],
  external: PackageLookup,
  local: ReturnType<typeof localModules>,
  onWarning: (message: string) => void,
): TokenReport {
  const tokenPath = options.source ? resolve(manifestDir, options.source) : undefined;
  const loaded = tokenPath ? loadCatalog(tokenPath, options) : undefined;
  const catalog = loaded?.catalog;
  const prefixes = options.prefixes ?? ['--ds-', '$ds-'];
  const allowlist = new Set(options.allowlist);
  const mui =
    manifest.packages.includes('@mui/material') || manifest.packages.includes('@mui/system');
  const paletteTarget = muiSxTarget(checker, manifest.packages, external, local);
  const totals = empty();
  const categories = new Map<Category, Counts>();
  const directories = new Map<string, Counts>();
  const findings: TokenFinding[] = [];
  const references: TokenReference[] = [];
  const localSassReferences = new Map<
    string,
    {
      file: string;
      line: number;
      column: number;
      name: string;
      definitionLine: number;
      count: number;
    }
  >();

  function summarize(counts: Counts): TokenSummary {
    return {
      ...counts,
      tokenUsage: catalog
        ? rate(
            counts.tokenized,
            counts.tokenized + counts.hardcoded,
            'No verified tokens or hardcoded values',
          )
        : { value: null, reason: 'No token catalog supplied' },
    };
  }
  function record(
    file: string,
    text: string,
    values: StyleValue[],
    declarations?: Map<string, number>,
  ) {
    if (!values.length) return;
    const locate = locator(text);
    const dir = file.split('/').slice(0, -1).slice(0, depth).join('/') || '.';
    for (const style of values.sort((a, b) => a.offset - b.offset)) {
      for (const part of parts(style, allowlist, mui)) {
        const { value, category, offset } = part;
        const local = directories.get(dir) ?? empty();
        const group = categories.get(category) ?? empty();
        directories.set(dir, local);
        categories.set(category, group);
        function add(key: keyof Counts) {
          totals[key]++;
          local[key]++;
          group[key]++;
        }
        const site = {
          file,
          ...locate(offset),
          value,
          category,
          property: style.property,
          context: style.context,
        };
        if (part.reference) {
          const name = part.reference;
          const token =
            catalog?.tokens.get(name) ??
            (style.kind === 'reference' ? catalog?.tokens.get(value) : undefined);
          if (token) {
            add('tokenized');
            references.push({ ...site, token: token.name, verified: true });
            if (token.primitive) {
              add('primitives');
              findings.push({
                ...site,
                kind: 'primitive',
                token: token.name,
                tokenValue: token.value,
                alternatives: [],
                deltaE: null,
                suggestion:
                  'Use a semantic token for ' + style.property + ' in place of ' + token.name + '.',
              });
            }
          } else if (
            catalog &&
            (/^(?:theme|tokens|designSystem|ds)\./.test(value) ||
              prefixes.some((prefix) => name.startsWith(prefix) || value.startsWith(prefix)))
          ) {
            add('ghosts');
            findings.push({
              ...site,
              kind: 'ghost',
              token: name,
              tokenValue: null,
              alternatives: [],
              deltaE: null,
              suggestion: unresolvedAdvice(
                name,
                catalog.declaredNames.has(name)
                  ? name
                  : style.kind === 'reference' && catalog.declaredNames.has(value)
                    ? value
                    : undefined,
                declarations?.get(name),
              ),
            });
          } else {
            add('unverified');
            references.push({ ...site, token: name, verified: false });
            const definitionLine = declarations?.get(name);
            if (style.context === 'scss' && name.startsWith('$') && definitionLine !== undefined) {
              const key = JSON.stringify([file, name]);
              const existing = localSassReferences.get(key);
              if (existing) existing.count++;
              else
                localSassReferences.set(key, {
                  file,
                  line: site.line,
                  column: site.column,
                  name,
                  definitionLine,
                  count: 1,
                });
            }
          }
        } else if (part.literal) {
          const matches =
            catalog
              ?.candidates(part.literal, category)
              .filter((t) => compatible(style, part.offset, t.name)) ?? [];
          const exact = matches[0];
          const alternatives = matches.slice(1).map((t) => t.name);
          const near = !exact && category === 'color' ? catalog?.near(part.literal) : undefined;
          const token = exact ?? near?.token;
          const kind = exact ? 'exact' : near ? 'near' : 'unmatched';
          add('hardcoded');
          add(kind);
          const examples = (near ? [near.token] : matches.slice(0, 3)).map((t) =>
            spelling(t.name, mui, style),
          );
          const suggestion = alternatives.length
            ? 'Several tokens share this value, including ' +
              examples.map((e) => e.label).join(', ') +
              '. Check the role and theme modes before choosing one.'
            : exact
              ? 'Consider ' +
                examples[0]!.label +
                ' (' +
                exact.value +
                ') for ' +
                style.property +
                '. Confirm its purpose before replacing.'
              : near
                ? 'Compare with ' +
                  examples[0]!.label +
                  ' (' +
                  near.token.value +
                  '). Confirm the color difference before changing it.'
                : catalog
                  ? 'Review the ' +
                    category +
                    ' value with the design system team. No matching token was found.'
                  : 'Supply a token catalog to check for a replacement.';
          findings.push({
            ...site,
            kind,
            alternatives,
            token: token?.name ?? null,
            tokenValue: token?.value ?? null,
            deltaE: near ? Number(near.deltaE.toFixed(4)) : null,
            suggestion: examples.some((e) => e.needsTheme)
              ? suggestion + ' Check that theme is in scope here.'
              : suggestion,
          });
        }
      }
    }
  }
  let conflicts = 0;
  const examples: string[] = [];
  let constantReads = 0;
  const constantExamples: string[] = [];
  let paintAttributes = 0;
  const paintExamples: string[] = [];
  for (const source of sources.values()) {
    const file = relative(root, source.fileName).split(sep).join('/');
    const styles = reactStyles(
      source,
      checker,
      mui,
      allowlist,
      (offset, uses) => {
        conflicts++;
        if (examples.length < 3) {
          const { line, character } = source.getLineAndCharacterOfPosition(offset);
          examples.push(
            file + ':' + (line + 1) + ':' + (character + 1) + ' (' + uses.join(', ') + ')',
          );
        }
      },
      (offset, property) => {
        paintAttributes++;
        if (paintExamples.length < 5) {
          const { line, character } = source.getLineAndCharacterOfPosition(offset);
          paintExamples.push(
            file + ':' + (line + 1) + ':' + (character + 1) + ' (' + property + ')',
          );
        }
      },
      paletteTarget,
      catalog?.declaredNames,
      (offset, property, declaration) => {
        constantReads++;
        if (constantExamples.length >= 5) return;
        const { line, character } = source.getLineAndCharacterOfPosition(offset);
        const declared = source.getLineAndCharacterOfPosition(declaration).line + 1;
        constantExamples.push(
          `${file}:${line + 1}:${character + 1} (${property}, declared on line ${declared})`,
        );
      },
    );
    record(file, source.text, [...styles, ...utilityStyles(source, options.utilities ?? {})]);
  }
  if (conflicts) {
    onWarning(
      conflicts +
        ' shared style ' +
        (conflicts === 1 ? 'value' : 'values') +
        ' excluded from token usage because callers interpret the same declaration differently. Check ' +
        examples.join(', ') +
        (conflicts > examples.length ? ' and ' + (conflicts - examples.length) + ' more.' : '.'),
    );
  }
  if (paintAttributes) {
    onWarning(
      paintAttributes +
        (paintAttributes === 1
          ? ' written JSX color/paint attribute with a static color or var() value is outside token usage.'
          : ' written JSX color/paint attributes with static color or var() values are outside token usage.') +
        ' Check the prop semantics and actual renderer, including static SVG or image exports. Review ' +
        paintExamples.join(', ') +
        (paintAttributes > paintExamples.length
          ? ' and ' + (paintAttributes - paintExamples.length) + ' more.'
          : '.'),
    );
  }
  if (constantReads) {
    const omitted = constantReads - constantExamples.length;
    onWarning(
      'Token usage excludes ' +
        constantReads +
        (constantReads === 1
          ? ' written style value from a local constant. Check other uses before changing the declaration.'
          : ' written style values from local constants. Check other uses before changing a declaration.') +
        ' A CSS variable can break calculations that need a number. Review ' +
        constantExamples.join(', ') +
        (omitted ? ' and ' + omitted + ' more.' : '.'),
    );
  }
  const failures: Coverage['failures'] = [];
  const isCatalog = tokenPath && sheets.length ? catalogMatcher(tokenPath) : undefined;
  let eligibleFiles = sheets.length;
  for (const file of sheets) {
    let text: string;
    let values: StyleValue[];
    const declarations = new Map<string, number>();
    try {
      const path = resolve(root, file);
      if (isCatalog?.(path)) {
        eligibleFiles--;
        continue;
      }
      text = readFileSync(path, 'utf8');
      values = cssStyles(
        text,
        file.toLowerCase().endsWith('.scss') ? 'scss' : 'css',
        0,
        declarations,
      );
    } catch (error) {
      const e = error as { line?: number; column?: number; reason?: string; code?: string };
      failures.push({
        file,
        line: e.line || 1,
        column: e.column || 1,
        message: e.reason ?? e.code ?? 'Unable to parse stylesheet',
      });
      continue;
    }
    record(file, text, values, declarations);
  }
  if (localSassReferences.size) {
    const groups = [...localSassReferences.values()].sort((a, b) => b.count - a.count);
    const count = groups.reduce((sum, group) => sum + group.count, 0);
    const examples = groups
      .slice(0, 4)
      .map(
        (group) =>
          `${group.file}:${group.line}:${group.column} (${group.name}, declaration line ${group.definitionLine}, ${group.count} ${group.count === 1 ? 'reference' : 'references'})`,
      );
    onWarning(
      count +
        (count === 1
          ? ' unverified Sass variable reference has a declaration'
          : ' unverified Sass variable references have declarations') +
        ' in the same stylesheet, including ' +
        examples.join(' | ') +
        '. Check Sass scope, assignments and compiled values. Token changes at these declarations can leave the reported counts unchanged.',
    );
  }
  const parsedFiles = eligibleFiles - failures.length;
  const order = { exact: 0, near: 1, unmatched: 2, ghost: 3, primitive: 4 };
  return {
    catalog: loaded ? { sha256: loaded.sha256, entries: loaded.catalog.tokens.size } : null,
    stylesheets: {
      eligibleFiles,
      parsedFiles,
      parseRate: rate(parsedFiles, eligibleFiles, 'No eligible stylesheets'),
      failures,
    },
    totals: summarize(totals),
    categories: [...categories].map(([category, counts]) => ({ category, ...summarize(counts) })),
    directories: [...directories].map(([directory, counts]) => ({
      directory,
      ...summarize(counts),
    })),
    findings: findings.sort((a, b) => order[a.kind] - order[b.kind]),
    references,
  };
}
