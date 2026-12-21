// Adapted from southleft/ds-audit's TokenParser (MIT).
import postcss from 'postcss';
import parse from 'postcss-value-parser';
import { parseJsonInput } from '../core/json-input.js';
import { customPropertyName, variableName } from './values.js';
import { parse as parseScss } from 'postcss-scss';
import { indexTokens, type Catalog } from './matcher.js';
import type { Token } from './types.js';

export type { Catalog } from './matcher.js';
type Definition = { value: string; type?: string; variants?: Set<string> };
type Definitions = Map<string, Definition>;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function literal(value: unknown): string | undefined {
  if (typeof value === 'number' || typeof value === 'string') return String(value).trim();
  if (!record(value)) return;
  if (typeof value.unit === 'string' && typeof value.value === 'number')
    return value.value + value.unit;
  if (
    value.colorSpace === 'srgb' &&
    Array.isArray(value.components) &&
    value.components.length === 3 &&
    value.components.every((c) => typeof c === 'number' && c >= 0 && c <= 1)
  ) {
    const alpha = value.alpha ?? 1;
    if (typeof alpha !== 'number' || alpha < 0 || alpha > 1) return;
    const channels = value.components.map((c) => Math.round(c * 255));
    return 'rgba(' + [...channels, alpha].join(', ') + ')';
  }
  return;
}

const metadata = new Set([
  'description',
  'type',
  'meta',
  'metadata',
  'extensions',
  'version',
  'comment',
  'documentation',
  'attributes',
]);

function jsonTokens(text: string): Definitions {
  const definitions: Definitions = new Map();
  const data = parseJsonInput(text, 'JSON catalog');
  if (!record(data)) throw new Error('Expected a JSON object containing design tokens');
  function define(name: string, value: string, type?: string) {
    if (definitions.has(name))
      throw new Error(
        'Duplicate token path in JSON catalog. Check dotted names against nested groups.',
      );
    definitions.set(name, { value, type });
  }
  function collect(group: Record<string, unknown>, path: string, inherited?: string) {
    const type = typeof group.$type === 'string' ? group.$type : inherited;
    for (const [key, entry] of Object.entries(group)) {
      if ((key.startsWith('$') && key !== '$root') || (metadata.has(key) && !record(entry)))
        continue;
      const name = key === '$root' ? path : path ? path + '.' + key : key;
      if (record(entry)) {
        if (!Object.hasOwn(entry, '$value') && !Object.hasOwn(entry, 'value')) {
          if (!metadata.has(key) || key === 'type') collect(entry, name, type);
          continue;
        }
        const value = literal(
          typeof entry.unit === 'string' ? entry : (entry.$value ?? entry.value),
        );
        const kind = entry.$type ?? entry.type;
        if (name && value) define(name, value, typeof kind === 'string' ? kind : type);
      } else {
        const value = literal(entry);
        if (name && value) define(name, value, type);
      }
    }
  }
  collect(data, '');
  return definitions;
}

function stylesheetTokens(text: string, format: 'css' | 'scss'): Definitions {
  const definitions: Definitions = new Map();
  const root =
    format === 'scss' ? parseScss(text, { map: false }) : postcss.parse(text, { map: false });
  root.walkDecls((decl) => {
    const name =
      format === 'scss' && /^\$[\w-]+$/.test(decl.prop) ? decl.prop : customPropertyName(decl.prop);
    if (!name) return;
    const value = decl.value.replace(/\s*!(?:default|global)\s*$/i, '').trim();
    if (!value) return;
    const previous = definitions.get(name);
    // Different theme modes can publish different values for the same name.
    // Keep the reference but avoid suggesting a replacement from just one mode.
    if (previous && previous.value !== value)
      (previous.variants ??= new Set([previous.value])).add(value);
    else if (!previous) definitions.set(name, { value });
  });
  return definitions;
}

// A mode-dependent name can stop fixed-value resolution only if a route to a
// value exists. Work backwards so cycles with an exit work in either order.
function removeBrokenVariants(definitions: Definitions) {
  const reachable = new Set<string>();
  const dependents = new Map<string, string[]>();
  for (const [name, entry] of definitions) {
    for (const value of entry.variants ?? [entry.value]) {
      const target = reference(value);
      if (!target) reachable.add(name);
      else {
        const aliases = dependents.get(target) ?? [];
        aliases.push(name);
        dependents.set(target, aliases);
      }
    }
  }
  // Set iteration visits newly added aliases exactly once.
  for (const name of reachable)
    for (const alias of dependents.get(name) ?? []) reachable.add(alias);
  for (const [name, entry] of definitions)
    if (entry.variants && !reachable.has(name)) definitions.delete(name);
}

function reference(value: string) {
  if (!/^var\(/i.test(value))
    return /^\{([^}]+)\}$/.exec(value)?.[1]?.trim() ?? /^(\$[\w.-]+)$/.exec(value)?.[1];
  // Only a single var() can alias an entire value. Compound shorthands may
  // themselves contain fallback commas and must not be reduced to one token.
  const [first, ...rest] = parse(value).nodes;
  if (first?.type === 'function' && !rest.length) return variableName(first);
}

export function parseCatalog(
  text: string,
  format: 'json' | 'css' | 'scss',
  primitives: string[] = [],
): Catalog {
  const content = text.replace(/^\uFEFF/, '');
  const definitions = format === 'json' ? jsonTokens(content) : stylesheetTokens(content, format);
  const declaredNames = new Set(definitions.keys());
  if ([...definitions.values()].some((entry) => entry.variants)) removeBrokenVariants(definitions);
  const primitiveNames = new Set(primitives);
  const tokens = new Map<string, Token>();
  const candidates = [];
  const names = new Map([...definitions].map(([name, entry]) => [entry, name]));
  const resolved = new Map<string, Definition | undefined>();

  // Iterative resolution handles long chains and excludes cycles or missing targets.
  function resolve(start: string) {
    const chain = new Set<string>();
    let name: string | undefined = start;
    let result: Definition | undefined;
    while (name && !chain.has(name)) {
      if (resolved.has(name)) {
        result = resolved.get(name);
        break;
      }
      const definition = definitions.get(name);
      if (!definition) break;
      chain.add(name);
      name = reference(definition.value);
      if (!name || definition.variants) {
        result = definition;
        break;
      }
    }
    for (const key of chain) resolved.set(key, result);
    return result;
  }

  for (const [name, definition] of definitions) {
    const target = resolve(name);
    if (!target) continue;
    const token = { name, value: target.value, primitive: primitiveNames.has(name) };
    tokens.set(name, token);
    if (!target.variants && !/^(?:url|calc)\(|#\{/.test(target.value))
      candidates.push({
        token,
        type: definition.type ?? target.type,
        aliasOf: target !== definition ? names.get(target) : undefined,
      });
  }
  if (!tokens.size)
    throw new Error('No usable design tokens found. Check token definitions and alias targets.');
  return indexTokens(tokens, candidates, declaredNames);
}
