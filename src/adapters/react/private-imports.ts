const unsupported = Symbol('unsupported package import target');
type Selection = string | null | undefined | typeof unsupported;

function select(value: unknown, conditions: ReadonlySet<string>, capture?: string): Selection {
  if (typeof value === 'string')
    return capture === undefined ? value : value.replaceAll('*', () => capture);
  if (value === null) return null;
  if (Array.isArray(value)) {
    let result: null | undefined = value.length ? undefined : null;
    for (const item of value) {
      const selected = select(item, conditions, capture);
      if (selected === null) result = null;
      else if (selected !== undefined) return selected;
    }
    return result;
  }
  if (!value || typeof value !== 'object') return unsupported;
  const branches = Object.entries(value);
  if (branches.some(([condition]) => /^\d+$/.test(condition))) return unsupported;
  for (const [condition, target] of branches) {
    if (condition !== 'default' && !conditions.has(condition)) continue;
    const selected = select(target, conditions, capture);
    if (selected !== undefined) return selected;
  }
}

/** Both imports and exports choose an exact key before the most specific pattern. */
export function matchPackageEntry(
  table: Record<string, unknown>,
  specifier: string,
  namespace: '#' | './',
) {
  if (Object.hasOwn(table, specifier)) return { target: table[specifier] };
  let best: { key: string; prefix: string; capture: string } | undefined;
  for (const key of Object.keys(table)) {
    const star = key.indexOf('*');
    if (!key.startsWith(namespace) || star < 0 || star !== key.lastIndexOf('*')) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (
      !specifier.startsWith(prefix) ||
      !specifier.endsWith(suffix) ||
      specifier.length < key.length
    )
      continue;
    if (
      best &&
      (prefix.length < best.prefix.length ||
        (prefix.length === best.prefix.length && key.length <= best.key.length))
    )
      continue;
    best = {
      key,
      prefix,
      capture: specifier.slice(prefix.length, specifier.length - suffix.length),
    };
  }
  if (best) return { target: table[best.key], capture: best.capture };
}

function safePath(path: string) {
  return path
    .split('/')
    .every(
      (part) => /^[\w.-]+$/.test(part) && part !== '.' && part !== '..' && part !== 'node_modules',
    );
}

/** Select the declaration before probing for its target. A missing selected
 * file or package does not activate another condition or array element. */
export function packageImport(imports: unknown, specifier: string, custom: readonly string[] = []) {
  if (
    !imports ||
    typeof imports !== 'object' ||
    Array.isArray(imports) ||
    !specifier.startsWith('#') ||
    !safePath(specifier.slice(1))
  )
    return;
  const entry = matchPackageEntry(imports as Record<string, unknown>, specifier, '#');
  if (!entry) return;
  const conditions = new Set(['import', ...custom.filter((name) => !/^types(?:@|$)/.test(name))]);
  const target = select(entry.target, conditions, entry.capture);
  if (typeof target !== 'string') return;
  // Raw URLs, nested # imports and path traversal cannot establish package ownership.
  if (target.startsWith('./')) return safePath(target.slice(2)) ? target : undefined;
  const packagePath = target.startsWith('@') && target.includes('/') ? target.slice(1) : target;
  if (!target.startsWith('.') && safePath(packagePath)) return target;
}
