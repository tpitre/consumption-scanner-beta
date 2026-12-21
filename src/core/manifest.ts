import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { isTokenProperty } from '../tokens/values.js';
import { parseJsonInput } from './json-input.js';
import { parseReplacement } from './replacement.js';

const name = z.string().regex(/^[A-Za-z_$][\w$]*$/, 'Expected an identifier');
const packageName = z
  .string()
  .regex(/^(?:@[\w.-]+\/)?[\w.-]+$/, 'Expected an npm package name')
  .refine(
    (pkg) =>
      pkg
        .replace(/^@/, '')
        .split('/')
        .every((part) => part !== '.' && part !== '..'),
    'Expected an npm package name, not a relative path',
  );
const component = z.strictObject({
  name,
  export: z
    .string()
    .regex(
      /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/,
      'Expected an export identifier or exact dotted member path',
    ),
  package: packageName.optional(),
  includePackageRoot: z.boolean().optional(),
  subpaths: z.array(z.string().min(1)).optional(),
  namedSubpaths: z.array(z.string().min(1)).optional(),
  replaces: z.array(z.string()),
});

/** The same member path can be exposed through a module's default export. */
export function defaultExportPath(exported: string) {
  return ['default', ...exported.split('.').slice(1)].join('.');
}

/** Both mapping and inspection require an exact path in an eligible package. */
export function componentSubpath(packages: string[], subpath: string) {
  return (
    packages.some((pkg) => subpath.startsWith(pkg + '/')) &&
    subpath.split('/').every((part) => part && part !== '.' && part !== '..' && !/\s/.test(part))
  );
}

const nonBlank = z.string().refine((text) => text.trim().length > 0, 'Expected a nonblank value');
const utilities = z.preprocess(
  (input, ctx) => {
    // The record parser drops this key before ordinary key validation.
    if (input && typeof input === 'object' && Object.hasOwn(input, '__proto__')) {
      ctx.addIssue({ code: 'custom', message: 'Cannot map the utility class __proto__' });
    }
    return input;
  },
  z.record(
    z.string().regex(/^\S+$/, 'Expected one class name without whitespace'),
    z.strictObject({
      property: z
        .string()
        .refine(isTokenProperty, 'Expected a property with a supported token category'),
      token: nonBlank,
    }),
  ),
);

const workspacePath = z
  .string()
  .refine(
    (path) =>
      path
        .split('/')
        .every(
          (part) =>
            part &&
            part !== '.' &&
            part !== '..' &&
            part !== 'node_modules' &&
            part === part.trim() &&
            !part.endsWith('.') &&
            !/[%?#:*<>|"\\[\]{}\x00-\x1f]/.test(part),
        ),
    'Use a direct root-relative POSIX path',
  );
const workspaceSourceEntry = z.strictObject({
  entry: nonBlank,
  source: workspacePath.refine(
    (path) => /\.(?:[jt]sx?|[cm][jt]s)$/.test(path) && !/\.d\.[cm]?ts$/.test(path),
    'Expected a runtime source file',
  ),
  output: workspacePath.refine(
    (path) => /\.(?:[cm]?js|jsx)$/.test(path),
    'Expected a runtime JavaScript output',
  ),
});

const tokenOptions = z.strictObject({
  source: nonBlank.optional(),
  primitives: z.array(z.string().min(1)).optional(),
  prefixes: z.array(z.string().min(1)).optional(),
  allowlist: z.array(z.string().min(1)).optional(),
  utilities: utilities.optional(),
});

export type TokenOptions = z.infer<typeof tokenOptions>;

export const manifestSchema = z
  .strictObject({
    version: z.string().trim().min(1),
    packages: z.array(packageName).min(1),
    overrideProps: z.array(z.string().regex(/^[\w$-]+$/)),
    components: z.array(component),
    tokens: tokenOptions.optional(),
    includeDefaultDirectories: z.array(nonBlank).min(1).optional(),
    workspaceSourceEntries: z.array(workspaceSourceEntry).min(1).optional(),
  })
  .superRefine((manifest, ctx) => {
    if (!manifest.components.length && !manifest.tokens) {
      ctx.addIssue({
        code: 'custom',
        path: ['components'],
        message: 'List at least one component or configure a token scan',
      });
    }
    const claimed = new Set<string>();
    function claim(key: string, path: (string | number)[]) {
      if (claimed.has(key))
        ctx.addIssue({ code: 'custom', path, message: 'Duplicate mapping for ' + key });
      claimed.add(key);
    }
    manifest.packages.forEach((p, i) => claim('package ' + p, ['packages', i]));
    const listedEntries = new Set(manifest.packages);
    for (const component of manifest.components) {
      for (const path of [...(component.subpaths ?? []), ...(component.namedSubpaths ?? [])])
        listedEntries.add(path);
    }
    manifest.workspaceSourceEntries?.forEach(({ entry }, index) => {
      const path = ['workspaceSourceEntries', index, 'entry'];
      claim('workspace entry ' + entry, path);
      if (!listedEntries.has(entry))
        ctx.addIssue({
          code: 'custom',
          path,
          message: 'Use a listed package or exact mapped subpath',
        });
    });
    manifest.overrideProps.forEach((p, i) => claim('prop ' + p, ['overrideProps', i]));
    for (const [i, entry] of manifest.components.entries()) {
      const here = ['components', i];
      const packages = entry.package ? [entry.package] : manifest.packages;
      if (entry.package && !manifest.packages.includes(entry.package)) {
        ctx.addIssue({
          code: 'custom',
          path: [...here, 'package'],
          message: 'Package must be listed in packages',
        });
      }
      claim('component ' + entry.name, [...here, 'name']);
      if (entry.includePackageRoot !== false) {
        for (const pkg of packages) claim(pkg + ' export ' + entry.export, [...here, 'export']);
      } else if (!entry.subpaths?.length && !entry.namedSubpaths?.length) {
        ctx.addIssue({
          code: 'custom',
          path: [...here, 'includePackageRoot'],
          message: 'List at least one exact subpath when excluding the package root',
        });
      }
      for (const field of ['subpaths', 'namedSubpaths'] as const) {
        const named = field === 'namedSubpaths';
        entry[field]?.forEach((subpath, j) => {
          const path = [...here, field, j];
          if (!componentSubpath(packages, subpath) || subpath.includes('*')) {
            ctx.addIssue({
              code: 'custom',
              path,
              message: 'Use an exact subpath belonging to the component package',
            });
          }
          if (named && entry.export.split('.')[0] === 'default') {
            ctx.addIssue({ code: 'custom', path, message: 'Use subpaths for default imports' });
          }
          // A module may provide a default and several distinct named exports.
          claim(
            subpath + ' export ' + (named ? entry.export : defaultExportPath(entry.export)),
            path,
          );
        });
      }
      entry.replaces.forEach((selector, j) => {
        const path = [...here, 'replaces', j];
        const rule = parseReplacement(selector);
        if (!rule) {
          ctx.addIssue({
            code: 'custom',
            path,
            message: 'Expected a tag or literal attribute selector such as input[type=checkbox]',
          });
        } else {
          const attrs = Array.from(rule.attributes).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          );
          claim('raw element ' + rule.tag + JSON.stringify(attrs), path);
        }
      });
    }
  });

export type Manifest = z.infer<typeof manifestSchema>;

export function readManifest(file: string): Manifest {
  const data: unknown = parseJsonInput(readFileSync(file, 'utf8'), 'manifest');
  const result = manifestSchema.safeParse(data);
  if (!result.success)
    throw new Error('Invalid manifest ' + file + '\n' + z.prettifyError(result.error));
  return result.data;
}
