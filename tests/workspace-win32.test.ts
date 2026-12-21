import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { workspaceModules } from '../src/adapters/react/workspaces.js';

// TypeScript probes with forward slashes even when the host uses Windows
// paths. Exercise the real resolver against an in-memory Windows file tree.
vi.mock('node:path', async (original) => {
  const { win32 } = await original<typeof import('node:path')>();
  return { ...win32, default: win32 };
});

describe('workspace entries with Windows separators (simulated)', () => {
  const root = 'C:\\repo';
  const from = root + '\\apps\\shop\\page.tsx';
  const ui = root + '\\packages\\ui';
  const forms = ui + '\\src\\forms.ts';
  const shadow = ui + '\\src\\shadow.ts';
  const blocked = ui + '\\private.ts';
  const meta = new Map([
    [root + '\\package.json', JSON.stringify({ workspaces: ['apps/*', 'packages/*'] })],
    [root + '\\apps\\shop\\package.json', JSON.stringify({ name: 'shop' })],
    [
      ui + '\\package.json',
      JSON.stringify({
        name: '@team/ui',
        exports: { './forms': './src/forms.ts', './private': null },
      }),
    ],
  ]);

  it.each([
    ['@alias/forms', forms, '@team/ui/forms'],
    ['@team/ui/forms', forms, '@team/ui/forms'],
    ['@team/ui/forms', shadow, null],
    ['@team/ui/private', blocked, null],
  ] as const)('resolves %s redirected to %s', (specifier, file, expected) => {
    const lookup = workspaceModules(
      root,
      new Map([[from, ts.createSourceFile(from, '', ts.ScriptTarget.Latest)]]),
      {
        useCaseSensitiveFileNames: false,
        fileExists: (path) => meta.has(path),
        readFile: (path) => meta.get(path),
        readDirectory: () => [],
        sourceExists: (path) => path === forms || path === shadow || path === blocked,
        directPath: () => true,
        ordinaryPath: () => true,
        optionsFor: () => () => [],
      },
      {
        version: '1',
        packages: ['@team/ui'],
        overrideProps: [],
        components: [
          {
            name: 'Button',
            export: 'Button',
            namedSubpaths: ['@team/ui/forms', '@team/ui/private'],
            replaces: ['button'],
          },
        ],
      },
    );
    const actual = lookup(from, specifier, {
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      baseUrl: root,
      paths: { [specifier]: [file] },
      noDtsResolution: true,
      allowJs: true,
      jsx: ts.JsxEmit.Preserve,
    });
    expect(actual).toBe(expected);
  });

  it.each([
    ['@team/ui/forms', forms, '@team/ui/forms'],
    ['@alias/forms', forms, '@team/ui/forms'],
    ['@team/ui/forms', shadow, null],
    ['@team/ui/private', forms, null],
  ] as const)(
    'matches a declared Windows source only for the right entry: %s → %s',
    (specifier, file, expected) => {
      const packages = new Map(meta);
      packages.set(
        ui + '\\package.json',
        JSON.stringify({
          name: '@team/ui',
          exports: { './forms': './lib/forms.js', './private': null },
        }),
      );
      const lookup = workspaceModules(
        root,
        new Map([[from, ts.createSourceFile(from, '', ts.ScriptTarget.Latest)]]),
        {
          useCaseSensitiveFileNames: false,
          fileExists: (path) => packages.has(path),
          readFile: (path) => packages.get(path),
          readDirectory: () => [],
          sourceExists: (path) => path === forms || path === shadow,
          directPath: () => true,
          ordinaryPath: () => true,
          optionsFor: () => () => [],
        },
        {
          version: '1',
          packages: ['@team/ui'],
          overrideProps: [],
          components: [
            {
              name: 'Button',
              export: 'Button',
              namedSubpaths: ['@team/ui/forms', '@team/ui/private'],
              replaces: ['button'],
            },
          ],
          workspaceSourceEntries: [
            {
              entry: '@team/ui/forms',
              source: 'packages/ui/src/forms.ts',
              output: 'packages/ui/lib/forms.js',
            },
          ],
        },
      );
      expect(
        lookup(from, specifier, {
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          baseUrl: root,
          paths: { [specifier]: [file] },
          noDtsResolution: true,
          allowJs: true,
        }),
      ).toBe(expected);
    },
  );

  it.each(
    (
      [
        ['@team/ui/forms', forms, '@team/ui/forms'],
        ['@alias/forms', forms, '@team/ui/forms'],
        ['@team/ui/forms', shadow, null],
        ['@team/ui/private', blocked, null],
      ] as const
    ).flatMap(([specifier, file, expected]) =>
      [false, true].map((dual) => ({ specifier, file, expected, dual })),
    ),
  )(
    'projects the compiled Windows entry for $specifier redirected to $file, dual output $dual',
    ({ specifier, file, expected, dual }) => {
      const packages = new Map(meta);
      packages.set(
        ui + '\\package.json',
        JSON.stringify(
          dual
            ? {
                name: '@team/ui',
                main: 'lib/index.js',
                module: 'esm/index.js',
                exports: {
                  '.': {
                    import: './esm/index.js',
                    require: './lib/index.js',
                    types: './lib/index.d.ts',
                  },
                  './forms': {
                    import: './esm/forms.js',
                    require: './lib/forms.js',
                    types: './lib/forms.d.ts',
                  },
                  './private': null,
                },
              }
            : {
                name: '@team/ui',
                exports: { './forms': './lib/forms.js', './private': null },
              },
        ),
      );
      packages.set(
        ui + '\\tsconfig.json',
        JSON.stringify({
          compilerOptions: { rootDir: 'src', outDir: 'lib', declaration: dual },
          include: ['src/**/*'],
        }),
      );
      const lookup = workspaceModules(
        root,
        new Map([[from, ts.createSourceFile(from, '', ts.ScriptTarget.Latest)]]),
        {
          useCaseSensitiveFileNames: false,
          fileExists: (path) => packages.has(path.replaceAll('/', '\\')),
          readFile: (path) => packages.get(path.replaceAll('/', '\\')),
          readDirectory: () => [],
          sourceExists: (path) =>
            path === forms ||
            path === shadow ||
            path === blocked ||
            path === ui + '\\src\\index.ts',
          directPath: () => true,
          ordinaryPath: () => true,
          optionsFor: () => () => [],
        },
        {
          version: '1',
          packages: ['@team/ui'],
          overrideProps: [],
          components: [
            {
              name: 'Button',
              export: 'Button',
              namedSubpaths: ['@team/ui/forms', '@team/ui/private'],
              replaces: ['button'],
            },
          ],
        },
      );
      expect(
        lookup(from, specifier, {
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          baseUrl: root,
          paths: { [specifier]: [file] },
          noDtsResolution: true,
          allowJs: true,
          jsx: ts.JsxEmit.Preserve,
        }),
      ).toBe(expected);
    },
  );
});
