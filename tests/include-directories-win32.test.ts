import { describe, expect, it, vi } from 'vitest';
import { parseSources } from '../src/adapters/react/sources.js';

// Simulate the real discovery walker on an in-memory, case-insensitive Windows
// file tree. This exercises separators and exact spelling without a Windows runtime.
const tree = vi.hoisted(() => ({
  'C:\\repo': ['apps', 'packages'],
  'C:\\repo\\apps': ['site', 'other'],
  'C:\\repo\\apps\\site': ['src', 'build'],
  'C:\\repo\\apps\\other': ['e2e'],
  'C:\\repo\\apps\\other\\e2e': ['other.tsx'],
  'C:\\repo\\apps\\site\\src': ['e2e', 'page.tsx'],
  'C:\\repo\\apps\\site\\src\\e2e': ['view.tsx', 'view.spec.tsx', 'tests', 'node_modules'],
  'C:\\repo\\apps\\site\\src\\e2e\\tests': ['helper.tsx'],
  'C:\\repo\\apps\\site\\src\\e2e\\node_modules': ['module.tsx'],
  'C:\\repo\\apps\\site\\build': ['e2e'],
  'C:\\repo\\apps\\site\\build\\e2e': ['generated.tsx'],
  'C:\\repo\\packages': ['ui'],
  'C:\\repo\\packages\\ui': ['package.json', 'e2e'],
  'C:\\repo\\packages\\ui\\e2e': ['internal.tsx'],
}));

vi.mock('node:path', async (original) => {
  const { win32 } = await original<typeof import('node:path')>();
  return { ...win32, default: win32 };
});

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const dirs = tree as Record<string, string[]>;
  const canonicalDirectory = (file: string) =>
    Object.keys(dirs).find((name) => name.toLowerCase() === file.toLowerCase());
  const isDirectory = (file: string) => canonicalDirectory(file) !== undefined;
  const exists = (file: string) => {
    const index = file.lastIndexOf('\\');
    const parent = canonicalDirectory(file.slice(0, index));
    const name = file.slice(index + 1).toLowerCase();
    return (
      isDirectory(file) ||
      (parent !== undefined && dirs[parent]!.some((entry) => entry.toLowerCase() === name))
    );
  };
  const stat = (file: string) => ({
    isDirectory: () => isDirectory(file),
    isFile: () => !isDirectory(file),
    isSymbolicLink: () => false,
  });
  return {
    ...fs,
    lstatSync: (file: string, options?: { throwIfNoEntry?: boolean }) => {
      if (typeof file !== 'string' || !file.startsWith('C:\\repo')) return fs.lstatSync(file);
      if (exists(file)) return stat(file);
      if (options?.throwIfNoEntry === false) return undefined;
      throw new Error('Missing ' + file);
    },
    readdirSync: (file: string) => {
      if (typeof file !== 'string' || !file.startsWith('C:\\repo')) return fs.readdirSync(file);
      return dirs[canonicalDirectory(file)!]!.map((name) => ({
        name,
        ...stat(file + '\\' + name),
      }));
    },
    readFileSync: (file: string, encoding: BufferEncoding) => {
      if (typeof file !== 'string' || !file.startsWith('C:\\repo'))
        return fs.readFileSync(file, encoding);
      if (file.endsWith('package.json')) return '{"name":"@team/ui"}';
      if (!exists(file)) throw new Error('Missing ' + file);
      return "import {Button} from '@team/ui'; export const View=()=> <Button/>;";
    },
  };
});

vi.mock('../src/adapters/react/resolve.js', () => ({
  createProgram: () => ({ getSyntacticDiagnostics: () => [] }),
}));

const root = 'C:\\repo';
const config = {
  version: '1',
  packages: ['@team/ui'],
  overrideProps: [],
  components: [{ name: 'Button', export: 'Button', replaces: ['button'] }],
};

describe('production directory allowlist on a simulated Windows host', () => {
  it.each(['apps/site/src/e2e', 'apps\\site\\src\\e2e'])(
    'includes the exact intended directory with %s',
    (path) => {
      const result = parseSources(root, { ...config, includeDefaultDirectories: [path] });
      expect([...result.sources.keys()]).toEqual([
        'C:\\repo\\apps\\site\\src\\e2e\\view.tsx',
        'C:\\repo\\apps\\site\\src\\page.tsx',
      ]);
      expect(result.coverage).toMatchObject({ parsedFiles: 2, eligibleFiles: 2 });
    },
  );
  it.each([
    ['apps\\site\\build\\e2e', /protected/],
    ['packages\\ui\\e2e', /listed design system package/],
    ['apps\\site\\src\\e2e\\node_modules', /default-excluded source directory|protected/],
    ['C:\\repo\\apps\\site\\src\\e2e', /scan-root relative/],
    ['apps\\site\\src\\..\\e2e', /scan-root relative/],
    ['Apps\\site\\src\\e2e', /No exact eligible directory matched/],
  ])('refuses protected or nonrelative path %s', (path, reason) => {
    expect(() => parseSources(root, { ...config, includeDefaultDirectories: [path] })).toThrow(
      reason,
    );
  });
});
